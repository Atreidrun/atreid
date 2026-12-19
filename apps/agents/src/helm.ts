// The reference agents run behind a Helm (docs/19 section 8): every trade the strategy proposes goes through the
// registry, scope, policy, tide and Pilot checks, and every answer goes to the sealed Logbook. Standing orders fire
// from the same loop. Off unless AGENT_HELM=1 and ADDONS_JSON names the agent layer contracts.
// Env: AGENT_HELM, ADDONS_JSON, AGENT_PILOT_URL, AGENT_STANDING_ORDER (one order, see standingOrderFromEnv), AGENT_MEET, AGENT_REQUIRE_IMMUNITY.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { encodeAbiParameters, keccak256, parseUnits } from "viem";
import type { Address, PublicClient, WalletClient } from "viem";
import { agentLayer } from "@atreid/sdk";
import { poseidon2 } from "@atreid/veil";

/** The handshake secret comes from the operator key, so no new secret needs a home: Poseidon2(operatorKey, "HSK"). */
export const handshakeSecretOf = (operatorKey: bigint): bigint => poseidon2([operatorKey, 0x48534bn]);

/** The policy every reference agent runs with; its hash is stored in the registry. */
export const REFERENCE_POLICY: agentLayer.HelmPolicy = {
  v: 1, maxOrderUsdg: "1000000000", dailyVolumeUsdg: "5000000000", assets: [], noNewBuysInPreClose: true, noTradesWhenClosed: true,
};

class FileStore implements agentLayer.HelmStore {
  constructor(private path: string) {}
  async load(): Promise<agentLayer.HelmState | null> {
    if (!existsSync(this.path)) return null;
    const j = JSON.parse(readFileSync(this.path, "utf8"), (_, v) => (typeof v === "string" && /^big:-?\d+$/.test(v) ? BigInt(v.slice(4)) : v));
    return j as agentLayer.HelmState;
  }
  async save(s: agentLayer.HelmState) {
    writeFileSync(this.path, JSON.stringify(s, (_, v) => (typeof v === "bigint" ? `big:${v}` : v)));
  }
}

export type HelmSetup = { helm: agentLayer.Helm; addrs: Record<string, Address>; orders: boolean };

export function helmFromEnv(o: {
  client: PublicClient; wallet: WalletClient; chainId: number; leaseId: bigint; viewKey: bigint; core: Record<string, Address>; stateDir: URL; name: string;
}): HelmSetup | null {
  if (process.env.AGENT_HELM !== "1") return null;
  let addrs: Record<string, Address>;
  try {
    addrs = JSON.parse(process.env.ADDONS_JSON ?? "{}");
  } catch {
    return null;
  }
  if (!addrs.AgentRegistry || !o.wallet.account) return null;
  const logbook = addrs.Logbook
    ? new agentLayer.LogbookWriter({ client: o.client, wallet: o.wallet, logbook: addrs.Logbook, leaseId: o.leaseId, logKey: agentLayer.deriveLogKey(o.leaseId, o.viewKey), batch: 4 })
    : undefined;
  const helm = new agentLayer.Helm({
    client: o.client, wallet: o.wallet, chainId: o.chainId, agent: o.wallet.account.address, leaseId: o.leaseId,
    addresses: { registry: addrs.AgentRegistry, calendar: o.core.calendar ?? o.core.MarketCalendar, epochs: o.core.epochs ?? o.core.PriceEpochs, pilotDesk: addrs.PilotDesk, orders: addrs.StandingOrders, fleet: addrs.Fleet, herdGuard: addrs.HerdGuard },
    meet: process.env.AGENT_MEET === "1",
    requireImmunity: process.env.AGENT_REQUIRE_IMMUNITY === "1" && Boolean(addrs.HerdGuard),
    policy: REFERENCE_POLICY,
    pilot: process.env.AGENT_PILOT_URL ? new agentLayer.PilotClient(process.env.AGENT_PILOT_URL) : undefined,
    logbook,
    store: new FileStore(new URL(`${o.name}.helm.json`, o.stateDir).pathname.replace(/^\/([A-Za-z]:)/, "$1")),
  });
  return { helm, addrs, orders: Boolean(addrs.StandingOrders) };
}

/** USDG value of an order (USDG units, 6 decimals): a buy spends USDG; a sale is valued at the epoch price. */
export function orderUsdgOf(slotIn: number, amountIn: bigint, prices: readonly bigint[], decimals: readonly number[]): bigint {
  if (slotIn === 0) return amountIn;
  const p = prices[slotIn] ?? 0n;
  return (amountIn * p) / 10n ** BigInt(decimals[slotIn] ?? 18) / 10n ** 12n;
}

export type EnvOrder = { order: Omit<agentLayer.Order, "leaseId" | "salt">; salt: bigint | null };

/**
 * Parses AGENT_STANDING_ORDER. bps is the part of the asset to sell, or of the USDG to spend. A dated order is armed once,
 * restarts included: its salt follows from the operator key and the text. Dates end the order at 00:00 UTC.
 *   pre-close:1:5000                     before the close, sell half of slot 1; armed anew at each start, 30 days
 *   open:1:500:buy:2026-12-24            when the tide turns high
 *   below:1:155.5:1000:sell:2026-12-24   at or below a price in USD; above:... the same way
 */
export function standingOrderFromEnv(nowSec: bigint, operatorKey: bigint, s = process.env.AGENT_STANDING_ORDER): EnvOrder | null {
  if (!s) return null;
  const bad = () => new Error(`AGENT_STANDING_ORDER is not valid: ${s}`);
  const int = (x: string | undefined, max: number) => { if (!x || !/^\d{1,5}$/.test(x) || Number(x) < 1 || Number(x) > max) throw bad(); return Number(x); };
  const f = s.split(":"), K = agentLayer.OrderKind, T = agentLayer.TideState;
  if (f[0] === "pre-close" && f.length === 3) {
    return { salt: null, order: { slot: int(f[1], 31), kind: K.TIDE, triggerWad: 0n, tideState: T.PRE_CLOSE, actionBps: int(f[2], 10_000), reduce: true, expiresAt: nowSec + 30n * 86_400n } };
  }
  const price = f[0] === "below" || f[0] === "above";
  if (!price && f[0] !== "open") throw bad();
  const [kind, slot, ...rest] = f;
  const usd = price ? rest.shift() : undefined;
  const [bps, side, date] = rest;
  if (rest.length !== 3 || (side !== "buy" && side !== "sell") || !/^\d{4}-\d\d-\d\d$/.test(date!) || Number.isNaN(Date.parse(date!))) throw bad();
  if (price && (!/^\d{1,9}(\.\d{1,8})?$/.test(usd ?? "") || Number(usd) === 0)) throw bad();
  const seed = keccak256(encodeAbiParameters([{ type: "string" }, { type: "uint256" }, { type: "string" }], ["atreid.order.v1", operatorKey, s]));
  return {
    salt: BigInt(seed) >> 8n,
    order: {
      slot: int(slot, 31), kind: kind === "open" ? K.TIDE : kind === "below" ? K.PRICE_BELOW : K.PRICE_ABOVE, triggerWad: usd ? parseUnits(usd, 18) : 0n,
      tideState: T.OPEN, actionBps: int(bps, 10_000), reduce: side === "sell", expiresAt: BigInt(Date.parse(date!) / 1000),
    },
  };
}

/** Milliseconds to the next loop: a minute, or less when a fired order meets its batch before that. The batch lasts 60 seconds. */
export function nextLoopMs(armed: readonly { meet?: { at: number } }[], nowMs: number): number {
  const due = armed.flatMap((x) => (x.meet ? [(x.meet.at + 3) * 1000 - nowMs] : [])).filter((ms) => ms > 0);
  return Math.min(60_000, ...due);
}

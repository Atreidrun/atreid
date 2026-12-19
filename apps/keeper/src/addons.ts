// Testnet add-ons (decision 2026-12-14): housekeeping calls that anyone may make, run by the keeper so no
// add-on waits on a stranger. Nothing here needs a role: each call is open to every address, the contract checks
// every condition again, and every call is simulated first so a call that would revert is never sent.
//   YieldRouter: rebalance when utilization leaves the band (at most once an hour).
//   BondMarket: start a bond whose sale ended (or cancel it when it can't start), and mark overdue bonds in default.
//   KnotDesk: mark overdue loans in default.
//   AgentEquity: start a round whose sale ended (or cancel it when it can't start).
//   LanternStake: note Lantern requests for lapsed Leases, and slash members that missed the share window.
//   TideHedge: reel in positions under maintenance at a fresh price.
import { parseAbi, parseAbiItem, type Address, type Hex, type PublicClient } from "viem";

type Send = (address: Address, abi: unknown, functionName: string, args?: unknown[]) => Promise<Hex>;
export type AddonAddrs = Partial<Record<"YieldRouter" | "BondMarket" | "KnotDesk" | "AgentEquity" | "LanternStake" | "TideHedge", Address>>;
export type AddonCtx = { pub: PublicClient; send: Send; A: Record<string, Address>; addons: AddonAddrs; account: Address; hedgeFrom: bigint; log: (o: object) => void; now?: () => bigint };

const routerAbi = parseAbi([
  "function mode() view returns (uint8)",
  "function lastRebalance() view returns (uint64)",
  "function rebalance() returns (uint256 toStrategy, uint256 toVault)",
  "function strategy() view returns (address)",
]);
// ReserveStrategy (mainnet) states the rate it pays now; it is zero while its reserve is empty.
const strategyAbi = parseAbi(["function currentRateWad() view returns (uint256)"]);
const bondAbi = parseAbi([
  "function bondCount() view returns (uint256)",
  "function bond(uint256 id) view returns ((uint256 leaseId, address issuer, uint256 face, uint16 rateBps, uint64 term, uint64 saleEndsAt, uint64 maturity, uint256 sold, uint256 owed, uint256 repaid, uint256 collateral, uint256 pot, uint256 unitsLeft, uint8 state))",
  "function canDefault(uint256 id) view returns (bool)",
  "function activate(uint256 id)",
  "function cancel(uint256 id)",
  "function markDefault(uint256 id)",
]);
const knotAbi = parseAbi([
  "function loanCount() view returns (uint256)",
  "function canDefault(uint256 id) view returns (bool)",
  "function markDefault(uint256 id)",
]);
const equityAbi = parseAbi([
  "function roundCount() view returns (uint256)",
  "function round(uint256 id) view returns ((uint256 leaseId, address issuer, uint256 cap, uint256 raised, uint16 pledgeBps, uint64 saleEndsAt, uint64 term, uint64 liveAt, uint64 endsAt, uint256 distributed, uint256 accPerUnit, uint8 state))",
  "function goLive(uint256 id)",
  "function cancel(uint256 id)",
]);
const stakeAbi = parseAbi([
  "function requestSeenAt(uint256 leaseId) view returns (uint64)",
  "function canSlash(uint256 leaseId, uint8 member) view returns (bool)",
  "function noteRequest(uint256 leaseId)",
  "function slashLate(uint256 leaseId, uint8 member) returns (uint256)",
]);
const lanternAbi = parseAbi(["function requested(uint256 leaseId) view returns (bool)"]);
const registryAbi = parseAbi(["function nextLeaseId() view returns (uint256)", "function status(uint256 id) view returns (uint8)", "function lantern() view returns (address)"]);
const hedgeAbi = parseAbi([
  "function positionValue(address trader, address asset) view returns (int256 pnl, uint256 carry, int256 equity, uint256 maintenance, bool underMaintenance, bool fresh)",
  "function liquidate(address trader, address asset) returns (uint256)",
]);
const OPENED = parseAbiItem("event Opened(address indexed trader, address indexed asset, bool long, uint256 size, uint256 entryPrice, uint256 margin, uint256 fee)");

const SALE = 1;
const LAPSED = 3;
const MAX_SCAN = 200n; // most ids looked at per contract and run, newest first
const LOG_CHUNK = 9_000n;

/** Positions ever opened on each TideHedge, found from Opened logs. Kept between runs; each scan resumes where it stopped. */
const hedgeScan = new Map<string, { seen: Set<string>; cursor: bigint }>();

/** Simulates a call and sends it only if it would succeed. Returns the tx hash, or null when it would revert. */
async function trySend(c: AddonCtx, address: Address, abi: unknown, fn: string, args: unknown[]): Promise<Hex | null> {
  try {
    await c.pub.simulateContract({ address, abi: abi as never, functionName: fn as never, args: args as never, account: c.account });
  } catch {
    return null;
  }
  const tx = await c.send(address, abi, fn, args);
  await c.pub.waitForTransactionReceipt({ hash: tx });
  c.log({ job: "addons", address, fn, args: args.map(String), tx });
  return tx;
}

/** Robinhood Chain mainnet and testnet: the add-ons run on both (decision 2026-12-14). */
export const ADDON_CHAINS = new Set([4663, 46630]);

const ids = (n: bigint) => {
  const out: bigint[] = [];
  for (let i = n - 1n; i >= 0n && n - i <= MAX_SCAN; i--) out.push(i);
  return out;
};

export async function addonJob(c: AddonCtx): Promise<string> {
  if (!ADDON_CHAINS.has(await c.pub.getChainId())) return "refused: unknown chain";
  const now = c.now ? c.now() : BigInt(Math.floor(Date.now() / 1000));
  const done: string[] = [];
  const read = <T>(address: Address, abi: unknown, functionName: string, args: unknown[] = []) =>
    c.pub.readContract({ address, abi: abi as never, functionName: functionName as never, args: args as never }) as Promise<T>;

  // Yield routing: only when out of the band, and at most once an hour so a move too small to make is not retried every minute.
  const yr = c.addons.YieldRouter;
  if (yr) {
    const [mode, last] = await Promise.all([read<number>(yr, routerAbi, "mode"), read<bigint>(yr, routerAbi, "lastRebalance")]);
    // Money goes out only to a strategy that pays: with an empty reserve it would earn nothing there, while the
    // vault still pays interest. A strategy without the rate getter (the testnet mock) is not held back.
    let pays = true;
    if (Number(mode) === 1) {
      const rate = await read<Address>(yr, routerAbi, "strategy").then((s) => read<bigint>(s, strategyAbi, "currentRateWad")).catch(() => null);
      pays = rate === null || rate > 0n;
      if (!pays) done.push("hold: strategy pays nothing");
    }
    if (Number(mode) !== 0 && pays && now >= last + 3600n) {
      const sim = await c.pub.simulateContract({ address: yr, abi: routerAbi, functionName: "rebalance", account: c.account }).catch(() => null);
      const [toS, toV] = (sim?.result ?? [0n, 0n]) as readonly [bigint, bigint];
      if (toS > 0n || toV > 0n) {
        if (await trySend(c, yr, routerAbi, "rebalance", [])) done.push(`rebalance ${toS > 0n ? `out ${toS}` : `back ${toV}`}`);
      }
    }
  }

  // Agent Bonds: a sale that ended starts (proceeds go to the issuer, as buyers agreed) or, if it can't, is cancelled
  // so buyers can refund. Overdue bonds are marked in default so holders can claim.
  const bm = c.addons.BondMarket;
  if (bm) {
    for (const id of ids(await read<bigint>(bm, bondAbi, "bondCount"))) {
      const b = await read<{ state: number; saleEndsAt: bigint; sold: bigint }>(bm, bondAbi, "bond", [id]);
      if (Number(b.state) === SALE && now >= b.saleEndsAt) {
        if (b.sold > 0n && (await trySend(c, bm, bondAbi, "activate", [id]))) done.push(`bond ${id} started`);
        else if (await trySend(c, bm, bondAbi, "cancel", [id])) done.push(`bond ${id} cancelled`);
        continue;
      }
      if ((await read<boolean>(bm, bondAbi, "canDefault", [id])) && (await trySend(c, bm, bondAbi, "markDefault", [id]))) done.push(`bond ${id} default`);
    }
  }

  const kd = c.addons.KnotDesk;
  if (kd) {
    for (const id of ids(await read<bigint>(kd, knotAbi, "loanCount"))) {
      if ((await read<boolean>(kd, knotAbi, "canDefault", [id])) && (await trySend(c, kd, knotAbi, "markDefault", [id]))) done.push(`knot loan ${id} default`);
    }
  }

  const ae = c.addons.AgentEquity;
  if (ae) {
    for (const id of ids(await read<bigint>(ae, equityAbi, "roundCount"))) {
      const r = await read<{ state: number; saleEndsAt: bigint; raised: bigint }>(ae, equityAbi, "round", [id]);
      if (Number(r.state) !== SALE || now < r.saleEndsAt) continue;
      if (r.raised > 0n && (await trySend(c, ae, equityAbi, "goLive", [id]))) done.push(`equity ${id} live`);
      else if (await trySend(c, ae, equityAbi, "cancel", [id])) done.push(`equity ${id} cancelled`);
    }
  }

  // Lantern stake: start the share window for every lapsed Lease the Lantern was asked about, then slash late members.
  const ls = c.addons.LanternStake;
  if (ls) {
    const lantern = await read<Address>(c.A.LeaseRegistry, registryAbi, "lantern");
    const n = await read<bigint>(c.A.LeaseRegistry, registryAbi, "nextLeaseId");
    for (let id = 1n; id < n; id++) {
      if (Number(await read<number>(c.A.LeaseRegistry, registryAbi, "status", [id])) !== LAPSED) continue;
      if (!(await read<boolean>(lantern, lanternAbi, "requested", [id]))) continue;
      if ((await read<bigint>(ls, stakeAbi, "requestSeenAt", [id])) === 0n) {
        if (await trySend(c, ls, stakeAbi, "noteRequest", [id])) done.push(`lantern note ${id}`);
        continue;
      }
      for (let m = 0; m < 5; m++) {
        if ((await read<boolean>(ls, stakeAbi, "canSlash", [id, m])) && (await trySend(c, ls, stakeAbi, "slashLate", [id, m]))) done.push(`lantern slash ${id}/${m}`);
      }
    }
  }

  // Tide Hedge: find positions from Opened logs, then reel in any under maintenance at a fresh price.
  const th = c.addons.TideHedge;
  if (th) {
    const head = await c.pub.getBlockNumber();
    const st = hedgeScan.get(th.toLowerCase()) ?? { seen: new Set<string>(), cursor: c.hedgeFrom - 1n };
    hedgeScan.set(th.toLowerCase(), st);
    let from = st.cursor + 1n;
    while (from <= head) {
      const to = from + LOG_CHUNK > head ? head : from + LOG_CHUNK;
      const logs = await c.pub.getLogs({ address: th, event: OPENED, fromBlock: from, toBlock: to });
      for (const l of logs) st.seen.add(`${l.args.trader}:${l.args.asset}`);
      st.cursor = to;
      from = to + 1n;
    }
    for (const key of st.seen) {
      const [trader, asset] = key.split(":") as [Address, Address];
      const v = await read<readonly [bigint, bigint, bigint, bigint, boolean, boolean]>(th, hedgeAbi, "positionValue", [trader, asset]);
      if (v[4] && v[5] && (await trySend(c, th, hedgeAbi, "liquidate", [trader, asset]))) done.push(`hedge reel ${trader.slice(0, 8)}`);
    }
  }

  return done.length ? done.join(", ") : "nothing to do";
}

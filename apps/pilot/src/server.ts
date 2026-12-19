// Reference Harbor Pilot (docs/19 section 9). Co-signs intents for the agents that appointed it, by fixed public
// rules (src/rules.ts), and settles its fees with the agents' receipts. It never sees a portfolio and never holds
// an operator key: it can only say yes or no.
// Env: RPC_URL, CHAIN_ID, PILOT_PK (never logged), CONTRACTS_JSON (core), ADDONS_JSON (AgentRegistry, PilotDesk),
//      PORT, PILOT_STATE_FILE, PILOT_BOND (USDG units), PILOT_FEE (USDG units), PILOT_URL (public URL, for its card),
//      PILOT_STORM (optional, "slot:bps,..." the falls this Pilot sends as its storm every week),
//      LEASE_FROM_BLOCK (where health events are scanned from).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { createPublicClient, createWalletClient, http, parseAbiItem, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { agentRegistryAbi, leaseRegistryAbi, marketCalendarAbi, pilotDeskAbi, priceEpochsAbi, riskEngineAbi, stormDeskAbi } from "@atreid/shared";
import { agentLayer } from "@atreid/sdk";
import { judge, DEFAULT_RULES } from "./rules.js";
import { stormFrom } from "./storm.js";

const env = (k: string, d?: string) => {
  const v = process.env[k] ?? d;
  if (v === undefined) throw new Error(`${k} is required`);
  return v;
};
const chainId = Number(env("CHAIN_ID", "46630"));
const core = JSON.parse(env("CONTRACTS_JSON")) as Record<string, Address>;
const addons = JSON.parse(env("ADDONS_JSON")) as Record<string, Address>;
const desk = addons.PilotDesk;
const registry = addons.AgentRegistry;
if (!desk || !registry) throw new Error("ADDONS_JSON must name PilotDesk and AgentRegistry");
const account = privateKeyToAccount(env("PILOT_PK") as Hex);
const me = account.address;
const transport = http(env("RPC_URL"));
const pub = createPublicClient({ transport });
const wallet = createWalletClient({ account, transport });
const stateFile = env("PILOT_STATE_FILE", "pilot-state.json");
const leaseFrom = BigInt(env("LEASE_FROM_BLOCK", "0"));
const LOOKBACK_EPOCHS = 6n;
const log = (o: object) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }));

type Stored = { receipts: Record<string, { receipt: { agent: Address; pilot: Address; toNonce: string; deadline: string }; signature: Hex }>; approved: number; refused: number; reasons: Record<string, number> };
const state: Stored = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : { receipts: {}, approved: 0, refused: 0, reasons: {} };
const save = () => writeFileSync(stateFile, JSON.stringify(state, null, 1));
const recent = new Map<string, number[]>();

const HEALTH = parseAbiItem("event HealthProven(uint256 indexed leaseId, uint64 epoch, uint8 band, uint64 provenAt)");
async function latestBand(leaseId: bigint): Promise<number | null> {
  const head = await pub.getBlockNumber();
  // Newest first in windows, so a busy chain does not need one huge scan.
  for (let to = head; to >= leaseFrom; to -= 50_000n) {
    const from = to - 49_999n > leaseFrom ? to - 49_999n : leaseFrom;
    const logs = await pub.getLogs({ address: core.LeaseRegistry, event: HEALTH, args: { leaseId }, fromBlock: from, toBlock: to });
    if (logs.length) return Number(logs[logs.length - 1].args.band);
    if (from === leaseFrom) break;
  }
  return null;
}

async function facts(a: agentLayer.Approval, leaseId: bigint) {
  const now = Math.floor(Date.now() / 1000);
  const [policy, status, session, epochId] = await Promise.all([
    pub.readContract({ address: desk, abi: pilotDeskAbi, functionName: "policy", args: [a.agent] }) as Promise<agentLayer.Policy>,
    pub.readContract({ address: registry, abi: agentRegistryAbi, functionName: "statusOf", args: [a.agent] }),
    pub.readContract({ address: core.MarketCalendar, abi: marketCalendarAbi, functionName: "currentSession" }) as Promise<{ state: number; calendarStale: boolean }>,
    pub.readContract({ address: core.PriceEpochs, abi: priceEpochsAbi, functionName: "current" }) as Promise<bigint>,
  ]);
  const rec = (await pub.readContract({ address: registry, abi: agentRegistryAbi, functionName: "agent", args: [a.agent] })) as { leaseId: bigint };
  // The Lease is the one the registry binds, never the one the request names.
  const lid = rec.leaseId !== 0n ? rec.leaseId : leaseId;
  const [leaseStatus, band, eNow, eThen] = await Promise.all([
    pub.readContract({ address: core.LeaseRegistry, abi: leaseRegistryAbi, functionName: "status", args: [lid] }),
    latestBand(lid),
    pub.readContract({ address: core.PriceEpochs, abi: priceEpochsAbi, functionName: "epoch", args: [epochId] }) as Promise<{ prices: readonly bigint[] }>,
    pub.readContract({ address: core.PriceEpochs, abi: priceEpochsAbi, functionName: "epoch", args: [epochId > LOOKBACK_EPOCHS ? epochId - LOOKBACK_EPOCHS : 0n] }) as Promise<{ prices: readonly bigint[] }>,
  ]);
  const key = a.agent.toLowerCase();
  const times = (recent.get(key) ?? []).filter((t) => t > now - 3600);
  recent.set(key, times);
  return {
    now, me, policy, status: agentLayer.statusName(Number(status)), leaseActive: Number(leaseStatus) === 1, band,
    tide: session.calendarStale ? 2 : Number(session.state), priceNow: BigInt(eNow.prices[a.slot] ?? 0n), priceThen: BigInt(eThen.prices[a.slot] ?? 0n),
    recentForAgent: times.length,
  };
}

const app = new Hono();
app.get("/health", (c) => c.json({ ok: true, pilot: me, chainId, approved: state.approved, refused: state.refused }));
app.get("/card", (c) => c.json({ name: "Atreid reference Pilot", pilot: me, chainId, desk, rules: { ...DEFAULT_RULES, preCloseBuyLimit: DEFAULT_RULES.preCloseBuyLimit.toString(), closedBuyLimit: DEFAULT_RULES.closedBuyLimit.toString(), fastMoveBps: DEFAULT_RULES.fastMoveBps.toString() } }));

app.post("/cosign", async (c) => {
  let body: { chainId: number; approval: Record<string, unknown>; leaseId: string; reason?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ reason: "the body is not JSON" }, 400);
  }
  if (Number(body.chainId) !== chainId) return c.json({ reason: "wrong chain" }, 400);
  let a: agentLayer.Approval;
  try {
    a = agentLayer.decodeApproval(body.approval);
  } catch {
    return c.json({ reason: "the approval is malformed" }, 400);
  }
  try {
    const f = await facts(a, BigInt(body.leaseId || "0"));
    const j = judge(a, f);
    if (!j.ok) {
      state.refused++;
      state.reasons[j.reason] = (state.reasons[j.reason] ?? 0) + 1;
      save();
      log({ cosign: false, agent: a.agent, nonce: a.nonce.toString(), reason: j.reason });
      return c.json({ reason: j.reason }, 409);
    }
    const signature = await agentLayer.signApproval(wallet, chainId, desk, a);
    recent.get(a.agent.toLowerCase())!.push(f.now);
    state.approved++;
    save();
    log({ cosign: true, agent: a.agent, nonce: a.nonce.toString(), slot: a.slot, buy: a.buy });
    return c.json({ signature });
  } catch (e) {
    log({ cosign: false, agent: a.agent, error: e instanceof Error ? e.message.slice(0, 200) : "error" });
    return c.json({ reason: "the Pilot could not read the chain" }, 503);
  }
});

app.post("/receipt", async (c) => {
  try {
    const { receipt, signature } = (await c.req.json()) as { receipt: { agent: Address; pilot: Address; toNonce: string; deadline: string }; signature: Hex };
    const r = { agent: receipt.agent, pilot: receipt.pilot, toNonce: BigInt(receipt.toNonce), deadline: BigInt(receipt.deadline) };
    if (r.pilot.toLowerCase() !== me.toLowerCase()) return c.json({ reason: "not this Pilot" }, 400);
    const signer = await agentLayer.receiptSigner(chainId, desk, r, signature);
    if (signer.toLowerCase() !== r.agent.toLowerCase()) return c.json({ reason: "the receipt is not signed by the agent" }, 400);
    state.receipts[r.agent.toLowerCase()] = { receipt, signature };
    save();
    return c.json({ ok: true });
  } catch {
    return c.json({ reason: "the receipt is malformed" }, 400);
  }
});

/** Registers on the desk with a bond if this key is not a pilot yet and holds enough test USDG. */
async function bootstrap() {
  const p = (await pub.readContract({ address: desk, abi: pilotDeskAbi, functionName: "pilot", args: [me] })) as { active: boolean; bond: bigint };
  if (p.active || p.bond > 0n) return log({ bootstrap: "registered", bond: p.bond.toString() });
  const bond = BigInt(env("PILOT_BOND", "50000000"));
  const fee = BigInt(env("PILOT_FEE", "100000"));
  const usdg = (await pub.readContract({ address: desk, abi: pilotDeskAbi, functionName: "usdg" })) as Address;
  const erc20 = [{ type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ name: "", type: "uint256" }] },
    { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "s", type: "address" }, { name: "v", type: "uint256" }], outputs: [{ name: "", type: "bool" }] }] as const;
  const bal = await pub.readContract({ address: usdg, abi: erc20, functionName: "balanceOf", args: [me] });
  if (bal < bond) return log({ bootstrap: "waiting for test USDG", have: bal.toString(), need: bond.toString() });
  const h1 = await wallet.writeContract({ address: usdg, abi: erc20, functionName: "approve", args: [desk, bond], chain: null });
  await pub.waitForTransactionReceipt({ hash: h1 });
  const meta = JSON.stringify({ name: "Atreid reference Pilot", url: process.env.PILOT_URL ?? "", rules: "docs/19 section 9" });
  const h2 = await wallet.writeContract({ address: desk, abi: pilotDeskAbi, functionName: "registerPilot", args: [fee, bond, meta], chain: null });
  const r = await pub.waitForTransactionReceipt({ hash: h2 });
  log({ bootstrap: r.status, tx: h2 });
}

/** Settles every stored receipt that covers new co-signs. */
async function settleAll() {
  const now = BigInt(Math.floor(Date.now() / 1000));
  for (const [k, s] of Object.entries(state.receipts)) {
    const r = { agent: s.receipt.agent, pilot: s.receipt.pilot, toNonce: BigInt(s.receipt.toNonce), deadline: BigInt(s.receipt.deadline) };
    if (r.deadline <= now) { delete state.receipts[k]; continue; }
    const pol = (await pub.readContract({ address: desk, abi: pilotDeskAbi, functionName: "policy", args: [r.agent] })) as agentLayer.Policy;
    if (r.toNonce <= pol.settledNonce) { delete state.receipts[k]; continue; }
    try {
      const { request } = await pub.simulateContract({ address: desk, abi: pilotDeskAbi, functionName: "settle", args: [r, s.signature], account });
      const hash = await wallet.writeContract(request);
      await pub.waitForTransactionReceipt({ hash });
      log({ settled: r.agent, toNonce: r.toNonce.toString(), tx: hash });
      delete state.receipts[k];
    } catch (e) {
      log({ settle: "skipped", agent: r.agent, error: e instanceof Error ? e.message.slice(0, 160) : "error" });
    }
  }
  save();
}

/** Sends this Pilot's storm for next week, once, and collects its rating fees (docs/20 section 2). */
async function storm() {
  const at = addons.StormDesk;
  if (!at || !process.env.PILOT_STORM) return;
  const read = <T>(functionName: string, args: unknown[] = []) => pub.readContract({ address: at, abi: stormDeskAbi, functionName: functionName as never, args: args as never }) as Promise<T>;
  const send = async (functionName: "submitStorm" | "withdrawFees", args: unknown[]) => {
    const { request } = await pub.simulateContract({ address: at, abi: stormDeskAbi, functionName: functionName as never, args: args as never, account });
    const hash = await wallet.writeContract({ ...(request as object), chain: null } as never);
    const r = await pub.waitForTransactionReceipt({ hash });
    log({ storm: functionName, status: r.status, tx: hash });
  };
  const next = (await read<bigint>("weekNow")) + 1n;
  if (!(await read<boolean>("submitted", [next, me]))) {
    const listed = Number(await pub.readContract({ address: core.RiskEngine, abi: riskEngineAbi, functionName: "assetCount" }));
    await send("submitStorm", [stormFrom(process.env.PILOT_STORM, listed)]);
  }
  if ((await read<bigint>("credits", [me])) > 0n) await send("withdrawFees", []);
}

const port = Number(env("PORT", "8787"));
serve({ fetch: app.fetch, port });
log({ start: true, pilot: me, chainId, port });
const loop = async () => {
  await bootstrap().catch((e) => log({ bootstrap: "error", error: e instanceof Error ? e.message.slice(0, 160) : "error" }));
  await storm().catch((e) => log({ storm: "error", error: e instanceof Error ? e.message.slice(0, 160) : "error" }));
  await settleAll().catch((e) => log({ settle: "error", error: e instanceof Error ? e.message.slice(0, 160) : "error" }));
};
void loop();
setInterval(loop, 10 * 60_000);

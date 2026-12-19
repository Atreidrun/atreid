// Agent runner (docs/10 section 3.5). One process per agent, each with its own operator key.
// Env: AGENT_RPC_URL, AGENT_API_URL, AGENT_PROVER_URL, AGENT_CONTRACTS_JSON, AGENT_LEASE_ID,
//      AGENT_OPERATOR_KEY, AGENT_LEASE_SECRET, AGENT_VIEW_KEY, AGENT_WALLET_KEY, AGENT_PROVER_TOKEN. None are logged.
import { appendFileSync, mkdirSync } from "node:fs";
import { createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createAtreid, httpProver, readSnapshot, actionRisk } from "@atreid/sdk";
import { caseInputs, leaseRegistryAbi, priceEpochsAbi } from "@atreid/shared";
import { handshakeSecretOf, helmFromEnv, nextLoopMs, orderUsdgOf, standingOrderFromEnv } from "./helm.js";
import { duties } from "./duties.js";
import { tideKeeper, meanReverter, indexWeaver, stormChaser, type View, type Action } from "./strategies.js";
import { llmFromEnv } from "./llm.js";

const name = (process.argv[2] ?? process.env.AGENT_NAME) as "tide-keeper" | "mean-reverter" | "index-weaver" | "storm-chaser";
if (name === "storm-chaser" && process.env.AGENT_CHAIN_ID !== "46630") throw new Error("storm-chaser takes losses on purpose and runs on testnet (46630) only");
const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`missing ${k}`);
  return v;
};
const addresses = JSON.parse(env("AGENT_CONTRACTS_JSON"));
// The prover requires a bearer token when PROVER_TOKEN is set on it.
const prove = httpProver(env("AGENT_PROVER_URL"), process.env.AGENT_PROVER_TOKEN);
const atreid = createAtreid({ chainId: Number(process.env.AGENT_CHAIN_ID ?? 4663), rpcUrl: env("AGENT_RPC_URL"), apiUrl: env("AGENT_API_URL"), prove, addresses });
const wallet = createWalletClient({ account: privateKeyToAccount(env("AGENT_WALLET_KEY") as Hex), transport: http(env("AGENT_RPC_URL")) });
const llm = llmFromEnv();
mkdirSync(new URL("../logs/", import.meta.url), { recursive: true });
const logFile = new URL(`../logs/${name}.jsonl`, import.meta.url);
/** One JSON line per decision. No keys, no secrets, no note contents. */
const log = (o: Record<string, unknown>) => {
  const line = JSON.stringify({ t: new Date().toISOString(), agent: name, ...o }, (_, v) => (typeof v === "bigint" ? v.toString() : v));
  appendFileSync(logFile, line + "\n");
  console.log(line); // the host keeps stdout; the file is lost when the container restarts
};

const veil = await atreid.veil.fromKeys({
  leaseId: BigInt(env("AGENT_LEASE_ID")), signerSecret: BigInt(env("AGENT_OPERATOR_KEY")), role: 1,
  leaseSecret: BigInt(env("AGENT_LEASE_SECRET")), viewKey: BigInt(env("AGENT_VIEW_KEY")),
});

// Agent layer (docs/19): the Helm checks every trade and keeps the sealed Logbook. Off unless AGENT_HELM=1.
const calendarAddr = await atreid.client.readContract({ address: addresses.epochs, abi: priceEpochsAbi, functionName: "calendar" });
const H = helmFromEnv({
  client: atreid.client as never, wallet, chainId: Number(process.env.AGENT_CHAIN_ID ?? 4663), leaseId: veil.leaseId, viewKey: BigInt(env("AGENT_VIEW_KEY")),
  core: { ...addresses, calendar: calendarAddr }, stateDir: new URL("../logs/", import.meta.url), name,
});
if (H) {
  log({ helm: "on", agent: wallet.account.address, pilot: Boolean(process.env.AGENT_PILOT_URL), orders: H.orders });
  try {
    const e = standingOrderFromEnv(BigInt(Math.floor(Date.now() / 1000)), BigInt(env("AGENT_OPERATOR_KEY")));
    // No price, side or size in this log: the order stays sealed until it fires.
    if (e && H.orders && e.salt !== null) log({ action: "armStandingOrder", state: await H.helm.ensure(e.order, e.salt, true), ids: (await H.helm.armed()).map((x) => x.id) });
    else if (e && H.orders && !(await H.helm.armed()).length) log({ action: "armStandingOrder", id: (await H.helm.arm(e.order, true)).id });
  } catch (e) {
    log({ action: "armStandingOrder", error: String(e).slice(0, 160) });
  }
}

// Pool price per slot (WAD, USD per whole token): Uniswap QuoterV2 on mainnet (AGENT_QUOTER), or the testnet
// MOCK_ router's own rule (AGENT_MOCK_ROUTER: feed price less its spread). Undefined when neither is set.
const quoterAbi = [{ type: "function", name: "quoteExactInputSingle", stateMutability: "nonpayable", inputs: [{ type: "tuple", components: [{ name: "tokenIn", type: "address" }, { name: "tokenOut", type: "address" }, { name: "amountIn", type: "uint256" }, { name: "fee", type: "uint24" }, { name: "sqrtPriceLimitX96", type: "uint160" }] }], outputs: [{ type: "uint256" }, { type: "uint160" }, { type: "uint32" }, { type: "uint256" }] }] as const;
const mockRouterAbi = [
  { type: "function", name: "feedOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "address" }] },
  { type: "function", name: "spreadBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;
const feedAbi = [{ type: "function", name: "answer", stateMutability: "view", inputs: [], outputs: [{ type: "int256" }] }] as const;
const riskAssetsAbi = [
  { type: "function", name: "assets", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ type: "address" }] },
  { type: "function", name: "usdg", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  // RiskEngine.params(asset): the pool fee is the 9th field, the same fee settlement swaps with.
  { type: "function", name: "params", stateMutability: "view", inputs: [{ type: "address" }], outputs: [
    { type: "bool" }, { type: "uint8" }, { type: "uint8" }, { type: "uint16" }, { type: "uint16" }, { type: "uint16" }, { type: "uint16" }, { type: "uint16" }, { type: "uint24" }, { type: "uint128" },
  ] },
] as const;
async function poolPrices(enabled: boolean[], decimals: number[]): Promise<bigint[] | undefined> {
  const quoter = process.env.AGENT_QUOTER as `0x${string}` | undefined;
  const mock = process.env.AGENT_MOCK_ROUTER as `0x${string}` | undefined;
  if (!quoter && !mock) return undefined;
  const c = atreid.client;
  const usdg = await c.readContract({ address: addresses.risk, abi: riskAssetsAbi, functionName: "usdg" });
  const out: bigint[] = Array(enabled.length).fill(0n);
  for (let s = 1; s < enabled.length; s++) {
    if (!enabled[s]) continue;
    const token = await c.readContract({ address: addresses.risk, abi: riskAssetsAbi, functionName: "assets", args: [BigInt(s)] }).catch(() => undefined);
    if (!token) continue;
    if (mock) {
      const feed = await c.readContract({ address: mock, abi: mockRouterAbi, functionName: "feedOf", args: [token] });
      const spread = await c.readContract({ address: mock, abi: mockRouterAbi, functionName: "spreadBps" });
      const ans = await c.readContract({ address: feed, abi: feedAbi, functionName: "answer" });
      out[s] = (BigInt(ans) * 10n ** 10n * (10_000n - spread)) / 10_000n;
    } else if (quoter) {
      // Each asset's own listed pool (0.05% or 0.3% on mainnet), not one fee for all.
      const fee = (await c.readContract({ address: addresses.risk, abi: riskAssetsAbi, functionName: "params", args: [token] }))[8];
      const sim = await c.simulateContract({ address: quoter, abi: quoterAbi, functionName: "quoteExactInputSingle", args: [{ tokenIn: token, tokenOut: usdg, amountIn: 10n ** BigInt(decimals[s]), fee, sqrtPriceLimitX96: 0n }] });
      out[s] = sim.result[0] * 10n ** 12n; // USDG has 6 decimals
    }
  }
  return out;
}

let lastProof = 0;
let refundEpoch = -1n;
let lastProofDay = -1;
let lastTierTryDay = -1;
const TIER_DAYS = [0, 7, 21, 45]; // active days each tier needs (circuits/lib stats.nr tier_threshold)

/** Applies a tier whose delay passed, or once a day tries the next tier when the active days allow it. */
async function tierStep(activeDays: number, day: number) {
  const t = await veil.tierState();
  if (t.pendingTier !== 0) {
    if (BigInt(Math.floor(Date.now() / 1000)) >= t.effectiveAt) log({ action: "applyTier", tier: t.pendingTier, tx: await veil.applyTier(wallet) });
    return;
  }
  if (t.tier >= 3 || lastTierTryDay === day || activeDays < TIER_DAYS[t.tier + 1]) return;
  lastTierTryDay = day;
  // The tier proof fails if the score is not there yet; that is expected and only logged.
  log({ action: "proveTier", target: t.tier + 1, tx: await veil.proveTier(wallet, t.tier + 1) });
}
let lastEpoch = -1n;
let lastRebalanceDay = -1;
// First time this process saw the current high tide. After a restart it waits a full 30 minutes (conservative).
let openSeenAt = 0;
let prevSession = "";
const MAX_INTERVAL = { OPEN: 4 * 3600_000, PRE_CLOSE: 3600_000, CLOSED: 12 * 3600_000 } as const;

async function step() {
  // Claim settled fills first: while a trade is pending the Lease has no unspent note to act on.
  await veil.claimFills(wallet).catch(async (e) => {
    log({ action: "claim", error: String(e).slice(0, 120) });
    // Already claimed onchain (for example the receipt read failed after sending): rebuild from the chain.
    if (String(e).includes("NullifierUsed") || String(e).includes("already spent")) await veil.sync();
  });
  if (veil.hasPending()) return log({ action: "none", reason: "waiting for the batch to settle" });
  if (veil.lastClaimRefunded) {
    refundEpoch = (await readSnapshot(atreid.client, addresses)).epochId;
    veil.lastClaimRefunded = false; // consumed: the block lasts until the epoch changes
  }
  const sys = await atreid.system();
  const snap = await readSnapshot(atreid.client, addresses);
  const st = await veil.status();
  const session = sys.session.state;
  // With debt: prove on schedule (maxProofInterval / 3) and within 2 minutes of a new epoch.
  // Without debt: once per UTC day, so the active days a tier needs keep counting.
  const day = Math.floor(Date.now() / 86_400_000);
  // Take the last proof from the chain, so a restart neither forgets it nor proves again inside the
  // registry's one hour gap (which reverts with EpochMismatch).
  const onchain = (await atreid.client.readContract({ address: addresses.leases, abi: leaseRegistryAbi, functionName: "lease", args: [veil.leaseId] })) as { lastProof: bigint };
  const chainProofMs = Number(onchain.lastProof) * 1000;
  if (chainProofMs > lastProof) {
    lastProof = chainProofMs;
    lastProofDay = Math.floor(chainProofMs / 86_400_000);
  }
  const dueWithDebt = st.debt > 0n && (Date.now() - lastProof > MAX_INTERVAL[session] / 3 || snap.epochId !== lastEpoch);
  const dueDaily = st.debt === 0n && lastProofDay !== day && Date.now() - lastProof > 3_600_000;
  if (dueWithDebt || dueDaily) {
    const r = await veil.proveHealth(wallet);
    lastProof = Date.now();
    lastProofDay = day;
    lastEpoch = snap.epochId;
    log({ action: "proveHealth", band: r.band, tx: r.tx });
  }
  await tierStep(st.stats.activeDays, day).catch((e) => log({ action: "tier", error: String(e).slice(0, 160) }));

  // What the agent sees now goes into every sealed entry of this loop, so an opened book can be replayed (docs/20).
  H?.helm.observe(caseInputs({ epoch: snap.epochId, tide: session === "OPEN" ? 0 : session === "PRE_CLOSE" ? 1 : 2, balances: st.balances, debtUsdg: st.debt, tensionWad: st.tensionWad }));

  // Standing orders fire before the strategy runs; a fired order is the one trade of this loop.
  let waiting = false;
  if (H?.orders) {
    const amountOf = (slot: number, bps: number, reduce: boolean) => ((reduce ? st.balances[slot] : st.balances[0]) * BigInt(bps)) / 10_000n;
    const armed = await H.helm.armed();
    const bpsOf = (slot: number) => armed.find((x) => x.order.slot === slot)?.order.actionBps ?? 0;
    const fired = await H.helm.tick(
      async (o) => orderUsdgOf(o.reduce ? o.slot : 0, amountOf(o.slot, o.actionBps, o.reduce), snap.market.prices, snap.params.decimals),
      async (i) => {
        const reduce = i.reduce === true;
        const amt = amountOf(i.slot, bpsOf(i.slot), reduce);
        return reduce
          ? veil.trade(wallet, { slotIn: i.slot, slotOut: 0, amountIn: amt, slippageBps: 50n })
          : veil.trade(wallet, { slotIn: 0, slotOut: i.slot, amountIn: amt, slippageBps: 50n });
      },
    );
    for (const f of fired) log({ action: "standingOrder", id: f.id, fired: f.fired, reason: f.reason });
    if (fired.some((f) => f.fired)) return;
    waiting = (await H.helm.armed()).some((x) => x.meet && !x.traded);
  }

  const ar = actionRisk(snap.params, snap.market, st.balances, st.debt);
  const ny = new Date(new Date().toLocaleString("en-US", { timeZone: "America/New_York" }));
  if (session === "OPEN" && prevSession !== "OPEN") openSeenAt = Date.now();
  prevSession = session;
  const opened = session === "OPEN" ? Math.floor((Date.now() - openSeenAt) / 60_000) : 0;
  const v: View = {
    balances: st.balances, prices: snap.market.prices, decimals: snap.params.decimals, enabled: snap.params.enabled,
    debt: st.debt, creditLine: st.creditLine, tensionWad: st.tensionWad, borrowTensionWad: ar.borrowTensionWad,
    session, minutesSinceOpen: opened, tier: (await atreid.lease(veil.leaseId)).tier, nyHour: ny.getHours(), ltvOpenBps: snap.params.ltvOpenBps,
  };
  v.poolPrices = await poolPrices(snap.params.enabled, snap.params.decimals).catch(() => undefined);
  const today = Math.floor(Date.now() / 86_400_000);
  const slot = process.env.AGENT_SLOT ? Number(process.env.AGENT_SLOT) : undefined;
  const a: Action = name === "tide-keeper" ? tideKeeper(v, slot) : name === "mean-reverter" ? meanReverter(v, slot) : name === "storm-chaser" ? stormChaser(v, slot) : indexWeaver(v, lastRebalanceDay, today);
  const note = await llm.explain({ agent: name, action: a.kind, reason: a.reason });
  // After a refunded fill, trade again only in a new price epoch: retrying at the same epoch price fails the same way.
  if (a.kind === "trade" && refundEpoch >= 0n && snap.epochId === refundEpoch) return log({ action: "none", reason: "last fill refunded; waiting for a new price epoch" });
  if (snap.epochId !== refundEpoch) refundEpoch = -1n;
  // A trade now would still be settling when the order's batch comes. Cutting risk never waits.
  if (a.kind === "trade" && waiting && st.tensionWad <= (70n * 10n ** 18n) / 100n) return log({ action: "none", reason: "a standing order waits for its batch" });
  if (a.kind === "trade") {
    const doTrade = () => veil.trade(wallet, { slotIn: a.slotIn, slotOut: a.slotOut, amountIn: a.amountIn, slippageBps: 50n });
    let r: Awaited<ReturnType<typeof doTrade>>;
    if (H) {
      // The Helm sees the intent, never the prompt: a sale lowers risk, a buy is checked against every rule.
      const intent = {
        slot: a.slotIn === 0 ? a.slotOut : a.slotIn, buy: a.slotIn === 0, reduce: a.slotIn !== 0,
        orderUsdg: orderUsdgOf(a.slotIn, a.amountIn, snap.market.prices, snap.params.decimals), reason: a.reason, model: name,
      };
      const out = await H.helm.steer(intent, () => doTrade());
      if (!out.verdict.ok) return log({ action: "refused", by: "helm", code: out.verdict.code, reason: out.verdict.reason });
      r = out.result!;
    } else {
      r = await doTrade();
    }
    if (name === "index-weaver") lastRebalanceDay = today;
    log({ action: "trade", slotIn: a.slotIn, slotOut: a.slotOut, amountIn: a.amountIn, reason: a.reason, tide: r.quote.tide, note });
  } else if (a.kind === "borrow") {
    const go = () => veil.borrow(wallet, a.amount);
    log({ action: "borrow", amount: a.amount, reason: a.reason, tx: await (H ? H.helm.debt({ action: "borrow", usdg: a.amount, reason: a.reason, model: name }, go) : go()), note });
  } else if (a.kind === "repay") {
    const go = () => veil.repay(wallet, a.amount);
    log({ action: "repay", amount: a.amount, reason: a.reason, tx: await (H ? H.helm.debt({ action: "repay", usdg: a.amount, reason: a.reason, model: name }, go) : go()), note });
  } else {
    await H?.helm.hold(a.reason, name).catch((e) => log({ action: "holdEntry", error: String(e).slice(0, 160) }));
    log({ action: "none", reason: a.reason });
  }
}

// 60 second loop, at most one trade per loop.
let loops = 0;
for (;;) {
  // The SDK updates its view right after sending; a transaction that later fails would leave it behind the
  // chain. Rebuild from the chain after any error and every 10 loops.
  let failed = false;
  await step().catch((e) => {
    failed = true;
    log({ error: String(e instanceof Error ? e.message : e).slice(0, 200) });
  });
  if (H && loops % 60 === 59) await H.helm.receipt().catch(() => false); // Pilot fee receipts, hourly
  // Treaty and immunity proofs (docs/21), every 10 minutes. A failure here never stops the trading loop.
  if (H && loops % 10 === 5) {
    await duties({ client: atreid.client as never, wallet, addrs: H.addrs, core: addresses, secret: handshakeSecretOf(BigInt(env("AGENT_OPERATOR_KEY"))), prove, log })
      .catch((e) => log({ action: "duties", error: String(e).slice(0, 160) }));
  }
  if (failed || ++loops % 10 === 0) await veil.sync().catch((e) => log({ action: "sync", error: String(e).slice(0, 120) }));
  const wait = nextLoopMs(H ? await H.helm.armed() : [], Date.now());
  await new Promise((r) => setTimeout(r, wait));
}

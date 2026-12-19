// docs/07 section 3. Five jobs. Each writes its status to atreid_ops.service_status for /api/health.
// Env: RPC_URL, KEEPER_PK (never logged), DATABASE_URL, CONTRACTS_JSON, CALENDAR_FILE, PROVER_URL, API_URL,
// DEPLOY_BLOCK (where log scans start), VIEWS_SCHEMA (indexer views, default atreid_live), testnet only: MOCK_FEEDS; add-ons
// (mainnet and testnet): RIGGER_POOL, ADDONS_JSON (add-on addresses) and ADDONS_FROM_BLOCK (where the TideHedge log scan starts).
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { createPublicClient, createWalletClient, http, parseAbiItem, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { marketCalendarAbi, priceEpochsAbi, batchSettlerAbi, leaseRegistryAbi, shieldedPoolAbi, anchorVaultAbi } from "@atreid/shared";
import { MerkleTree } from "@atreid/veil";
import { gasWithHeadroom } from "@atreid/sdk";
import { windowsToLoad, isPastDeadline, buildAssociation, depositorOf } from "./logic.js";
import { settleJob, type SettleScan } from "./settle.js";
import { reelOnce } from "./reel.js";
import { riggerJob } from "./riggers.js";
import { addonJob, type AddonAddrs } from "./addons.js";
import { agentLayerJob, type AgentLayerAddrs } from "./agentlayer.js";

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`missing ${k}`);
  return v;
};
const A = JSON.parse(env("CONTRACTS_JSON")) as Record<string, Address>;
const account = privateKeyToAccount(env("KEEPER_PK") as Hex);
const pub = createPublicClient({ transport: http(env("RPC_URL")) });
const wallet = createWalletClient({ account, transport: http(env("RPC_URL")) });
const sql = postgres(env("DATABASE_URL"), { max: 2, onnotice: () => {} });
const log = (o: object) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }));

async function status(name: string, ok: boolean, detail: string) {
  await sql`insert into atreid_ops.service_status (name, ok, detail, last_run_at) values (${name}, ${ok}, ${detail}, now())
            on conflict (name) do update set ok = excluded.ok, detail = excluded.detail, last_run_at = excluded.last_run_at`.catch(() => {});
}

async function job(name: string, fn: () => Promise<string>) {
  try {
    const detail = await fn();
    await status(name, true, detail);
  } catch (e) {
    const msg = String(e instanceof Error ? e.message : e).slice(0, 200);
    log({ job: name, error: msg });
    await status(name, false, msg);
  }
}

// The RPC can report a stale nonce right after a receipt, so the next nonce is never below the last one used.
// Safe because the loop is sequential (see below).
let lastNonce = -1;
const send = async (address: Address, abi: unknown, functionName: string, args: unknown[] = []) => {
  const chainNonce = await pub.getTransactionCount({ address: account.address, blockTag: "pending" });
  const nonce = Math.max(chainNonce, lastNonce + 1);
  const est = await pub.estimateContractGas({ address, abi: abi as never, functionName: functionName as never, args: args as never, account });
  const tx = await wallet.writeContract({ address, abi: abi as never, functionName: functionName as never, args: args as never, chain: null, nonce, gas: gasWithHeadroom(est) });
  lastNonce = nonce;
  return tx;
};

// 1. Calendar keeper (daily).
async function calendar() {
  const cal = JSON.parse(readFileSync(env("CALENDAR_FILE"), "utf8")) as { sessions: { openUtc: string; closeUtc: string }[] };
  const n = (await pub.readContract({ address: A.MarketCalendar, abi: marketCalendarAbi, functionName: "windowCount" })) as bigint;
  const last = n === 0n ? 0n : ((await pub.readContract({ address: A.MarketCalendar, abi: marketCalendarAbi, functionName: "windows", args: [n - 1n] })) as readonly [bigint, bigint])[1];
  const ws = windowsToLoad(cal.sessions, last, BigInt(Math.floor(Date.now() / 1000)));
  if (ws.length) log({ job: "calendar", tx: await send(A.MarketCalendar, marketCalendarAbi, "addWindows", [ws]), added: ws.length });
  return `${ws.length} windows added`;
}

// 2. Poke.
async function poke() {
  const would = (await pub.readContract({ address: A.PriceEpochs, abi: priceEpochsAbi, functionName: "wouldOpen" })) as boolean;
  if (!would) return "no change";
  const tx = await send(A.PriceEpochs, priceEpochsAbi, "poke");
  log({ job: "poke", tx });
  return "epoch opened";
}

// 3. Settle every past batch with trades (apps/keeper/src/settle.ts): open batches from the indexer view plus a forward
// scan of TradeRecorded logs from the deploy block, each checked onchain before it is sent.
const tradeEvent = parseAbiItem("event TradeRecorded(uint64 indexed batchId, uint8 slot, bool buy, uint256 amountIn, uint256 minOut)");
const views = process.env.VIEWS_SCHEMA ?? "atreid_live";
const settleScan: SettleScan = { from: BigInt(process.env.DEPLOY_BLOCK ?? "0"), seen: new Set() };
async function settle() {
  return settleJob({
    current: async () => (await pub.readContract({ address: A.BatchSettler, abi: batchSettlerAbi, functionName: "currentBatch" })) as bigint,
    head: () => pub.getBlockNumber(),
    tradeBatches: async (fromBlock, toBlock) => (await pub.getLogs({ address: A.BatchSettler, event: tradeEvent, fromBlock, toBlock })).map((l) => l.args.batchId!),
    indexedOpen: async (current) =>
      (await sql`select batch_id from ${sql(`${views}.batch`)} where status = 'open' and batch_id < ${current.toString()} order by batch_id limit 1000`).map((r) => BigInt(r.batch_id)),
    settled: async (b) => (await pub.readContract({ address: A.BatchSettler, abi: batchSettlerAbi, functionName: "batchSettled", args: [b] })) as boolean,
    settle: async (b) => {
      const tx = await send(A.BatchSettler, batchSettlerAbi, "settle", [b]);
      // Wait, so the next run never sends a second settle for a batch whose first one is still pending.
      if ((await pub.waitForTransactionReceipt({ hash: tx })).status !== "success") throw new Error(`settle reverted ${tx}`);
      return tx;
    },
    log,
  }, settleScan);
}

// 4. Mark lapsed.
async function markLapsed() {
  const next = (await pub.readContract({ address: A.LeaseRegistry, abi: leaseRegistryAbi, functionName: "nextLeaseId" })) as bigint;
  const nowTs = BigInt(Math.floor(Date.now() / 1000));
  let n = 0;
  for (let id = 1n; id < next; id++) {
    const d = (await pub.readContract({ address: A.LeaseRegistry, abi: leaseRegistryAbi, functionName: "deadline", args: [id] })) as bigint;
    if (isPastDeadline(d, nowTs)) {
      log({ job: "markLapsed", leaseId: String(id), tx: await send(A.LeaseRegistry, leaseRegistryAbi, "markLapsed", [id]) });
      n++;
    }
  }
  return `${n} marked`;
}

// Hourly vault snapshot for /api/vault/history (docs/07 vault_snapshot).
async function snapshot() {
  const v = A.AnchorVault;
  const r = <T>(fn: string, args: unknown[] = []) => pub.readContract({ address: v, abi: anchorVaultAbi, functionName: fn as never, args: args as never }) as Promise<T>;
  const block = await pub.getBlockNumber();
  const [ta, td, idle, res, util, supply, shielded] = await Promise.all([
    r<bigint>("totalAssets"), r<bigint>("totalDebt"), r<bigint>("idle"), r<bigint>("reservesAccrued"), r<bigint>("utilizationWad"),
    r<bigint>("totalSupply"), r<bigint>("balanceOf", [A.ShieldedPool]),
  ]);
  // USDG per aUSDG as a WAD (1e18 = 1 USDG per aUSDG), the same unit as the dummy fixtures. totalAssets has 6 decimals and
  // aUSDG has 12 (decimals offset 6): (ta / 1e6) / (supply / 1e12) * 1e18 = ta * 1e24 / supply.
  const price = supply === 0n ? 10n ** 18n : (ta * 10n ** 24n) / supply;
  await sql`insert into atreid_ops.vault_snapshot (ts, block, total_assets, total_debt, idle, reserves, share_price_wad, utilization_wad, shielded_shares)
            values (date_trunc('hour', now()), ${block.toString()}, ${ta.toString()}, ${td.toString()}, ${idle.toString()}, ${res.toString()}, ${price.toString()}, ${util.toString()}, ${shielded.toString()})
            on conflict (ts) do nothing`;
  return "snapshot written";
}

// 6. Association set builder (docs/18 section 10). Not KYC: the set only leaves out deposits sent from addresses on
// the sanctions list (SANCTIONED_ADDRESSES). The guardian publishes the root; this job never sends a transaction.
const shieldEvent = parseAbiItem("event ShieldedDeposit(uint256 amount, uint256 shares, uint256 commitment)");
const sanctioned = new Set((process.env.SANCTIONED_ADDRESSES ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean));
type Shield = { commitment: bigint; from: string; block: bigint; logIndex: number };
const shields: Shield[] = [];
let shieldScanned = BigInt(process.env.DEPLOY_BLOCK ?? "0");
let usdgAddr: Address | undefined;
async function association() {
  const head = await pub.getBlockNumber();
  const STEP = 5_000_000n; // the RPC limits getLogs to 10M blocks per request
  usdgAddr ??= (await pub.readContract({ address: A.AnchorVault, abi: anchorVaultAbi, functionName: "asset" })) as Address;
  while (shieldScanned <= head) {
    const to = shieldScanned + STEP - 1n > head ? head : shieldScanned + STEP - 1n;
    const logs = await pub.getLogs({ address: A.ShieldedPool, event: shieldEvent, fromBlock: shieldScanned, toBlock: to });
    const found: Shield[] = [];
    const receipts = new Map<string, Awaited<ReturnType<typeof pub.getTransactionReceipt>>>();
    for (const l of logs) {
      const hash = l.transactionHash!;
      if (!receipts.has(hash)) receipts.set(hash, await pub.getTransactionReceipt({ hash }));
      const r = receipts.get(hash)!;
      // Screen the depositor (the USDG Transfer into the pool), not the transaction sender (a bundler for smart accounts).
      const dep = depositorOf(r.logs, usdgAddr, A.ShieldedPool, l.args.amount!, l.logIndex!);
      if (!dep) log({ job: "association", tx: hash, note: "no USDG transfer into the pool found, screening the transaction sender" });
      found.push({ commitment: l.args.commitment!, from: (dep ?? r.from).toLowerCase(), block: l.blockNumber!, logIndex: l.logIndex! });
    }
    // Added only once the whole range was read, so a failed read never adds a deposit twice.
    shields.push(...found);
    shieldScanned = to + 1n;
  }
  const set = buildAssociation(shields, sanctioned);
  if (set.leaves.length === 0) return `no shielded deposits (${shields.length} scanned)`;
  const tree = new MerkleTree();
  for (const c of set.leaves) tree.insert(c);
  const root = tree.root().toString();
  await sql`insert into atreid_ops.association_set (root, leaves, deposits, excluded)
            values (${root}, ${sql.json(set.leaves.map(String))}, ${shields.length}, ${set.excluded}) on conflict (root) do nothing`;
  return `set of ${set.leaves.length}, ${set.excluded} left out, root ${root.slice(0, 10)}`;
}

// 5. Reel-in bot: a backstop. Reel-ins stay open to anyone.
async function reel() {
  return reelOnce({ pub: pub as never, account: account.address, send, A, proverUrl: process.env.PROVER_URL, apiUrl: process.env.API_URL, log });
}

// Testnet only: moves the MOCK_ feeds (owned by the keeper) so the rehearsal sees price epochs, rebalances and
// health reproofs. Runs only when MOCK_FEEDS is set and the chain is 46630; mainnet feeds are Chainlink.
const mockFeeds = (process.env.MOCK_FEEDS ?? "").split(",").map((x) => x.trim()).filter(Boolean) as Address[];
const mockFeedAbi = [
  { type: "function", name: "answer", stateMutability: "view", inputs: [], outputs: [{ type: "int256" }] },
  { type: "function", name: "setAnswer", stateMutability: "nonpayable", inputs: [{ type: "int256" }], outputs: [] },
] as const;
const basePrice = new Map<string, bigint>();
async function marketSim(): Promise<string> {
  if (mockFeeds.length === 0) return "off";
  if ((await pub.getChainId()) !== 46630) return "refused: not testnet";
  const moved: string[] = [];
  for (const feed of mockFeeds) {
    const cur = (await pub.readContract({ address: feed, abi: mockFeedAbi, functionName: "answer" })) as bigint;
    if (!basePrice.has(feed)) basePrice.set(feed, cur);
    const base = basePrice.get(feed)!;
    // Step in basis points: usually within 0.3%, about one time in eight a 3.5% move, which opens a new price
    // epoch. Small steps keep the live price near the epoch price: trades quote at the epoch price and the
    // settler refuses fills more than maxSlippage (1%) under it, so a larger drift only produces refunds.
    const big = Math.random() < Number(process.env.MOCK_SIM_JUMP_P ?? 0.125);
    const bps = BigInt(Math.round((big ? 350 : Math.random() * 30) * (Math.random() < 0.5 ? -1 : 1)));
    let next = (cur * (10_000n + bps)) / 10_000n;
    if (next < (base * 6n) / 10n) next = (base * 6n) / 10n;
    if (next > (base * 16n) / 10n) next = (base * 16n) / 10n;
    await pub.waitForTransactionReceipt({ hash: await send(feed, mockFeedAbi, "setAnswer", [next]) });
    moved.push(`${bps}bps`);
  }
  await poke().catch(() => "");
  return `moved ${moved.join(" ")}`;
}

// Add-on: RiggerPool reporter (apps/keeper/src/riggers.ts). Runs only when RIGGER_POOL is set.
async function riggers(): Promise<string> {
  const pool = process.env.RIGGER_POOL as Address | undefined;
  if (!pool) return "off";
  return riggerJob({ pub: pub as never, send, sql, A, pool, views: process.env.VIEWS_SCHEMA ?? "atreid_live", log });
}

// Add-ons (apps/keeper/src/addons.ts): open housekeeping calls. Runs only when ADDONS_JSON names one of them.
const addonAddrs = (() => {
  try {
    return JSON.parse(process.env.ADDONS_JSON ?? "{}") as AddonAddrs;
  } catch {
    return {};
  }
})();
const hasAddons = ["YieldRouter", "BondMarket", "KnotDesk", "AgentEquity", "LanternStake", "TideHedge"].some((k) => addonAddrs[k as keyof AddonAddrs]);
async function addons(): Promise<string> {
  return addonJob({ pub: pub as never, send, A, addons: addonAddrs, account: account.address, hedgeFrom: BigInt(process.env.ADDONS_FROM_BLOCK ?? process.env.DEPLOY_BLOCK ?? "0"), log });
}

// Agent layer (apps/keeper/src/agentlayer.ts, docs/19): roster enrollment and logbook opening, testnet only.
const agentLayerAddrs = addonAddrs as AgentLayerAddrs;
const hasAgentLayer = Boolean(agentLayerAddrs.AgentRegistry && (agentLayerAddrs.HandshakeRoster || agentLayerAddrs.Logbook));
async function agentLayer(): Promise<string> {
  return agentLayerJob({ pub: pub as never, send, A, addrs: agentLayerAddrs, account: account.address, log });
}

let tick = 0;
async function loop() {
  await job("keeper.poke", poke);
  await job("keeper.settle", settle);
  if (tick % 6 === 0) await job("keeper.markLapsed", markLapsed);
  // Riggers before reel-ins, so the debt of a newly lapsed Lease is checkpointed before any reel can write it off.
  if (tick % 6 === 0 && process.env.RIGGER_POOL) await job("keeper.riggers", riggers); // add-on
  if (tick % 6 === 0) await job("keeper.reel", reel);
  if (tick % 12 === 0 && hasAddons) await job("keeper.addons", addons); // testnet add-ons, every minute
  if (tick % 60 === 0 && hasAgentLayer) await job("keeper.agentLayer", agentLayer); // agent layer, every 5 minutes
  if (tick % 720 === 0) await job("keeper.snapshot", snapshot); // hourly at a 5 s tick
  if (tick % 120 === 0) await job("keeper.association", association); // every 10 minutes
  if (tick % Number(process.env.MOCK_SIM_EVERY_TICKS ?? 180) === 0) await job("keeper.marketSim", marketSim); // default every 15 minutes, testnet only
  if (tick % 17_280 === 0) await job("keeper.calendar", calendar); // daily at a 5 s tick
  tick++;
}
// Tables Atreid services own (ops/sql/ops.sql). Every statement is "if not exists", so this is safe on every start.
async function migrate() {
  const file = process.env.OPS_SQL ?? new URL("../../../ops/sql/ops.sql", import.meta.url);
  await sql.unsafe(readFileSync(file, "utf8"));
  // Snapshots written before 2026-12-12 stored the share price 1e6 too large (factor 1e30 instead of 1e24). A real
  // share price stays far below 1,000 USDG per aUSDG (1e21), so only those rows are scaled; a second run changes nothing.
  await sql`update atreid_ops.vault_snapshot set share_price_wad = div(share_price_wad, 1000000) where share_price_wad >= 1000000000000000000000`;
}

// One loop at a time: a slow RPC must never run two loops at once, or two sends could race for a nonce.
async function run() {
  await migrate().then(() => log({ migrated: true }), (e) => log({ migrateError: String(e).slice(0, 200) }));
  log({ started: true, keeper: account.address });
  for (;;) {
    const t0 = Date.now();
    await loop();
    await new Promise((r) => setTimeout(r, Math.max(0, 5_000 - (Date.now() - t0))));
  }
}
void run();
void shieldedPoolAbi;

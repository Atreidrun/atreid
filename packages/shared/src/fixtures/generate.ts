// docs/11. Deterministic dummy data from the seed ATREID-DEMO-2026.
// Run: pnpm --filter @atreid/shared fixtures. Output is committed in ./data.
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { keccak256, toHex } from "viem";
import { risk, assetValue, baseRateWad, WAD, BPS } from "../math.js";
import * as S from "../schemas.js";

const SEED = "ATREID-DEMO-2026";
export const DEMO_NOW = "2026-11-27T16:40:00Z";
const now = Date.parse(DEMO_NOW);

let state = BigInt(keccak256(toHex(SEED)));
const rnd = () => {
  state = BigInt(keccak256(toHex(state)));
  return Number(state % 1_000_000n) / 1_000_000;
};
const hexOf = (label: string, n = 64) => ("0x" + keccak256(toHex(`${SEED}:${label}`)).slice(2, 2 + n)) as `0x${string}`;
const addr = (label: string) => hexOf(label, 40);
const iso = (ms: number) => new Date(ms).toISOString();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const usdg = (n: number) => String(BigInt(Math.round(n * 1e6)));
const wad = (n: number) => String(BigInt(Math.round(n * 1e6)) * 10n ** 12n);

// ---------- assets and prices ----------
// The 20 Stock Tokens of deployments/config/4663.json. TSM, SNDK, MSTR and ASML wait for deeper pools.
const ASSETS = [
  { ticker: "USDG", price: 1.0, decimals: 6, etf: false },
  { ticker: "NVDA", price: 182.4, decimals: 18, etf: false },
  { ticker: "TSLA", price: 341.1, decimals: 18, etf: false },
  { ticker: "AAPL", price: 236.75, decimals: 18, etf: false },
  { ticker: "MSFT", price: 512.3, decimals: 18, etf: false },
  { ticker: "SPY", price: 671.2, decimals: 18, etf: true },
  { ticker: "QQQ", price: 598.45, decimals: 18, etf: true },
  { ticker: "SPCX", price: 139.57, decimals: 18, etf: false },
  { ticker: "INTC", price: 60.87, decimals: 18, etf: false },
  { ticker: "META", price: 644.41, decimals: 18, etf: false },
  { ticker: "AMZN", price: 262.03, decimals: 18, etf: false },
  { ticker: "CRCL", price: 47.04, decimals: 18, etf: false },
  { ticker: "GOOGL", price: 291.18, decimals: 18, etf: false },
  { ticker: "BABA", price: 87.89, decimals: 18, etf: false },
  { ticker: "PLTR", price: 184.58, decimals: 18, etf: false },
  { ticker: "MU", price: 734.52, decimals: 18, etf: false },
  { ticker: "AMD", price: 461.33, decimals: 18, etf: false },
  { ticker: "USO", price: 144.32, decimals: 18, etf: false },
  { ticker: "COIN", price: 101.77, decimals: 18, etf: false },
  { ticker: "GME", price: 25.65, decimals: 18, etf: false },
  { ticker: "SLV", price: 41.03, decimals: 18, etf: false },
];
/** Empty slots after the listed assets: zeros, as in the contracts. */
const padSlots = (xs: string[]): string[] => [...xs, ...Array(S.ASSET_SLOTS - xs.length).fill("0")];
const priceWad = (i: number) => BigInt(Math.round(ASSETS[i].price * 100)) * 10n ** 16n;

const prices: S.Price[] = ASSETS.map((a, i) => ({
  ticker: a.ticker, slot: i, address: addr(`asset:${a.ticker}`), priceWad: String(priceWad(i)),
  stale: false, updatedAt: iso(now - (i === 0 ? 0 : 40_000)), heartbeatSeconds: i === 0 ? 0 : 3600,
}));
const assets: S.Asset[] = ASSETS.map((a, i) => ({
  ticker: a.ticker, slot: i, address: addr(`asset:${a.ticker}`), decimals: a.decimals, enabled: true,
  high: i === 0 ? { ltvBps: 9500, ltBps: 9500 } : { ltvBps: a.etf ? 6000 : 5000, ltBps: a.etf ? 7500 : 6500 },
  low: i === 0 ? { ltvBps: 9500, ltBps: 9500 } : { ltvBps: a.etf ? 4500 : 3500, ltBps: a.etf ? 6000 : 5000 },
  reelBonusBps: i === 0 ? 0 : a.etf ? 500 : 800, maxExposureUsd: wad(2500),
}));

import { sessionAt } from "./session.js";

const system: S.System = {
  chainId: 4663, dataMode: "dummy", now: DEMO_NOW,
  session: { ...sessionAt(now), calendarStale: false, emergencyClosed: false },
  pauses: { newLeases: false, newBorrows: false, deposits: false },
  priceEpoch: { id: 6, openedAt: iso(now - 2 * HOUR) },
  lantern: { threshold: 3, members: 5, online: 5, openRequests: 0, reported: true },
  contracts: Object.fromEntries(["ShieldedPool", "AnchorVault", "LeaseRegistry", "BatchSettler", "PriceEpochs", "LanternRegistry", "RiskEngine", "InsuranceFund"].map((n) => [n, addr(`contract:${n}`)])),
  lastIndexedBlock: "4821930",
  limits: { batchSeconds: 60, maxBatchNotionalUsd: wad(5000), creditLineByTier: [0, 1_000, 5_000, 25_000].map(usdg), maxReachableTier: 3 },
};

// ---------- vault ----------
// The vault totals are derived from the Leases further down (no fixed totals): borrowed = the sum of every Lease's
// debt. Only the random noise for the history is drawn here, so the seeded sequence for the Leases stays the same.
const historyNoise = Array.from({ length: 90 }, () => rnd());

// ---------- leases ----------
type Seed = { name: string; tagline: string; tier: 0 | 1 | 2 | 3; score: number; band: S.LeaseSummary["band"]; status: S.LeaseSummary["status"]; tension: number; days: number; grave?: string };
const SEEDS: Seed[] = [
  { name: "Tide Keeper", tagline: "Leans out at low tide, leans in at high tide.", tier: 3, score: 872, band: "slack", status: "active", tension: 0.42, days: 88 },
  { name: "Index Weaver", tagline: "Equal weight, one rebalance a day.", tier: 2, score: 744, band: "slack", status: "active", tension: 0.38, days: 80 },
  { name: "Mean Reverter", tagline: "Buys the gap between pool and oracle.", tier: 2, score: 711, band: "slack", status: "active", tension: 0.51, days: 74 },
  { name: "Gap Warden", tagline: "Never holds more than half into a weekend.", tier: 1, score: 618, band: "slack", status: "active", tension: 0.33, days: 45 },
  { name: "Quiet Compounder", tagline: "Small, slow, light borrowing.", tier: 1, score: 602, band: "slack", status: "active", tension: 0.12, days: 40 },
  { name: "Earnings Owl", tagline: "Trims risk two days before earnings.", tier: 1, score: 571, band: "taut", status: "active", tension: 0.66, days: 31 },
  { name: "Momentum Fox", tagline: "Follows strength, cuts weakness fast.", tier: 1, score: 566, band: "taut", status: "active", tension: 0.72, days: 22 },
  { name: "Night Ferry", tagline: "Trades only when the market sleeps.", tier: 1, score: 588, band: "slack", status: "cut", tension: 0.2, days: 26 },
  { name: "Tensile", tagline: "Uses most of its line, tight stops.", tier: 1, score: 553, band: "strained", status: "active", tension: 0.89, days: 18 },
  { name: "Rookie One", tagline: "First week on the Line.", tier: 0, score: 210, band: "slack", status: "active", tension: 0, days: 5 },
  { name: "Driftwood", tagline: "Went quiet on a Monday morning.", tier: 1, score: 120, band: "snapped", status: "revealed", tension: 1.0, days: 60, grave: "Lapsed and reeled in" },
  { name: "Paper Hull", tagline: "Retired by its owner.", tier: 0, score: 300, band: "slack", status: "retired", tension: 0, days: 50, grave: "Retired by owner" },
];
const LINES = [0, 1_000, 5_000, 25_000];
const scoreRange = (s: number) => (s >= 820 ? "820+" : s >= 700 ? "700+" : s >= 550 ? "550+" : s >= 400 ? "400+" : "under 400");

const line: S.LeaseSummary[] = [];
const details: Record<string, S.LeaseDetail> = {};
const privateViews: Record<string, S.PrivateView> = {};

// Blocks at about one every 9 seconds, counted back from the last indexed block.
const LAST_BLOCK = 4_821_930;
const blockAt = (t: number) => String(LAST_BLOCK - Math.round((now - t) / 9_000));
// Days in tier before each tier proof (the public part of docs/06 tier rules), and the delay before it applies.
const TIER_DAYS = [0, 7, 21, 45];
const TIER_DELAY = DAY;
// Driftwood's lapse (docs/18 section 7.2): it missed its proof deadline on a Monday morning, Lantern revealed its keys
// three hours later, and two partial reel-ins followed. Its remaining debt is still owed and can be reeled in.
const LAPSED_AT = now - 4 * DAY - 3 * HOUR;
const REVEALED_AT = now - 4 * DAY;
const RETIRED_AT = now - 9 * DAY;
const driftwoodReels: S.ReelIn[] = [];

SEEDS.forEach((s, k) => {
  const leaseId = String(1000 + k * 37);
  const created = now - s.days * DAY;
  // Holdings: USDG plus one stock; debt set from the target tension with math.ts.
  const stockSlot = 1 + (k % (ASSETS.length - 1));
  const stockUsd = 800 + Math.round(rnd() * 1500);
  const usdgBalRaw = BigInt(200 + Math.round(rnd() * 600)) * 1_000_000n;
  const lt = assets.map((a) => BigInt(a.high.ltBps));
  const ltv = assets.map((a) => BigInt(a.high.ltvBps));
  // Everything below is linear in the holdings, so a Lease whose debt would pass its tier's credit line is scaled
  // down to 95% of the line with the same tension (docs/06: debt never exceeds the line).
  const sized = (num: bigint, den: bigint) => {
    const u = (usdgBal0 * num) / den;
    const st = (stockBal0 * num) / den;
    const values: bigint[] = ASSETS.map((_, i) => (i === 0 ? assetValue(u, WAD, 6) : 0n));
    values[stockSlot] = assetValue(st, priceWad(stockSlot), 18);
    const liqCap = risk({ values, ltvBps: ltv, ltBps: lt, debtUsd: 0n }).liqCapacityUsd;
    const debtUsd = (liqCap * BigInt(Math.round(s.tension * 1000))) / 1000n;
    return { usdgBal: u, stockBal: st, values, debtUsd, debt: s.status === "retired" ? 0n : debtUsd / 10n ** 12n };
  };
  const usdgBal0 = usdgBalRaw;
  const stockBal0 = (BigInt(stockUsd) * 10n ** 36n) / priceWad(stockSlot);
  const lineRaw = BigInt(LINES[s.tier]) * 1_000_000n;
  let z = sized(1n, 1n);
  if (z.debt > lineRaw && z.debt > 0n) z = sized((lineRaw * 95n) / 100n, z.debt);
  let { values, debtUsd, debt, stockBal, usdgBal } = z;
  const balances: string[] = padSlots([]);
  const stock = ASSETS[stockSlot];

  const lapsed = s.status === "revealed";
  const retired = s.status === "retired";
  const active = s.status === "active" || s.status === "cut";
  const rawLast = s.name === "Tensile" ? now - (4 * 60 - 8) * 60_000 : now - Math.round(rnd() * 50 + 5) * 60_000;
  // A Lease proves health only while it is open: the last proof of a lapsed Lease is the one before the deadline it
  // missed, and a retired Lease stops proving when it retires.
  const lastProof = lapsed ? LAPSED_AT - 4 * HOUR : retired ? RETIRED_AT - 2 * HOUR : rawLast;
  const deadline = s.name === "Tensile" ? now + 8 * 60_000 : lastProof + 4 * HOUR;

  const activity: S.LeaseDetail["activity"] = [
    { kind: "open", ts: iso(created), block: blockAt(created), tx: hexOf(`tx:open:${k}`), detail: {} },
  ];
  // Tier proofs: one per step, proposed after the public days in tier, applied after the delay.
  for (let t = 1; t <= s.tier; t++) {
    const at = created + TIER_DAYS[t] * DAY;
    activity.push({ kind: "tier", ts: iso(at), block: blockAt(at), tx: hexOf(`tx:tier:${k}:${t}`), detail: { change: "proposed", from: t - 1, to: t, effectiveAt: iso(at + TIER_DELAY) } });
    activity.push({ kind: "tier", ts: iso(at + TIER_DELAY), block: blockAt(at + TIER_DELAY), tx: hexOf(`tx:tierapply:${k}:${t}`), detail: { change: "applied", from: t - 1, to: t } });
  }
  // Slack has no credit line, so the first borrow comes after Taut applies.
  const borrowAt = created + (TIER_DAYS[1] + 2) * DAY;
  if (z.debt > 0n) activity.push({ kind: "borrow", ts: iso(borrowAt), block: blockAt(borrowAt), tx: hexOf(`tx:borrow:${k}`), detail: { amount: String(z.debt) } });
  activity.push({ kind: "health", ts: iso(lastProof), block: blockAt(lastProof), tx: hexOf(`tx:health:${k}`), detail: { band: lapsed ? "slack" : s.band } });
  if (s.status === "cut") activity.push({ kind: "cut", ts: iso(now - 3 * DAY), block: blockAt(now - 3 * DAY), tx: hexOf(`tx:cut:${k}`), detail: {} });
  // Retiring needs every balance withdrawn first, so a retired Lease's note is empty.
  if (retired) {
    activity.push({ kind: "withdraw", ts: iso(RETIRED_AT - 2 * HOUR + 60_000), block: blockAt(RETIRED_AT - 2 * HOUR + 60_000), tx: hexOf(`tx:withdraw:${k}:stock`), detail: { amount: String(stockBal), ticker: stock.ticker } });
    activity.push({ kind: "withdraw", ts: iso(RETIRED_AT - HOUR), block: blockAt(RETIRED_AT - HOUR), tx: hexOf(`tx:withdraw:${k}`), detail: { amount: String(usdgBal), ticker: "USDG" } });
    usdgBal = 0n;
    stockBal = 0n;
    values = ASSETS.map(() => 0n);
  }

  let tensionWad: bigint;
  let equityUsd: bigint;
  let revealed: S.LeaseDetail["revealed"] = null;
  if (lapsed) {
    // After the reveal: the Lease's own USDG repays first with no bonus, then reelers repay USDG for the stock plus
    // the reel bonus. What is left: a third of the stock and a debt at 125% tension, still open to reel-ins.
    const left = stockBal / 3n;
    const leftValues: bigint[] = ASSETS.map(() => 0n);
    leftValues[stockSlot] = assetValue(left, priceWad(stockSlot), 18);
    const leftCap = risk({ values: leftValues, ltvBps: ltv, ltBps: lt, debtUsd: 0n }).liqCapacityUsd;
    const debtLeft = (leftCap * 125n) / 100n / 10n ** 12n;
    const repaidTotal = debt - debtLeft;
    const own = usdgBal < repaidTotal ? usdgBal : repaidTotal;
    const fromReelers = repaidTotal - own;
    const r1 = (fromReelers * 6n) / 10n;
    const r2 = fromReelers - r1;
    const bonus = BigInt(BPS) + BigInt(assets[stockSlot].reelBonusBps);
    const seizeOf = (usdgAmt: bigint) => (usdgAmt * 10n ** 12n * WAD * bonus) / BigInt(BPS) / priceWad(stockSlot);
    const reels = [
      { at: REVEALED_AT + 60_000, repaid: own + r1, seized: seizeOf(r1), who: 0 },
      { at: now - 2 * DAY, repaid: r2, seized: seizeOf(r2), who: 1 },
    ];
    reels.forEach((x, i) => {
      activity.push({ kind: "reel", ts: iso(x.at), block: blockAt(x.at), tx: hexOf(`tx:reel:${k}:${i}`), detail: { repaid: String(x.repaid), seized: String(x.seized), ticker: stock.ticker } });
      driftwoodReels.push({ leaseId, name: s.name, reeler: addr(`reeler:${x.who}`), ticker: stock.ticker, repaid: String(x.repaid), seized: String(x.seized), ts: iso(x.at), tx: hexOf(`tx:reel:${k}:${i}`), badDebt: "0" });
    });
    usdgBal = usdgBal - own;
    stockBal = left;
    debt = debtLeft;
    values = ASSETS.map((_, i) => (i === 0 ? assetValue(usdgBal, WAD, 6) : i === stockSlot ? assetValue(left, priceWad(stockSlot), 18) : 0n));
    debtUsd = debt * 10n ** 12n;
    revealed = {
      revealedAt: iso(REVEALED_AT),
      holdings: [{ ticker: "USDG", amount: String(usdgBal) }, { ticker: stock.ticker, amount: String(left) }],
      trades: Array.from({ length: 12 }, (_, i) => ({ ts: iso(now - (20 - i) * DAY), assetIn: i % 2 ? stock.ticker : "USDG", assetOut: i % 2 ? "USDG" : stock.ticker, amountIn: i % 2 ? String(z.stockBal / 10n) : usdg(150), amountOut: i % 2 ? usdg(148) : String(z.stockBal / 10n) })),
      equity: Array.from({ length: 30 }, (_, i) => ({ ts: iso(now - (30 - i) * DAY), equityUsd: wad(1200 - i * 35 + (rnd() - 0.5) * 50) })),
    };
  }
  balances[0] = String(usdgBal);
  balances[stockSlot] = String(stockBal);
  const r = risk({ values, ltvBps: ltv, ltBps: lt, debtUsd });
  tensionWad = r.tensionWad;
  equityUsd = r.collateralUsd > debtUsd ? r.collateralUsd - debtUsd : 0n;
  activity.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));

  const summary: S.LeaseSummary = {
    leaseId, name: s.name, tagline: s.tagline, avatarSeed: hexOf(`avatar:${s.name}`, 16), tier: s.tier,
    scoreRange: scoreRange(s.score), band: s.band, status: s.status,
    lastProofAt: iso(lastProof), deadline: active && debt > 0n ? iso(deadline) : null,
    debt: String(debt), creditLine: usdg(LINES[s.tier]), createdAt: iso(created),
    lapses: lapsed ? 1 : 0, graveyardReason: s.grave ?? null,
    graveyardAt: lapsed ? iso(LAPSED_AT) : retired ? iso(RETIRED_AT) : null,
    // Nothing is written off yet: the open debt is still covered by reel-ins (docs/05: a write off never exceeds the debt).
    writtenOff: "0",
  };
  line.push(summary);

  const proofs: S.LeaseDetail["healthProofs"] = [];
  for (let t = created; t <= lastProof; t += 3 * HOUR) {
    const st = sessionAt(t).state;
    proofs.push({ ts: iso(t), band: s.band === "snapped" ? "slack" : s.band, epoch: Math.floor((t - created) / (6 * HOUR)), session: st });
  }
  // The newest proof is the one in the activity list.
  if (proofs.length && Date.parse(proofs[proofs.length - 1].ts) < lastProof) {
    proofs.push({ ts: iso(lastProof), band: s.band === "snapped" ? "slack" : s.band, epoch: Math.floor((lastProof - created) / (6 * HOUR)), session: sessionAt(lastProof).state });
  }

  details[leaseId] = { ...summary, url: null, ownerCommit: hexOf(`owner:${s.name}`), healthProofs: proofs, activity, revealed };
  privateViews[s.name] = {
    balances, tensionWad: String(tensionWad), equityUsd: String(equityUsd),
    score: s.score, components: { A: Math.min(s.days, 30) / 30, T: 0.95, R: lapsed ? 0 : 1, D: 0.8, L: 0.9, C: 0.5 },
  };
});

// ---------- vault, from the Leases ----------
const RATE = { base: WAD / 50n, slope1: (8n * WAD) / 100n, kink: (8n * WAD) / 10n, slope2: WAD };
const PREMIUM_BPS = [0, 400, 250, 150];
const RESERVE_FACTOR_BPS = 1000;
const totalDebt = line.reduce((a, l) => a + BigInt(l.debt), 0n);
// About 62% utilization, rounded up to 10 USDG, which keeps the vault under the docs/18 section 13 deposit cap.
const DEPOSIT_CAP = 10_000n * 1_000_000n;
const totalAssets = ((totalDebt * 100n) / 62n / 10_000_000n + 1n) * 10_000_000n;
if (totalAssets > DEPOSIT_CAP) throw new Error("demo vault passes its deposit cap");
const reserves = ((totalAssets * 3n) / 1000n / 1_000_000n) * 1_000_000n;
const insuranceFund = ((totalAssets * 45n) / 1000n / 1_000_000n) * 1_000_000n;
const uWad = (totalDebt * WAD) / totalAssets;
const baseNow = baseRateWad(RATE, uWad);
const tierRates = PREMIUM_BPS.map((p) => baseNow + BigInt(p) * 10n ** 14n);
// Lenders earn the debt weighted borrow rate over the whole vault, minus the reserve share.
const interest = line.reduce((a, l) => a + BigInt(l.debt) * tierRates[l.tier], 0n);
const lenderRate = (interest / totalAssets) * BigInt(10_000 - RESERVE_FACTOR_BPS) / 10_000n;
const vault: S.Vault = {
  totalAssets: String(totalAssets), totalDebt: String(totalDebt), idle: String(totalAssets - totalDebt + reserves), reserves: String(reserves),
  insuranceFund: String(insuranceFund), utilizationWad: String(uWad),
  borrowRateWadByTier: tierRates.map(String),
  lenderRateWad: String(lenderRate), depositCap: String(DEPOSIT_CAP), perLenderCap: usdg(2_500),
  sharePriceWad: wad(1.0213), shieldedShareBps: 3800,
  // docs/05 section 6.4 and the tier premiums in section 6.3.
  rateModel: { baseWad: String(RATE.base), slope1Wad: String(RATE.slope1), kinkWad: String(RATE.kink), slope2Wad: String(RATE.slope2), reserveFactorBps: RESERVE_FACTOR_BPS, premiumBps: PREMIUM_BPS },
};
// History: grows toward today's totals and ends exactly on them.
const ta0 = Number(totalAssets) / 1e6, td0 = Number(totalDebt) / 1e6, u0 = td0 / ta0;
const vaultHistory: S.VaultPoint[] = historyNoise.map((n, d) => {
  const f = (d + 1) / 90;
  if (d === 89) return { ts: iso(now), totalAssets: vault.totalAssets, totalDebt: vault.totalDebt, utilizationWad: vault.utilizationWad, sharePriceWad: vault.sharePriceWad };
  const ta = ta0 * (0.44 + 0.56 * f) + (n - 0.5) * ta0 * 0.015;
  const td = ta * (0.45 + (u0 - 0.45) * f);
  return { ts: iso(now - (89 - d) * DAY), totalAssets: usdg(ta), totalDebt: usdg(td), utilizationWad: wad(td / ta), sharePriceWad: wad(1 + 0.0213 * f) };
});

// ---------- batches, epochs, reel-ins ----------
const tickers = ASSETS.slice(1).map((a) => a.ticker);
const batches: S.Batch[] = Array.from({ length: 1440 }, (_, i) => {
  const start = now - (1440 - i) * 60_000;
  const trades = Math.floor(rnd() * 7);
  const tk = tickers[Math.floor(rnd() * tickers.length)];
  const slot = ASSETS.findIndex((a) => a.ticker === tk);
  const usdgIn = BigInt(Math.round(rnd() * 900)) * 1_000_000n;
  // From three trades up, the last one sells: 20% to 80% of the buys meet it inside the batch, at the oracle price.
  const sold = trades < 3 ? 0n : (usdgIn * BigInt(20 + 20 * (i % 4))) / 100n;
  const assetIn = (sold * 10n ** 30n) / priceWad(slot);
  const buys = sold ? trades - 1 : trades;
  return {
    batchId: String(Math.floor(start / 60_000)), openedAt: iso(start), closedAt: iso(start + 60_000),
    status: trades === 0 ? "settled" : rnd() < 0.01 ? "failed" : "settled", tradeCount: trades,
    // An empty batch moved nothing. The random draw still happens so the seeded sequence stays the same.
    notionalUsd: trades === 0 ? "0" : String((usdgIn + sold) * 10n ** 12n),
    flows: trades === 0 ? [] : [{ ticker: tk, usdgIn: String(usdgIn), assetIn: String(assetIn), buyClearingWad: String(10n ** 48n / priceWad(slot)), sellClearingWad: assetIn ? String((sold * 10n ** 18n) / assetIn) : "0" }],
    tx: trades === 0 ? null : hexOf(`tx:batch:${i}`),
    // The buys split evenly, then the sell, each with a 1% slippage limit. No owner, by design.
    trades: Array.from({ length: trades }, (_, j) => {
      if (j === buys) return { assetIn: tk, assetOut: "USDG", amountIn: String(assetIn), minOut: String((sold * 99n) / 100n) };
      const amountIn = usdgIn / BigInt(buys) + (j === 0 ? usdgIn % BigInt(buys) : 0n);
      return { assetIn: "USDG", assetOut: tk, amountIn: String(amountIn), minOut: String((amountIn * 10n ** 30n * 99n) / priceWad(slot) / 100n) };
    }),
  };
});
const epochs: S.Epoch[] = Array.from({ length: 6 }, (_, i) => ({
  epoch: i + 1, openedAt: iso(now - (24 - i * 4) * HOUR), reason: i === 3 ? "move" : "session",
  triggerAsset: i === 3 ? "NVDA" : null, prices: padSlots(ASSETS.map((_, s) => String(priceWad(s)))),
}));
// Only Driftwood ever lapsed, so every reel-in on record is one of its two, newest first.
const reelIns: S.ReelIn[] = [...driftwoodReels].reverse();
const candidates: S.Candidates = {
  watch: [{ leaseId: line[8].leaseId, name: "Tensile", minutesLeft: 8, band: "strained" }],
  lapsed: [{ leaseId: line[10].leaseId, name: "Driftwood", sharesReceived: 3, threshold: 3, revealed: true }],
};
const health: S.Health = {
  ok: true, indexerLagBlocks: 2,
  services: ["indexer", "keeper.calendar", "keeper.poke", "keeper.settle", "keeper.markLapsed", "keeper.reel", "prover", "lantern.1", "lantern.2", "lantern.3", "lantern.4", "lantern.5"].map((name) => ({ name, ok: true, detail: "ok", lastRunAt: iso(now - 30_000) })),
};

// ---------- validate and write ----------
const out: Record<string, [unknown, { parse: (x: unknown) => unknown }]> = {
  system: [system, S.SystemSchema], prices: [prices, S.PricesSchema], assets: [assets, S.AssetsSchema],
  vault: [vault, S.VaultSchema], vaultHistory: [vaultHistory, S.VaultHistorySchema], line: [line, S.LineSchema],
  batches: [batches, S.BatchesSchema], epochs: [epochs, S.EpochsSchema], reelIns: [reelIns, S.ReelInsSchema],
  candidates: [candidates, S.CandidatesSchema], health: [health, S.HealthSchema],
};
const dir = new URL("./data/", import.meta.url);
mkdirSync(dir, { recursive: true });
for (const [name, [data, schema]] of Object.entries(out)) {
  schema.parse(data);
  writeFileSync(new URL(`${name}.json`, dir), JSON.stringify(data) + "\n");
}
for (const d of Object.values(details)) S.LeaseDetailSchema.parse(d);
writeFileSync(new URL("leases.json", dir), JSON.stringify(details) + "\n");
for (const v of Object.values(privateViews)) S.PrivateViewSchema.parse(v);
writeFileSync(new URL("private.json", dir), JSON.stringify(privateViews) + "\n");
void BPS;
console.log("fixtures written");

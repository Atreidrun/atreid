// Markets: every token that trades on Robinhood Chain, the risk profile the credit layer gives it, and the math
// behind the asset terminal (pre-trade simulator, liquidity, limit advisor). Money in bigint (R14); only unitless
// statistics such as returns and volatility use number.
import { z } from "zod";
import { BPS, WAD, MAX_UINT, risk, thetaProofWad, type Risk } from "./math.js";

const BigStr = z.string().regex(/^-?\d+$/);
const Addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

export const AssetClassSchema = z.enum(["stock", "etf", "crypto", "stable", "meme"]);
export type AssetClass = z.infer<typeof AssetClassSchema>;

export const MarketPoolSchema = z.object({
  pool: Addr,
  quote: z.enum(["USDG", "WETH"]),
  fee: z.number(),
  depthUsd: BigStr, // WAD
  priceUsd: BigStr, // WAD per whole token
  createdBlock: z.number(),
});
export const MarketFeedSchema = z.object({
  name: z.string(),
  proxy: Addr,
  tier: z.string(),
  heartbeat: z.number(),
  deviationPct: z.number(),
  decimals: z.number(),
  assetClass: z.string(),
  answerUsd: z.string(), // WAD, "" when unread
  updatedAt: z.number(),
});
export const MarketTokenSchema = z.object({
  address: Addr,
  symbol: z.string(),
  name: z.string(),
  decimals: z.number(),
  class: AssetClassSchema,
  listed: z.boolean(),
  officialSource: z.string().nullable(),
  feed: MarketFeedSchema.nullable(),
  priceUsd: BigStr,
  depthUsd: BigStr,
  usdgDepthUsd: BigStr,
  pools: z.array(MarketPoolSchema),
  checks: z.object({ officialSource: z.boolean(), feed: z.boolean(), feedTier: z.boolean(), usdgPool: z.boolean(), priceGap: z.boolean().nullable() }),
  gapBps: z.number().nullable(),
  listable: z.boolean(),
  missing: z.array(z.string()),
});
export const MarketUniverseSchema = z.object({
  chainId: z.number(),
  block: z.number(),
  generatedAt: z.string(),
  ethUsd: BigStr,
  ethUsdUpdatedAt: z.number(),
  rules: z.object({ minDepthUsd: z.string(), maxGapBps: z.number(), feedTiers: z.array(z.string()), source: z.string() }),
  counted: z.object({ pools: z.number(), deepPools: z.number(), tokens: z.number() }),
  sources: z.record(z.string(), z.string()),
  tokens: z.array(MarketTokenSchema),
});
export type MarketPool = z.infer<typeof MarketPoolSchema>;
export type MarketToken = z.infer<typeof MarketTokenSchema>;
export type MarketUniverse = z.infer<typeof MarketUniverseSchema>;

// ---------- Risk profiles (docs/05 section 6.2; the same numbers as contracts/script/Caps.sol) ----------
export type RiskProfile = {
  ltvOpenBps: number; ltvClosedBps: number; ltOpenBps: number; ltClosedBps: number; reelBonusBps: number;
  maxExposureUsd: bigint; // WAD, per Lease
  session: "market" | "always"; // market hours (stocks, ETFs) or around the clock (crypto)
};
export const MAX_EXPOSURE_USD = 2_500n * WAD; // docs/18 section 13
export const PROFILES: Record<"stock" | "etf" | "crypto", RiskProfile> = {
  stock: { ltvOpenBps: 5000, ltvClosedBps: 3500, ltOpenBps: 6500, ltClosedBps: 5000, reelBonusBps: 800, maxExposureUsd: MAX_EXPOSURE_USD, session: "market" },
  etf: { ltvOpenBps: 6000, ltvClosedBps: 4500, ltOpenBps: 7500, ltClosedBps: 6000, reelBonusBps: 500, maxExposureUsd: MAX_EXPOSURE_USD, session: "market" },
  crypto: { ltvOpenBps: 3500, ltvClosedBps: 3500, ltOpenBps: 5000, ltClosedBps: 5000, reelBonusBps: 1000, maxExposureUsd: 1_000n * WAD, session: "always" },
};
export const USDG_LIMIT_BPS = 9500; // RiskEngine slot 0, every session
export const profileFor = (c: AssetClass): RiskProfile | null => (c === "stock" || c === "etf" || c === "crypto" ? PROFILES[c] : null);

/** Limits in force now: crypto keeps one profile; stocks and ETFs use the closed limits outside market hours. */
export const limitsNow = (p: RiskProfile, marketOpen: boolean) =>
  p.session === "always" || marketOpen ? { ltvBps: p.ltvOpenBps, ltBps: p.ltOpenBps } : { ltvBps: p.ltvClosedBps, ltBps: p.ltClosedBps };

// ---------- Bands ----------
export type BandName = "slack" | "taut" | "strained" | "snapped";
export const THETA_PROOF_WAD = thetaProofWad(300n); // 0.9215 with Δ = 3%
export function bandOf(tensionWad: bigint): BandName {
  if (tensionWad < (60n * WAD) / 100n) return "slack";
  if (tensionWad < (85n * WAD) / 100n) return "taut";
  if (tensionWad <= THETA_PROOF_WAD) return "strained";
  return "snapped";
}

// ---------- Liquidity ----------
/** Price impact of a trade of `sizeUsd` against a pool of `depthUsd` (both sides), as a constant product estimate:
 * half the depth on each side, impact = size / (half + size). Concentrated liquidity can do better or worse; the
 * terminal labels this an estimate and uses the pool's quoter where it can. */
export function impactBps(sizeUsd: bigint, depthUsd: bigint): bigint {
  if (sizeUsd <= 0n) return 0n;
  const half = depthUsd / 2n;
  if (half === 0n) return BPS;
  return (sizeUsd * BPS + (half + sizeUsd) - 1n) / (half + sizeUsd);
}
/** Largest sale that stays within `maxSlippageBps` all in (fee included). 0 when the fee alone uses the limit. */
export function liquidationCapacityUsd(depthUsd: bigint, feeBps: bigint, maxSlippageBps = 100n): bigint {
  const room = maxSlippageBps - feeBps;
  if (room <= 0n) return 0n;
  const half = depthUsd / 2n;
  return (room * half) / (BPS - room);
}
export const SLIPPAGE_SIZES_USD = [100n, 500n, 1_000n, 2_500n, 10_000n].map((x) => x * WAD);

// ---------- Pre-trade simulator ----------
export type SimPosition = { ticker: string; valueUsd: bigint; ltvBps: number; ltBps: number };
export type SimInput = {
  positions: SimPosition[]; // every holding at today's limits, USDG cash included (ticker "USDG")
  debtUsd: bigint; // WAD
  trade: { ticker: string; side: "buy" | "sell"; usd: bigint; costBps: bigint; ltvBps: number; ltBps: number };
  maxExposureUsd: bigint;
  thetaWad?: bigint;
};
export type SimSide = Risk & { band: BandName; exposureUsd: bigint; cashUsd: bigint };
export type SimResult = {
  before: SimSide; after: SimSide;
  ok: boolean; reasons: string[];
  receivedUsd: bigint; costUsd: bigint;
  liquidationMoveBps: bigint | null; // how far the traded asset can fall before tension reaches 1, others unchanged
  maxBuyUsd: bigint;
};

const side = (ps: SimPosition[], debtUsd: bigint, ticker: string): SimSide => {
  const r = risk({ values: ps.map((p) => p.valueUsd), ltvBps: ps.map((p) => BigInt(p.ltvBps)), ltBps: ps.map((p) => BigInt(p.ltBps)), debtUsd });
  return { ...r, band: bandOf(r.tensionWad), exposureUsd: ps.find((p) => p.ticker === ticker)?.valueUsd ?? 0n, cashUsd: ps.find((p) => p.ticker === "USDG")?.valueUsd ?? 0n };
};

export function simulateTrade(i: SimInput): SimResult {
  const theta = i.thetaWad ?? THETA_PROOF_WAD;
  const t = i.trade;
  const base = i.positions.some((p) => p.ticker === "USDG") ? i.positions : [...i.positions, { ticker: "USDG", valueUsd: 0n, ltvBps: USDG_LIMIT_BPS, ltBps: USDG_LIMIT_BPS }];
  const withAsset = base.some((p) => p.ticker === t.ticker) ? base : [...base, { ticker: t.ticker, valueUsd: 0n, ltvBps: t.ltvBps, ltBps: t.ltBps }];
  const before = side(withAsset, i.debtUsd, t.ticker);
  const costUsd = (t.usd * t.costBps + BPS - 1n) / BPS; // rounded against the trader
  const receivedUsd = t.usd - costUsd;
  const reasons: string[] = [];
  const after = side(
    withAsset.map((p) => {
      if (t.side === "buy") {
        if (p.ticker === "USDG") return { ...p, valueUsd: p.valueUsd - t.usd };
        if (p.ticker === t.ticker) return { ...p, valueUsd: p.valueUsd + receivedUsd };
      } else {
        if (p.ticker === t.ticker) return { ...p, valueUsd: p.valueUsd - t.usd };
        if (p.ticker === "USDG") return { ...p, valueUsd: p.valueUsd + receivedUsd };
      }
      return p;
    }),
    i.debtUsd,
    t.ticker,
  );
  if (t.side === "buy" && before.cashUsd < t.usd) reasons.push("Not enough USDG in the Lease: borrow or sell first.");
  if (t.side === "sell" && before.exposureUsd < t.usd) reasons.push("The Lease holds less than that.");
  if (after.exposureUsd > i.maxExposureUsd) reasons.push("Above this asset's exposure cap per Lease.");
  if (after.tensionWad > theta) reasons.push("Tension after the trade would be above the proof limit (0.9215).");
  if (after.borrowTensionWad > WAD && t.side === "buy") reasons.push("Debt would be above what the Lease can borrow against.");

  // Liquidation move of the traded asset: debt = others' capacity + value × (1 - move) × lt.
  let liquidationMoveBps: bigint | null = null;
  if (i.debtUsd > 0n && after.exposureUsd > 0n) {
    const assetCap = (after.exposureUsd * BigInt(t.ltBps)) / BPS;
    const others = after.liqCapacityUsd - assetCap;
    if (others < i.debtUsd) {
      const needed = i.debtUsd - others; // capacity the asset must still provide
      liquidationMoveBps = needed >= assetCap ? 0n : BPS - (needed * BPS + assetCap - 1n) / assetCap;
    }
  }

  // Largest buy paid from cash that keeps tension at or under θ and exposure under the cap.
  let maxBuyUsd = 0n;
  {
    const keep = (1n - 0n) * BPS - t.costBps; // share of the spend that arrives as the asset, in bps
    const loss = BigInt(USDG_LIMIT_BPS) * BPS - keep * BigInt(t.ltBps); // capacity lost per USD spent, bps²
    const need = i.debtUsd === 0n ? 0n : (i.debtUsd * WAD + theta - 1n) / theta;
    const room = before.liqCapacityUsd - need;
    let byTension = room <= 0n ? 0n : loss <= 0n ? MAX_UINT : (room * BPS * BPS) / loss;
    if (i.debtUsd === 0n) byTension = MAX_UINT;
    const byCap = i.maxExposureUsd > before.exposureUsd ? ((i.maxExposureUsd - before.exposureUsd) * BPS) / (keep > 0n ? keep : 1n) : 0n;
    maxBuyUsd = [byTension, byCap, before.cashUsd].reduce((a, b) => (a < b ? a : b));
  }
  return { before, after, ok: reasons.length === 0, reasons, receivedUsd, costUsd, liquidationMoveBps, maxBuyUsd };
}

// ---------- Volatility and the limit advisor ----------
/** Daily volatility in bps from a price series (oldest first) taken every `intervalSeconds`. */
export function realizedVolDailyBps(pricesWad: bigint[], intervalSeconds: number): number {
  const r: number[] = [];
  for (let k = 1; k < pricesWad.length; k++) {
    const a = pricesWad[k - 1], b = pricesWad[k];
    if (a <= 0n || b <= 0n) continue;
    r.push(Number(((b - a) * 1_000_000n) / a) / 1_000_000); // unitless return
  }
  if (r.length < 2 || intervalSeconds <= 0) return 0;
  const mean = r.reduce((s, x) => s + x, 0) / r.length;
  const v = r.reduce((s, x) => s + (x - mean) ** 2, 0) / (r.length - 1);
  return Math.round(Math.sqrt(v) * Math.sqrt(86_400 / intervalSeconds) * 10_000);
}

/** Robust daily volatility from Chainlink rounds, which update on a deviation or a heartbeat, not on a clock:
 * returns are scaled by the time between rounds. Points: [unix seconds, priceWad], oldest first. */
export function roundVolDailyBps(points: [number, bigint][]): number {
  const z: number[] = [];
  for (let k = 1; k < points.length; k++) {
    const [t0, a] = points[k - 1], [t1, b] = points[k];
    const dt = t1 - t0;
    if (a <= 0n || b <= 0n || dt <= 0) continue;
    const ret = Number(((b - a) * 1_000_000n) / a) / 1_000_000;
    z.push((ret * ret * 86_400) / dt);
  }
  if (!z.length) return 0;
  return Math.round(Math.sqrt(z.reduce((s, x) => s + x, 0) / z.length) * 10_000);
}

export type AdvisorInput = {
  cls: "stock" | "etf" | "crypto";
  dailyVolBps: number; // realized
  depthUsd: bigint; // deepest usable USDG pool
  feeBps: bigint;
};
export type AdvisorOutput = {
  horizonDays: number; tailMultiplier: number;
  moveBps: number; // worst move over the horizon at the confidence used
  exitCostBps: number; // fee plus impact of selling one Lease's full exposure
  bufferBps: number;
  ltMaxBps: number; // the highest threshold this model would accept
  profileLtBps: number; headroomBps: number; // profile threshold and how far under the model it sits
  verdict: "within" | "tight" | "above";
};
/** The model behind each profile, run on live numbers: lt ≤ 1 − (z · σ · √h · tail) − exit cost − bonus − buffer.
 * Horizon: a stock must survive a weekend gap (Friday close to Monday open, 2.7 days); crypto has no close, so the
 * horizon is the time to prove again after a new epoch and reel (6 hours), with a fat tail multiplier. z = 3. */
export function adviseLimits(i: AdvisorInput): AdvisorOutput {
  const p = PROFILES[i.cls];
  const horizonDays = i.cls === "crypto" ? 0.25 : 2.7;
  const tailMultiplier = i.cls === "crypto" ? 1.5 : 1.2;
  const moveBps = Math.round(3 * i.dailyVolBps * Math.sqrt(horizonDays) * tailMultiplier);
  const exitCostBps = Number(i.feeBps + impactBps(p.maxExposureUsd, i.depthUsd));
  const bufferBps = 200;
  const ltMaxBps = Math.max(0, 10_000 - moveBps - exitCostBps - p.reelBonusBps - bufferBps);
  const profileLtBps = p.ltClosedBps; // the threshold that holds through the horizon
  const headroomBps = ltMaxBps - profileLtBps;
  return { horizonDays, tailMultiplier, moveBps, exitCostBps, bufferBps, ltMaxBps, profileLtBps, headroomBps, verdict: headroomBps >= 1000 ? "within" : headroomBps >= 0 ? "tight" : "above" };
}

// ---------- Display ----------
// Token names and symbols are written by whoever deployed the token. Before they reach a page they lose dashes,
// and a name that uses a word Atreid never uses (R5, R6) is not shown at all.
const BANNED_IN_NAMES = /guaranteed|risk-free|safe yield|can't lose|can’t lose|\binsured\b|\banonymous\b|untraceable|fully private/i;
const clean = (s: string) => s.replace(/[‒-―−]/g, "-").replace(/[\u0000-\u001f\u007f]/g, "").trim();
export const displaySymbol = (t: Pick<MarketToken, "symbol" | "address">): string => {
  const s = clean(t.symbol);
  return !s || BANNED_IN_NAMES.test(s) ? `${t.address.slice(0, 6)}…${t.address.slice(-4)}` : s.slice(0, 16);
};
export const displayName = (t: Pick<MarketToken, "name" | "symbol" | "address">): string => {
  const n = clean(t.name).replace(/\s*•\s*Robin[a-z ]*$/i, "");
  return !n || BANNED_IN_NAMES.test(n) ? displaySymbol(t) : n;
};

// ---------- Universe helpers ----------
export const slugOf = (t: Pick<MarketToken, "listed" | "symbol" | "address" | "officialSource">) => (t.listed || t.officialSource ? t.symbol : t.address.toLowerCase());
export const findToken = (u: MarketUniverse, slug: string) => {
  const s = decodeURIComponent(slug).toLowerCase();
  return u.tokens.find((t) => t.address.toLowerCase() === s) ?? u.tokens.find((t) => (t.listed || t.officialSource) && t.symbol.toLowerCase() === s) ?? null;
};
export const usableUsdgPool = (t: MarketToken) => t.pools.filter((p) => p.quote === "USDG" && p.fee < 10_000).sort((a, b) => (BigInt(b.depthUsd) > BigInt(a.depthUsd) ? 1 : -1))[0] ?? null;
export const CLASS_LABEL: Record<AssetClass, string> = { stock: "Stock Token", etf: "ETF Token", crypto: "Crypto", stable: "Stablecoin", meme: "Memecoin or long tail" };

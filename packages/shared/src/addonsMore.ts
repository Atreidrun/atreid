// The rest of the roadmap as testnet add-ons (decision 2026-12-14): Bonds, Knot, Idle yield routing,
// Ebb (perps), Lantern staking (Veil v2, first step) and Crew. Each is a separate contract with no
// owner and no admin function; none changes the MVP. Same shapes in dummy and live mode (R10). Amounts are USDG
// base units (6 decimals) as strings, rates and prices are WAD strings, times are ISO strings.
import { z } from "zod";
import demoVault from "./fixtures/data/vault.json" with { type: "json" };

const BigStr = z.string().regex(/^-?\d+$/);
const Addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const Band = z.enum(["slack", "taut", "strained", "snapped"]);
const Iso = z.string();

/** Fields every add-on shares: whether it runs here, on which chain, and its contract. */
const Base = { available: z.boolean(), chainId: z.number(), address: Addr.nullable() };

const LeaseRef = { leaseId: BigStr, name: z.string(), tier: z.number(), band: Band, status: z.string() };

// ---------- Bonds ----------

export const BondSchema = z.object({
  id: BigStr,
  ...LeaseRef,
  face: BigStr, // most USDG the bond can raise
  rateBps: z.number(), // simple yearly coupon
  termSeconds: z.number(),
  saleEndsAt: Iso,
  maturity: Iso.nullable(), // set when the bond activates
  sold: BigStr,
  owed: BigStr, // principal plus coupon, fixed at activation
  repaid: BigStr,
  collateral: BigStr, // posted by the issuer, first loss for holders
  pot: BigStr, // USDG left for holders to claim
  state: z.enum(["sale", "active", "repaid", "defaulted", "cancelled"]),
});
export type Bond = z.infer<typeof BondSchema>;

export const BondsSchema = z.object({
  ...Base,
  minIssuerTier: z.number(),
  collateralBps: z.number(),
  maxFace: BigStr,
  maxRateBps: z.number(),
  saleWindowSeconds: z.number(),
  graceSeconds: z.number(),
  bonds: z.array(BondSchema),
});
export type Bonds = z.infer<typeof BondsSchema>;

// ---------- Knot ----------

export const KnotLineSchema = z.object({
  id: BigStr,
  lenderLeaseId: BigStr,
  lenderName: z.string(),
  lenderTier: z.number(),
  available: BigStr,
  lent: BigStr,
  rateBps: z.number(),
  maxTermSeconds: z.number(),
  minBorrowerTier: z.number(),
  collateralBps: z.number(),
  closed: z.boolean(),
});
export type KnotLine = z.infer<typeof KnotLineSchema>;

export const KnotLoanSchema = z.object({
  id: BigStr,
  lineId: BigStr,
  borrowerLeaseId: BigStr,
  borrowerName: z.string(),
  borrowerTier: z.number(),
  principal: BigStr,
  collateral: BigStr,
  rateBps: z.number(),
  start: Iso,
  maturity: Iso,
  owedNow: BigStr,
  state: z.enum(["active", "repaid", "defaulted"]),
});
export type KnotLoan = z.infer<typeof KnotLoanSchema>;

export const KnotSchema = z.object({
  ...Base,
  minLenderTier: z.number(),
  minCollateralBps: z.number(),
  maxLine: BigStr,
  minTermSeconds: z.number(),
  maxTermSeconds: z.number(),
  graceSeconds: z.number(),
  proofFreshSeconds: z.number(),
  lines: z.array(KnotLineSchema),
  loans: z.array(KnotLoanSchema),
});
export type Knot = z.infer<typeof KnotSchema>;

// ---------- Idle yield routing ----------

export const YieldRouteSchema = z.object({
  ...Base,
  strategyAddress: Addr.nullable(),
  strategyName: z.string(),
  strategyRateWad: BigStr, // the strategy's own yearly rate (a test reserve on testnet)
  strategyReserve: BigStr.nullable(), // USDG the test strategy holds to pay that rate; null for a strategy without one
  maxStrategyBps: z.number(),
  lowUtilWad: BigStr,
  highUtilWad: BigStr,
  cap: BigStr,
  anchorValue: BigStr,
  strategyValue: BigStr,
  totalValue: BigStr,
  sharePriceWad: BigStr,
  mode: z.enum(["hold", "out", "back"]),
  liquidNow: BigStr,
  vaultUtilizationWad: BigStr,
  vaultLenderRateWad: BigStr,
  lastRebalance: Iso.nullable(),
});
export type YieldRoute = z.infer<typeof YieldRouteSchema>;

// ---------- Ebb (perps) ----------

export const HedgeMarketSchema = z.object({
  asset: Addr,
  ticker: z.string(),
  priceWad: BigStr,
  stale: z.boolean(),
  longSize: BigStr, // asset units, 18 decimals
  longNotional: BigStr, // USD, 18 decimals
  shortSize: BigStr,
  shortNotional: BigStr,
});
export type HedgeMarket = z.infer<typeof HedgeMarketSchema>;

export const HedgeSchema = z.object({
  ...Base,
  maxLeverage: z.number(),
  feeBps: z.number(),
  spreadBps: z.number(),
  carryBps: z.number(),
  maintBps: z.number(),
  liqFeeBps: z.number(),
  profitCapBps: z.number(),
  maxOiBps: z.number(),
  lpCap: BigStr,
  poolAssets: BigStr,
  freeLiquidity: BigStr,
  totalReserved: BigStr,
  totalMargin: BigStr,
  lpValue: BigStr, // the pool marked to open trader results
  tradable: z.boolean(),
  markets: z.array(HedgeMarketSchema),
});
export type Hedge = z.infer<typeof HedgeSchema>;

// ---------- Lantern staking ----------

export const LanternPoolSchema = z.object({
  index: z.number(),
  account: Addr,
  assets: BigStr,
  units: BigStr,
  stakers: z.number(),
  faults: z.number(),
  slashed: BigStr,
  rewarded: BigStr,
});
export type LanternPool = z.infer<typeof LanternPoolSchema>;

export const LanternStakeSchema = z.object({
  ...Base,
  maxStakePerMember: BigStr,
  shareWindowSeconds: z.number(),
  exitCooldownSeconds: z.number(),
  slashBps: z.number(),
  bountyBps: z.number(),
  threshold: z.number(),
  members: z.array(LanternPoolSchema),
  totalStaked: BigStr,
});
export type LanternStakeView = z.infer<typeof LanternStakeSchema>;

// ---------- Crew ----------

export const EquityRoundSchema = z.object({
  id: BigStr,
  ...LeaseRef,
  cap: BigStr,
  raised: BigStr,
  pledgeBps: z.number(), // share of profits the owner pledges to holders
  termSeconds: z.number(),
  saleEndsAt: Iso,
  liveAt: Iso.nullable(),
  endsAt: Iso.nullable(),
  distributed: BigStr,
  paidBackBps: z.number(),
  state: z.enum(["sale", "live", "cancelled"]),
});
export type EquityRound = z.infer<typeof EquityRoundSchema>;

export const EquitySchema = z.object({
  ...Base,
  minTier: z.number(),
  maxRaise: BigStr,
  maxPledgeBps: z.number(),
  saleWindowSeconds: z.number(),
  rounds: z.array(EquityRoundSchema),
});
export type Equity = z.infer<typeof EquitySchema>;

// ---------- demo data ----------

const WAD = 10n ** 18n;
const usd = (n: number) => String(BigInt(Math.round(n * 100)) * 10_000n);
const wad = (n: number) => String((BigInt(Math.round(n * 1e6)) * WAD) / 1_000_000n);
const DAY = 86400;
const lease = (leaseId: string, name: string, tier: number, band: z.infer<typeof Band> = "slack", status = "active") => ({ leaseId, name, tier, band, status });

/** Simple interest rounded up, the way BondMarket and KnotDesk compute it. */
export function simpleInterest(principal: bigint, rateBps: number, seconds: number): bigint {
  const num = principal * BigInt(rateBps) * BigInt(seconds);
  const den = 365n * 86400n * 10_000n;
  return num === 0n ? 0n : (num - 1n) / den + 1n;
}

const owed = (p: number, rateBps: number, days: number) => String(BigInt(usd(p)) + simpleInterest(BigInt(usd(p)), rateBps, days * DAY));

/** Dummy mode data for the add-on pages. Lease fields are refreshed from the Line fixtures by the web data layer. */
export const moreAddonFixtures: { bonds: Bonds; knot: Knot; yieldRoute: YieldRoute; hedge: Hedge; lanternStake: LanternStakeView; equity: Equity } = {
  bonds: {
    available: true,
    chainId: 4663,
    address: null,
    minIssuerTier: 1,
    collateralBps: 2000,
    maxFace: usd(1000),
    maxRateBps: 3000,
    saleWindowSeconds: 3 * DAY,
    graceSeconds: 2 * DAY,
    bonds: [
      { id: "3", ...lease("1037", "Index Weaver", 2), face: usd(1000), rateBps: 1100, termSeconds: 30 * DAY, saleEndsAt: "2026-11-29T10:00:00.000Z", maturity: null, sold: usd(640), owed: "0", repaid: "0", collateral: usd(200), pot: "0", state: "sale" },
      { id: "0", ...lease("1000", "Tide Keeper", 3), face: usd(1000), rateBps: 900, termSeconds: 90 * DAY, saleEndsAt: "2026-11-12T09:00:00.000Z", maturity: "2027-02-10T09:00:00.000Z", sold: usd(1000), owed: owed(1000, 900, 90), repaid: usd(150), collateral: usd(200), pot: "0", state: "active" },
      { id: "1", ...lease("1111", "Gap Warden", 1), face: usd(500), rateBps: 1400, termSeconds: 21 * DAY, saleEndsAt: "2026-11-01T12:00:00.000Z", maturity: "2026-11-22T12:00:00.000Z", sold: usd(500), owed: owed(500, 1400, 21), repaid: owed(500, 1400, 21), collateral: "0", pot: usd(212.4), state: "repaid" },
      { id: "2", ...lease("1370", "Driftwood", 1, "snapped", "revealed"), face: usd(800), rateBps: 1500, termSeconds: 30 * DAY, saleEndsAt: "2026-10-28T12:00:00.000Z", maturity: "2026-11-27T12:00:00.000Z", sold: usd(800), owed: owed(800, 1500, 30), repaid: usd(120), collateral: usd(160), pot: usd(280), state: "defaulted" },
    ],
  },
  knot: {
    available: true,
    chainId: 4663,
    address: null,
    minLenderTier: 1,
    minCollateralBps: 2500,
    maxLine: usd(1000),
    minTermSeconds: DAY,
    maxTermSeconds: 30 * DAY,
    graceSeconds: DAY,
    proofFreshSeconds: DAY,
    lines: [
      { id: "0", lenderLeaseId: "1000", lenderName: "Tide Keeper", lenderTier: 3, available: usd(300), lent: usd(700), rateBps: 1200, maxTermSeconds: 14 * DAY, minBorrowerTier: 1, collateralBps: 3000, closed: false },
      { id: "1", lenderLeaseId: "1037", lenderName: "Index Weaver", lenderTier: 2, available: usd(450), lent: "0", rateBps: 1500, maxTermSeconds: 7 * DAY, minBorrowerTier: 2, collateralBps: 5000, closed: false },
    ],
    loans: [
      { id: "2", lineId: "0", borrowerLeaseId: "1148", borrowerName: "Quiet Compounder", borrowerTier: 1, principal: usd(300), collateral: usd(90), rateBps: 1200, start: "2026-11-26T15:00:00.000Z", maturity: "2026-12-03T15:00:00.000Z", owedNow: String(BigInt(usd(300)) + simpleInterest(BigInt(usd(300)), 1200, 92400)), state: "active" },
      { id: "1", lineId: "0", borrowerLeaseId: "1111", borrowerName: "Gap Warden", borrowerTier: 1, principal: usd(400), collateral: usd(120), rateBps: 1200, start: "2026-11-24T10:00:00.000Z", maturity: "2026-12-04T10:00:00.000Z", owedNow: String(BigInt(usd(400)) + simpleInterest(BigInt(usd(400)), 1200, 290400)), state: "active" },
      { id: "0", lineId: "0", borrowerLeaseId: "1185", borrowerName: "Earnings Owl", borrowerTier: 1, principal: usd(200), collateral: usd(60), rateBps: 1200, start: "2026-11-18T10:00:00.000Z", maturity: "2026-11-25T10:00:00.000Z", owedNow: "0", state: "repaid" },
    ],
  },
  yieldRoute: {
    available: true,
    chainId: 4663,
    address: null,
    strategyAddress: null,
    strategyName: "Reserve strategy (demo)",
    strategyRateWad: wad(0.04),
    strategyReserve: usd(25),
    maxStrategyBps: 5000,
    lowUtilWad: wad(0.5),
    highUtilWad: wad(0.8),
    cap: usd(2500),
    anchorValue: usd(1640.2),
    strategyValue: usd(410.55),
    totalValue: usd(2050.75),
    sharePriceWad: wad(1.0254),
    mode: "hold",
    liquidNow: usd(2050.75),
    vaultUtilizationWad: demoVault.utilizationWad,
    vaultLenderRateWad: demoVault.lenderRateWad,
    lastRebalance: "2026-11-27T12:00:00.000Z",
  },
  hedge: {
    available: true,
    chainId: 4663,
    address: null,
    maxLeverage: 3,
    feeBps: 10,
    spreadBps: 10,
    carryBps: 1000,
    maintBps: 500,
    liqFeeBps: 100,
    profitCapBps: 30000,
    maxOiBps: 5000,
    lpCap: usd(2500),
    poolAssets: usd(2450.4),
    freeLiquidity: usd(1190.4),
    totalReserved: usd(1260),
    totalMargin: usd(420),
    lpValue: usd(2428.1),
    tradable: true,
    markets: [
      { asset: "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC", ticker: "NVDA", priceWad: "182400000000000000000", stale: false, longSize: wad(1.47), longNotional: wad(266.14), shortSize: wad(2.38), shortNotional: wad(436.03) },
      { asset: "0x322F0929c4625eD5bAd873c95208D54E1c003b2d", ticker: "TSLA", priceWad: "341100000000000000000", stale: false, longSize: wad(0.35), longNotional: wad(118.86), shortSize: wad(0.84), shortNotional: wad(288.75) },
      { asset: "0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9", ticker: "AAPL", priceWad: "236750000000000000000", stale: false, longSize: "0", longNotional: "0", shortSize: wad(0.56), shortNotional: wad(133.07) },
    ],
  },
  lanternStake: {
    available: true,
    chainId: 4663,
    address: null,
    maxStakePerMember: usd(1000),
    shareWindowSeconds: DAY,
    exitCooldownSeconds: 14 * DAY,
    slashBps: 1000,
    bountyBps: 1000,
    threshold: 3,
    members: [
      { index: 0, account: "0x1a5e3c3b1d1d6f4b0b7b0e5e0c3c3a9d8e2f4a01", assets: usd(820), units: "800000000000000", stakers: 6, faults: 0, slashed: "0", rewarded: usd(20) },
      { index: 1, account: "0x2b6f4d4c2e2e7a5c1c8c1f6f1d4d4bae9f3a5b02", assets: usd(640), units: "640000000000000", stakers: 4, faults: 0, slashed: "0", rewarded: "0" },
      { index: 2, account: "0x3c7a5e5d3f3f8b6d2d9d2a7a2e5e5cbfa04b6c03", assets: usd(710.5), units: "700000000000000", stakers: 5, faults: 0, slashed: "0", rewarded: usd(10.5) },
      { index: 3, account: "0x4d8b6f6e4a4a9c7e3eae3b8b3f6f6dc0b15c7d04", assets: usd(475), units: "550000000000000", stakers: 3, faults: 1, slashed: usd(75), rewarded: "0" },
      { index: 4, account: "0x5e9c7a7f5b5bad8f4fbf4c9c4a7a7ed1c26d8e05", assets: usd(760), units: "760000000000000", stakers: 5, faults: 0, slashed: "0", rewarded: "0" },
    ],
    totalStaked: usd(3405.5),
  },
  equity: {
    available: true,
    chainId: 4663,
    address: null,
    minTier: 1,
    maxRaise: usd(1000),
    maxPledgeBps: 5000,
    saleWindowSeconds: 7 * DAY,
    rounds: [
      { id: "1", ...lease("1074", "Mean Reverter", 2), cap: usd(900), raised: usd(610), pledgeBps: 1500, termSeconds: 180 * DAY, saleEndsAt: "2026-12-01T09:00:00.000Z", liveAt: null, endsAt: null, distributed: "0", paidBackBps: 0, state: "sale" },
      { id: "0", ...lease("1000", "Tide Keeper", 3), cap: usd(1000), raised: usd(1000), pledgeBps: 2000, termSeconds: 90 * DAY, saleEndsAt: "2026-11-02T09:00:00.000Z", liveAt: "2026-11-02T09:00:00.000Z", endsAt: "2027-01-31T09:00:00.000Z", distributed: usd(43.2), paidBackBps: 432, state: "live" },
    ],
  },
};

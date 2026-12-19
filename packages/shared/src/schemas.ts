// docs/07 section 2. One schema per API response; fixtures use the same schemas (R10).
// Bigints travel as decimal strings.
import { z } from "zod";

/** Asset slots in every note and price epoch: USDG in slot 0, Stock Tokens after it. Same as SLOTS in the circuits and contracts. */
export const ASSET_SLOTS = 32;

export const BigStr = z.string().regex(/^-?\d+$/, "decimal string");
export const Addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
export const Hash = z.string().regex(/^0x[0-9a-fA-F]{64}$/);

export const SessionState = z.enum(["OPEN", "PRE_CLOSE", "CLOSED"]);
export const Band = z.enum(["slack", "taut", "strained", "snapped"]);
export const Tier = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);
export const LeaseStatus = z.enum(["active", "cut", "frozen", "lapsed", "revealed", "retired"]);

export const SystemSchema = z.object({
  chainId: z.number(),
  dataMode: z.enum(["dummy", "live"]),
  now: z.string(),
  session: z.object({
    state: SessionState,
    windowClose: z.string().nullable(),
    nextOpen: z.string().nullable(),
    closedSince: z.string().nullable(),
    calendarStale: z.boolean(),
    emergencyClosed: z.boolean(),
  }),
  pauses: z.object({ newLeases: z.boolean(), newBorrows: z.boolean(), deposits: z.boolean() }),
  priceEpoch: z.object({ id: z.number(), openedAt: z.string() }),
  // reported: false when no Lantern member reports its status, so `online` was not measured.
  lantern: z.object({ threshold: z.number(), members: z.number(), online: z.number(), openRequests: z.number(), reported: z.boolean().optional() }),
  contracts: z.record(z.string(), Addr),
  lastIndexedBlock: BigStr,
  // Limits read from the contracts: batch window and cap per asset (USD WAD), credit line per tier (USDG), highest reachable tier.
  limits: z
    .object({ batchSeconds: z.number(), maxBatchNotionalUsd: BigStr, creditLineByTier: z.array(BigStr).length(4), maxReachableTier: z.number() })
    .optional(),
});

export const PriceSchema = z.object({
  ticker: z.string(),
  slot: z.number(),
  address: Addr,
  priceWad: BigStr,
  stale: z.boolean(),
  updatedAt: z.string(),
  heartbeatSeconds: z.number(),
});
export const PricesSchema = z.array(PriceSchema);

export const AssetSchema = z.object({
  ticker: z.string(),
  slot: z.number(),
  address: Addr,
  decimals: z.number(),
  enabled: z.boolean(),
  high: z.object({ ltvBps: z.number(), ltBps: z.number() }),
  low: z.object({ ltvBps: z.number(), ltBps: z.number() }),
  reelBonusBps: z.number(),
  maxExposureUsd: BigStr,
});
export const AssetsSchema = z.array(AssetSchema);

export const VaultSchema = z.object({
  totalAssets: BigStr,
  totalDebt: BigStr,
  idle: BigStr,
  reserves: BigStr,
  insuranceFund: BigStr,
  utilizationWad: BigStr,
  borrowRateWadByTier: z.array(BigStr).length(4),
  lenderRateWad: BigStr,
  depositCap: BigStr,
  perLenderCap: BigStr,
  sharePriceWad: BigStr,
  shieldedShareBps: z.number(),
  // AnchorVault.rate() and reserveFactorBps(), CreditRegistry tier premiums: enough to draw the rate curve.
  rateModel: z
    .object({ baseWad: BigStr, slope1Wad: BigStr, kinkWad: BigStr, slope2Wad: BigStr, reserveFactorBps: z.number(), premiumBps: z.array(z.number()).length(4) })
    .optional(),
});

export const VaultPointSchema = z.object({
  ts: z.string(),
  totalAssets: BigStr,
  totalDebt: BigStr,
  utilizationWad: BigStr,
  sharePriceWad: BigStr,
});
export const VaultHistorySchema = z.array(VaultPointSchema);

export const LeaseSummarySchema = z.object({
  leaseId: BigStr,
  name: z.string(),
  tagline: z.string(),
  avatarSeed: z.string(),
  logo: z.string().nullable().optional(), // URL of the agent logo, when its owner added one
  tier: Tier,
  scoreRange: z.string(),
  band: Band,
  status: LeaseStatus,
  lastProofAt: z.string().nullable(),
  deadline: z.string().nullable(),
  debt: BigStr,
  creditLine: BigStr,
  createdAt: z.string(),
  lapses: z.number(),
  graveyardReason: z.string().nullable(),
  graveyardAt: z.string().nullable().optional(), // when the Lease entered the Wrecks
  writtenOff: BigStr.optional(), // USDG debt written off as bad debt
});
export const LineSchema = z.array(LeaseSummarySchema);

export const ActivitySchema = z.object({
  kind: z.enum(["health", "borrow", "repay", "writeoff", "tier", "reel", "withdraw", "open", "cut"]),
  ts: z.string(),
  block: BigStr,
  tx: Hash,
  detail: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
});

export const LeaseDetailSchema = LeaseSummarySchema.extend({
  url: z.string().nullable(),
  ownerCommit: z.string(),
  healthProofs: z.array(z.object({ ts: z.string(), band: Band, epoch: z.number(), session: SessionState })),
  activity: z.array(ActivitySchema),
  revealed: z
    .object({
      revealedAt: z.string(),
      holdings: z.array(z.object({ ticker: z.string(), amount: BigStr })),
      trades: z.array(z.object({ ts: z.string(), assetIn: z.string(), assetOut: z.string(), amountIn: BigStr, amountOut: BigStr })),
      equity: z.array(z.object({ ts: z.string(), equityUsd: BigStr })),
    })
    .nullable(),
});

/** Owner-only view, built in the browser from decrypted notes. Never served by the API in live mode. */
export const PrivateViewSchema = z.object({
  balances: z.array(BigStr).length(ASSET_SLOTS),
  tensionWad: BigStr,
  equityUsd: BigStr,
  score: z.number(),
  components: z.object({ A: z.number(), T: z.number(), R: z.number(), D: z.number(), L: z.number(), C: z.number() }),
});

export const BatchSchema = z.object({
  batchId: BigStr,
  openedAt: z.string(),
  closedAt: z.string(),
  status: z.enum(["open", "settled", "failed"]),
  tradeCount: z.number(),
  notionalUsd: BigStr,
  flows: z.array(z.object({ ticker: z.string(), usdgIn: BigStr, assetIn: BigStr, buyClearingWad: BigStr, sellClearingWad: BigStr })),
  tx: Hash.nullable(),
  // Every trade in the batch, with no owner (same fields as BatchTradeSchema).
  trades: z.array(z.object({ assetIn: z.string(), assetOut: z.string(), amountIn: BigStr, minOut: BigStr })).optional(),
});
export const BatchesSchema = z.array(BatchSchema);
export const BatchTradeSchema = z.object({ assetIn: z.string(), assetOut: z.string(), amountIn: BigStr, minOut: BigStr });

export const EpochSchema = z.object({
  epoch: z.number(),
  openedAt: z.string(),
  reason: z.enum(["move", "session"]),
  triggerAsset: z.string().nullable(),
  prices: z.array(BigStr).length(ASSET_SLOTS),
});
export const EpochsSchema = z.array(EpochSchema);

export const ReelInSchema = z.object({
  leaseId: BigStr,
  name: z.string(),
  reeler: Addr,
  ticker: z.string(),
  repaid: BigStr,
  seized: BigStr,
  ts: z.string(),
  tx: Hash,
  badDebt: BigStr,
});
export const ReelInsSchema = z.array(ReelInSchema);

export const CandidatesSchema = z.object({
  watch: z.array(z.object({ leaseId: BigStr, name: z.string(), minutesLeft: z.number(), band: Band })),
  lapsed: z.array(z.object({ leaseId: BigStr, name: z.string(), sharesReceived: z.number(), threshold: z.number(), revealed: z.boolean() })),
});

export const HealthSchema = z.object({
  ok: z.boolean(),
  indexerLagBlocks: z.number(),
  services: z.array(z.object({ name: z.string(), ok: z.boolean(), detail: z.string(), lastRunAt: z.string().nullable() })),
});

/** Shielded lender deposits (public facts) and the association sets built from them (docs/18 section 10). */
export const AssociationSchema = z.object({
  // Shielded deposits in leaf order, at most 5,000 per page: ask again with ?after=<next> while next is set.
  deposits: z.array(z.object({ commitment: z.string(), shares: z.string(), block: z.string(), leafIndex: z.number().int().optional() })),
  sets: z.array(z.object({ root: z.string(), leaves: z.array(z.string()), builtAt: z.string(), activeAt: z.string().nullable() })),
  next: z.number().int().nullable().optional(),
  // Last block the indexer has read; deposits after it are not in the list yet.
  indexedBlock: z.string().optional(),
});
export type Association = z.infer<typeof AssociationSchema>;

export const MetadataSchema = z.object({
  name: z.string().min(3).max(32),
  tagline: z.string().max(120),
  url: z.string().url().startsWith("https://").nullable(),
  // Agent logo: a square raster image made in the browser (PNG, WebP or JPEG as a data URL, 64 KB at most).
  // Stored with the metadata, so the owner's signature over the hash covers it. No third party storage.
  logo: z.string().max(65536).regex(/^data:image\/(png|webp|jpeg);base64,[A-Za-z0-9+/=]+$/).nullable().optional(),
});

export type System = z.infer<typeof SystemSchema>;
export type Price = z.infer<typeof PriceSchema>;
export type Asset = z.infer<typeof AssetSchema>;
export type Vault = z.infer<typeof VaultSchema>;
export type VaultPoint = z.infer<typeof VaultPointSchema>;
export type LeaseSummary = z.infer<typeof LeaseSummarySchema>;
export type LeaseDetail = z.infer<typeof LeaseDetailSchema>;
export type PrivateView = z.infer<typeof PrivateViewSchema>;
export type Batch = z.infer<typeof BatchSchema>;
export type Epoch = z.infer<typeof EpochSchema>;
export type ReelIn = z.infer<typeof ReelInSchema>;
export type Candidates = z.infer<typeof CandidatesSchema>;
export type Health = z.infer<typeof HealthSchema>;
export type Metadata = z.infer<typeof MetadataSchema>;

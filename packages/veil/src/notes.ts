// docs/18 sections 4 and 9. Field order is fixed; the circuits use the same order.
import { fromSigned } from "./field.js";
import { poseidon2 } from "./hash.js";

export const SLOTS = 32;

export type ScoreStats = {
  firstDay: number;
  activeDays: number;
  lastActiveDay: number;
  healthProofs: number;
  peakEquityUsd: bigint;
  maxDrawdownBps: number;
  equityStartUsd: bigint;
  equityNowUsd: bigint;
  netDepositsUsd: bigint;
  tradeCount: number;
  sessionBreaches: number;
  closedSessionUse: number;
};

export type AccountNote = {
  kind: 1;
  leaseId: bigint;
  leaseKeyHash: bigint;
  ownerKeyHash: bigint;
  operatorKeyHash: bigint;
  /** Upper bound on debt in USDG units (see DECISIONS.md). */
  debtCeiling: bigint;
  balances: bigint[];
  stats: ScoreStats;
  nonce: bigint;
  salt: bigint;
};

export type LenderNote = { kind: 2; ownerKeyHash: bigint; shares: bigint; salt: bigint };

export const emptyStats = (): ScoreStats => ({
  firstDay: 0,
  activeDays: 0,
  lastActiveDay: 0,
  healthProofs: 0,
  peakEquityUsd: 0n,
  maxDrawdownBps: 0,
  equityStartUsd: 0n,
  equityNowUsd: 0n,
  netDepositsUsd: 0n,
  tradeCount: 0,
  sessionBreaches: 0,
  closedSessionUse: 0,
});

export const statsFields = (s: ScoreStats): bigint[] => [
  BigInt(s.firstDay),
  BigInt(s.activeDays),
  BigInt(s.lastActiveDay),
  BigInt(s.healthProofs),
  s.peakEquityUsd,
  BigInt(s.maxDrawdownBps),
  s.equityStartUsd,
  s.equityNowUsd,
  fromSigned(s.netDepositsUsd),
  BigInt(s.tradeCount),
  BigInt(s.sessionBreaches),
  BigInt(s.closedSessionUse),
];

/** 1 kind + 4 ids + debt ceiling + SLOTS balances + 12 stats + nonce + salt (20 + SLOTS fields). Same as note.nr. */
export function accountFields(n: AccountNote): bigint[] {
  if (n.balances.length !== SLOTS) throw new Error(`balances must have ${SLOTS} slots`);
  return [1n, n.leaseId, n.leaseKeyHash, n.ownerKeyHash, n.operatorKeyHash, n.debtCeiling, ...n.balances, ...statsFields(n.stats), n.nonce, n.salt];
}

export const accountCommitment = (n: AccountNote): bigint => poseidon2(accountFields(n));
export const leaseKeyHash = (leaseSecret: bigint): bigint => poseidon2([leaseSecret]);
/** Salt chain: the next note salt is H(salt, nonce + 1). */
export const nextSalt = (n: AccountNote): bigint => poseidon2([n.salt, n.nonce + 1n]);
/** Debt ceiling with a 1% interest buffer, rounded up. */
export const debtCeilingOf = (debt: bigint): bigint => (debt * 10_100n + 9_999n) / 10_000n;

export type PendingTrade = { inner: bigint; batchId: bigint; assetIn: number; assetOut: number; amountIn: bigint; minOut: bigint };
export const pendingCommitment = (p: PendingTrade): bigint =>
  poseidon2([3n, p.inner, p.batchId, BigInt(p.assetIn), BigInt(p.assetOut), p.amountIn, p.minOut]);
export const pendingNullifier = (leaseSecret: bigint, innerNonce: bigint): bigint => poseidon2([leaseSecret, innerNonce, 3n]);
export const lenderCommitment = (n: LenderNote): bigint => poseidon2([2n, n.ownerKeyHash, n.shares, n.salt]);
export const accountNullifier = (leaseSecret: bigint, nonce: bigint): bigint => poseidon2([leaseSecret, nonce]);
export const lenderNullifier = (lenderSecret: bigint, salt: bigint): bigint => poseidon2([lenderSecret, salt]);

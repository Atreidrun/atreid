// docs/07 section 1. The indexer never stores keys or decrypted notes (only ciphertext as emitted).
// batch_trade has no Lease ID by design.
import { onchainTable, index } from "ponder";

export const lease = onchainTable("lease", (t) => ({
  leaseId: t.bigint().primaryKey(),
  ownerCommit: t.hex().notNull(),
  owner: t.hex().notNull(),
  status: t.text().notNull(), // active, lapsed, revealed, frozen, retired, cut
  tier: t.integer().notNull(),
  lastProofAt: t.bigint(),
  healthBand: t.integer(),
  createdAt: t.bigint().notNull(),
  metadataHash: t.hex(),
  graveyardReason: t.text(), // Lapsed, Lapsed and reeled in, Bad debt written off, Frozen by the guardian, Retired by owner
  graveyardAt: t.bigint(), // when the Lease entered the Graveyard
  openBlock: t.bigint(),
  openTx: t.hex(),
}));

// Lease lifecycle events with their time: lapsed, revealed, frozen, unfrozen, retired, cut, operator (a new operator).
export const leaseEvent = onchainTable("lease_event", (t) => ({
  id: t.text().primaryKey(),
  leaseId: t.bigint().notNull(),
  kind: t.text().notNull(),
  block: t.bigint().notNull(),
  ts: t.bigint().notNull(),
  tx: t.hex().notNull(),
}), (t) => ({ byLease: index().on(t.leaseId) }));

export const healthProof = onchainTable("health_proof", (t) => ({
  id: t.text().primaryKey(),
  leaseId: t.bigint().notNull(),
  band: t.integer().notNull(),
  priceEpoch: t.bigint().notNull(),
  block: t.bigint().notNull(),
  ts: t.bigint().notNull(),
  tx: t.hex().notNull(),
}), (t) => ({ byLease: index().on(t.leaseId) }));

export const loanEvent = onchainTable("loan_event", (t) => ({
  id: t.text().primaryKey(),
  leaseId: t.bigint().notNull(),
  kind: t.text().notNull(), // borrow, repay, writeoff
  amount: t.bigint().notNull(),
  tier: t.integer(),
  block: t.bigint().notNull(),
  ts: t.bigint().notNull(),
  tx: t.hex().notNull(),
}), (t) => ({ byLease: index().on(t.leaseId) }));

export const batch = onchainTable("batch", (t) => ({
  batchId: t.bigint().primaryKey(),
  status: t.text().notNull(), // open, settled, failed
  tradeCount: t.integer().notNull(),
  closedAt: t.bigint(),
  tx: t.hex(),
}));

export const batchFlow = onchainTable("batch_flow", (t) => ({
  id: t.text().primaryKey(),
  batchId: t.bigint().notNull(),
  slot: t.integer().notNull(),
  usdgIn: t.bigint().notNull(),
  assetIn: t.bigint().notNull(),
  buyClearingWad: t.bigint().notNull(),
  sellClearingWad: t.bigint().notNull(),
  failed: t.boolean().notNull(),
  tx: t.hex().notNull(),
}), (t) => ({ byBatch: index().on(t.batchId) }));

export const batchTrade = onchainTable("batch_trade", (t) => ({
  id: t.text().primaryKey(),
  batchId: t.bigint().notNull(),
  slot: t.integer().notNull(),
  buy: t.boolean().notNull(),
  amountIn: t.bigint().notNull(),
  minOut: t.bigint().notNull(),
}), (t) => ({ byBatch: index().on(t.batchId) }));

export const priceEpoch = onchainTable("price_epoch", (t) => ({
  epoch: t.bigint().primaryKey(),
  openedAt: t.bigint().notNull(),
  sessionState: t.integer().notNull(),
  prices: t.bigint().array().notNull(),
}));

export const reelIn = onchainTable("reel_in", (t) => ({
  id: t.text().primaryKey(),
  leaseId: t.bigint().notNull(),
  reeler: t.hex().notNull(),
  asset: t.hex().notNull(),
  usdgFirst: t.bigint().notNull(),
  repaid: t.bigint().notNull(),
  seized: t.bigint().notNull(),
  block: t.bigint().notNull(),
  ts: t.bigint().notNull(),
  tx: t.hex().notNull(),
}), (t) => ({ byLease: index().on(t.leaseId) }));

export const ownerFlow = onchainTable("owner_flow", (t) => ({
  id: t.text().primaryKey(),
  kind: t.text().notNull(), // fund, withdraw
  asset: t.hex(),
  amount: t.bigint().notNull(),
  leaseId: t.bigint(), // null for fund
  block: t.bigint().notNull(),
  ts: t.bigint().notNull(),
  tx: t.hex().notNull(),
}));

export const tierEvent = onchainTable("tier_event", (t) => ({
  id: t.text().primaryKey(),
  leaseId: t.bigint().notNull(),
  kind: t.text().notNull(), // proposed, applied, vetoed, downgraded
  from: t.integer(),
  to: t.integer().notNull(),
  effectiveAt: t.bigint(),
  block: t.bigint().notNull(),
  ts: t.bigint().notNull(),
  tx: t.hex().notNull(),
}), (t) => ({ byLease: index().on(t.leaseId) }));

export const noteCommitment = onchainTable("note_commitment", (t) => ({
  leafIndex: t.bigint().primaryKey(),
  commitment: t.bigint().notNull(),
  root: t.bigint().notNull(),
  ciphertext: t.hex().notNull(),
  block: t.bigint().notNull(),
  ts: t.bigint().notNull(),
  tx: t.hex().notNull(),
}), (t) => ({ byTx: index().on(t.tx) }));

export const nullifier = onchainTable("nullifier", (t) => ({
  nullifier: t.bigint().primaryKey(),
  block: t.bigint().notNull(),
  tx: t.hex().notNull(),
}));

export const lanternRequest = onchainTable("lantern_request", (t) => ({
  leaseId: t.bigint().primaryKey(),
  requestedAt: t.bigint().notNull(),
  sharesReceived: t.integer().notNull(),
  revealedAt: t.bigint(),
}));

export const vaultFlow = onchainTable("vault_flow", (t) => ({
  id: t.text().primaryKey(),
  kind: t.text().notNull(), // deposit, withdraw, shield, unshield
  address: t.hex().notNull(),
  assets: t.bigint().notNull(),
  shares: t.bigint().notNull(),
  block: t.bigint().notNull(),
  tx: t.hex().notNull(),
}));

// Association set roots the guardian published onchain (ShieldedPool.proposeAssociationRoot), usable from activeAt.
export const associationRoot = onchainTable("association_root", (t) => ({
  root: t.text().primaryKey(), // decimal string, as atreid_ops.association_set stores it
  activeAt: t.bigint().notNull(),
  block: t.bigint().notNull(),
  tx: t.hex().notNull(),
}));

export const systemEvent = onchainTable("system_event", (t) => ({
  id: t.text().primaryKey(),
  kind: t.text().notNull(),
  detail: t.text().notNull(),
  block: t.bigint().notNull(),
  tx: t.hex().notNull(),
}));

export const blob = onchainTable("blob", (t) => ({
  hash: t.hex().primaryKey(),
  json: t.text().notNull(),
}));

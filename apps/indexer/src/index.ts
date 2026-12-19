// Event handlers. One row per event; derived Lease fields updated in place.
import { ponder } from "ponder:registry";
import * as t from "ponder:schema";

const id = (e: { transaction: { hash: string }; log: { logIndex: number } }) => `${e.transaction.hash}-${e.log.logIndex}`;
type Ev = { transaction: { hash: `0x${string}` }; log: { logIndex: number }; block: { number: bigint; timestamp: bigint } };
// docs/01 section 4.7: frozen, written off, lapsed and retired Leases go to the Graveyard with a reason and a date.
const FROZEN = "Frozen by the guardian";
const WRITTEN_OFF = "Bad debt written off";
const leaseEvent = (context: any, event: Ev, leaseId: bigint, kind: string) =>
  context.db.insert(t.leaseEvent).values({ id: id(event), leaseId, kind, block: event.block.number, ts: event.block.timestamp, tx: event.transaction.hash });

// ---------- ShieldedPool ----------
ponder.on("ShieldedPool:NoteInserted", async ({ event, context }) => {
  await context.db.insert(t.noteCommitment).values({
    leafIndex: event.args.leafIndex, commitment: event.args.commitment, root: event.args.root,
    ciphertext: event.args.ciphertext, block: event.block.number, ts: event.block.timestamp, tx: event.transaction.hash,
  });
});

ponder.on("ShieldedPool:NullifierSpent", async ({ event, context }) => {
  await context.db.insert(t.nullifier).values({ nullifier: event.args.nullifier, block: event.block.number, tx: event.transaction.hash });
});

ponder.on("ShieldedPool:Funded", async ({ event, context }) => {
  await context.db.insert(t.ownerFlow).values({ id: id(event), kind: "fund", asset: null, amount: event.args.amount, leaseId: null, block: event.block.number, ts: event.block.timestamp, tx: event.transaction.hash });
});

ponder.on("ShieldedPool:TradeLocked", async ({ event, context }) => {
  const a = event.args;
  const buy = a.slotIn === 0;
  // No Lease ID here, by design (V2).
  await context.db.insert(t.batchTrade).values({ id: id(event), batchId: a.batchId, slot: buy ? a.slotOut : a.slotIn, buy, amountIn: a.amountIn, minOut: a.minOut });
  await context.db.insert(t.batch).values({ batchId: a.batchId, status: "open", tradeCount: 1 }).onConflictDoUpdate((row) => ({ tradeCount: row.tradeCount + 1 }));
});

ponder.on("ShieldedPool:Withdrawn", async ({ event, context }) => {
  await context.db.insert(t.ownerFlow).values({ id: id(event), kind: "withdraw", asset: event.args.asset, amount: event.args.amount, leaseId: event.args.leaseId, block: event.block.number, ts: event.block.timestamp, tx: event.transaction.hash });
});

ponder.on("ShieldedPool:ReeledIn", async ({ event, context }) => {
  const a = event.args;
  await context.db.insert(t.reelIn).values({ id: id(event), leaseId: a.leaseId, reeler: a.reeler, asset: a.asset, usdgFirst: a.usdgFirst, repaid: a.repay, seized: a.seize, block: event.block.number, ts: event.block.timestamp, tx: event.transaction.hash });
  // A write-off in the same transaction comes first (the vault emits it before ReeledIn) and keeps its reason.
  const l = await context.db.find(t.lease, { leaseId: a.leaseId });
  if (l && l.graveyardReason !== WRITTEN_OFF) await context.db.update(t.lease, { leaseId: a.leaseId }).set({ graveyardReason: "Lapsed and reeled in", graveyardAt: l.graveyardAt ?? event.block.timestamp });
});

ponder.on("ShieldedPool:OperatorChanged", async ({ event, context }) => {
  await leaseEvent(context, event, event.args.leaseId, event.args.cut ? "cut" : "operator");
  if (event.args.cut) await context.db.update(t.lease, { leaseId: event.args.leaseId }).set({ status: "cut" });
  else {
    // A new operator after a cut makes the Lease active again; frozen or lapsed stay as they are.
    const l = await context.db.find(t.lease, { leaseId: event.args.leaseId });
    if (l?.status === "cut") await context.db.update(t.lease, { leaseId: event.args.leaseId }).set({ status: "active" });
  }
});

ponder.on("ShieldedPool:ShieldedDeposit", async ({ event, context }) => {
  await context.db.insert(t.vaultFlow).values({ id: id(event), kind: "shield", address: event.transaction.from, assets: event.args.amount, shares: event.args.shares, block: event.block.number, tx: event.transaction.hash });
});

ponder.on("ShieldedPool:AssociationRootProposed", async ({ event, context }) => {
  await context.db.insert(t.associationRoot).values({ root: event.args.root.toString(), activeAt: event.args.activeAt, block: event.block.number, tx: event.transaction.hash });
});

ponder.on("ShieldedPool:Unshielded", async ({ event, context }) => {
  await context.db.insert(t.vaultFlow).values({ id: id(event), kind: "unshield", address: event.args.recipient, assets: event.args.assets, shares: event.args.shares, block: event.block.number, tx: event.transaction.hash });
});

// ---------- LeaseRegistry ----------
ponder.on("LeaseRegistry:LeaseOpened", async ({ event, context }) => {
  const a = event.args;
  await context.db.insert(t.lease).values({
    leaseId: a.leaseId, ownerCommit: `0x${a.ownerKeyHash.toString(16).padStart(64, "0")}`, owner: a.owner,
    status: "active", tier: 0, createdAt: event.block.timestamp, lastProofAt: event.block.timestamp,
    openBlock: event.block.number, openTx: event.transaction.hash,
  });
});

ponder.on("LeaseRegistry:HealthProven", async ({ event, context }) => {
  const a = event.args;
  await context.db.insert(t.healthProof).values({ id: id(event), leaseId: a.leaseId, band: a.band, priceEpoch: a.epoch, block: event.block.number, ts: event.block.timestamp, tx: event.transaction.hash });
  await context.db.update(t.lease, { leaseId: a.leaseId }).set({ lastProofAt: event.block.timestamp, healthBand: a.band });
});

ponder.on("LeaseRegistry:LeaseLapsed", async ({ event, context }) => {
  await leaseEvent(context, event, event.args.leaseId, "lapsed");
  await context.db.update(t.lease, { leaseId: event.args.leaseId }).set({ status: "lapsed", tier: 0, graveyardReason: "Lapsed", graveyardAt: event.block.timestamp });
});

ponder.on("LeaseRegistry:EscapeRevealed", async ({ event, context }) => {
  // The revealed keys stay onchain only; the indexer stores the event time, never the keys.
  await leaseEvent(context, event, event.args.leaseId, "revealed");
  await context.db.update(t.lease, { leaseId: event.args.leaseId }).set({ status: "revealed" });
  await context.db.update(t.lanternRequest, { leaseId: event.args.leaseId }).set({ revealedAt: event.block.timestamp });
});

ponder.on("LeaseRegistry:LeaseFrozen", async ({ event, context }) => {
  const leaseId = event.args.leaseId;
  await leaseEvent(context, event, leaseId, event.args.frozen ? "frozen" : "unfrozen");
  if (event.args.frozen) await context.db.update(t.lease, { leaseId }).set({ status: "frozen", graveyardReason: FROZEN, graveyardAt: event.block.timestamp });
  else {
    // Unfrozen: back on the Line, unless something else put it in the Graveyard meanwhile.
    const l = await context.db.find(t.lease, { leaseId });
    const back = !l?.graveyardReason || l.graveyardReason === FROZEN;
    await context.db.update(t.lease, { leaseId }).set(back ? { status: "active", graveyardReason: null, graveyardAt: null } : { status: "active" });
  }
});

ponder.on("LeaseRegistry:LeaseRetired", async ({ event, context }) => {
  await leaseEvent(context, event, event.args.leaseId, "retired");
  await context.db.update(t.lease, { leaseId: event.args.leaseId }).set({ status: "retired", graveyardReason: "Retired by owner", graveyardAt: event.block.timestamp });
});

// ---------- AnchorVault ----------
const loan = (kind: string) => async ({ event, context }: { event: any; context: any }) => {
  await context.db.insert(t.loanEvent).values({
    id: id(event), leaseId: event.args.leaseId, kind, amount: event.args.amount ?? event.args.debt,
    tier: event.args.tier ?? null, block: event.block.number, ts: event.block.timestamp, tx: event.transaction.hash,
  });
};
ponder.on("AnchorVault:Borrowed", loan("borrow"));
ponder.on("AnchorVault:Repaid", loan("repay"));
ponder.on("AnchorVault:WrittenOff", async ({ event, context }) => {
  await loan("writeoff")({ event, context });
  await context.db.update(t.lease, { leaseId: event.args.leaseId }).set({ graveyardReason: WRITTEN_OFF, graveyardAt: event.block.timestamp });
});

ponder.on("AnchorVault:Deposit", async ({ event, context }) => {
  await context.db.insert(t.vaultFlow).values({ id: id(event), kind: "deposit", address: event.args.owner, assets: event.args.assets, shares: event.args.shares, block: event.block.number, tx: event.transaction.hash });
});

ponder.on("AnchorVault:Withdraw", async ({ event, context }) => {
  await context.db.insert(t.vaultFlow).values({ id: id(event), kind: "withdraw", address: event.args.owner, assets: event.args.assets, shares: event.args.shares, block: event.block.number, tx: event.transaction.hash });
});

// ---------- BatchSettler ----------
ponder.on("BatchSettler:AssetSettled", async ({ event, context }) => {
  const a = event.args;
  await context.db.insert(t.batchFlow).values({ id: id(event), batchId: a.batchId, slot: a.slot, usdgIn: a.usdgIn, assetIn: a.assetIn, buyClearingWad: a.buyClearingWad, sellClearingWad: a.sellClearingWad, failed: false, tx: event.transaction.hash });
});

ponder.on("BatchSettler:AssetFailed", async ({ event, context }) => {
  const a = event.args;
  await context.db.insert(t.batchFlow).values({ id: id(event), batchId: a.batchId, slot: a.slot, usdgIn: 0n, assetIn: 0n, buyClearingWad: 0n, sellClearingWad: 0n, failed: true, tx: event.transaction.hash });
});

ponder.on("BatchSettler:BatchSettled", async ({ event, context }) => {
  await context.db
    .insert(t.batch).values({ batchId: event.args.batchId, status: "settled", tradeCount: 0, closedAt: event.block.timestamp, tx: event.transaction.hash })
    .onConflictDoUpdate({ status: "settled", closedAt: event.block.timestamp, tx: event.transaction.hash });
});

// ---------- PriceEpochs ----------
ponder.on("PriceEpochs:EpochOpened", async ({ event, context }) => {
  const a = event.args;
  await context.db.insert(t.priceEpoch).values({ epoch: a.epoch, openedAt: a.openedAt, sessionState: a.sessionState, prices: [...a.prices] });
});

// ---------- LanternRegistry ----------
ponder.on("LanternRegistry:DecryptRequested", async ({ event, context }) => {
  await context.db.insert(t.lanternRequest).values({ leaseId: event.args.leaseId, requestedAt: event.block.timestamp, sharesReceived: 0 });
});

ponder.on("LanternRegistry:DecryptionShare", async ({ event, context }) => {
  await context.db.update(t.lanternRequest, { leaseId: event.args.leaseId }).set((row) => ({ sharesReceived: row.sharesReceived + 1 }));
});

// ---------- CreditRegistry ----------
const tier = (kind: string) => async ({ event, context }: { event: any; context: any }) => {
  const a = event.args;
  await context.db.insert(t.tierEvent).values({ id: id(event), leaseId: a.leaseId, kind, from: a.from ?? null, to: Number(a.to ?? 0), effectiveAt: a.effectiveAt ?? null, block: event.block.number, ts: event.block.timestamp, tx: event.transaction.hash });
  if (kind === "applied" || kind === "downgraded") await context.db.update(t.lease, { leaseId: a.leaseId }).set({ tier: Number(a.to) });
};
ponder.on("CreditRegistry:TierProposed", tier("proposed"));
ponder.on("CreditRegistry:TierApplied", tier("applied"));
ponder.on("CreditRegistry:TierVetoed", tier("vetoed"));
ponder.on("CreditRegistry:TierDowngraded", tier("downgraded"));

// ---------- AtreidConfig ----------
ponder.on("AtreidConfig:Paused", async ({ event, context }) => {
  await context.db.insert(t.systemEvent).values({ id: id(event), kind: "pause", detail: `flag ${event.args.flag}`, block: event.block.number, tx: event.transaction.hash });
});
ponder.on("AtreidConfig:Unpaused", async ({ event, context }) => {
  await context.db.insert(t.systemEvent).values({ id: id(event), kind: "unpause", detail: `flag ${event.args.flag}`, block: event.block.number, tx: event.transaction.hash });
});

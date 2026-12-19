// Pure keeper decisions, unit tested without a chain.

export type Window = { openTs: bigint; closeTs: bigint };

/** docs/07 job 1: load windows when the last onchain window is under 21 days out, up to 30 days ahead.
 *  Contract rules: strictly after the last window, and more than 1 hour in the future. */
export function windowsToLoad(all: { openUtc: string; closeUtc: string }[], lastCloseTs: bigint, nowTs: bigint): Window[] {
  const DAY = 86_400n;
  if (lastCloseTs > nowTs + 21n * DAY) return [];
  return all
    .map((s) => ({ openTs: BigInt(Date.parse(s.openUtc) / 1000), closeTs: BigInt(Date.parse(s.closeUtc) / 1000) }))
    .filter((w) => w.openTs > lastCloseTs && w.openTs > nowTs + 3600n && w.openTs <= nowTs + 30n * DAY);
}

/** docs/07 job 3: every batch before the current one that has trades and is not settled. */
export function batchesToSettle(current: bigint, open: { batchId: bigint; settled: boolean; trades: number }[]): bigint[] {
  return open.filter((b) => b.batchId < current && !b.settled && b.trades > 0).map((b) => b.batchId);
}

/** docs/07 job 4. `deadline` is type(uint64).max when there is none. */
export const isPastDeadline = (deadline: bigint, nowTs: bigint) => deadline !== 2n ** 64n - 1n && nowTs > deadline;

/** docs/07 job 5: execute only if simulation succeeded and the gain after gas is positive. */
export function reelWorthIt(sim: { ok: boolean; seizeValueUsd: bigint; repayUsd: bigint; gasCostUsd: bigint }): boolean {
  if (!sim.ok) return false;
  return sim.seizeValueUsd > sim.repayUsd + sim.gasCostUsd;
}

/** The prover returns bigints as decimal strings. Restores the reelIn arguments for viem. */
export function reviveReelPlan(raw: { args: [Record<string, string | number | boolean>, string]; seizeValueUsd: string; repayUsd: string; gasCostUsd: string }) {
  const [a, proof] = raw.args;
  const big = (k: string) => BigInt(a[k] as string);
  const args = [{
    leaseId: big("leaseId"), root: big("root"), nullifier: big("nullifier"), remainingCommitment: big("remainingCommitment"),
    debt: big("debt"), usdgFirst: big("usdgFirst"), repayRequested: big("repayRequested"), repay: big("repay"),
    seizeSlot: Number(a.seizeSlot), seize: big("seize"), emptied: a.emptied === true || a.emptied === "true",
    priceEpoch: big("priceEpoch"), minSeize: big("minSeize"), ciphertext: a.ciphertext as `0x${string}`,
  }, proof as `0x${string}`] as const;
  return { args, seizeValueUsd: raw.seizeValueUsd, repayUsd: raw.repayUsd, gasCostUsd: raw.gasCostUsd };
}

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"; // Transfer(address,address,uint256)
type Log = { address: string; topics: readonly string[]; data: string; logIndex: number | null };
const topicAddr = (t: string | undefined) => (t && t.length === 66 ? `0x${t.slice(26)}`.toLowerCase() : undefined);

/**
 * The depositor of a shielded deposit: the `from` of the USDG Transfer into the pool for `amount` that comes last before
 * the ShieldedDeposit log in the same transaction (ShieldedPool.shieldDeposit pulls the amount from msg.sender). This
 * is the screened address, not the transaction sender, which is a bundler or relayer for smart accounts.
 */
export function depositorOf(logs: readonly Log[], usdg: string, pool: string, amount: bigint, shieldLogIndex: number): string | undefined {
  let found: string | undefined;
  for (const l of [...logs].sort((a, b) => (a.logIndex ?? 0) - (b.logIndex ?? 0))) {
    if ((l.logIndex ?? 0) >= shieldLogIndex) break;
    if (l.address.toLowerCase() !== usdg.toLowerCase() || l.topics[0]?.toLowerCase() !== TRANSFER_TOPIC) continue;
    if (topicAddr(l.topics[2]) !== pool.toLowerCase() || l.data === "0x" || BigInt(l.data) !== amount) continue;
    found = topicAddr(l.topics[1]);
  }
  return found;
}

/** Association set leaves: shielded deposit commitments in chain order, deposits from sanctioned senders left out. */
export function buildAssociation(shields: { commitment: bigint; from: string; block: bigint; logIndex: number }[], sanctioned: Set<string>) {
  const sorted = [...shields].sort((a, b) => (a.block === b.block ? a.logIndex - b.logIndex : a.block < b.block ? -1 : 1));
  const leaves = sorted.filter((s) => !sanctioned.has(s.from.toLowerCase())).map((s) => s.commitment);
  return { leaves, excluded: sorted.length - leaves.length };
}

// Builds a reel-in for a lapsed, revealed Lease (docs/05 section 4, docs/18 section 7.2):
// scan with the revealed view key, pick the most valuable seizable asset, compute repay and seize
// exactly as the reel circuit does, prove, and return the reelIn call plus the gain estimate.
// Only public data is used: after a reveal the Lease secret and view key are onchain.
import { createPublicClient, http, encodeAbiParameters, type Address, type PublicClient } from "viem";
import { leaseRegistryAbi, anchorVaultAbi, shieldedPoolAbi, reel, risk, assetValue, debtUsd } from "@atreid/shared";
import { readSnapshot, decodeAccount, successor, noteWitness, pathWitness, fetchNoteRows, type Addresses, type Snapshot } from "@atreid/sdk";
import { MerkleTree, scan, accountCommitment, accountFields, accountNullifier, debtCeilingOf, paramsHashOf, mul, G, encrypt, type Ciphertext, type AccountNote } from "@atreid/veil";
import { prove } from "./circuits.js";

export type ReelPlan = { args: readonly unknown[]; seizeValueUsd: string; repayUsd: string; gasCostUsd: string };
/** `client` and `fetchImpl` are for tests; the server passes only the URLs and addresses. */
export type ReelCfg = { rpcUrl: string; apiUrl: string; addresses: Addresses; client?: PublicClient; fetchImpl?: typeof fetch };

/** Everything the reel witness needs, read from the chain and the note list. */
export type ReelState = {
  leaseId: bigint;
  leaseSecret: bigint;
  viewKey: bigint;
  note: { n: AccountNote; leafIndex: number };
  tree: MerkleTree;
  /** Stated debt: live debt plus half the pool's 0.01% tolerance. */
  debt: bigint;
  snap: Pick<Snapshot, "params" | "paramsFields" | "market" | "epochId">;
};

/** Stated debt: live plus half the pool's 0.01% tolerance, so it still holds a few blocks later. */
export const statedDebt = (live: bigint) => live + live / 20_000n;

/**
 * The reel witness and the reelIn call without its proof. Pure: the same integer math as the reel circuit.
 * Null when debt is left after the Lease's own USDG and no asset with a fresh price can be seized.
 */
export function buildReel(s: ReelState) {
  const { snap, debt } = s;
  const f = snap.paramsFields;
  const p = snap.market.prices;
  const dec = snap.params.decimals;
  const b = [...s.note.n.balances];
  const u = b[0] < debt ? b[0] : debt; // the Lease's own USDG repays first, no bonus
  b[0] -= u;
  const debt1 = debt - u;

  let seizeSlot = 1;
  let repayAmt = 0n;
  let seize = 0n;
  if (debt1 > 0n) {
    let best = -1;
    let bestV = 0n;
    for (let i = 1; i < b.length; i++) {
      if (b[i] === 0n || p[i] === 0n) continue;
      const v = assetValue(b[i], p[i], dec[i]);
      if (v > bestV) [best, bestV] = [i, v];
    }
    if (best < 0) return null;
    seizeSlot = best;
    const lt = snap.params.enabled.map((e, i) => (!e || snap.market.closedAfterGrace ? snap.params.ltClosedBps[i] : snap.params.ltOpenBps[i]));
    const values = b.map((x, i) => (x === 0n ? 0n : assetValue(x, p[i], dec[i])));
    const dUsd = debtUsd(debt1, p[0], dec[0]);
    const r = risk({ values, ltvBps: lt.map(() => 0n), ltBps: lt, debtUsd: dUsd });
    const out = reel(
      { fullCloseTensionWad: f[3], dustUsd: f[4], closeFactorBps: f[2], reelBonusBps: f[7 + seizeSlot * 9 + 7] },
      r.tensionWad, debt1, dUsd, debt1, p[0], dec[0], p[seizeSlot], dec[seizeSlot], b[seizeSlot],
    );
    repayAmt = out.repay;
    seize = out.seize;
    b[seizeSlot] -= seize;
  }
  const emptied = b.every((x) => x === 0n);
  const next = successor(s.note.n);
  next.balances = b;
  next.debtCeiling = debtCeilingOf(debt1 - repayAmt);
  const path = s.tree.path(s.note.leafIndex);
  const root = s.tree.root();
  const nullifier = accountNullifier(s.leaseSecret, s.note.n.nonce);
  const inputs = {
    lease_id: s.leaseId.toString(), root: root.toString(), nullifier: nullifier.toString(),
    remaining_commitment: accountCommitment(next).toString(), debt: debt.toString(), usdg_repaid_first: u.toString(),
    repay_requested: debt1.toString(), repay: repayAmt.toString(), seize_slot: String(seizeSlot), seize: seize.toString(),
    emptied, price_epoch: snap.epochId.toString(), prices: p.map(String), closed_after_grace: snap.market.closedAfterGrace,
    // Two level hash, as RiskEngine.paramsHash() and params.nr assert_hash compute it.
    params_hash: paramsHashOf(f).toString(), old: noteWitness(s.note.n), new: noteWitness(next),
    lease_secret: s.leaseSecret.toString(), ...pathWitness(path),
    params: { f: f.map(String) },
  };
  // What is left still belongs to the owner: encrypt the remaining note to the Lease view key.
  const e = encrypt(accountFields(next), mul(s.viewKey, G));
  const ciphertext = encodeAbiParameters([{ type: "uint256[2]" }, { type: "uint256[]" }, { type: "uint256" }], [[e.ephemeral.x, e.ephemeral.y], e.data, e.tag]);
  const call = {
    leaseId: s.leaseId, root, nullifier, remainingCommitment: accountCommitment(next), debt, usdgFirst: u, repayRequested: debt1,
    repay: repayAmt, seizeSlot, seize, emptied, priceEpoch: snap.epochId, minSeize: (seize * 995n) / 1000n, ciphertext,
  };
  return {
    inputs, call,
    seizeValueUsd: seize === 0n ? 0n : assetValue(seize, p[seizeSlot], dec[seizeSlot]),
    repayUsd: debtUsd(repayAmt, p[0], dec[0]),
  };
}

export async function planReel(cfg: ReelCfg, leaseId: bigint): Promise<ReelPlan | null> {
  const pub = cfg.client ?? (createPublicClient({ transport: http(cfg.rpcUrl) }) as PublicClient);
  const A = cfg.addresses;
  const read = <T>(address: Address, abi: unknown, functionName: string, args: unknown[]) =>
    pub.readContract({ address, abi: abi as never, functionName: functionName as never, args: args as never }) as Promise<T>;

  const l = await read<{ status: number; revealed: boolean; leaseSecret: bigint; viewKey: bigint }>(A.leases, leaseRegistryAbi, "lease", [leaseId]);
  if (l.status !== 3 || !l.revealed) return null;
  const live = await read<bigint>(A.vault, anchorVaultAbi, "debtOf", [leaseId]);
  if (live === 0n) return null;

  // Every page of the note list (one page stops at 5,000 leaves; a partial tree gives a root the pool does not know).
  const events = await fetchNoteRows(cfg.apiUrl, undefined, cfg.fetchImpl);
  const withCt = events.filter((e) => e.ciphertext).map((e) => {
    const c = e.ciphertext!;
    const ct: Ciphertext = { ephemeral: { x: BigInt(c.ephemeral.x), y: BigInt(c.ephemeral.y) }, data: c.data.map(BigInt), tag: BigInt(c.tag) };
    return { leafIndex: e.leafIndex, commitment: BigInt(e.commitment), blockNumber: BigInt(e.blockNumber), ciphertext: ct };
  });
  let note: { n: AccountNote; leafIndex: number } | undefined;
  for (const f of scan(withCt, l.viewKey)) {
    const n = decodeAccount(f.plaintext);
    if (!n || n.leaseId !== leaseId || accountCommitment(n) !== f.commitment) continue;
    const spent = await read<boolean>(A.pool, shieldedPoolAbi, "nullifierUsed", [accountNullifier(l.leaseSecret, n.nonce)]);
    if (!spent && (!note || n.nonce > note.n.nonce)) note = { n, leafIndex: f.leafIndex };
  }
  if (!note) return null;
  // The tree is built only once there is a note to spend.
  const tree = new MerkleTree();
  for (const e of events) tree.insert(BigInt(e.commitment));

  const snap = await readSnapshot(pub, A);
  const built = buildReel({ leaseId, leaseSecret: l.leaseSecret, viewKey: l.viewKey, note, tree, debt: statedDebt(live), snap });
  if (!built) return null;
  const { proof } = await prove("reel", built.inputs);
  return {
    args: [built.call, proof] as const,
    seizeValueUsd: String(built.seizeValueUsd),
    repayUsd: String(built.repayUsd),
    // Gas in USD is configured, not guessed from a price feed: REEL_GAS_USD_WAD, default 5 USD.
    gasCostUsd: process.env.REEL_GAS_USD_WAD ?? String(5n * 10n ** 18n),
  };
}

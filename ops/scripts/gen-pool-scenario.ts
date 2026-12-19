// End-to-end scenario through ShieldedPool with real proofs (see contracts/test/veil/PoolScenario.t.sol).
// Test secrets only. Reads contracts/test/fixtures/scenario/state.json (and debt.json once it exists),
// simulates the note tree with the same insert order as the pool, and writes:
//   - contracts/test/fixtures/scenario/stage1.json, or steps.json once debt.json exists
//   - packages/circuits/<circuit>/Prover_sNN.toml for every proof step
//   - packages/circuits/scenario.txt: "sNN circuit" per proof, for the Railway circuits job
import { readFileSync, writeFileSync, existsSync, readdirSync, unlinkSync } from "node:fs";
import {
  deriveVeilKeys, deriveLeaseKeys, leaseKeyHash, poseidon2, encrypt, accountCommitment, accountNullifier, emptyStats,
  mul, G, keyHash, MerkleTree, debtCeilingOf, pendingCommitment, pendingNullifier, lenderCommitment, lenderNullifier,
  SLOTS, paramsHashOf, type AccountNote,
} from "../../packages/veil/src/index.js";

/** A SLOTS long array: the given values first, zeros after. */
const pad = <T extends bigint>(xs: T[]): bigint[] => [...xs, ...Array(SLOTS - xs.length).fill(0n)];
import { noteWitness, pathWitness, successor } from "../../packages/sdk/src/notes.js";
import { onFlow, onTrade, onHealthProof } from "../../packages/sdk/src/stats.js";
import { quoteTrade, quoteBorrow, liquidationRisk, healthBand, type ChainParams, type Market } from "../../packages/sdk/src/quote.js";
import { assetValue, debtUsd, risk, reel } from "../../packages/shared/src/math.js";

const FIX = new URL("../../contracts/test/fixtures/scenario/", import.meta.url);
const CIRC = new URL("../../packages/circuits/", import.meta.url);
const WAD = 10n ** 18n;
const DAY = 86_400n;
const s = (x: bigint | number) => x.toString();

const state = JSON.parse(readFileSync(new URL("state.json", FIX), "utf8"));
const debtDump = existsSync(new URL("debt.json", FIX)) ? JSON.parse(readFileSync(new URL("debt.json", FIX), "utf8")) : null;
const fields: bigint[] = state.paramsFields.map(BigInt);
const paramsHash = paramsHashOf(fields);
if (paramsHash !== BigInt(state.paramsHash)) throw new Error("params hash differs from the chain");
const params = { f: fields.map(s) };
const t0 = BigInt(state.t0);
const tierDelay = BigInt(state.tierDelay);
const epochMoveBps = BigInt(state.epochMoveBps);

// ---------- chain view (epoch 0: no calendar windows, so CLOSED and stale) ----------
const prices = pad([WAD, 180n * WAD]);
const slot = (i: number, k: number) => fields[7 + i * 9 + k];
const chain: ChainParams = {
  decimals: Array.from({ length: SLOTS }, (_, i) => i).map((i) => Number(slot(i, 2)) || 18),
  enabled: Array.from({ length: SLOTS }, (_, i) => i).map((i) => slot(i, 1) === 1n),
  ltvOpenBps: Array.from({ length: SLOTS }, (_, i) => i).map((i) => slot(i, 3)), ltvClosedBps: Array.from({ length: SLOTS }, (_, i) => i).map((i) => slot(i, 4)),
  ltOpenBps: Array.from({ length: SLOTS }, (_, i) => i).map((i) => slot(i, 5)), ltClosedBps: Array.from({ length: SLOTS }, (_, i) => i).map((i) => slot(i, 6)),
  maxExposureUsd: Array.from({ length: SLOTS }, (_, i) => i).map((i) => slot(i, 8)), minEquityBps: fields[0], maxSlippageBps: fields[1], epochMoveBps,
};
const market: Market = { prices, sessionOpen: false, closedAfterGrace: true };
const pricePub = { price_epoch: "0", prices: prices.map(s), epoch_move_bps: s(epochMoveBps), params_hash: s(paramsHash), params };

// ---------- keys (test only) ----------
const keys = deriveVeilKeys(`0x${"11".repeat(65)}`);
const lease1 = deriveLeaseKeys(keys, 0);
const lease2 = deriveLeaseKeys(keys, 1);
const lantern = mul(7n, G);
const opKeyHash = keyHash(mul(13n, G));
const lenderSecret = 31n;
const lenderKeyHash = keyHash(mul(lenderSecret, G));

// ---------- TOML ----------
type V = string | boolean | V[] | { [k: string]: V };
function toml(o: Record<string, V>): string {
  const scalar = (v: V): string => (typeof v === "boolean" ? String(v) : Array.isArray(v) ? `[${v.map(scalar).join(", ")}]` : `"${v}"`);
  const out: string[] = [];
  const tables: [string, Record<string, V>][] = [];
  const walk = (prefix: string, obj: Record<string, V>, lines: string[]) => {
    for (const [k, v] of Object.entries(obj)) {
      if (v !== null && typeof v === "object" && !Array.isArray(v)) tables.push([prefix ? `${prefix}.${k}` : k, v]);
      else lines.push(`${k} = ${scalar(v)}`);
    }
  };
  walk("", o, out);
  while (tables.length) {
    const [name, obj] = tables.shift()!;
    const lines: string[] = [];
    walk(name, obj, lines);
    out.push("", `[${name}]`, ...lines);
  }
  return out.join("\n") + "\n";
}

// ---------- scenario state ----------
const tree = new MerkleTree();
const steps: Record<string, string>[] = [];
const manifest: string[] = [];
let proofN = 0;
const nw = (n: AccountNote) => noteWitness(n) as unknown as V;

function proofStep(circuit: string, kind: string, time: bigint, inputs: Record<string, V>, args: Record<string, bigint | number | string>) {
  const id = `s${String(++proofN).padStart(2, "0")}`;
  writeFileSync(new URL(`${circuit}/Prover_${id}.toml`, CIRC), toml(inputs));
  manifest.push(`${id} ${circuit}`);
  steps.push({ id, kind, time: s(time), ...Object.fromEntries(Object.entries(args).map(([k, v]) => [k, String(v)])) });
}
function plainStep(kind: string, time: bigint, args: Record<string, bigint | number | string>) {
  steps.push({ kind, time: s(time), ...Object.fromEntries(Object.entries(args).map(([k, v]) => [k, String(v)])) });
}

let cur: { n: AccountNote; leaf: number } = undefined as never;
/** Spend the current note of lease 1: root, nullifier and witness pieces at this moment. */
function spend(ownerOnly = false) {
  const path = pathWitness(tree.path(cur.leaf));
  const base = { old: nw(cur.n), lease_secret: s(lease1.leaseSecret), ...path } as Record<string, V>;
  const signer: Record<string, V> = ownerOnly ? { owner_secret: s(keys.spendingKey) } : { signer_secret: s(keys.spendingKey), role: "0" };
  const w: Record<string, V> = { ...base, ...signer };
  return { root: tree.root(), nullifier: accountNullifier(lease1.leaseSecret, cur.n.nonce), w };
}
function insertNext(n: AccountNote) {
  cur = { n, leaf: tree.insert(accountCommitment(n)) };
}
const leaseArgs = (b: { root: bigint; nullifier: bigint }, next: AccountNote) => ({
  leaseId: 1n, root: b.root, nullifier: b.nullifier, newCommitment: accountCommitment(next), priceEpoch: 0n,
});

function openLease(id: bigint, lk: { leaseSecret: bigint; viewKey: bigint }, r: bigint, salt: bigint, time: bigint) {
  const esc = encrypt([lk.leaseSecret, lk.viewKey], lantern, r);
  const lkh = leaseKeyHash(lk.leaseSecret);
  const vkh = poseidon2([lk.viewKey]);
  const n0: AccountNote = {
    kind: 1, leaseId: id, leaseKeyHash: lkh, ownerKeyHash: keys.ownerKeyHash, operatorKeyHash: opKeyHash, debtCeiling: 0n,
    balances: pad([]), stats: emptyStats(), nonce: 0n, salt,
  };
  const c = accountCommitment(n0);
  proofStep("lease_open", "open", time, {
    lease_id: s(id), lease_key_hash_pub: s(lkh), owner_key_hash: s(keys.ownerKeyHash), operator_key_hash: s(opKeyHash),
    view_key_hash: s(vkh), lantern_x: s(lantern.x), lantern_y: s(lantern.y), commitment: s(c),
    owner_secret: s(keys.spendingKey), lease_secret: s(lk.leaseSecret), view_key: s(lk.viewKey), escape_r: s(r), salt: s(salt),
    escape: { ephemeral_x: s(esc.ephemeral.x), ephemeral_y: s(esc.ephemeral.y), data: esc.data.map(s), tag: s(esc.tag) },
  }, {
    leaseId: id, ownerKeyHash: keys.ownerKeyHash, operatorKeyHash: opKeyHash, leaseKeyHash: lkh, viewKeyHash: vkh,
    escape0: esc.ephemeral.x, escape1: esc.ephemeral.y, escape2: esc.data[0], escape3: esc.data[1], escape4: esc.tag, commitment: c,
  });
  return n0;
}

function health(time: bigint, debt: bigint) {
  const b = spend();
  const r = liquidationRisk(chain, market, cur.n.balances, debt);
  const band = healthBand(r.tensionWad);
  const day = Number(time / DAY);
  const dUsd = debtUsd(debt, prices[0], 6);
  const eq = r.collateralUsd > dUsd ? r.collateralUsd - dUsd : 0n;
  const next = successor(cur.n);
  next.debtCeiling = debtCeilingOf(debt);
  next.stats = onHealthProof(cur.n.stats, day, eq, band, debt !== 0n);
  proofStep("health", "health", time, {
    lease_id: "1", root: s(b.root), nullifier: s(b.nullifier), new_commitment: s(accountCommitment(next)),
    session_closed: true, closed_after_grace: true, debt: s(debt), band: s(band), day: s(day), ...pricePub, new: nw(next), ...b.w,
  }, { ...leaseArgs(b, next), debt, band });
  insertNext(next);
}

// ---------- timeline ----------
const H = (k: bigint) => t0 + k * 2n * DAY + 3600n;
const tUnshield = t0 + 2n * DAY + 7200n;
const tTier = t0 + 14n * DAY + 7200n;
const tApply = tTier + tierDelay;
const tSettle = tApply + 60n;
const tH2 = tSettle + 3600n;
const tLapse = tH2 + 12n * 3600n + 1n;

// Lender shielded deposit at t0, with an association set that holds it.
const shares = BigInt(state.sharesFor1000);
const lenderC = lenderCommitment({ kind: 2, ownerKeyHash: lenderKeyHash, shares, salt: 55n });
const lenderLeaf = tree.insert(lenderC);
const assoc = new MerkleTree();
const assocLeaf = assoc.insert(lenderC);
plainStep("shield", t0, { amount: 1_000_000_000n, ownerKeyHash: lenderKeyHash, salt: 55n, commitment: lenderC, assocRoot: assoc.root() });

// Lease 1.
const n0 = openLease(1n, lease1, 5n, 9n, t0);
insertNext(n0);

{ // fund 1,000 USDG
  const b = spend();
  const next = successor(cur.n);
  next.balances[0] += 1_000_000_000n;
  next.stats = onFlow(cur.n.stats, assetValue(1_000_000_000n, WAD, 6), true);
  proofStep("fund", "fund", t0, {
    amount: "1000000000", root: s(b.root), nullifier: s(b.nullifier), new_commitment: s(accountCommitment(next)),
    params_hash: s(paramsHash), params, new: nw(next), ...b.w,
  }, { amount: 1_000_000_000n, root: b.root, nullifier: b.nullifier, newCommitment: accountCommitment(next) });
  insertNext(next);
}

// Eight health proofs over 14 days (tier 1 needs 7 active days and a score of 550).
for (let k = 0n; k < 8n; k++) {
  health(H(k), 0n);
  if (k === 1n) { // lender withdraws, unlinked from the deposit
    const p = pathWitness(tree.path(lenderLeaf));
    const ap = pathWitness(assoc.path(assocLeaf));
    const nullifier = lenderNullifier(lenderSecret, 55n);
    const recipient = BigInt(state.lender);
    proofStep("lender_withdraw", "unshield", tUnshield, {
      root: s(tree.root()), nullifier: s(nullifier), recipient: s(recipient), shares: s(shares), association_root: s(assoc.root()),
      owner_secret: s(lenderSecret), salt: "55", ...p, assoc_siblings: ap.siblings, assoc_indices: ap.indices,
    }, { root: tree.root(), nullifier, shares, assocRoot: assoc.root() });
  }
}

{ // tier 1 from the note's own stats
  const b = spend();
  const next = successor(cur.n);
  const epochDay = tTier / DAY;
  proofStep("tier", "tier", tTier, {
    lease_id: "1", target_tier: "1", epoch_day: s(epochDay), root: s(b.root), nullifier: s(b.nullifier),
    new_commitment: s(accountCommitment(next)), new: nw(next), ...b.w,
  }, { ...leaseArgs(b, next), tier: 1n, epochDay });
  insertNext(next);
}
plainStep("applyTier", tApply, { leaseId: 1n });

{ // borrow 300 USDG
  const amount = 300_000_000n;
  if (!quoteBorrow(chain, market, cur.n.balances, 0n, 500_000_000n, amount).allowed) throw new Error("borrow not allowed");
  const b = spend();
  const next = successor(cur.n);
  next.balances[0] += amount;
  next.debtCeiling = debtCeilingOf(amount);
  proofStep("borrow", "borrow", tApply, {
    lease_id: "1", amount: s(amount), debt_before: "0", root: s(b.root), nullifier: s(b.nullifier),
    new_commitment: s(accountCommitment(next)), session_open: false, ...pricePub, new: nw(next), ...b.w,
  }, { ...leaseArgs(b, next), amount, debtBefore: 0n });
  insertNext(next);
}

// Trade 180 USDG for NVDA, settle, claim.
const amountIn = 180_000_000n;
const batchId = tApply / 60n;
const q = quoteTrade(chain, market, cur.n.balances, cur.n.debtCeiling, 0, 1, amountIn, 50n);
if (!q.allowed) throw new Error(`trade not allowed: ${q.reason}`);
const inner = successor(cur.n);
inner.balances[0] -= amountIn;
inner.stats = onTrade(cur.n.stats);
const pc = pendingCommitment({ inner: accountCommitment(inner), batchId, assetIn: 0, assetOut: 1, amountIn, minOut: q.minOut });
{
  const b = spend();
  proofStep("trade", "trade", tApply, {
    root: s(b.root), nullifier: s(b.nullifier), pending_commitment: s(pc), asset_in: "0", asset_out: "1", amount_in: s(amountIn),
    min_out: s(q.minOut), batch_id: s(batchId), session_open: false, ...pricePub, inner: nw(inner), ...b.w,
  }, { root: b.root, nullifier: b.nullifier, pendingCommitment: pc, slotIn: 0, slotOut: 1, amountIn, minOut: q.minOut, batchId, priceEpoch: 0n });
}
const pcLeaf = tree.insert(pc);
plainStep("settle", tSettle, { batchId });
{
  const out = (amountIn * 10n ** 12n) / 180n; // the mock router at 180 USDG per NVDA
  const clearing = (out * WAD) / amountIn;
  const next = successor(inner);
  next.balances[1] += (amountIn * clearing) / WAD;
  const p = pathWitness(tree.path(pcLeaf));
  const pn = pendingNullifier(lease1.leaseSecret, inner.nonce);
  proofStep("claim", "claim", tSettle, {
    root: s(tree.root()), pending_nullifier_pub: s(pn), new_commitment: s(accountCommitment(next)), batch_id: s(batchId),
    asset_in: "0", asset_out: "1", clearing_wad: s(clearing), refund: false, inner: nw(inner), amount_in: s(amountIn),
    min_out: s(q.minOut), new: nw(next), lease_secret: s(lease1.leaseSecret), ...p, signer_secret: s(keys.spendingKey), role: "0",
  }, { root: tree.root(), pendingNullifier: pn, newCommitment: accountCommitment(next), batchId, slotIn: 0, slotOut: 1 });
  insertNext(next);
}

// Health with debt, repay, withdraw, change operator. Debt is stated with a small buffer over live.
const D = 300_000_000n + 300_000_000n / 10_000n + 1n;
health(tH2, D);
{
  const b = spend();
  const next = successor(cur.n);
  next.balances[0] -= 100_000_000n;
  next.debtCeiling = debtCeilingOf(D - 100_000_000n);
  proofStep("repay", "repay", tH2, {
    lease_id: "1", amount: "100000000", debt_after: s(D - 100_000_000n), root: s(b.root), nullifier: s(b.nullifier),
    new_commitment: s(accountCommitment(next)), new: nw(next), ...b.w,
  }, { ...leaseArgs(b, next), amount: 100_000_000n, debtAfter: D - 100_000_000n });
  insertNext(next);
}
{
  const amount = 870_000_000n;
  const debt = D - 100_000_000n;
  const b = spend(true);
  const next = successor(cur.n);
  next.balances[0] -= amount;
  next.debtCeiling = debtCeilingOf(debt);
  next.stats = onFlow(cur.n.stats, assetValue(amount, WAD, 6), false);
  proofStep("withdraw", "withdraw", tH2, {
    lease_id: "1", asset: "0", amount: s(amount), debt: s(debt), root: s(b.root), nullifier: s(b.nullifier),
    new_commitment: s(accountCommitment(next)), session_open: false, ...pricePub, new: nw(next), ...b.w,
  }, { ...leaseArgs(b, next), slot: 0, amount, debt });
  insertNext(next);
}
{
  const b = spend(true);
  const next = successor(cur.n);
  next.operatorKeyHash = keyHash(mul(17n, G));
  proofStep("operator", "operator", tH2, {
    lease_id: "1", is_cut: false, root: s(b.root), nullifier: s(b.nullifier), new_commitment: s(accountCommitment(next)), new: nw(next), ...b.w,
  }, { ...leaseArgs(b, next), isCut: 0 });
  insertNext(next);
}

// No more health proofs: the Lease lapses, Lantern reveals the keys.
plainStep("lapse", tLapse, { leaseId: 1n, leaseSecret: lease1.leaseSecret, viewKey: lease1.viewKey });

if (debtDump) {
  // Reel-in at the live debt the dry run read (same as apps/prover/src/reelPlan.ts).
  const debt = BigInt(debtDump.debt);
  const bal = [...cur.n.balances];
  const u = bal[0] < debt ? bal[0] : debt;
  bal[0] -= u;
  const debt1 = debt - u;
  const seizeSlot = 1;
  const lt = chain.ltClosedBps;
  const values = bal.map((x, i) => (x === 0n ? 0n : assetValue(x, prices[i], chain.decimals[i])));
  const dUsd = debtUsd(debt1, prices[0], 6);
  const r = risk({ values, ltvBps: lt.map(() => 0n), ltBps: lt, debtUsd: dUsd });
  const o = reel(
    { fullCloseTensionWad: fields[3], dustUsd: fields[4], closeFactorBps: fields[2], reelBonusBps: fields[7 + seizeSlot * 9 + 7] },
    r.tensionWad, debt1, dUsd, debt1, prices[0], 6, prices[seizeSlot], 18, bal[seizeSlot],
  );
  bal[seizeSlot] -= o.seize;
  const next = successor(cur.n);
  next.balances = bal;
  next.debtCeiling = debtCeilingOf(debt1 - o.repay);
  const path = pathWitness(tree.path(cur.leaf));
  const root = tree.root();
  const nullifier = accountNullifier(lease1.leaseSecret, cur.n.nonce);
  const emptied = bal.every((x) => x === 0n);
  proofStep("reel", "reel", tLapse, {
    lease_id: "1", root: s(root), nullifier: s(nullifier), remaining_commitment: s(accountCommitment(next)), debt: s(debt),
    usdg_repaid_first: s(u), repay_requested: s(debt1), repay: s(o.repay), seize_slot: s(seizeSlot), seize: s(o.seize), emptied,
    price_epoch: "0", prices: prices.map(s), closed_after_grace: true, params_hash: s(paramsHash),
    old: nw(cur.n), new: nw(next), lease_secret: s(lease1.leaseSecret), ...path, params,
  }, {
    leaseId: 1n, root, nullifier, remainingCommitment: accountCommitment(next), debt, usdgFirst: u, repayRequested: debt1,
    repay: o.repay, seizeSlot, seize: o.seize, emptied: emptied ? 1 : 0, priceEpoch: 0n,
  });
  insertNext(next);

  // Lease 2: opened and retired straight away (empty note, no debt).
  const m0 = openLease(2n, lease2, 6n, 19n, tLapse);
  const leaf = tree.insert(accountCommitment(m0));
  const p = pathWitness(tree.path(leaf));
  const rn = accountNullifier(lease2.leaseSecret, 0n);
  proofStep("retire", "retire", tLapse, {
    lease_id: "2", root: s(tree.root()), nullifier: s(rn), old: nw(m0), lease_secret: s(lease2.leaseSecret), ...p,
    owner_secret: s(keys.spendingKey),
  }, { leaseId: 2n, root: tree.root(), nullifier: rn });
}

// Clean old Prover_sNN files, then write everything.
for (const d of readdirSync(CIRC, { withFileTypes: true })) {
  if (!d.isDirectory()) continue;
  for (const f of readdirSync(new URL(`${d.name}/`, CIRC))) if (/^Prover_s\d+\.toml$/.test(f) && !manifest.some((m) => `Prover_${m.split(" ")[0]}.toml` === f && m.endsWith(` ${d.name}`))) unlinkSync(new URL(`${d.name}/${f}`, CIRC));
}
writeFileSync(new URL(debtDump ? "steps.json" : "stage1.json", FIX), JSON.stringify({ steps }, null, 2) + "\n");
writeFileSync(new URL("scenario.txt", CIRC), manifest.join("\n") + "\n");
console.log(`${debtDump ? "full" : "stage 1"}: ${steps.length} steps, ${manifest.length} proofs`);

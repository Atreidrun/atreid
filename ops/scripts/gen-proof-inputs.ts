// Deterministic witnesses for end-to-end proof tests (docs/12 section 7).
// Fixed TEST secrets only: nothing here is a real key. Writes packages/circuits/<circuit>/Prover.toml
// for all 13 circuits, using the SDK's own witness helpers and the same input names the SDK and
// prover send, so a passing `nargo execute` also checks the TypeScript side.
// Each circuit gets a hand built pre-state (a note in a local Merkle tree), not a chain history.
import { writeFileSync } from "node:fs";
import {
  deriveVeilKeys, deriveLeaseKeys, leaseKeyHash, poseidon2, encrypt, accountCommitment, accountNullifier, emptyStats,
  mul, G, keyHash, MerkleTree, debtCeilingOf, pendingCommitment, pendingNullifier, lenderCommitment, lenderNullifier,
  SLOTS, paramsHashOf, catalogueHash, type AccountNote, type ScoreStats,
} from "../../packages/veil/src/index.js";

/** A SLOTS long array: the given values first, zeros after. */
const pad = <T extends bigint>(xs: T[]): bigint[] => [...xs, ...Array(SLOTS - xs.length).fill(0n)];
import { noteWitness, pathWitness, successor } from "../../packages/sdk/src/notes.js";
import { onFlow, onTrade, onHealthProof } from "../../packages/sdk/src/stats.js";
import { quoteTrade, liquidationRisk, healthBand, type ChainParams, type Market } from "../../packages/sdk/src/quote.js";
import { rosterLeaf } from "../../packages/sdk/src/agentlayer/handshake.js";
import { partyTag, termsCommitment } from "../../packages/sdk/src/agentlayer/treaty.js";
import { fingerprint, herdInputs } from "../../packages/sdk/src/agentlayer/herd.js";
import { assetValue, debtUsd, risk, reel } from "../../packages/shared/src/math.js";

const WAD = 10n ** 18n;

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
// Each circuit also gets Prover_bad.toml: the same witness with one input that breaks a rule.
// `nargo execute -p Prover_bad` must fail for every circuit.
const BAD: Record<string, (o: Record<string, V>) => Record<string, V>> = {
  lease_open: (o) => ({ ...o, owner_secret: "1" }), // not the owner key
  fund: (o) => ({ ...o, amount: (BigInt(o.amount as string) + 1n).toString() }), // note does not add up
  borrow: (o) => ({ ...o, debt_before: "1500000000" }), // past the borrowing limit
  repay: (o) => ({ ...o, lease_id: "2" }), // another Lease
  health: (o) => ({ ...o, band: o.band === "0" ? "1" : "0" }), // wrong health band
  withdraw: (o) => ({ ...o, owner_secret: "13" }), // operator key, withdraw is owner only
  tier: (o) => ({ ...o, target_tier: "3" }), // needs 45 active days
  operator: (o) => ({ ...o, is_cut: true }), // cut but operator key left set
  trade: (o) => ({ ...o, signer_secret: "99" }), // neither owner nor operator
  claim: (o) => ({ ...o, refund: true }), // refund claimed on a filled trade
  reel: (o) => ({ ...o, seize: (BigInt(o.seize as string) + 1n).toString() }), // seizes more than allowed
  lender_deposit: (o) => ({ ...o, shares: "0" }),
  lender_withdraw: (o) => ({ ...o, owner_secret: "32" }), // not the lender
  retire: (o) => ({ ...o, owner_secret: "13" }), // operator key, retire is owner only
  storm: (o) => ({ ...o, level: "3" }), // a level this note does not pass
  treaty: (o) => ({ ...o, min_tier: "0" }), // softer terms than the commitment
  herd: (o) => ({ ...o, count: "1" }), // leaves out the last entry of the list
};
const write = (circuit: string, o: Record<string, V>) => {
  writeFileSync(new URL(`../../packages/circuits/${circuit}/Prover.toml`, import.meta.url), toml(o));
  writeFileSync(new URL(`../../packages/circuits/${circuit}/Prover_bad.toml`, import.meta.url), toml(BAD[circuit](o)));
  // The same inputs as JSON for the browser proving benchmark (apps/web/app/bench).
  writeFileSync(new URL(`../../apps/web/public/bench/${circuit}.json`, import.meta.url), JSON.stringify(o));
  console.log("wrote", circuit);
};
const s = (x: bigint | number) => x.toString();

// ---------- keys and fixed market ----------
const keys = deriveVeilKeys(`0x${"11".repeat(65)}`);
const { leaseSecret, viewKey } = deriveLeaseKeys(keys, 0);
const lkh = leaseKeyHash(leaseSecret);
const operatorKeyHash = keyHash(mul(13n, G));
const leaseId = 1n;

// 7 + SLOTS * 9 params fields (RiskEngine.paramsHash layout): 7 globals, then SLOTS slots of 9.
const globals = [3000n, 100n, 5000n, 950_000_000_000_000_000n, 10n * WAD, 0n, 0n];
const slot0 = [1n, 1n, 6n, 9500n, 9500n, 9500n, 9500n, 0n, 1n << 100n]; // USDG
const slot1 = [2n, 1n, 18n, 5000n, 3500n, 6500n, 5000n, 800n, 1_000_000n * WAD]; // a stock token
const empty = Array(9).fill(0n);
const paramsFields = [...globals, ...slot0, ...slot1, ...Array(SLOTS - 2).fill(empty).flat()];
const paramsHash = paramsHashOf(paramsFields);
const params = { f: paramsFields.map(s) };
const prices = pad([WAD, 180n * WAD]);
const epochMoveBps = 300n;
const chain: ChainParams = {
  decimals: [6, ...Array(SLOTS - 1).fill(18)], enabled: [true, true, ...Array(SLOTS - 2).fill(false)],
  ltvOpenBps: pad([9500n, 5000n]), ltvClosedBps: pad([9500n, 3500n]),
  ltOpenBps: pad([9500n, 6500n]), ltClosedBps: pad([9500n, 5000n]),
  maxExposureUsd: pad([1n << 100n, 1_000_000n * WAD]), minEquityBps: 3000n, maxSlippageBps: 100n, epochMoveBps,
};
const market: Market = { prices, sessionOpen: true, closedAfterGrace: false };
const marketPub = { price_epoch: "7", prices: prices.map(s), epoch_move_bps: s(epochMoveBps), params_hash: s(paramsHash), params };

// Stats that clear tier 1: 30 active days, 30 health proofs, no breaches, equity 2,000 USD.
const goodStats: ScoreStats = {
  ...emptyStats(), firstDay: 100, activeDays: 30, lastActiveDay: 199, healthProofs: 30, peakEquityUsd: 2000n * WAD,
  equityStartUsd: 2000n * WAD, equityNowUsd: 2000n * WAD, netDepositsUsd: 0n,
};

function note(over: Partial<AccountNote> = {}): AccountNote {
  return {
    kind: 1, leaseId, leaseKeyHash: lkh, ownerKeyHash: keys.ownerKeyHash, operatorKeyHash, debtCeiling: debtCeilingOf(900_000_000n),
    balances: pad([500_000_000n, 10n * WAD]), stats: goodStats, nonce: 4n, salt: 77n, ...over,
  };
}

/** Puts a leaf in a fresh tree after two unrelated leaves, so the path has non-trivial bits. */
function inTree(leaf: bigint) {
  const t = new MerkleTree();
  t.insert(111n);
  t.insert(222n);
  const i = t.insert(leaf);
  return { root: t.root(), path: pathWitness(t.path(i)) };
}

/** Common spend witness, owner signing (role 0). */
function spendW(old: AccountNote) {
  const { root, path } = inTree(accountCommitment(old));
  return {
    root, nullifier: accountNullifier(leaseSecret, old.nonce),
    w: { old: noteWitness(old) as unknown as V, lease_secret: s(leaseSecret), ...path, signer_secret: s(keys.spendingKey), role: "0" },
  };
}

// ---------- lease_open (unchanged from the first fixture) ----------
{
  const lantern = mul(7n, G);
  const r = 5n;
  const salt = 9n;
  const esc = encrypt([leaseSecret, viewKey], lantern, r);
  const vkh = poseidon2([viewKey]);
  const n0: AccountNote = {
    kind: 1, leaseId, leaseKeyHash: lkh, ownerKeyHash: keys.ownerKeyHash, operatorKeyHash, debtCeiling: 0n,
    balances: pad([]), stats: emptyStats(), nonce: 0n, salt,
  };
  write("lease_open", {
    lease_id: s(leaseId), lease_key_hash_pub: s(lkh), owner_key_hash: s(keys.ownerKeyHash), operator_key_hash: s(operatorKeyHash),
    view_key_hash: s(vkh), lantern_x: s(lantern.x), lantern_y: s(lantern.y), commitment: s(accountCommitment(n0)),
    owner_secret: s(keys.spendingKey), lease_secret: s(leaseSecret), view_key: s(viewKey), escape_r: s(r), salt: s(salt),
    escape: { ephemeral_x: s(esc.ephemeral.x), ephemeral_y: s(esc.ephemeral.y), data: esc.data.map(s), tag: s(esc.tag) },
  });
}

// ---------- fund ----------
{
  const old = note();
  const amount = 100_000_000n;
  const next = successor(old);
  next.balances[0] += amount;
  next.stats = onFlow(old.stats, assetValue(amount, WAD, 6), true);
  const b = spendW(old);
  write("fund", {
    amount: s(amount), root: s(b.root), nullifier: s(b.nullifier), new_commitment: s(accountCommitment(next)),
    params_hash: s(paramsHash), params, new: noteWitness(next) as unknown as V, ...b.w,
  });
}

// ---------- borrow ----------
{
  const old = note();
  const amount = 100_000_000n;
  const debtBefore = 900_000_000n;
  const next = successor(old);
  next.balances[0] += amount;
  next.debtCeiling = debtCeilingOf(debtBefore + amount);
  const b = spendW(old);
  write("borrow", {
    lease_id: s(leaseId), amount: s(amount), debt_before: s(debtBefore), root: s(b.root), nullifier: s(b.nullifier),
    new_commitment: s(accountCommitment(next)), session_open: true, ...marketPub, new: noteWitness(next) as unknown as V, ...b.w,
  });
}

// ---------- repay ----------
{
  const old = note();
  const amount = 100_000_000n;
  const after = 800_000_000n;
  const next = successor(old);
  next.balances[0] -= amount;
  next.debtCeiling = debtCeilingOf(after);
  const b = spendW(old);
  write("repay", {
    lease_id: s(leaseId), amount: s(amount), debt_after: s(after), root: s(b.root), nullifier: s(b.nullifier),
    new_commitment: s(accountCommitment(next)), new: noteWitness(next) as unknown as V, ...b.w,
  });
}

// ---------- health ----------
{
  const old = note();
  const debt = 900_000_000n;
  const r = liquidationRisk(chain, market, old.balances, debt);
  const band = healthBand(r.tensionWad);
  const day = 200;
  const dUsd = debtUsd(debt, prices[0], 6);
  const eq = r.collateralUsd > dUsd ? r.collateralUsd - dUsd : 0n;
  const next = successor(old);
  next.debtCeiling = debtCeilingOf(debt);
  next.stats = onHealthProof(old.stats, day, eq, band, false);
  const b = spendW(old);
  write("health", {
    lease_id: s(leaseId), root: s(b.root), nullifier: s(b.nullifier), new_commitment: s(accountCommitment(next)),
    session_closed: false, closed_after_grace: false, debt: s(debt), band: s(band), day: s(day), ...marketPub,
    new: noteWitness(next) as unknown as V, ...b.w,
  });
}

// ---------- storm (docs/20 section 2.8: levels 1 and 2 pass, 3 and 4 do not) ----------
{
  const after = successor(note());
  after.debtCeiling = 909_000_000n;
  const week = 2977n;
  const drops = [1000n, 3000n, 6000n, 3000n].map((d) => pad([0n, d]));
  write("storm", {
    lease_id: s(leaseId), commitment: s(accountCommitment(after)), prices: prices.map(s), epoch_move_bps: s(epochMoveBps), params_hash: s(paramsHash),
    catalogue_hash: s(catalogueHash(week, drops)), level: "2", note: noteWitness(after) as unknown as V, signer_secret: s(keys.spendingKey), role: "0",
    params, week: s(week), drops: drops.map((d) => d.map(s)),
  });
}

// ---------- treaty (docs/21 section 3): our agent is second in the roster ----------
{
  const secret = 4242n;
  const kh = keyHash(mul(secret, G));
  const epoch = 499_256n;
  const lastProof = epoch * 3600n - 1600n;
  const terms = { minTier: 1, maxAge: 43_200n, requireClean: true };
  const salt = 77n;
  const t = new MerkleTree();
  t.insert(rosterLeaf(1111n, 3, lastProof, true, epoch));
  const i = t.insert(rosterLeaf(kh, 2, lastProof, true, epoch));
  const path = t.path(Number(i));
  write("treaty", {
    root: s(t.root()), epoch: s(epoch), commitment: s(termsCommitment(partyTag(kh, salt), terms)), secret: s(secret), salt: s(salt),
    min_tier: "1", max_age: s(terms.maxAge), require_clean: true, tier: "2", last_proof: s(lastProof), clean: true,
    siblings: path.siblings.map(s), indices: path.indices.map((x) => x === 1),
  });
}

// ---------- herd (docs/21 section 4): three components, two other ones on the list ----------
{
  const f = [fingerprint({ kind: "model", name: "test-model-a" }), fingerprint({ kind: "prompt", name: "test prompt 1" }), fingerprint({ kind: "tool", name: "test-tool" })];
  const listed = [fingerprint({ kind: "model", name: "test-model-b" }), fingerprint({ kind: "prompt", name: "test prompt 2" })];
  const m = { agent: "0x00000000000000000000000000000000000A11CE" as const, fingerprints: [...f, 0n, 0n, 0n, 0n, 0n], blinds: [1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n] };
  write("herd", herdInputs(m, 231n, listed));
}

// ---------- withdraw (owner only) ----------
{
  const old = note();
  const slot = 1;
  const amount = WAD;
  const debt = 900_000_000n;
  const next = successor(old);
  next.balances[slot] -= amount;
  next.debtCeiling = debtCeilingOf(debt);
  next.stats = onFlow(old.stats, assetValue(amount, prices[slot], 18), false);
  const b = spendW(old);
  const { signer_secret, role, ...w } = b.w;
  void role;
  write("withdraw", {
    lease_id: s(leaseId), asset: s(slot), amount: s(amount), debt: s(debt), root: s(b.root), nullifier: s(b.nullifier),
    new_commitment: s(accountCommitment(next)), session_open: true, ...marketPub, new: noteWitness(next) as unknown as V,
    ...w, owner_secret: signer_secret,
  });
}

// ---------- tier ----------
{
  const old = note();
  const next = successor(old);
  const b = spendW(old);
  write("tier", {
    lease_id: s(leaseId), target_tier: "1", epoch_day: "200", root: s(b.root), nullifier: s(b.nullifier),
    new_commitment: s(accountCommitment(next)), new: noteWitness(next) as unknown as V, ...b.w,
  });
}

// ---------- operator (owner changes the operator key) ----------
{
  const old = note();
  const next = successor(old);
  next.operatorKeyHash = keyHash(mul(17n, G));
  const b = spendW(old);
  const { signer_secret, role, ...w } = b.w;
  void role;
  write("operator", {
    lease_id: s(leaseId), is_cut: false, root: s(b.root), nullifier: s(b.nullifier), new_commitment: s(accountCommitment(next)),
    new: noteWitness(next) as unknown as V, ...w, owner_secret: signer_secret,
  });
}

// ---------- trade, then claim of the same pending note ----------
const tradeIn = { slotIn: 0, slotOut: 1, amountIn: 100_000_000n, batchId: 5n };
const tradeOld = note();
const q = quoteTrade(chain, market, tradeOld.balances, tradeOld.debtCeiling, tradeIn.slotIn, tradeIn.slotOut, tradeIn.amountIn, 50n);
if (!q.allowed) throw new Error(`trade fixture not allowed: ${q.reason}`);
const inner = successor(tradeOld);
inner.balances[tradeIn.slotIn] -= tradeIn.amountIn;
inner.stats = onTrade(tradeOld.stats);
const pc = pendingCommitment({ inner: accountCommitment(inner), batchId: tradeIn.batchId, assetIn: tradeIn.slotIn, assetOut: tradeIn.slotOut, amountIn: tradeIn.amountIn, minOut: q.minOut });
{
  const b = spendW(tradeOld);
  write("trade", {
    root: s(b.root), nullifier: s(b.nullifier), pending_commitment: s(pc), asset_in: s(tradeIn.slotIn), asset_out: s(tradeIn.slotOut),
    amount_in: s(tradeIn.amountIn), min_out: s(q.minOut), batch_id: s(tradeIn.batchId), session_open: true, ...marketPub,
    inner: noteWitness(inner) as unknown as V, ...b.w,
  });
}
{
  // Settled at the oracle price: raw NVDA units per raw USDG unit, WAD.
  const out = (tradeIn.amountIn * 10n ** 12n * WAD) / (180n * WAD);
  const clearing = (out * WAD) / tradeIn.amountIn;
  const next = successor(inner);
  next.balances[tradeIn.slotOut] += (tradeIn.amountIn * clearing) / WAD;
  const { root, path } = inTree(pc);
  write("claim", {
    root: s(root), pending_nullifier_pub: s(pendingNullifier(leaseSecret, inner.nonce)), new_commitment: s(accountCommitment(next)),
    batch_id: s(tradeIn.batchId), asset_in: s(tradeIn.slotIn), asset_out: s(tradeIn.slotOut), clearing_wad: s(clearing), refund: false,
    inner: noteWitness(inner) as unknown as V, amount_in: s(tradeIn.amountIn), min_out: s(q.minOut), new: noteWitness(next) as unknown as V,
    lease_secret: s(leaseSecret), ...path, signer_secret: s(keys.spendingKey), role: "0",
  });
}

// ---------- reel (same arithmetic as apps/prover/src/reelPlan.ts) ----------
{
  // A lapsed Lease after a fall: 100 USDG and 10 NVDA at 95 USD, owing 900 USDG, closed past the grace period.
  const rp = pad([WAD, 95n * WAD]);
  const old = note({ balances: pad([100_000_000n, 10n * WAD]) });
  const debt = 900_000_000n;
  const b = [...old.balances];
  const u = b[0] < debt ? b[0] : debt;
  b[0] -= u;
  const debt1 = debt - u;
  const seizeSlot = 1;
  const lt = chain.ltClosedBps;
  const values = b.map((x, i) => (x === 0n ? 0n : assetValue(x, rp[i], chain.decimals[i])));
  const dUsd = debtUsd(debt1, rp[0], 6);
  const r = risk({ values, ltvBps: lt.map(() => 0n), ltBps: lt, debtUsd: dUsd });
  const o = reel(
    { fullCloseTensionWad: paramsFields[3], dustUsd: paramsFields[4], closeFactorBps: paramsFields[2], reelBonusBps: paramsFields[7 + seizeSlot * 9 + 7] },
    r.tensionWad, debt1, dUsd, debt1, rp[0], 6, rp[seizeSlot], 18, b[seizeSlot],
  );
  b[seizeSlot] -= o.seize;
  const next = successor(old);
  next.balances = b;
  next.debtCeiling = debtCeilingOf(debt1 - o.repay);
  const { root, path } = inTree(accountCommitment(old));
  write("reel", {
    lease_id: s(leaseId), root: s(root), nullifier: s(accountNullifier(leaseSecret, old.nonce)), remaining_commitment: s(accountCommitment(next)),
    debt: s(debt), usdg_repaid_first: s(u), repay_requested: s(debt1), repay: s(o.repay), seize_slot: s(seizeSlot), seize: s(o.seize),
    emptied: b.every((x) => x === 0n), price_epoch: "7", prices: rp.map(s), closed_after_grace: true, params_hash: s(paramsHash),
    old: noteWitness(old) as unknown as V, new: noteWitness(next) as unknown as V, lease_secret: s(leaseSecret), ...path, params,
  });
}

// ---------- retire (owner only, every balance zero) ----------
{
  const old = note({ balances: pad([]), debtCeiling: 0n });
  const b = spendW(old);
  const { signer_secret, role, ...w } = b.w;
  void role;
  write("retire", { lease_id: s(leaseId), root: s(b.root), nullifier: s(b.nullifier), ...w, owner_secret: signer_secret });
}

// ---------- lender notes ----------
{
  const lenderSecret = 31n;
  const ownerKeyHash = keyHash(mul(lenderSecret, G));
  const shares = 1_000n * 10n ** 6n;
  const salt = 55n;
  const c = lenderCommitment({ kind: 2, ownerKeyHash, shares, salt });
  write("lender_deposit", { shares: s(shares), commitment: s(c), owner_key_hash: s(ownerKeyHash), salt: s(salt) });
  const main = inTree(c);
  // Association set: a separate tree that also holds the note (docs/18 section 10).
  const assoc = new MerkleTree();
  const ai = assoc.insert(c);
  const ap = pathWitness(assoc.path(ai));
  write("lender_withdraw", {
    root: s(main.root), nullifier: s(lenderNullifier(lenderSecret, salt)), recipient: s(0xabcdefn), shares: s(shares),
    association_root: s(assoc.root()), owner_secret: s(lenderSecret), salt: s(salt), ...main.path,
    assoc_siblings: ap.siblings, assoc_indices: ap.indices,
  });
}

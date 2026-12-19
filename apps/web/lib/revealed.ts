// Full history of a revealed Lease (docs/18 section 7.2): after a lapse Lantern publishes the Lease secret and view
// key onchain, so anyone can read its notes. Built here from public data only: LeaseRegistry.lease(id), the spent
// nullifiers and the note ciphertexts the indexer stores as emitted. Nothing decrypted is written anywhere.
import "server-only";
import { decodeAbiParameters, type Address } from "viem";
import { leaseRegistryAbi, type LeaseDetail } from "@atreid/shared";
import { decodeAccount } from "@atreid/sdk";
import { scan, accountCommitment, accountNullifier, pendingCommitment, pendingNullifier, type AccountNote, type Ciphertext } from "@atreid/veil";
import { sql, T, addrs, read, cached, blockTs, iso, tickerOf } from "./liveCore";

type LeaseState = { status: number; owner: Address; revealed: boolean; leaseSecret: bigint; viewKey: bigint };
type Found = { n: AccountNote; leafIndex: number; tx: string; ts: number };
export type RevealedHistory = { revealed: NonNullable<LeaseDetail["revealed"]>; latestLeaf: number | null };

const WINDOW = 128n;
const decodeCt = (hex: string): Ciphertext | null => {
  try {
    const [eph, data, tag] = decodeAbiParameters([{ type: "uint256[2]" }, { type: "uint256[]" }, { type: "uint256" }], hex as `0x${string}`);
    return { ephemeral: { x: eph[0], y: eph[1] }, data: [...data], tag };
  } catch {
    return null;
  }
};

/** Null when the Lease is not revealed. Cached for a minute: after a reveal the history only grows by reel-ins. */
export function revealedHistory(id: bigint): Promise<RevealedHistory | null> {
  return cached(`revealed:${id}`, 60_000, () => build(id));
}

async function build(id: bigint): Promise<RevealedHistory | null> {
  const l = await read<LeaseState>(addrs.LeaseRegistry, leaseRegistryAbi, "lease", [id]);
  if (!l.revealed) return null;
  const ls = l.leaseSecret;

  // 1. Walk the Lease's nullifiers nonce by nonce. Each spend names the transaction that wrote the next note,
  //    so only those notes need decrypting, not the whole tree.
  const spentAccount = new Set<bigint>();
  const spentPending = new Set<bigint>();
  const txs = new Set<string>();
  for (let start = 0n; ; start += WINDOW) {
    const want = new Map<string, { nonce: bigint; pending: boolean }>();
    for (let n = start; n < start + WINDOW; n++) {
      want.set(accountNullifier(ls, n).toString(), { nonce: n, pending: false });
      want.set(pendingNullifier(ls, n).toString(), { nonce: n, pending: true });
    }
    const rows = await sql`select nullifier, tx from ${T("nullifier")} where nullifier in ${sql([...want.keys()])}`;
    if (!rows.length) break;
    for (const r of rows) {
      const w = want.get(String(r.nullifier));
      if (!w) continue;
      (w.pending ? spentPending : spentAccount).add(w.nonce);
      txs.add(String(r.tx));
    }
  }

  const notes = txs.size ? await sql`select * from ${T("note_commitment")} where tx in ${sql([...txs])} order by leaf_index` : [];
  const account: Found[] = [];
  const pending: (Found & { commitment: bigint })[] = [];
  for (const r of notes) {
    const ct = decodeCt(String(r.ciphertext));
    if (!ct) continue;
    const [f] = scan([{ leafIndex: Number(r.leaf_index), commitment: BigInt(r.commitment), ciphertext: ct, blockNumber: BigInt(r.block) }], l.viewKey);
    const n = f && decodeAccount(f.plaintext);
    if (!n || n.leaseId !== id) continue;
    // The indexer adds a ts column from its next version; before that the block gives the time.
    const ts = r.ts !== undefined && r.ts !== null ? Number(r.ts) : await blockTs(r.block);
    const found = { n, leafIndex: Number(r.leaf_index), tx: String(r.tx), ts };
    if (accountCommitment(n) === BigInt(r.commitment)) account.push(found);
    else pending.push({ ...found, commitment: BigInt(r.commitment) });
  }

  // 2. Trades: a pending note's terms are public in the TradeLocked event of the same transaction (batch_trade).
  const trades: NonNullable<LeaseDetail["revealed"]>["trades"] = [];
  for (const p of pending) {
    const rows = await sql`select * from ${T("batch_trade")} where id like ${`${p.tx}-%`}`;
    for (const t of rows) {
      const slot = Number(t.slot);
      const terms = { inner: accountCommitment(p.n), batchId: BigInt(t.batch_id), assetIn: t.buy ? 0 : slot, assetOut: t.buy ? slot : 0, amountIn: BigInt(t.amount_in), minOut: BigInt(t.min_out) };
      if (pendingCommitment(terms) !== p.commitment) continue;
      const flow = (await sql`select * from ${T("batch_flow")} where batch_id = ${String(t.batch_id)} and slot = ${slot}`)[0];
      if (!flow || flow.failed) continue; // refunded or not settled yet: no fill
      const clearing = BigInt(t.buy ? flow.buy_clearing_wad : flow.sell_clearing_wad);
      trades.push({
        ts: iso(p.ts)!, assetIn: tickerOf(terms.assetIn), assetOut: tickerOf(terms.assetOut),
        amountIn: terms.amountIn.toString(), amountOut: ((terms.amountIn * clearing) / 10n ** 18n).toString(),
      });
    }
  }

  // 3. Holdings: the latest unspent note. While a trade waits for its fill, that is the pending note's inner state.
  account.sort((a, b) => (a.n.nonce < b.n.nonce ? -1 : 1));
  const liveAccount = account.filter((a) => !spentAccount.has(a.n.nonce)).at(-1);
  const livePending = pending.filter((p) => !spentPending.has(p.n.nonce)).sort((a, b) => (a.n.nonce < b.n.nonce ? -1 : 1)).at(-1);
  const latest = livePending && (!liveAccount || livePending.n.nonce > liveAccount.n.nonce) ? livePending : liveAccount;
  const holdings = latest ? latest.n.balances.map((b, s) => ({ ticker: tickerOf(s), amount: b.toString() })).filter((h, s) => s === 0 || h.amount !== "0") : [];

  // 4. Equity: the value the circuits recorded at each health proof (ScoreStats.equityNowUsd, USD WAD).
  const equity: NonNullable<LeaseDetail["revealed"]>["equity"] = [];
  let proofs = -1;
  for (const a of account) {
    if (a.n.stats.healthProofs === proofs) continue;
    proofs = a.n.stats.healthProofs;
    equity.push({ ts: iso(a.ts)!, equityUsd: a.n.stats.equityNowUsd.toString() });
  }

  const req = (await sql`select revealed_at from ${T("lantern_request")} where lease_id = ${id.toString()}`)[0];
  return {
    revealed: { revealedAt: iso(req?.revealed_at) ?? new Date().toISOString(), holdings, trades, equity: equity.slice(-500) },
    latestLeaf: latest && latest === liveAccount ? latest.leafIndex : null,
  };
}

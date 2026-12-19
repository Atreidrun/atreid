// Note plaintext layout and witness encoding for noir_js. Notes stay in memory (docs/10 rule 6).
import { type AccountNote, accountFields, emptyStats, nextSalt, toSigned, mod, SLOTS } from "@atreid/veil";

export const NOTE_KIND_ACCOUNT = 1n;
export const NOTE_KIND_PENDING = 3n;

export function decodeAccount(f: bigint[]): AccountNote | undefined {
  if (f.length !== 20 + SLOTS || f[0] !== NOTE_KIND_ACCOUNT) return undefined;
  const s = f.slice(6 + SLOTS, 18 + SLOTS);
  return {
    kind: 1, leaseId: f[1], leaseKeyHash: f[2], ownerKeyHash: f[3], operatorKeyHash: f[4], debtCeiling: f[5],
    balances: f.slice(6, 6 + SLOTS),
    stats: {
      firstDay: Number(s[0]), activeDays: Number(s[1]), lastActiveDay: Number(s[2]), healthProofs: Number(s[3]),
      peakEquityUsd: s[4], maxDrawdownBps: Number(s[5]), equityStartUsd: s[6], equityNowUsd: s[7],
      netDepositsUsd: toSigned(s[8]), tradeCount: Number(s[9]), sessionBreaches: Number(s[10]), closedSessionUse: Number(s[11]),
    },
    nonce: f[18 + SLOTS], salt: f[19 + SLOTS],
  };
}

/** The successor note with identity carried over, nonce + 1 and the salt chain. */
export function successor(n: AccountNote): AccountNote {
  return { ...n, balances: [...n.balances], stats: { ...n.stats }, nonce: n.nonce + 1n, salt: nextSalt(n) };
}

export const plaintext = (n: AccountNote): bigint[] => accountFields(n);

const s = (x: bigint | number) => x.toString();
/** Signed values (net deposits) wrap into the field the same way as note.nr expects. */
const fieldStr = (x: bigint) => mod(x).toString();

/** Matches the AccountNote struct in packages/circuits/lib/src/note.nr. */
export function noteWitness(n: AccountNote) {
  return {
    lease_id: s(n.leaseId), lease_key_hash: s(n.leaseKeyHash), owner_key_hash: s(n.ownerKeyHash),
    operator_key_hash: s(n.operatorKeyHash), debt_ceiling: s(n.debtCeiling), balances: n.balances.map(s),
    stats: {
      first_day: s(n.stats.firstDay), active_days: s(n.stats.activeDays), last_active_day: s(n.stats.lastActiveDay),
      health_proofs: s(n.stats.healthProofs), peak_equity_usd: s(n.stats.peakEquityUsd), max_drawdown_bps: s(n.stats.maxDrawdownBps),
      equity_start_usd: s(n.stats.equityStartUsd), equity_now_usd: s(n.stats.equityNowUsd),
      net_deposits_usd: fieldStr(n.stats.netDepositsUsd), trade_count: s(n.stats.tradeCount),
      session_breaches: s(n.stats.sessionBreaches), closed_session_use: s(n.stats.closedSessionUse),
    },
    nonce: s(n.nonce), salt: s(n.salt),
  };
}

export const pathWitness = (p: { siblings: bigint[]; indices: number[] }) => ({ siblings: p.siblings.map(s), indices: p.indices.map((i) => i === 1) });

export const emptyNote = (leaseId: bigint, leaseKeyHash: bigint, ownerKeyHash: bigint, operatorKeyHash: bigint, salt: bigint): AccountNote => ({
  kind: 1, leaseId, leaseKeyHash, ownerKeyHash, operatorKeyHash, debtCeiling: 0n, balances: Array(SLOTS).fill(0n),
  stats: emptyStats(), nonce: 0n, salt,
});

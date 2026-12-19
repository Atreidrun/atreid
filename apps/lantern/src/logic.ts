// Pure Lantern logic, kept separate from chain I/O so it can be unit tested.
import { G, mul, type Point, proveDleq, verifyDleq, combineShares, decryptWithShared, type Ciphertext, type Dleq } from "@atreid/veil";

export type Request = { leaseId: bigint; status: number; escape: readonly bigint[] };
export const STATUS_LAPSED = 3;

/** A member answers only a LAPSED Lease that has a stored escape ciphertext. Everything else is refused. */
export function shouldAnswer(r: Request): { ok: true } | { ok: false; reason: string } {
  if (r.status !== STATUS_LAPSED) return { ok: false, reason: "lease is not lapsed" };
  if (r.escape.length !== 5 || r.escape[0] === 0n) return { ok: false, reason: "no escape ciphertext" };
  return { ok: true };
}

export function makeShare(memberSecret: bigint, escape: readonly bigint[]): { share: Point; dleq: Dleq } {
  const R: Point = { x: escape[0], y: escape[1] };
  return { share: mul(memberSecret, R), dleq: proveDleq(memberSecret, R) };
}

export type SubmittedShare = { index: bigint; share: Point; sharePub: Point; dleq: Dleq };

/** Checks every DLEQ, then combines the first three valid shares and decrypts (leaseSecret, viewKey). */
export function combine(escape: readonly bigint[], shares: SubmittedShare[]): { leaseSecret: bigint; viewKey: bigint } | undefined {
  const R: Point = { x: escape[0], y: escape[1] };
  const valid = shares.filter((s) => verifyDleq(s.sharePub, R, s.share, s.dleq));
  if (valid.length < 3) return undefined;
  const S = combineShares(valid.slice(0, 3).map((s) => ({ index: s.index, share: s.share })));
  const ct: Ciphertext = { ephemeral: R, data: [escape[2], escape[3]], tag: escape[4] };
  const m = decryptWithShared(ct, S);
  return m ? { leaseSecret: m[0], viewKey: m[1] } : undefined;
}

export const pubOf = (secret: bigint): Point => mul(secret, G);

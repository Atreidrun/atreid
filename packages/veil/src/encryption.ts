// docs/18 section 3. ECDH on Grumpkin with a Poseidon2 keystream.
// Used for notes (to the owner view key) and, as hashed ElGamal, for the escape key (to Lantern).
import { mod, GRUMPKIN_N } from "./field.js";
import { G, INF, mul, add, type Point } from "./grumpkin.js";
import { poseidon2 } from "./hash.js";
import { randomFieldSecret } from "./keys.js";

export type Ciphertext = { ephemeral: Point; data: bigint[]; tag: bigint };

const stream = (S: Point, i: number) => poseidon2([S.x, S.y, BigInt(i)]);

export function encrypt(message: bigint[], recipient: Point, ephemeralSecret: bigint = randomFieldSecret()): Ciphertext {
  const S = mul(ephemeralSecret, recipient);
  const data = message.map((m, i) => mod(m + stream(S, i)));
  return { ephemeral: mul(ephemeralSecret, G), data, tag: poseidon2([S.x, S.y, ...message]) };
}

export function decryptWithShared(c: Ciphertext, S: Point): bigint[] | undefined {
  const m = c.data.map((d, i) => mod(d - stream(S, i)));
  return poseidon2([S.x, S.y, ...m]) === c.tag ? m : undefined;
}

/** Returns undefined when the ciphertext is not for this key (tag mismatch). */
export function decrypt(c: Ciphertext, secret: bigint): bigint[] | undefined {
  return decryptWithShared(c, mul(secret, c.ephemeral));
}

// ---------- threshold (Lantern) ----------

function powMod(b: bigint, e: bigint, m: bigint): bigint {
  let r = 1n;
  b = mod(b, m);
  while (e > 0n) {
    if (e & 1n) r = mod(r * b, m);
    b = mod(b * b, m);
    e >>= 1n;
  }
  return r;
}

/** Lagrange coefficient at 0 for member index i within the set, over the Grumpkin order. */
export function lagrangeAtZero(i: bigint, set: bigint[]): bigint {
  let num = 1n;
  let den = 1n;
  for (const j of set) {
    if (j === i) continue;
    num = mod(num * -j, GRUMPKIN_N);
    den = mod(den * (i - j), GRUMPKIN_N);
  }
  return mod(num * powMod(den, GRUMPKIN_N - 2n, GRUMPKIN_N), GRUMPKIN_N);
}

/** Combine decryption shares (d_i * R) into d * R. */
export function combineShares(shares: { index: bigint; share: Point }[]): Point {
  const set = shares.map((s) => s.index);
  return shares.reduce<Point>((acc, s) => add(acc, mul(lagrangeAtZero(s.index, set), s.share)), INF);
}

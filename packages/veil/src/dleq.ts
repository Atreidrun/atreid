// Chaum-Pedersen proof that log_G(A) == log_R(S), on Grumpkin, with a Poseidon2 challenge.
// Lantern members attach it to every decryption share (docs/18 section 7.2).
import { GRUMPKIN_N, mod } from "./field.js";
import { G, add, mul, eq, type Point } from "./grumpkin.js";
import { poseidon2 } from "./hash.js";
import { randomFieldSecret } from "./keys.js";

export type Dleq = { c: bigint; z: bigint };

const challenge = (A: Point, R: Point, S: Point, T1: Point, T2: Point): bigint =>
  mod(poseidon2([A.x, A.y, R.x, R.y, S.x, S.y, T1.x, T1.y, T2.x, T2.y]), GRUMPKIN_N);

/** Proves S = d*R given A = d*G. */
export function proveDleq(d: bigint, R: Point, k: bigint = randomFieldSecret()): Dleq {
  const A = mul(d, G);
  const S = mul(d, R);
  const T1 = mul(k, G);
  const T2 = mul(k, R);
  const c = challenge(A, R, S, T1, T2);
  return { c, z: mod(k + c * d, GRUMPKIN_N) };
}

export function verifyDleq(A: Point, R: Point, S: Point, p: Dleq): boolean {
  // T1 = z*G - c*A, T2 = z*R - c*S
  const negC = mod(-p.c, GRUMPKIN_N);
  const T1 = add(mul(p.z, G), mul(negC, A));
  const T2 = add(mul(p.z, R), mul(negC, S));
  return challenge(A, R, S, T1, T2) === p.c && !eq(S, { x: 0n, y: 0n, inf: true });
}

/** ABI-friendly encoding for LanternRegistry.submitShare. */
export const encodeDleq = (p: Dleq): `0x${string}` =>
  `0x${p.c.toString(16).padStart(64, "0")}${p.z.toString(16).padStart(64, "0")}`;
export const decodeDleq = (hex: string): Dleq => ({
  c: BigInt("0x" + hex.slice(2, 66)),
  z: BigInt("0x" + hex.slice(66, 130)),
});

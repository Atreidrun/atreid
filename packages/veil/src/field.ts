/** BN254 scalar field (the Noir native field, and the Grumpkin base field). */
export const FR = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
/** Grumpkin group order (the BN254 base field). */
export const GRUMPKIN_N = 21888242871839275222246405745257275088696311157297823662689037894645226208583n;

export const mod = (a: bigint, m: bigint = FR): bigint => ((a % m) + m) % m;

/** Encodes a signed i128 into a field element (negative values wrap to FR - |x|). */
export const fromSigned = (x: bigint): bigint => mod(x);
export const toSigned = (f: bigint): bigint => (f > FR / 2n ? f - FR : f);

export function modInv(a: bigint, m: bigint = FR): bigint {
  let [r0, r1] = [mod(a, m), m];
  let [s0, s1] = [1n, 0n];
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1] = [r1, r0 - q * r1];
    [s0, s1] = [s1, s0 - q * s1];
  }
  if (r0 !== 1n) throw new Error("not invertible");
  return mod(s0, m);
}

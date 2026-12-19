// Grumpkin: y^2 = x^3 - 17 over the BN254 scalar field. Affine bigint arithmetic.
import { FR, GRUMPKIN_N, mod, modInv } from "./field.js";

export type Point = { x: bigint; y: bigint; inf?: boolean };
export const INF: Point = { x: 0n, y: 0n, inf: true };
export const G: Point = { x: 1n, y: 17631683881184975370165255887551781615748388533673675138860n };

export const onCurve = (P: Point): boolean => !!P.inf || mod(P.y * P.y) === mod(P.x * P.x * P.x - 17n);

export function add(P: Point, Q: Point): Point {
  if (P.inf) return Q;
  if (Q.inf) return P;
  if (P.x === Q.x) {
    if (mod(P.y + Q.y) === 0n) return INF;
    const l = mod(3n * P.x * P.x * modInv(2n * P.y, FR));
    const x = mod(l * l - 2n * P.x);
    return { x, y: mod(l * (P.x - x) - P.y) };
  }
  const l = mod((Q.y - P.y) * modInv(Q.x - P.x, FR));
  const x = mod(l * l - P.x - Q.x);
  return { x, y: mod(l * (P.x - x) - P.y) };
}

export function mul(k: bigint, P: Point = G): Point {
  let n = mod(k, GRUMPKIN_N);
  let R: Point = INF;
  let A = P;
  while (n > 0n) {
    if (n & 1n) R = add(R, A);
    A = add(A, A);
    n >>= 1n;
  }
  return R;
}

export const eq = (P: Point, Q: Point): boolean =>
  (!!P.inf && !!Q.inf) || (!P.inf && !Q.inf && P.x === Q.x && P.y === Q.y);

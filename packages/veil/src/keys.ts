// docs/18 section 11. Veil keys from an EIP-191 signature over a fixed message.
import { keccak256, type Hex } from "viem";
import { GRUMPKIN_N, mod } from "./field.js";
import { G, mul, type Point } from "./grumpkin.js";
import { poseidon2 } from "./hash.js";

/**
 * The fixed message from docs/18 section 11. Changing it changes every derived key, so it was switched to the spec
 * wording before any Lease or shielded deposit existed on the current contracts, and must not change again.
 */
export const VEIL_KEY_MESSAGE = "Atreid Veil key v1";

export type VeilKeys = {
  spendingKey: bigint;
  viewKey: bigint;
  spendingPub: Point;
  viewPub: Point;
  ownerKeyHash: bigint;
};

const nonZero = (k: bigint) => (k === 0n ? 1n : k);

export const keyHash = (P: Point): bigint => poseidon2([P.x, P.y]);

/** Derive keys from the wallet signature of VEIL_KEY_MESSAGE. Same wallet, same keys. */
export function deriveVeilKeys(signature: Hex): VeilKeys {
  const seed = BigInt(keccak256(signature));
  const lo = seed & ((1n << 128n) - 1n);
  const hi = seed >> 128n;
  const spendingKey = nonZero(mod(poseidon2([lo, hi, 1n]), GRUMPKIN_N));
  const viewKey = nonZero(mod(poseidon2([lo, hi, 2n]), GRUMPKIN_N));
  const spendingPub = mul(spendingKey, G);
  return { spendingKey, viewKey, spendingPub, viewPub: mul(viewKey, G), ownerKeyHash: keyHash(spendingPub) };
}

/**
 * Per-Lease secrets, derived from the owner's Veil key and a Lease slot: the number of Leases this
 * owner key opened before (0 to 255, never reused). Nothing extra to back up, and a lapse only reveals that one
 * Lease's view key, not the owner's other Leases.
 */
export function deriveLeaseKeys(k: VeilKeys, slot: number): { leaseSecret: bigint; viewKey: bigint } {
  if (!Number.isInteger(slot) || slot < 0 || slot > 255) throw new Error("Lease slot must be 0 to 255");
  return {
    leaseSecret: nonZero(mod(poseidon2([k.spendingKey, 101n, BigInt(slot)]), GRUMPKIN_N)),
    viewKey: nonZero(mod(poseidon2([k.viewKey, 202n, BigInt(slot)]), GRUMPKIN_N)),
  };
}

/** A random secret below the Grumpkin order. */
export function randomFieldSecret(): bigint {
  const b = crypto.getRandomValues(new Uint8Array(32));
  let x = 0n;
  for (const byte of b) x = (x << 8n) | BigInt(byte);
  return nonZero(mod(x, GRUMPKIN_N));
}

import { poseidon2Hash } from "@zkpassport/poseidon2";
import { mod } from "./field.js";

/** Poseidon2 sponge over BN254, the same as Noir std::hash::poseidon2::Poseidon2::hash. */
export const poseidon2 = (inputs: bigint[]): bigint => poseidon2Hash(inputs.map((x) => mod(x)));
export const hash2 = (a: bigint, b: bigint): bigint => poseidon2([a, b]);

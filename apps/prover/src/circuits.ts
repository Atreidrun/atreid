import { fileURLToPath } from "node:url";
// Loads compiled Noir circuits (packages/circuits/target/<name>.json, from `nargo compile --workspace`)
// and proves them with Barretenberg UltraHonk for EVM verification. Witness data never leaves this process.
import { readFileSync } from "node:fs";
import { Noir, type InputMap } from "@noir-lang/noir_js";
import { Barretenberg, UltraHonkBackend } from "@aztec/bb.js";

export const CIRCUITS = [
  "lease_open", "fund", "trade", "claim", "borrow", "repay", "health",
  "withdraw", "tier", "operator", "reel", "lender_deposit", "lender_withdraw",
  "retire", "handshake", "storm", "treaty", "herd",
] as const;
export type CircuitName = (typeof CIRCUITS)[number];

type Loaded = { noir: Noir; backend: UltraHonkBackend };
const cache = new Map<CircuitName, Loaded>();
const targetDir = process.env.CIRCUITS_TARGET ?? fileURLToPath(new URL("../../../packages/circuits/target/", import.meta.url));
let api: Promise<Barretenberg> | undefined;

async function load(name: CircuitName): Promise<Loaded> {
  const hit = cache.get(name);
  if (hit) return hit;
  api ??= Barretenberg.new();
  const artifact = JSON.parse(readFileSync(`${targetDir}/${name}.json`, "utf8"));
  const loaded = { noir: new Noir(artifact), backend: new UltraHonkBackend(artifact.bytecode, await api) };
  cache.set(name, loaded);
  return loaded;
}

export type ProofResult = { proof: `0x${string}`; publicInputs: string[]; millis: number };

export async function prove(name: CircuitName, inputs: InputMap): Promise<ProofResult> {
  const t0 = Date.now();
  const { noir, backend } = await load(name);
  const { witness } = await noir.execute(inputs);
  // EVM target: keccak transcript, checked by the Solidity verifier from `bb write_solidity_verifier`.
  const p = await backend.generateProof(witness, { verifierTarget: "evm" });
  const hex = ("0x" + Buffer.from(p.proof).toString("hex")) as `0x${string}`;
  return { proof: hex, publicInputs: p.publicInputs, millis: Date.now() - t0 };
}

export async function verifyLocal(name: CircuitName, proof: Uint8Array, publicInputs: string[]): Promise<boolean> {
  return (await load(name)).backend.verifyProof({ proof, publicInputs }, { verifierTarget: "evm" });
}

// Proving in a Web Worker (docs/08 section 17) so the page stays responsive.
// Witness data never leaves the browser. Circuits load from /circuits/<name>.json.
/// <reference lib="webworker" />
import { Noir } from "@noir-lang/noir_js";
import { Barretenberg, UltraHonkBackend } from "@aztec/bb.js";

let api: Promise<Barretenberg> | undefined;

self.onmessage = async (e: MessageEvent<{ id: number; circuit: string; inputs: Record<string, unknown> }>) => {
  const { id, circuit, inputs } = e.data;
  try {
    const t0 = performance.now();
    const artifact = await (await fetch(`/circuits/${circuit}.json`)).json();
    api ??= Barretenberg.new();
    const backend = new UltraHonkBackend(artifact.bytecode, await api);
    const { witness } = await new Noir(artifact).execute(inputs as never);
    const p = await backend.generateProof(witness, { verifierTarget: "evm" });
    const hex = "0x" + Array.from(p.proof, (b) => b.toString(16).padStart(2, "0")).join("");
    self.postMessage({ id, proof: hex, millis: Math.round(performance.now() - t0) });
  } catch {
    self.postMessage({ id, error: "The proof could not be built. The inputs do not satisfy the circuit." });
  }
};

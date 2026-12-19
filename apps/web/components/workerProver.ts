"use client";
import type { ProveFn } from "@atreid/sdk";

let worker: Worker | undefined;
let n = 0;

/** Proves in a Web Worker. Witness data stays in the browser. */
export function workerProver(): ProveFn {
  worker ??= new Worker(new URL("../lib/prove.worker.ts", import.meta.url), { type: "module" });
  const w = worker;
  return (circuit, inputs) =>
    new Promise((resolve, reject) => {
      const id = ++n;
      const on = (e: MessageEvent) => {
        if (e.data.id !== id) return;
        w.removeEventListener("message", on);
        if (e.data.error) reject(new Error(e.data.error));
        else resolve({ proof: e.data.proof });
      };
      w.addEventListener("message", on);
      w.postMessage({ id, circuit, inputs });
    });
}

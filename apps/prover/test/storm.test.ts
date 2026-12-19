// A real storm proof in bb.js, the way a browser makes it (docs/20 section 2). The witness is the shared one in
// apps/web/public/bench/storm.json, built by ops/scripts/gen-proof-inputs.ts with test keys.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { InputMap } from "@noir-lang/noir_js";
import { prove, verifyLocal } from "../src/circuits.js";

const witness = JSON.parse(readFileSync(new URL("../../web/public/bench/storm.json", import.meta.url), "utf8")) as InputMap;

it("proves level 2, refuses level 3, and a proof can't claim another level", async () => {
  const r = await prove("storm", witness);
  expect(r.publicInputs.length).toBe(38);
  const proof = Buffer.from(r.proof.slice(2), "hex");
  expect(await verifyLocal("storm", proof, r.publicInputs)).toBe(true);
  const bad = [...r.publicInputs];
  bad[37] = "0x" + (4n).toString(16).padStart(64, "0");
  expect(await verifyLocal("storm", proof, bad).catch(() => false)).toBe(false);
  await expect(prove("storm", { ...witness, level: "3" })).rejects.toThrow();
  console.log(`storm proof ${r.millis} ms, ${proof.length} bytes`);
}, 240_000);

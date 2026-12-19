import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { CIRCUITS } from "../src/circuits.js";

const target = fileURLToPath(new URL("../../../packages/circuits/target/", import.meta.url));

describe("prover", () => {
  it("knows all 18 circuits", () => expect(CIRCUITS.length).toBe(18));
  // Needs `nargo compile --workspace`; fails loudly instead of skipping when artifacts are missing.
  it("has a compiled artifact per circuit", () => {
    for (const c of CIRCUITS) expect(existsSync(`${target}/${c}.json`), c).toBe(true);
  });
});

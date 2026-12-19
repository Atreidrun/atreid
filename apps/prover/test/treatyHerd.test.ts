// The treaty and herd circuits in bb.js, the way a browser runs them (docs/21). Witnesses are the shared ones in
// apps/web/public/bench, built by ops/scripts/gen-proof-inputs.ts with test keys.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { InputMap } from "@noir-lang/noir_js";
import { agentLayer } from "@atreid/sdk";
import { G, MerkleTree, keyHash, mul } from "@atreid/veil";
import { prove, verifyLocal } from "../src/circuits.js";

const { HERD_MAX_THREATS, fingerprint, herdInputs, listHash, partyTag, rosterLeaf, termsCommitment } = agentLayer;
const bench = (c: string) => JSON.parse(readFileSync(new URL(`../../web/public/bench/${c}.json`, import.meta.url), "utf8")) as InputMap;
const bytes = (hex: string) => Buffer.from(hex.slice(2), "hex");

describe("treaty", () => {
  const w = bench("treaty");
  const kh = keyHash(mul(4242n, G));
  const epoch = 499_256n, last = epoch * 3600n - 1600n;
  /** The witness with our leaf and the terms changed together, so only the rule itself can refuse it. */
  const witness = (o: { tier?: number; clean?: boolean; min?: number; age?: bigint; rc?: boolean }): InputMap => {
    const { tier = 2, clean = true, min = 1, age = 43_200n, rc = true } = o;
    const t = new MerkleTree();
    t.insert(rosterLeaf(1111n, 3, last, true, epoch));
    const path = t.path(Number(t.insert(rosterLeaf(kh, tier, last, clean, epoch))));
    return {
      ...w, root: t.root().toString(), commitment: termsCommitment(partyTag(kh, 77n), { minTier: min, maxAge: age, requireClean: rc }).toString(),
      min_tier: String(min), max_age: age.toString(), require_clean: rc, tier: String(tier), clean, siblings: path.siblings.map(String),
    };
  };
  it("proves kept terms, and the proof holds for nothing else", async () => {
    const r = await prove("treaty", w);
    expect(r.publicInputs.length).toBe(3);
    expect(await verifyLocal("treaty", bytes(r.proof), r.publicInputs)).toBe(true);
    const bad = [...r.publicInputs];
    bad[2] = `0x${(5n).toString(16).padStart(64, "0")}`;
    expect(await verifyLocal("treaty", bytes(r.proof), bad).catch(() => false)).toBe(false);
  }, 240_000);
  it("refuses a low tier, an old proof, a lapse, softer terms, another key, salt or hour", async () => {
    await prove("treaty", witness({ clean: false, rc: false })); // a lapse the terms allow
    for (const bad of [
      witness({ min: 3 }), witness({ age: 1599n }), witness({ clean: false }), { ...w, min_tier: "0" }, { ...w, secret: "4243" },
      { ...w, salt: "78" }, { ...w, epoch: "499257" }, { ...w, tier: "3" },
    ]) await expect(prove("treaty", bad)).rejects.toThrow();
    await prove("treaty", witness({ age: 1600n })); // the edge is allowed
  }, 240_000);
});

describe("herd", () => {
  const w = bench("herd");
  const m = { agent: "0x00000000000000000000000000000000000A11CE" as const, fingerprints: [101n, 102n, 103n, 0n, 0n, 0n, 0n, 0n], blinds: [1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n] };
  it("proves immunity against a short and a full list", async () => {
    const r = await prove("herd", w);
    expect(r.publicInputs.length).toBe(4);
    expect(await verifyLocal("herd", bytes(r.proof), r.publicInputs)).toBe(true);
    const full = Array.from({ length: HERD_MAX_THREATS }, (_, i) => fingerprint({ kind: "tool", name: `tool ${i}` }));
    expect(BigInt((await prove("herd", herdInputs(m, 231n, full))).publicInputs[2]!)).toBe(listHash(231n, full));
  }, 240_000);
  it("refuses a listed component, a changed or shortened list, another agent and an empty manifest", async () => {
    const good = herdInputs(m, 231n, [201n, 202n]);
    const listed = { ...good, acc: listHash(231n, [201n, 103n]).toString(), threats: ["201", "103", ...Array<string>(62).fill("0")] };
    for (const bad of [
      listed, { ...listed, count: "1" }, { ...good, threats: ["201", "203", ...Array<string>(62).fill("0")] }, { ...good, agent: "1" },
      { ...good, fingerprints: ["101", "102", "104", "0", "0", "0", "0", "0"] }, { ...good, season: "232" }, { ...good, count: "0" }, { ...good, count: "65" },
      herdInputs({ ...m, fingerprints: Array<bigint>(8).fill(0n) }, 231n, [201n]),
    ]) await expect(prove("herd", bad)).rejects.toThrow();
  }, 240_000);
});

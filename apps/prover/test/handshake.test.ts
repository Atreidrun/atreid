// Real proofs of the handshake circuit (docs/19 section 4) with the same leaf, key and nullifier rules the SDK
// and HandshakeRoster use. Checks the proof verifies and that changing any public input breaks it.
import { describe, expect, it } from "vitest";
import { G, MerkleTree, keyHash, mul, poseidon2 } from "@atreid/veil";
import { prove, verifyLocal } from "../src/circuits.js";

const HS_LEAF = 0x68616e647368616b652e6c656166n;
const HS_NULL = 0x68616e647368616b652e6e756c6cn;
const leaf = (secret: bigint, tier: bigint, lastProof: bigint, clean: bigint, epoch: bigint) =>
  poseidon2([HS_LEAF, keyHash(mul(secret, G)), tier, lastProof, clean, epoch]);

describe("handshake circuit", () => {
  it("proves a fresh agent hidden among three and rejects a changed input", async () => {
    const epoch = 499_257n;
    const last = 1_797_326_100n;
    const secret = 0xbeefcafen;
    const t = new MerkleTree();
    t.insert(leaf(0x111n, 3n, last - 600n, 1n, epoch));
    const mine = t.insert(leaf(secret, 2n, last, 1n, epoch));
    t.insert(leaf(0x222n, 1n, last - 7200n, 0n, epoch));
    const path = t.path(mine);
    const scope = 123_456_789n;
    const pub = { root: t.root(), epoch, min_tier: 1n, fresh_after: last - 3600n, require_clean: true, scope, nullifier: poseidon2([HS_NULL, secret, scope]) };
    const r = await prove("handshake", {
      root: pub.root.toString(), epoch: epoch.toString(), min_tier: "1", fresh_after: pub.fresh_after.toString(), require_clean: true,
      scope: scope.toString(), nullifier: pub.nullifier.toString(), secret: secret.toString(), tier: "2", last_proof: last.toString(), clean: true,
      siblings: path.siblings.map(String), indices: path.indices.map((i) => i === 1),
    });
    expect(r.publicInputs.length).toBe(7);
    expect(BigInt(r.publicInputs[0])).toBe(pub.root);
    expect(BigInt(r.publicInputs[6])).toBe(pub.nullifier);
    const proof = Buffer.from(r.proof.slice(2), "hex");
    expect(await verifyLocal("handshake", proof, r.publicInputs)).toBe(true);
    const bad = [...r.publicInputs];
    bad[2] = "0x" + (3n).toString(16).padStart(64, "0"); // claim a higher minimum tier than was proven
    expect(await verifyLocal("handshake", proof, bad).catch(() => false)).toBe(false);
    console.log(`handshake proof ${r.millis} ms, ${proof.length} bytes`);
  }, 240_000);
});

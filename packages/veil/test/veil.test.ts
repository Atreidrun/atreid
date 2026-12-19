import { describe, expect, it } from "vitest";
import vectors from "../../shared/test-vectors/poseidon2.json" with { type: "json" };
import {
  poseidon2, MerkleTree, rootFromPath, encrypt, decrypt, mul, G, onCurve, deriveVeilKeys,
  combineShares, GRUMPKIN_N, mod, accountNullifier, VEIL_KEY_MESSAGE,
} from "../src/index.js";

describe("veil primitives", () => {
  it("matches the hash vectors", () => {
    for (const c of vectors.hash) expect(String(poseidon2(c.inputs.map(BigInt)))).toBe(c.out);
  });

  it("merkle paths rebuild the root", () => {
    const t = new MerkleTree();
    for (const l of vectors.merkle.leaves) t.insert(BigInt(l));
    expect(String(t.root())).toBe(vectors.merkle.roots.at(-1));
    const { siblings, indices } = t.path(3);
    expect(rootFromPath(44n, siblings, indices)).toBe(t.root());
  });

  it("encrypts to the right key only", () => {
    const sk = 12345n;
    const c = encrypt([1n, 2n, 3n], mul(sk, G), 777n);
    expect(decrypt(c, sk)).toEqual([1n, 2n, 3n]);
    expect(decrypt(c, sk + 1n)).toBeUndefined();
  });

  it("derives stable keys from a signature", () => {
    const sig = ("0x" + "ab".repeat(65)) as `0x${string}`;
    const a = deriveVeilKeys(sig);
    expect(deriveVeilKeys(sig).ownerKeyHash).toBe(a.ownerKeyHash);
    expect(onCurve(a.spendingPub)).toBe(true);
  });

  it("signs the fixed message from docs/18 section 11", () => {
    expect(VEIL_KEY_MESSAGE).toBe("Atreid Veil key v1");
  });

  it("3 of 5 threshold decryption recovers the escape key", () => {
    const coeffs = [98765n, 4321n, 55n]; // f(x) = d + a1 x + a2 x^2, d = 98765
    const f = (x: bigint) => mod(coeffs[0] + coeffs[1] * x + coeffs[2] * x * x, GRUMPKIN_N);
    const lanternPub = mul(coeffs[0], G);
    const leaseSecret = 424242n;
    const c = encrypt([leaseSecret, 99n], lanternPub, 31337n);
    const shares = [1n, 3n, 5n].map((i) => ({ index: i, share: mul(f(i), c.ephemeral) }));
    const S = combineShares(shares);
    const m = c.data.map((d, i) => mod(d - poseidon2([S.x, S.y, BigInt(i)])));
    expect(m[0]).toBe(leaseSecret);
    expect(accountNullifier(m[0], 0n)).toBe(accountNullifier(leaseSecret, 0n));
  });
});

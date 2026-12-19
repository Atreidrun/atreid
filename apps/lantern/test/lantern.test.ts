import { describe, expect, it } from "vitest";
import { encrypt, mul, G, GRUMPKIN_N, mod, poseidon2 } from "@atreid/veil";
import { shouldAnswer, makeShare, combine, pubOf, STATUS_LAPSED } from "../src/logic.js";

const coeffs = [111n, 222n, 333n];
const f = (x: bigint) => mod(coeffs[0] + coeffs[1] * x + coeffs[2] * x * x, GRUMPKIN_N);
const lanternPub = mul(coeffs[0], G);
const ct = encrypt([4242n, 777n], lanternPub, 999n);
const escape = [ct.ephemeral.x, ct.ephemeral.y, ct.data[0], ct.data[1], ct.tag];
const member = (i: bigint) => ({ index: i, sharePub: pubOf(f(i)), ...makeShare(f(i), escape) });

describe("lantern", () => {
  it("refuses anything but a lapsed Lease", () => {
    expect(shouldAnswer({ leaseId: 1n, status: 1, escape }).ok).toBe(false);
    expect(shouldAnswer({ leaseId: 1n, status: STATUS_LAPSED, escape: [] }).ok).toBe(false);
    expect(shouldAnswer({ leaseId: 1n, status: STATUS_LAPSED, escape }).ok).toBe(true);
  });

  it("3 valid shares reveal the keys", () => {
    const keys = combine(escape, [member(1n), member(4n), member(5n)]);
    expect(keys).toEqual({ leaseSecret: 4242n, viewKey: 777n });
    expect(poseidon2([keys!.leaseSecret])).toBe(poseidon2([4242n]));
  });

  it("two shares are not enough", () => {
    expect(combine(escape, [member(1n), member(2n)])).toBeUndefined();
  });

  it("a fake share is rejected by its DLEQ", () => {
    const fake = { ...member(3n), share: mul(5n, G) };
    expect(combine(escape, [member(1n), member(2n), fake])).toBeUndefined();
  });
});

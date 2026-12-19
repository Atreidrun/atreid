import { describe, expect, it } from "vitest";
import { fitStorm, stormPrice, stormProblem, stormScoreBps, stormShockBps } from "../src/index.js";

const pad = (xs: number[]) => [...xs.map(BigInt), ...Array(32 - xs.length).fill(0n)] as bigint[];

describe("storm math", () => {
  it("rounds the shock up and the price down", () => {
    expect([1, 2, 3, 4].map((l) => stormShockBps(1_001n, l))).toEqual([251n, 501n, 751n, 1_001n]);
    expect(stormPrice(3n, 1_000n, 4)).toBe(2n);
    expect(stormPrice(10n ** 18n, 0n, 4)).toBe(10n ** 18n);
  });
  it("accepts broad storms only", () => {
    expect(stormProblem(pad([0, 1_000, 3_000, 2_000]), 4)).toBeNull();
    expect(stormProblem(pad([0, 1_000, 3_001, 2_000]), 4)).toMatch(/3 times/);
    expect(stormProblem(pad([1, 1_000, 1_000]), 3)).toMatch(/USDG/);
    expect(stormProblem(pad([0, 1_000, 0]), 3)).toMatch(/slot 2/);
    expect(stormProblem(pad([0, 1_000, 1_000]), 2)).toMatch(/not listed/);
    expect(stormProblem(pad([0, 499]), 2)).toMatch(/5% to 90%/);
    expect(stormProblem(pad([0, 9_001]), 2)).toMatch(/5% to 90%/);
  });
  it("fits any falls into a valid storm and marks what changed", () => {
    for (const w of [[0, 4_000, 100, 1_500], [0, 0, 0, 0], [50, 9_999, 9_999, 1], [0, 2_000, 1_000, 3_000]]) {
      const r = fitStorm(pad(w), 4);
      expect(stormProblem(r.drops, 4)).toBeNull();
      expect(r.changed).toEqual(r.drops.flatMap((d, i) => (d === pad(w)[i] ? [] : [i])));
    }
    expect(fitStorm(pad([0, 2_000, 1_000, 3_000]), 4).changed).toEqual([]);
    expect(fitStorm(pad([0, 4_000, 100, 1_500]), 4)).toMatchObject({ changed: [2] });
    expect(fitStorm(pad([0, 4_000, 100, 1_500]), 4).drops.slice(0, 4)).toEqual([0n, 4_000n, 1_334n, 1_500n]);
  });
  it("scores a storm by how close it came, in both directions", () => {
    const first = pad([1, 100, 100]);
    expect(stormScoreBps(pad([0, 2_000, 2_000]), first, pad([1, 80, 80]))).toBe(10_000n);
    expect(stormScoreBps(pad([0, 1_000, 1_000]), first, pad([1, 80, 80]))).toBe(5_000n);
    expect(stormScoreBps(pad([0, 4_000, 4_000]), first, pad([1, 80, 80]))).toBe(5_000n);
    expect(stormScoreBps(pad([0, 2_000, 2_000]), first, pad([1, 98, 98]))).toBeNull(); // a quiet week
    expect(stormScoreBps(pad([0, 2_000, 2_000, 2_000]), pad([1, 100, 0, 0]), pad([1, 80, 80, 80]))).toBeNull(); // too few prices
  });
});

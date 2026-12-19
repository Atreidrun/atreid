import { describe, expect, it } from "vitest";
import vectors from "../test-vectors/math.json" with { type: "json" };
import { assetValue, debtUsd, risk, thetaProofWad, WAD } from "../src/math.js";

describe("math vectors", () => {
  it("has at least 200 cases", () => expect(vectors.cases.length).toBeGreaterThanOrEqual(200));
  it.each(vectors.cases.map((c, i) => [i, c] as const))("case %i", (_, c) => {
    const v = assetValue(BigInt(c.input.balance), BigInt(c.input.priceWad), c.input.decimals);
    const u = assetValue(BigInt(c.input.usdg), WAD, 6);
    const d = debtUsd(BigInt(c.input.debtUsdg), WAD, 6);
    const r = risk({ values: [v, u], ltvBps: [5000n, 9500n], ltBps: [6500n, 9500n], debtUsd: d });
    expect(String(v)).toBe(c.output.value);
    expect(String(r.tensionWad)).toBe(c.output.tensionWad);
    expect(String(r.equityBps)).toBe(c.output.equityBps);
  });
  it("worked example, docs/05 section 7", () => {
    const r = risk({ values: [1800n * WAD, 500n * WAD], ltvBps: [5000n, 9500n], ltBps: [6500n, 9500n], debtUsd: 900n * WAD });
    expect(r.borrowCapacityUsd).toBe(1375n * WAD);
    expect(r.liqCapacityUsd).toBe(1645n * WAD);
    expect(r.equityBps).toBe(6086n);
    expect(r.tensionWad <= thetaProofWad(300n)).toBe(true);
  });
});

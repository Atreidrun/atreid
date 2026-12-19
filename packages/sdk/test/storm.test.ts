import { describe, expect, it } from "vitest";
import { testStorms } from "../src/agentlayer/storm.js";
import type { ChainParams } from "../src/index.js";

const WAD = 10n ** 18n;
const S = 32;
const fill = (xs: bigint[]) => [...xs, ...Array(S - xs.length).fill(0n)] as bigint[];
const p: ChainParams = {
  decimals: [6, ...Array(S - 1).fill(18)], enabled: [true, true, ...Array(S - 2).fill(false)],
  ltvOpenBps: fill([9500n, 5000n]), ltvClosedBps: fill([9500n, 3500n]), ltOpenBps: fill([9500n, 6500n]), ltClosedBps: fill([9500n, 5000n]),
  maxExposureUsd: fill([]), minEquityBps: 3000n, maxSlippageBps: 100n, epochMoveBps: 300n,
};
const cat = [1000n, 3000n, 6000n, 3000n].map((d) => fill([0n, d]));
const pct = (w: bigint) => Number((w * 1000n) / WAD) / 10;

describe("storm levels", () => {
  it("matches the worked example of docs/20 section 2.8", () => {
    const r = testStorms(p, fill([WAD, 180n * WAD]), fill([500_000_000n, 10n * WAD]), 909_000_000n, cat);
    expect(r.map((x) => x.passes)).toEqual([true, true, false, false]);
    expect(r.map((x) => Math.round(pct(x.worstTensionWad)))).toEqual([73, 82, 94, 109]);
  });
  it("refuses a Lease without debt and a held asset without a price", () => {
    expect(() => testStorms(p, fill([WAD, 180n * WAD]), fill([1n, 1n]), 0n, cat)).toThrow(/debt/);
    expect(() => testStorms(p, fill([WAD]), fill([1n, 1n]), 1n, cat)).toThrow(/stale/);
  });
});

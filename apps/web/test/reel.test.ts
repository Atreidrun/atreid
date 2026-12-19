import { describe, expect, it } from "vitest";
import { reelState, reelQuote, minSeizeOf, statedDebt, type ReelInput } from "../lib/reel";

const E18 = 10n ** 18n;
// docs/05 section 7, after the lapse: 10 NVDA at 85 USD, 500 USDG, 900 USDG of debt, market closed past the grace period.
const base = (over: Partial<ReelInput> = {}): ReelInput => ({
  debt: 900_000_000n,
  balances: [500_000_000n, 10n * E18],
  prices: [E18, 85n * E18],
  decimals: [6, 18],
  ltBps: [9_500n, 5_000n],
  bonusBps: [0n, 800n],
  closeFactorBps: 5_000n,
  fullCloseTensionWad: 105n * 10n ** 16n,
  dustUsd: 10n * E18,
  ...over,
});

describe("reel preview (docs/05 section 4)", () => {
  it("repays with the Lease's own USDG first and caps the reeler at the close factor", () => {
    const s = reelState(base());
    expect(s.tensionNow).toBe(E18); // 900 / 900
    expect(s.usdgFirst).toBe(500_000_000n);
    expect(s.debt1).toBe(400_000_000n);
    expect(s.tensionWad).toBe((400n * E18 * E18 + 425n * E18 - 1n) / (425n * E18)); // 400 / 425, rounded up
    expect(s.fullClose).toBe(false);
    expect(s.maxRepay).toBe(200_000_000n);
    expect(s.seizable.map((x) => x.slot)).toEqual([1]);
  });

  it("pays the 8% bonus in the seized asset and lowers tension", () => {
    const q = reelQuote(base(), 1, 10n ** 12n);
    expect(q.repay).toBe(200_000_000n); // the request is capped at maxRepay
    expect(q.seize).toBe((216n * E18 * E18) / (85n * E18)); // 216 USD of NVDA, rounded down
    expect(q.tensionAfterWad < q.tensionWad).toBe(true);
    expect(q.emptied).toBe(false);
    expect(minSeizeOf(q.seize)).toBe((q.seize * 995n) / 1000n);
  });

  it("allows a full close at 105% tension or more", () => {
    const s = reelState(base({ prices: [E18, 60n * E18] })); // 400 / 300 after its USDG
    expect(s.fullClose).toBe(true);
    expect(s.maxRepay).toBe(s.debt1);
  });

  it("allows a full close when the debt left is dust (10 USD or less)", () => {
    const s = reelState(base({ debt: 505_000_000n }));
    expect(s.debt1).toBe(5_000_000n);
    expect(s.fullClose).toBe(true);
    expect(s.maxRepay).toBe(5_000_000n);
  });

  it("caps the seize at the balance and lowers the repay to match", () => {
    const q = reelQuote(base({ balances: [0n, E18], prices: [E18, 85n * E18] }), 1, 10n ** 12n);
    expect(q.seize).toBe(E18);
    // 85 USD of NVDA covers 85 / 1.08 USD of debt, rounded up.
    expect(q.repay).toBe((((85n * E18 * 10_000n + 10_799n) / 10_800n) * 1_000_000n + E18 - 1n) / E18);
    expect(q.emptied).toBe(true);
  });

  it("asks nothing of the reeler when the Lease's USDG covers the debt", () => {
    const q = reelQuote(base({ balances: [1_000_000_000n, 10n * E18] }), 1, 100_000_000n);
    expect(q.debt1).toBe(0n);
    expect(q.repay).toBe(0n);
    expect(q.seize).toBe(0n);
  });

  it("states the debt a little high so the proof still holds a few blocks later", () => {
    expect(statedDebt(20_000_000n)).toBe(20_001_000n);
  });
});

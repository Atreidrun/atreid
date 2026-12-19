import { describe, expect, it } from "vitest";
import { repayDebtAfter, maxRepayOf, withInterestBuffer } from "../src/chain.js";

const USDG = 10n ** 6n;

/**
 * ShieldedPool.repay at execution: the vault takes min(amount, live debt), a partial repay can leave one unit more
 * than the exact remainder (scaled debt is reduced rounding down), and the call reverts when the vault then holds
 * more than debt_after. The surplus of an overpayment goes to the owner address.
 */
function contractRepay(liveDebt: bigint, amount: bigint, debtAfter: bigint) {
  const repaid = amount < liveDebt ? amount : liveDebt;
  const remaining = repaid === liveDebt ? 0n : liveDebt - repaid + 1n;
  return { ok: remaining <= debtAfter, refund: amount - repaid, remaining };
}

describe("repay debt_after", () => {
  const D = 1_000n * USDG;
  // Interest while proving and confirming, up to the 0.01% buffer (about 9 hours at 10% a year).
  const accrued = D / 10_000n;

  it("is accepted for the displayed debt even after interest accrued (it used to state 0 and revert)", () => {
    const old = 0n; // previous SDK: amount >= debt read before proving gave debt_after 0
    expect(contractRepay(D + 30n, D, old).ok).toBe(false);
    const after = repayDebtAfter(D, D);
    expect(after).toBe(D / 10_000n + 1n);
    expect(contractRepay(D + accrued, D, after).ok).toBe(true);
  });

  it("is accepted for any amount, partial or full, while accrual stays within the buffer", () => {
    for (const amount of [1n, USDG, D / 2n, D - 1n, D, D + 1n, D + accrued, withInterestBuffer(D), 2n * D]) {
      for (const acc of [0n, 1n, accrued]) {
        expect(contractRepay(D + acc, amount, repayDebtAfter(D, amount)).ok, `amount ${amount} acc ${acc}`).toBe(true);
      }
    }
  });

  it("small remainders no longer revert (the old buffer only covered the remainder)", () => {
    const amount = D - USDG; // leave 1 USDG
    const oldAfter = withInterestBuffer(D - amount);
    expect(contractRepay(D + 1_000n, amount, oldAfter).ok).toBe(false);
    expect(contractRepay(D + 1_000n, amount, repayDebtAfter(D, amount)).ok).toBe(true);
  });

  it("states 0 once the amount covers the buffered debt, and the surplus is refunded", () => {
    const amount = withInterestBuffer(D);
    expect(repayDebtAfter(D, amount)).toBe(0n);
    const r = contractRepay(D + accrued, amount, 0n);
    expect(r.ok).toBe(true);
    expect(r.refund).toBe(amount - D - accrued);
  });

  it("never goes negative", () => {
    expect(repayDebtAfter(0n, 5n)).toBe(0n);
    expect(repayDebtAfter(D, 10n * D)).toBe(0n);
  });
});

describe("maxRepay", () => {
  const D = 250n * USDG;
  it("takes the buffered debt when the note holds enough", () => {
    expect(maxRepayOf(1_000n * USDG, D)).toEqual({ amount: withInterestBuffer(D), clearsDebt: true });
    expect(repayDebtAfter(D, maxRepayOf(1_000n * USDG, D).amount)).toBe(0n);
  });
  it("takes all the note's USDG when it holds less, and says it will not clear the debt", () => {
    expect(maxRepayOf(D, D)).toEqual({ amount: D, clearsDebt: false });
    expect(maxRepayOf(10n * USDG, D)).toEqual({ amount: 10n * USDG, clearsDebt: false });
  });
  it("is zero with no debt", () => {
    expect(maxRepayOf(10n * USDG, 0n)).toEqual({ amount: 0n, clearsDebt: true });
  });
});

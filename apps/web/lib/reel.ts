// Reel-in preview (docs/05 section 4), the same integer math as the reel circuit and packages/shared/src/math.ts.
// Pure: used by the server page, the browser panel and the tests. Bigints only (R14).
import { risk, reel, assetValue, debtUsd, BPS } from "@atreid/shared";

export type ReelInput = {
  debt: bigint; // USDG raw the Lease owes (stated debt)
  balances: bigint[]; // the Lease's revealed note, one per slot
  prices: bigint[]; // price epoch prices, WAD; 0 when stale
  decimals: number[];
  ltBps: bigint[]; // liquidation LT per slot for the current session (low tide only after the grace period)
  bonusBps: bigint[]; // reel bonus per slot
  closeFactorBps: bigint;
  fullCloseTensionWad: bigint;
  dustUsd: bigint;
};

const values = (b: bigint[], i: ReelInput) => b.map((x, s) => (x === 0n || !i.prices[s] ? 0n : assetValue(x, i.prices[s], i.decimals[s])));
const tension = (b: bigint[], debt: bigint, i: ReelInput) =>
  risk({ values: values(b, i), ltvBps: b.map(() => 0n), ltBps: i.ltBps.slice(0, b.length), debtUsd: debtUsd(debt, i.prices[0], i.decimals[0]) }).tensionWad;

/** Step 1 (the Lease's own USDG repays first, no bonus) and the most a reeler may repay after it. */
export function reelState(i: ReelInput) {
  const usdgFirst = i.balances[0] < i.debt ? i.balances[0] : i.debt;
  const after = [...i.balances];
  after[0] -= usdgFirst;
  const debt1 = i.debt - usdgFirst;
  const tensionNow = tension(i.balances, i.debt, i);
  const tensionWad = debt1 === 0n ? 0n : tension(after, debt1, i);
  const fullClose = debt1 > 0n && (tensionWad >= i.fullCloseTensionWad || debtUsd(debt1, i.prices[0], i.decimals[0]) <= i.dustUsd);
  const maxRepay = debt1 === 0n ? 0n : fullClose ? debt1 : (debt1 * i.closeFactorBps) / BPS;
  // Assets a reeler can take: listed Stock Tokens the Lease holds, with a fresh price.
  const seizable = after.map((b, s) => ({ slot: s, balance: b })).filter((x) => x.slot > 0 && x.balance > 0n && i.prices[x.slot] > 0n);
  return { usdgFirst, debt1, balancesAfterUsdg: after, tensionNow, tensionWad, fullClose, maxRepay, seizable };
}

/** What a reeler pays and receives for one asset and a requested repay. Matches the reel circuit exactly. */
export function reelQuote(i: ReelInput, slot: number, repayRequested: bigint) {
  const st = reelState(i);
  if (st.debt1 === 0n) return { ...st, slot, repay: 0n, seize: 0n, seizeValueUsd: 0n, repayUsd: 0n, tensionAfterWad: 0n, emptied: st.balancesAfterUsdg.every((x) => x === 0n), debtAfter: 0n };
  const out = reel(
    { fullCloseTensionWad: i.fullCloseTensionWad, dustUsd: i.dustUsd, closeFactorBps: i.closeFactorBps, reelBonusBps: i.bonusBps[slot] },
    st.tensionWad, st.debt1, debtUsd(st.debt1, i.prices[0], i.decimals[0]), repayRequested,
    i.prices[0], i.decimals[0], i.prices[slot], i.decimals[slot], st.balancesAfterUsdg[slot],
  );
  const b = [...st.balancesAfterUsdg];
  b[slot] -= out.seize;
  const debtAfter = st.debt1 - out.repay;
  return {
    ...st, slot, repay: out.repay, seize: out.seize,
    seizeValueUsd: out.seize === 0n ? 0n : assetValue(out.seize, i.prices[slot], i.decimals[slot]),
    repayUsd: debtUsd(out.repay, i.prices[0], i.decimals[0]),
    tensionAfterWad: debtAfter === 0n ? 0n : tension(b, debtAfter, i),
    emptied: b.every((x) => x === 0n), debtAfter,
  };
}

/** The reeler receives at least this, or the transaction reverts: the preview minus 0.5%. */
export const minSeizeOf = (seize: bigint) => (seize * 995n) / 1000n;

/** Stated debt for the proof: live debt plus half the pool's 0.01% tolerance, so it still holds a few blocks later. */
export const statedDebt = (live: bigint) => live + live / 20_000n;

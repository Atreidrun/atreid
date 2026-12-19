// docs/05. Must agree bit for bit with AtreidMath.sol and risk.nr. bigint only (R14).
export const WAD = 10n ** 18n;
export const RAY = 10n ** 27n;
export const BPS = 10_000n;
export const MAX_UINT = (1n << 256n) - 1n;
export const SECONDS_PER_YEAR = 31_536_000n;

export const mulDivDown = (a: bigint, b: bigint, d: bigint): bigint => (a * b) / d;
export const mulDivUp = (a: bigint, b: bigint, d: bigint): bigint => {
  const p = a * b;
  return p === 0n ? 0n : (p - 1n) / d + 1n;
};

/** value(a) = mulDiv(b, p, 10**d), rounded down. */
export const assetValue = (balance: bigint, priceWad: bigint, decimals: number): bigint =>
  mulDivDown(balance, priceWad, 10n ** BigInt(decimals));

/** Liquidation mode with stale price: last price minus haircut. */
export const staleValue = (balance: bigint, lastPriceWad: bigint, decimals: number, staleHaircutBps: bigint): bigint =>
  lastPriceWad === 0n ? 0n : assetValue(balance, (lastPriceWad * (BPS - staleHaircutBps)) / BPS, decimals);

/** debtUsd rounded up. */
export const debtUsd = (debtUsdg: bigint, priceUsdgWad: bigint, decimalsUsdg: number): bigint =>
  mulDivUp(debtUsdg, priceUsdgWad, 10n ** BigInt(decimalsUsdg));

export type Position = { values: bigint[]; ltvBps: bigint[]; ltBps: bigint[]; debtUsd: bigint };
export type Risk = { collateralUsd: bigint; borrowCapacityUsd: bigint; liqCapacityUsd: bigint; tensionWad: bigint; borrowTensionWad: bigint; equityBps: bigint };

export function risk(p: Position): Risk {
  let collateralUsd = 0n, borrowCapacityUsd = 0n, liqCapacityUsd = 0n;
  for (let i = 0; i < p.values.length; i++) {
    collateralUsd += p.values[i];
    borrowCapacityUsd += (p.values[i] * p.ltvBps[i]) / BPS;
    liqCapacityUsd += (p.values[i] * p.ltBps[i]) / BPS;
  }
  const d = p.debtUsd;
  const tensionWad = d === 0n ? 0n : liqCapacityUsd === 0n ? MAX_UINT : mulDivUp(d, WAD, liqCapacityUsd);
  const borrowTensionWad = d === 0n ? 0n : borrowCapacityUsd === 0n ? MAX_UINT : mulDivUp(d, WAD, borrowCapacityUsd);
  const equityBps = collateralUsd === 0n || collateralUsd <= d ? 0n : ((collateralUsd - d) * BPS) / collateralUsd;
  return { collateralUsd, borrowCapacityUsd, liqCapacityUsd, tensionWad, borrowTensionWad, equityBps };
}

/** θ_proof = (1 - Δ) × 0.95 in WAD. */
export const thetaProofWad = (epochMoveBps: bigint): bigint => ((BPS - epochMoveBps) * 9_500n * WAD) / (BPS * BPS);

export type RateModel = { base: bigint; slope1: bigint; kink: bigint; slope2: bigint };
export const utilizationWad = (totalDebt: bigint, idle: bigint): bigint =>
  idle + totalDebt === 0n ? 0n : (totalDebt * WAD) / (idle + totalDebt);
export function baseRateWad(m: RateModel, uWad: bigint): bigint {
  if (uWad <= m.kink) return m.base + (m.slope1 * uWad) / WAD;
  return m.base + (m.slope1 * m.kink) / WAD + (m.slope2 * (uWad - m.kink)) / WAD;
}
export const tierRateWad = (baseWad: bigint, premiumBps: bigint): bigint => baseWad + premiumBps * 10n ** 14n;
export const accrueIndexRay = (indexRay: bigint, rateWad: bigint, dt: bigint): bigint =>
  (indexRay * (RAY + (rateWad * dt * 10n ** 9n) / SECONDS_PER_YEAR)) / RAY;

export type ReelParams = { fullCloseTensionWad: bigint; dustUsd: bigint; closeFactorBps: bigint; reelBonusBps: bigint };
/** docs/05 section 4. repayUsd assumes USDG at 1e18 with 6 decimals handled by caller via debtUsd(). */
export function reel(p: ReelParams, tensionWad: bigint, debtUsdgAmt: bigint, debtUsdValue: bigint, repayAmount: bigint,
  usdgPriceWad: bigint, usdgDecimals: number, assetPriceWad: bigint, assetDecimals: number, assetBalance: bigint) {
  const maxRepay = tensionWad >= p.fullCloseTensionWad || debtUsdValue <= p.dustUsd ? debtUsdgAmt : (debtUsdgAmt * p.closeFactorBps) / BPS;
  let repay = repayAmount < maxRepay ? repayAmount : maxRepay;
  const repayUsd = mulDivDown(repay, usdgPriceWad, 10n ** BigInt(usdgDecimals));
  const seizeUsd = (repayUsd * (BPS + p.reelBonusBps)) / BPS;
  let seize = mulDivDown(seizeUsd, 10n ** BigInt(assetDecimals), assetPriceWad);
  if (seize > assetBalance) {
    seize = assetBalance;
    const seizeValue = assetValue(seize, assetPriceWad, assetDecimals);
    const repayUsdCapped = mulDivUp(seizeValue, BPS, BPS + p.reelBonusBps);
    repay = mulDivUp(repayUsdCapped, 10n ** BigInt(usdgDecimals), usdgPriceWad);
  }
  return { repay, seize };
}

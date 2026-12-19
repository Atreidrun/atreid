// Same rules as the circuits (docs/05 section 2), so the SDK refuses what a proof would refuse.
import { risk, assetValue, debtUsd, thetaProofWad, WAD, mulDivDown } from "@atreid/shared";

export type ChainParams = {
  decimals: number[]; // per slot
  enabled: boolean[];
  ltvOpenBps: bigint[];
  ltvClosedBps: bigint[];
  ltOpenBps: bigint[];
  ltClosedBps: bigint[];
  maxExposureUsd: bigint[];
  minEquityBps: bigint;
  maxSlippageBps: bigint;
  epochMoveBps: bigint;
};

export type Market = { prices: bigint[]; sessionOpen: boolean; closedAfterGrace: boolean };

export type Tide = "high" | "low";

function values(p: ChainParams, balances: bigint[], prices: bigint[]): bigint[] {
  return balances.map((b, s) => (b === 0n ? 0n : assetValue(b, prices[s], p.decimals[s])));
}

function actionParams(p: ChainParams, open: boolean) {
  const ltv = p.enabled.map((e, s) => (e ? (open ? p.ltvOpenBps[s] : p.ltvClosedBps[s]) : 0n));
  const lt = p.enabled.map((e, s) => (e ? (open ? p.ltOpenBps[s] : p.ltClosedBps[s]) : p.ltClosedBps[s]));
  return { ltv, lt };
}

export function actionRisk(p: ChainParams, m: Market, balances: bigint[], debtUsdg: bigint) {
  const { ltv, lt } = actionParams(p, m.sessionOpen);
  return risk({ values: values(p, balances, m.prices), ltvBps: ltv, ltBps: lt, debtUsd: debtUsd(debtUsdg, m.prices[0], p.decimals[0]) });
}

export function liquidationRisk(p: ChainParams, m: Market, balances: bigint[], debtUsdg: bigint) {
  const lt = p.enabled.map((e, s) => (!e || m.closedAfterGrace ? p.ltClosedBps[s] : p.ltOpenBps[s]));
  return risk({ values: values(p, balances, m.prices), ltvBps: lt.map(() => 0n), ltBps: lt, debtUsd: debtUsd(debtUsdg, m.prices[0], p.decimals[0]) });
}

export type TradeQuote = { expectedOut: bigint; minOut: bigint; tensionAfterWad: bigint; allowed: boolean; reason?: string; tide: Tide };

/** Oracle based expected output for a USDG pair. */
export function oracleOut(p: ChainParams, m: Market, slotIn: number, slotOut: number, amountIn: bigint): bigint {
  const usd = assetValue(amountIn, m.prices[slotIn], p.decimals[slotIn]);
  return mulDivDown(usd, 10n ** BigInt(p.decimals[slotOut]), m.prices[slotOut]);
}

export function quoteTrade(
  p: ChainParams, m: Market, balances: bigint[], debtCeiling: bigint,
  slotIn: number, slotOut: number, amountIn: bigint, slippageBps: bigint, poolQuote?: bigint,
): TradeQuote {
  const tide: Tide = m.sessionOpen ? "high" : "low";
  const refuse = (reason: string): TradeQuote => ({ expectedOut: 0n, minOut: 0n, tensionAfterWad: 0n, allowed: false, reason, tide });
  // Pair, listing and price checks come first so a bad pair never reaches the oracle math.
  if ((slotIn !== 0 && slotOut !== 0) || slotIn === slotOut) return refuse("Only pairs with USDG can trade.");
  if (!p.enabled[slotOut] || !p.enabled[slotIn]) return refuse("That asset is not listed.");
  if (m.prices[slotIn] === 0n || m.prices[slotOut] === 0n) return refuse("A price feed is stale. Actions with that asset are paused.");
  const expectedOut = poolQuote ?? oracleOut(p, m, slotIn, slotOut, amountIn);
  // docs/10 rule 2: the higher of (quote x (1 - slippage)) and (the oracle limit + 1 wei).
  const oracleLimit = (oracleOut(p, m, slotIn, slotOut, amountIn) * (10_000n - p.maxSlippageBps)) / 10_000n;
  const fromQuote = (expectedOut * (10_000n - slippageBps)) / 10_000n;
  const minOut = fromQuote > oracleLimit + 1n ? fromQuote : oracleLimit + 1n;
  const no = (reason: string): TradeQuote => ({ expectedOut, minOut, tensionAfterWad: 0n, allowed: false, reason, tide });
  if (balances[slotIn] < amountIn) return no("Not enough balance in the note.");
  const after = [...balances];
  after[slotIn] -= amountIn;
  after[slotOut] += minOut;
  const v = values(p, after, m.prices);
  for (let s = 1; s < p.maxExposureUsd.length; s++) if (v[s] > p.maxExposureUsd[s]) return no("Exposure cap for that asset would be passed.");
  const theta = thetaProofWad(p.epochMoveBps);
  const r = actionRisk(p, m, after, debtCeiling);
  if (debtCeiling === 0n) return { expectedOut, minOut, tensionAfterWad: r.tensionWad, allowed: true, tide };
  const before = actionRisk(p, m, balances, debtCeiling);
  const within = r.borrowTensionWad <= WAD && r.tensionWad <= theta;
  const reduces = r.tensionWad < before.tensionWad && r.tensionWad <= theta;
  if (!within && !reduces) return { ...no(m.sessionOpen ? "Trade blocked. Tension would pass the limit." : "Low tide. Borrowing limits are tighter until the market opens."), tensionAfterWad: r.tensionWad };
  return { expectedOut, minOut, tensionAfterWad: r.tensionWad, allowed: true, tide };
}

export type BorrowQuote = { allowed: boolean; reason?: string; tensionAfterWad: bigint; creditLeft: bigint; tide: Tide };

export function quoteBorrow(p: ChainParams, m: Market, balances: bigint[], debt: bigint, creditLine: bigint, amount: bigint): BorrowQuote {
  const tide: Tide = m.sessionOpen ? "high" : "low";
  const creditLeft = creditLine > debt ? creditLine - debt : 0n;
  const after = [...balances];
  after[0] += amount;
  const r = actionRisk(p, m, after, debt + amount);
  const base = { tensionAfterWad: r.tensionWad, creditLeft, tide };
  if (amount > creditLeft) return { ...base, allowed: false, reason: "Borrow blocked. The amount is above the credit line for this tier." };
  if (r.borrowTensionWad > WAD || r.tensionWad > thetaProofWad(p.epochMoveBps) || r.equityBps < p.minEquityBps) {
    return { ...base, allowed: false, reason: m.sessionOpen ? "Borrow blocked. Tension would pass the limit. Repay or add capital." : "Low tide. Borrowing limits are tighter until the market opens." };
  }
  return { ...base, allowed: true };
}

export function healthBand(tensionWad: bigint): 0 | 1 | 2 {
  if (tensionWad < 600_000_000_000_000_000n) return 0;
  if (tensionWad < 850_000_000_000_000_000n) return 1;
  return 2;
}

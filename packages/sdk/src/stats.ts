// Port of packages/circuits/lib/src/stats.nr. The new note must carry exactly what the circuit computes.
import type { ScoreStats } from "@atreid/veil";
import { mulDivDown, BPS } from "@atreid/shared";

export function onHealthProof(s: ScoreStats, day: number, equityUsd: bigint, band: number, closedWithDebt: boolean): ScoreStats {
  const n = { ...s };
  if (n.firstDay === 0) {
    n.firstDay = day;
    n.equityStartUsd = equityUsd;
  }
  if (day !== n.lastActiveDay) {
    n.activeDays += 1;
    n.lastActiveDay = day;
  }
  n.healthProofs += 1;
  if (equityUsd > n.peakEquityUsd) n.peakEquityUsd = equityUsd;
  if (n.peakEquityUsd !== 0n) {
    const dd = Number(mulDivDown(n.peakEquityUsd - equityUsd, BPS, n.peakEquityUsd));
    if (dd > n.maxDrawdownBps) n.maxDrawdownBps = dd;
  }
  n.equityNowUsd = equityUsd;
  if (band === 2) n.sessionBreaches += 1;
  if (closedWithDebt && band >= 1) n.closedSessionUse += 1;
  return n;
}

export const onFlow = (s: ScoreStats, valueUsd: bigint, isDeposit: boolean): ScoreStats => ({
  ...s,
  netDepositsUsd: isDeposit ? s.netDepositsUsd + valueUsd : s.netDepositsUsd - valueUsd,
});

export const onTrade = (s: ScoreStats): ScoreStats => ({ ...s, tradeCount: s.tradeCount + 1 });

/** Minimum score and active days per tier (stats.nr tier_threshold). Slack needs nothing. */
export const TIER_RULES: readonly { score: number; activeDays: number }[] = [
  { score: 0, activeDays: 0 },
  { score: 550, activeDays: 7 },
  { score: 700, activeDays: 21 },
  { score: 820, activeDays: 45 },
];

const WAD = 10n ** 18n;
const minU = (a: bigint, b: bigint) => (a < b ? a : b);

export type ScoreComponents = { A: number; T: number; R: number; D: number; L: number; C: number };

/**
 * Atreid Score from a note's stats, the same integer math as `score()` in stats.nr (docs/06 section 3), for the
 * owner's own view. `today` is the UTC epoch day. Components come back as display fractions from 0 to 1.
 */
export function scoreOf(s: ScoreStats, today: number): { score: number; components: ScoreComponents } {
  const hp = s.healthProofs === 0 ? 1n : BigInt(s.healthProofs);
  const a = mulDivDown(minU(BigInt(s.activeDays), 30n), WAD, 30n);
  const t = WAD - mulDivDown(minU(BigInt(s.sessionBreaches), hp), WAD, hp);
  const r = WAD;
  const d = WAD - mulDivDown(minU(BigInt(s.maxDrawdownBps), 5000n), WAD, 5000n);
  const l = WAD - mulDivDown(minU(BigInt(s.closedSessionUse), hp), WAD, hp);
  // Return = (equityNow - equityStart - netDeposits) / (equityStart + max(netDeposits, 0)).
  const nd = s.netDepositsUsd;
  const ndPos = nd >= 0n;
  const ndAbs = ndPos ? nd : -nd;
  const base = s.equityStartUsd + (ndPos ? ndAbs : 0n);
  const topPlus = s.equityNowUsd + (ndPos ? 0n : ndAbs);
  let c = 0n;
  if (base !== 0n && topPlus > base) {
    const ret = mulDivDown(topPlus - base, WAD, base);
    const dd = mulDivDown(BigInt(s.maxDrawdownBps), WAD, BPS);
    if (ret > dd) c = minU(mulDivDown(ret - dd, 5n, 1n), WAD);
  }
  const raw = mulDivDown(15n * a + 25n * t + 20n * r + 20n * d + 10n * l + 10n * c, 1000n, 100n * WAD);
  const days = s.firstDay === 0 || today < s.firstDay ? 0n : BigInt(today - s.firstDay);
  const age = mulDivDown(minU(days, 30n), WAD, 30n);
  const cap = minU(mulDivDown(s.equityNowUsd, WAD, 1000n * WAD), WAD);
  const m1 = WAD / 2n + age / 2n;
  const m2 = WAD / 2n + cap / 2n;
  const score = mulDivDown(mulDivDown(raw, m1, WAD), m2, WAD);
  const f = (x: bigint) => Number((x * 10_000n) / WAD) / 10_000; // display only
  return { score: Number(score), components: { A: f(a), T: f(t), R: f(r), D: f(d), L: f(l), C: f(c) } };
}

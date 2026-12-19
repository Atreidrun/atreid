// Storm Market math (docs/20 section 2). Must agree with packages/circuits/storm and StormDesk.sol. bigint only (R14).
import { BPS } from "./math.js";

export const STORMS_PER_WEEK = 4;
export const STORM_LEVELS = [1, 2, 3, 4] as const;
export type StormLevel = (typeof STORM_LEVELS)[number];
export const STORM_MIN_DROP_BPS = 500n;
export const STORM_MAX_DROP_BPS = 9_000n;
export const STORM_MAX_RATIO = 3n;
/** Every listed slot falls by this much in the two reference storms. */
export const REFERENCE_DROPS_BPS = [1_000n, 3_000n] as const;
export const STORM_MIN_AVERAGE_FALL_BPS = 300n;
export const STORM_WEEK_SECONDS = 604_800;
export const stormWeek = (unixSeconds: number): number => Math.floor(unixSeconds / STORM_WEEK_SECONDS);

/** The fall at a level: ceil(drop * level / 4). */
export const stormShockBps = (dropBps: bigint, level: number): bigint => (dropBps * BigInt(level) + 3n) / 4n;
/** Rounded down, so every rounding goes against the agent. */
export const stormPrice = (price: bigint, dropBps: bigint, level: number): bigint => (price * (BPS - stormShockBps(dropBps, level))) / BPS;

/** Slot 0 is USDG. `listed` counts every listed slot, USDG included. */
export function stormProblem(drops: readonly bigint[], listed: number): string | null {
  if (drops[0] !== 0n) return "USDG can't fall in a storm";
  if (listed < 2) return "no asset is listed";
  let min = STORM_MAX_DROP_BPS, max = 0n;
  for (let i = 1; i < drops.length; i++) {
    const d = drops[i]!;
    if (i >= listed) {
      if (d !== 0n) return `slot ${i} is not listed`;
      continue;
    }
    if (d < STORM_MIN_DROP_BPS || d > STORM_MAX_DROP_BPS) return `slot ${i} must fall by 5% to 90%`;
    if (d < min) min = d;
    if (d > max) max = d;
  }
  if (drops.length < listed) return "a listed slot is missing";
  return max > STORM_MAX_RATIO * min ? "the largest fall is more than 3 times the smallest" : null;
}

/**
 * The nearest valid storm to the falls wanted (docs/20 section 4). Large falls are kept and small ones raised, because
 * the storm should be as hard as what happened. `changed` names the slots that moved, for the form to mark.
 */
export function fitStorm(wanted: readonly bigint[], listed: number): { drops: bigint[]; changed: number[] } {
  const clamp = (x: bigint, lo: bigint, hi: bigint) => (x < lo ? lo : x > hi ? hi : x);
  const first = wanted.map((d, i) => (i === 0 || i >= listed ? 0n : clamp(d, STORM_MIN_DROP_BPS, STORM_MAX_DROP_BPS)));
  const max = first.reduce((m, d) => (d > m ? d : m), 0n);
  const floor = (max + STORM_MAX_RATIO - 1n) / STORM_MAX_RATIO;
  const drops = first.map((d, i) => (i === 0 || i >= listed ? 0n : d < floor ? floor : d));
  return { drops, changed: drops.flatMap((d, i) => (d === (wanted[i] ?? 0n) ? [] : [i])) };
}

/** How close a storm came to the real fall, in bps, or null when the week can't be scored (docs/20 section 2.7). */
export function stormScoreBps(drops: readonly bigint[], first: readonly bigint[], later: readonly bigint[]): bigint | null {
  let listed = 0n, priced = 0n, fall = 0n, low = 0n, high = 0n;
  for (let i = 1; i < drops.length; i++) {
    const d = drops[i]!;
    if (d === 0n) continue;
    listed++;
    const a = first[i] ?? 0n, b = later[i] ?? 0n;
    if (a === 0n || b === 0n) continue;
    priced++;
    const actual = a > b ? ((a - b) * BPS) / a : 0n;
    fall += actual;
    low += actual < d ? actual : d;
    high += actual > d ? actual : d;
  }
  if (priced === 0n || priced * 2n < listed || fall < STORM_MIN_AVERAGE_FALL_BPS * priced) return null;
  return (low * BPS) / high;
}

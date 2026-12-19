// docs/10 section 3. Deterministic, rule based. Every input and output is bigint (R14).
import { assetValue, mulDivDown, WAD } from "@atreid/shared";

export type View = {
  balances: bigint[]; // per slot
  prices: bigint[]; // WAD per whole token, 0 = stale
  decimals: number[];
  enabled: boolean[];
  debt: bigint; // USDG units
  creditLine: bigint;
  tensionWad: bigint;
  borrowTensionWad: bigint;
  session: "OPEN" | "PRE_CLOSE" | "CLOSED";
  minutesSinceOpen: number;
  tier: number;
  nyHour: number; // New York local hour
  poolPrices?: bigint[]; // Uniswap pool price per slot, WAD
  ltvOpenBps?: bigint[]; // per slot, high tide
};

export type Action =
  | { kind: "none"; reason: string }
  | { kind: "trade"; slotIn: number; slotOut: number; amountIn: bigint; reason: string }
  | { kind: "borrow"; amount: bigint; reason: string }
  | { kind: "repay"; amount: bigint; reason: string };

const SEVENTY_PCT = (WAD * 70n) / 100n;
const value = (v: View, s: number) => (v.prices[s] === 0n ? 0n : assetValue(v.balances[s], v.prices[s], v.decimals[s]));
const equity = (v: View) => v.balances.reduce((a, _, s) => a + value(v, s), 0n) - v.debt * 10n ** 12n;
const usdToUnits = (v: View, s: number, usd: bigint) => mulDivDown(usd, 10n ** BigInt(v.decimals[s]), v.prices[s]);

/** Shared rule: above 70% tension the first move is always to cut risk (sell to USDG, then repay). */
export function cutRiskFirst(v: View): Action | null {
  if (v.tensionWad <= SEVENTY_PCT) return null;
  if (v.debt > 0n && v.balances[0] > 0n) return { kind: "repay", amount: v.balances[0] < v.debt ? v.balances[0] : v.debt, reason: "tension above 70%, repay first" };
  let best = -1;
  for (let s = 1; s < v.balances.length; s++) if (v.balances[s] > 0n && v.prices[s] > 0n && (best < 0 || value(v, s) > value(v, best))) best = s;
  if (best > 0) return { kind: "trade", slotIn: best, slotOut: 0, amountIn: v.balances[best] / 4n || v.balances[best], reason: "tension above 70%, sell to USDG" };
  return null;
}

function rebalanceTo(v: View, slot: number, targetBps: bigint, bandBps: bigint): Action {
  const eq = equity(v);
  if (eq <= 0n) return { kind: "none", reason: "no equity" };
  const cur = (value(v, slot) * 10_000n) / eq;
  const diff = cur - targetBps;
  if (diff <= bandBps && -diff <= bandBps) return { kind: "none", reason: `within band at ${cur} bps` };
  const usd = ((diff < 0n ? -diff : diff) * eq) / 10_000n;
  if (diff < 0n) {
    const amt = usd / 10n ** 12n;
    return amt > 0n && amt <= v.balances[0] ? { kind: "trade", slotIn: 0, slotOut: slot, amountIn: amt, reason: `buy to ${targetBps} bps` } : { kind: "none", reason: "not enough USDG" };
  }
  const amt = usdToUnits(v, slot, usd);
  return amt > 0n ? { kind: "trade", slotIn: slot, slotOut: 0, amountIn: amt, reason: `sell to ${targetBps} bps` } : { kind: "none", reason: "rounding" };
}

function borrowUpTo(v: View, targetBorrowTensionWad: bigint): Action | null {
  if (v.tier < 1 || v.session !== "OPEN" || v.borrowTensionWad >= targetBorrowTensionWad) return null;
  const room = v.creditLine > v.debt ? v.creditLine - v.debt : 0n;
  if (room === 0n) return null;
  // Scale debt so borrow tension reaches the target: debt * target / current, capped by the line.
  const want = v.borrowTensionWad === 0n ? room / 4n : (v.debt * targetBorrowTensionWad) / v.borrowTensionWad - v.debt;
  const amount = want < room ? want : room;
  return amount > 0n ? { kind: "borrow", amount, reason: `borrow toward ${targetBorrowTensionWad * 100n / WAD}% borrow tension` } : null;
}

/** The configured slot if it is listed and priced, else the first listed and priced slot (testnet lists fewer assets). */
export function pickSlot(v: View, preferred: number): number {
  if (v.enabled[preferred] && v.prices[preferred] > 0n) return preferred;
  for (let s = 1; s < v.enabled.length; s++) if (v.enabled[s] && v.prices[s] > 0n) return s;
  return preferred;
}

/** 3.1 Tide Keeper: SPY (slot 5 by default) at 60% in high tide, 35% from PRE_CLOSE until 30 minutes after the open. */
export function tideKeeper(v: View, preferredSlot = 5): Action {
  const cut = cutRiskFirst(v);
  if (cut) return cut;
  const high = v.session === "OPEN" && v.minutesSinceOpen >= 30;
  const t = rebalanceTo(v, pickSlot(v, preferredSlot), high ? 6_000n : 3_500n, 500n);
  if (t.kind !== "none") return t;
  return borrowUpTo(v, WAD / 2n) ?? t;
}

/** 3.2 Mean Reverter: buy when pool is 0.6% under oracle, sell when the gap closes to 0.1%. Max 10% of equity per trade. */
export function meanReverter(v: View, preferredSlot = 1): Action {
  const slot = pickSlot(v, preferredSlot);
  const cut = cutRiskFirst(v);
  if (cut) return cut;
  const pool = v.poolPrices?.[slot];
  if (!pool || v.prices[slot] === 0n) return { kind: "none", reason: "no pool price" };
  const gapBps = ((v.prices[slot] - pool) * 10_000n) / v.prices[slot];
  const maxUsd = equity(v) / 10n;
  if (gapBps >= 60n && v.session !== "CLOSED") {
    const amt = maxUsd / 10n ** 12n;
    return amt > 0n && amt <= v.balances[0] ? { kind: "trade", slotIn: 0, slotOut: slot, amountIn: amt, reason: `pool ${gapBps} bps under oracle` } : { kind: "none", reason: "not enough USDG" };
  }
  if (gapBps <= 10n && v.balances[slot] > 0n) {
    const cap = usdToUnits(v, slot, maxUsd);
    return { kind: "trade", slotIn: slot, slotOut: 0, amountIn: v.balances[slot] < cap ? v.balances[slot] : cap, reason: "gap closed" };
  }
  return { kind: "none", reason: `gap ${gapBps} bps` };
}

/** 3.3 Index Weaver: equal weight of every listed asset, rebalanced once a day at 15:00 New York in high tide. */
export function indexWeaver(v: View, lastRebalanceDay: number, today: number): Action {
  const cut = cutRiskFirst(v);
  if (cut) return cut;
  if (v.session !== "OPEN" || v.nyHour !== 15 || lastRebalanceDay === today) return borrowUpTo(v, (WAD * 40n) / 100n) ?? { kind: "none", reason: "not rebalance time" };
  const slots = v.enabled.map((_, s) => s).filter((s) => s > 0 && v.enabled[s] && v.prices[s] > 0n);
  if (!slots.length) return { kind: "none", reason: "nothing listed" };
  const target = BigInt(Math.floor(9_000 / slots.length)); // keep 10% USDG
  for (const s of slots) {
    const a = rebalanceTo(v, s, target, 200n);
    if (a.kind !== "none") return a;
  }
  return { kind: "none", reason: "balanced" };
}

/**
 * 3.4 Storm Chaser (docs/20 phase B), testnet only: borrows close to its limit, buys one asset and never cuts risk,
 * so its Lease can lapse and its book can become a replay case. It holds only USDG until it has a credit line, which
 * keeps its score free of drawdown. run.ts refuses to start it on any other chain.
 */
export function stormChaser(v: View, preferredSlot = 1): Action {
  const slot = pickSlot(v, preferredSlot);
  if (v.tier < 1 || v.creditLine === 0n) return { kind: "none", reason: "no credit line yet, holding USDG" };
  if (v.session !== "OPEN") return { kind: "none", reason: v.debt > 0n ? "market closing or closed, holding for the bounce" : "waiting for high tide" };
  const ltv = v.ltvOpenBps?.[slot];
  if (!ltv || v.prices[slot] === 0n) return { kind: "none", reason: "no price or limit for the asset" };
  if (v.debt === 0n) {
    // All in at 95% of the borrowing limit: debt x 1.01 = 0.95 x ltv x (equity + debt).
    const k = 95n * ltv;
    const want = (equity(v) * k) / (1_010_000n - k) / 10n ** 12n;
    const amount = want < v.creditLine ? want : v.creditLine;
    return amount > 0n ? { kind: "borrow", amount, reason: "the dip is the entry, borrowing to 95% of the limit" } : { kind: "none", reason: "no equity" };
  }
  // Orders stay at or under 900 USDG, below the 1,000 USDG limit in the reference policy.
  const cash = v.balances[0];
  if (cash < 1_000_000n) return { kind: "none", reason: "fully invested, holding" };
  return { kind: "trade", slotIn: 0, slotOut: slot, amountIn: cash < 900_000_000n ? cash : 900_000_000n, reason: "all in on the bounce" };
}

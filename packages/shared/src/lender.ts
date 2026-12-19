// Lender analytics from public data only (R14: bigint money math). Everything here works from what the Line
// already shows: each Lease's debt, health band, proof times and riggers' backing. Positions stay hidden, so
// the stress test is an upper bound built from the top of each band, never a forecast.
import type { LeaseSummary, Vault } from "./schemas.js";

const WAD = 10n ** 18n;
const BPS = 10_000n;

/**
 * Highest tension each public band allows, in WAD. Slack is under 60%, Taut under 85%, Strained up to the proof
 * limit θ_proof = (1 - Δ) × 0.95 with Δ = 3% (docs/05 section 4), Snapped is a lapse or 100% and above.
 */
export const BAND_TOP_WAD = {
  slack: (60n * WAD) / 100n,
  taut: (85n * WAD) / 100n,
  strained: (9215n * WAD) / 10_000n,
  snapped: WAD,
} as const;

export type GapRow = {
  gapBps: number;
  /** Leases whose worst case recoverable value falls under their debt. */
  leasesShort: number;
  /** Debt not covered by the Leases' own capital in the worst case. */
  shortfall: bigint;
  /** Part of the shortfall riggers' stakes would cover, capped per Lease by its backing. */
  byRiggers: bigint;
  /** Part the Insurance Fund would cover. It is a limited reserve, and this assumes it is all available. */
  byFund: bigint;
  /** What would reach lenders. */
  toLenders: bigint;
  /** toLenders as a share of the vault's assets, in basis points (rounded up). */
  lenderLossBps: number;
};

const ceilDiv = (a: bigint, b: bigint) => (a === 0n ? 0n : (a - 1n) / b + 1n);

/** Leases that still carry debt the vault could lose: live ones and lapsed ones not yet cleared. */
function exposed(line: LeaseSummary[]): LeaseSummary[] {
  return line.filter((l) => BigInt(l.debt) > 0n && l.status !== "retired");
}

/**
 * Worst case loss for every exposed Lease if every stock gapped down by `gapBps` at once, the agent held only
 * long stock, and its tension sat at the top of its band. Value after the gap is debt / tension × (1 - gap),
 * so the shortfall is debt - that, when positive. A lapsed Lease counts at 100% tension.
 */
export function gapStress(args: {
  line: LeaseSummary[];
  backingByLease?: Record<string, bigint>;
  insuranceFund: bigint;
  totalAssets: bigint;
  gapsBps: number[];
}): GapRow[] {
  const rows = exposed(args.line);
  return args.gapsBps.map((gapBps) => {
    const keep = BPS - BigInt(Math.max(0, Math.min(10_000, gapBps)));
    let shortfall = 0n;
    let byRiggers = 0n;
    let leasesShort = 0;
    for (const l of rows) {
      const debt = BigInt(l.debt);
      const top = l.status === "revealed" || l.status === "lapsed" ? WAD : BAND_TOP_WAD[l.band];
      // Recoverable value after the gap, rounded down so the shortfall is never understated.
      const value = (debt * WAD * keep) / (top * BPS);
      if (value >= debt) continue;
      const s = debt - value;
      leasesShort += 1;
      shortfall += s;
      const b = args.backingByLease?.[l.leaseId] ?? 0n;
      byRiggers += s < b ? s : b;
    }
    const afterRiggers = shortfall - byRiggers;
    const byFund = afterRiggers < args.insuranceFund ? afterRiggers : args.insuranceFund;
    const toLenders = afterRiggers - byFund;
    const lenderLossBps = args.totalAssets > 0n ? Number(ceilDiv(toLenders * BPS, args.totalAssets)) : 0;
    return { gapBps, leasesShort, shortfall, byRiggers, byFund, toLenders, lenderLossBps };
  });
}

/** The smallest market-wide gap, in basis points, at which lenders would take any loss (0 to 10,000). */
export function breakEvenGapBps(args: Omit<Parameters<typeof gapStress>[0], "gapsBps">): number {
  let lo = 0;
  let hi = 10_000;
  if (gapStress({ ...args, gapsBps: [hi] })[0]!.toLenders === 0n) return hi;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (gapStress({ ...args, gapsBps: [mid] })[0]!.toLenders > 0n) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export type Coverage = {
  debtTotal: bigint;
  debtFresh: bigint;
  /** Share of debt behind a health proof younger than the window, in basis points (rounded down). */
  coverageBps: number;
  fresh: number;
  stale: { leaseId: string; name: string; debt: bigint; ageMs: number | null }[];
};

/** How much of the vault's lent money sits behind a recent proof of health. */
export function proofCoverage(line: LeaseSummary[], now: number, windowMs = 24 * 3600_000): Coverage {
  let debtTotal = 0n;
  let debtFresh = 0n;
  let fresh = 0;
  const stale: Coverage["stale"] = [];
  for (const l of exposed(line)) {
    const debt = BigInt(l.debt);
    debtTotal += debt;
    const at = l.lastProofAt ? Date.parse(l.lastProofAt) : NaN;
    const age = Number.isNaN(at) ? null : Math.max(0, now - at);
    const live = l.status === "active" || l.status === "frozen" || l.status === "cut";
    if (live && age !== null && age <= windowMs) {
      debtFresh += debt;
      fresh += 1;
    } else {
      stale.push({ leaseId: l.leaseId, name: l.name, debt, ageMs: age });
    }
  }
  const coverageBps = debtTotal > 0n ? Number((debtFresh * BPS) / debtTotal) : 10_000;
  return { debtTotal, debtFresh, coverageBps, fresh, stale };
}

export type Liquidity = {
  idle: bigint;
  /** Share of the vault a lender could take out right now, in basis points (rounded down). */
  idleBps: number;
  /** Debt due back soonest: Leases past or near their deadline must repay or prove, so this cash comes back or gets reeled in. */
  dueSoon: bigint;
  /** Utilization if every Lease drew its full credit line, in basis points, capped at 10,000. */
  fullDrawBps: number;
};

/** What a lender can take out now, and how that could change. */
export function liquidityOutlook(vault: Vault, line: LeaseSummary[], now: number, soonMs = 24 * 3600_000): Liquidity {
  const total = BigInt(vault.totalAssets);
  const idle = BigInt(vault.idle);
  let dueSoon = 0n;
  let undrawn = 0n;
  for (const l of exposed(line)) {
    const deadline = l.deadline ? Date.parse(l.deadline) : NaN;
    if (!Number.isNaN(deadline) && deadline - now <= soonMs) dueSoon += BigInt(l.debt);
  }
  for (const l of line) {
    if (l.status !== "active") continue;
    const room = BigInt(l.creditLine) - BigInt(l.debt);
    if (room > 0n) undrawn += room;
  }
  const debt = BigInt(vault.totalDebt);
  const full = total > 0n ? ((debt + undrawn) * BPS) / total : 0n;
  return {
    idle,
    idleBps: total > 0n ? Number((idle * BPS) / total) : 0,
    dueSoon,
    fullDrawBps: Number(full > BPS ? BPS : full),
  };
}

/** A CSV file from rows of plain cells. Quotes every cell, doubles inner quotes, and neutralizes formulas. */
export function toCsv(rows: (string | number | bigint)[][]): string {
  const cell = (v: string | number | bigint) => {
    let s = String(v);
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  return rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

import { describe, expect, it } from "vitest";
import { BAND_TOP_WAD, breakEvenGapBps, gapStress, liquidityOutlook, proofCoverage, toCsv } from "../src/lender.js";
import { fixtures } from "../src/fixtures/index.js";
import { addonFixtures } from "../src/addons.js";
import type { LeaseSummary } from "../src/schemas.js";

const U = 1_000_000n;
const base: LeaseSummary = {
  leaseId: "1", name: "A", tagline: "", avatarSeed: "a", tier: 1, scoreRange: "500-600", band: "slack", status: "active",
  lastProofAt: "2026-11-27T16:00:00.000Z", deadline: "2026-11-28T16:00:00.000Z", debt: String(1000n * U), creditLine: String(1500n * U),
  createdAt: "2026-11-01T00:00:00.000Z", lapses: 0, graveyardReason: null,
};
const L = (o: Partial<LeaseSummary>): LeaseSummary => ({ ...base, ...o });
const now = Date.parse("2026-11-27T16:40:00.000Z");

describe("gapStress", () => {
  it("a Slack Lease survives any gap up to 40% and loses past it", () => {
    const [g40, g50] = gapStress({ line: [L({})], insuranceFund: 0n, totalAssets: 10_000n * U, gapsBps: [4000, 5000] });
    expect(g40!.shortfall).toBe(0n);
    expect(g40!.leasesShort).toBe(0);
    // value = 1000 / 0.6 × 0.5 = 833.33..., shortfall 166.67 rounded against the lender
    expect(g50!.shortfall).toBe(1000n * U - 833_333_333n);
    expect(g50!.toLenders).toBe(g50!.shortfall);
    expect(g50!.lenderLossBps).toBe(167); // 166.67 of 10,000 rounds up to 1.67%
  });

  it("riggers pay before the Insurance Fund, which pays before lenders", () => {
    const line = [L({ band: "strained" }), L({ leaseId: "2", band: "taut" })];
    const [r] = gapStress({ line, backingByLease: { "1": 50n * U }, insuranceFund: 60n * U, totalAssets: 5_000n * U, gapsBps: [2000] });
    expect(r!.leasesShort).toBe(2);
    expect(r!.byRiggers).toBe(50n * U);
    expect(r!.byFund).toBe(60n * U);
    expect(r!.toLenders).toBe(r!.shortfall - 110n * U);
    expect(r!.byRiggers + r!.byFund + r!.toLenders).toBe(r!.shortfall);
  });

  it("backing above a Lease's own shortfall covers only that Lease", () => {
    const [r] = gapStress({ line: [L({ band: "strained" })], backingByLease: { "1": 10_000n * U }, insuranceFund: 0n, totalAssets: 1n, gapsBps: [1000] });
    expect(r!.byRiggers).toBe(r!.shortfall);
    expect(r!.toLenders).toBe(0n);
  });

  it("a lapsed Lease counts at 100% tension and a retired or debt free one does not count", () => {
    const line = [L({ status: "revealed", band: "snapped" }), L({ leaseId: "2", status: "retired" }), L({ leaseId: "3", debt: "0" })];
    const [r] = gapStress({ line, insuranceFund: 0n, totalAssets: 1_000n * U, gapsBps: [100] });
    expect(r!.leasesShort).toBe(1);
    expect(r!.shortfall).toBe(10n * U);
  });

  it("never reports a negative or larger than debt loss on the demo Line", () => {
    const line = fixtures.line;
    const debt = line.filter((l) => l.status !== "retired").reduce((a, l) => a + BigInt(l.debt), 0n);
    const rows = gapStress({ line, insuranceFund: BigInt(fixtures.vault.insuranceFund), totalAssets: BigInt(fixtures.vault.totalAssets), gapsBps: [0, 500, 1000, 2000, 3000, 5000, 10000] });
    let prev = -1n;
    for (const r of rows) {
      expect(r.shortfall >= 0n && r.shortfall <= debt).toBe(true);
      expect(r.shortfall >= prev).toBe(true); // a bigger gap never loses less
      prev = r.shortfall;
    }
    expect(rows.at(-1)!.shortfall).toBe(debt);
  });

  it("finds the smallest gap that reaches lenders", () => {
    const args = { line: [L({ band: "taut" })], insuranceFund: 0n, totalAssets: 10_000n * U };
    const g = breakEvenGapBps(args);
    expect(gapStress({ ...args, gapsBps: [g] })[0]!.toLenders > 0n).toBe(true);
    expect(gapStress({ ...args, gapsBps: [g - 1] })[0]!.toLenders).toBe(0n);
    expect(g).toBe(1501); // 1 - 0.85 = 15%, strictly more
    expect(breakEvenGapBps({ line: [], insuranceFund: 0n, totalAssets: 1n })).toBe(10_000);
  });

  it("uses the documented band limits", () => {
    expect(BAND_TOP_WAD.slack).toBe(600_000_000_000_000_000n);
    expect(BAND_TOP_WAD.strained).toBe(921_500_000_000_000_000n);
  });
});

describe("proofCoverage", () => {
  it("weights by debt and lists what is stale", () => {
    const line = [L({}), L({ leaseId: "2", debt: String(3000n * U), lastProofAt: "2026-11-25T00:00:00.000Z" }), L({ leaseId: "3", status: "revealed", debt: String(1000n * U) })];
    const c = proofCoverage(line, now);
    expect(c.debtTotal).toBe(5000n * U);
    expect(c.debtFresh).toBe(1000n * U);
    expect(c.coverageBps).toBe(2000);
    expect(c.fresh).toBe(1);
    expect(c.stale.map((s) => s.leaseId)).toEqual(["2", "3"]);
  });

  it("is full when nothing is lent", () => {
    expect(proofCoverage([L({ debt: "0" })], now).coverageBps).toBe(10_000);
  });
});

describe("liquidityOutlook", () => {
  it("reads idle cash, debt due soon and a full draw", () => {
    const v = { ...fixtures.vault, totalAssets: String(10_000n * U), idle: String(4_000n * U), totalDebt: String(6_000n * U) };
    const o = liquidityOutlook(v, [L({}), L({ leaseId: "2", deadline: "2026-12-05T00:00:00.000Z" })], now);
    expect(o.idleBps).toBe(4000);
    expect(o.dueSoon).toBe(1000n * U);
    expect(o.fullDrawBps).toBe(7000); // 6,000 + 2 × 500 undrawn
  });
});

describe("toCsv", () => {
  it("quotes cells and blocks spreadsheet formulas", () => {
    expect(toCsv([["a", 1, 2n], ['x"y', "=SUM(A1)", "-5"]])).toBe('"a","1","2"\r\n"x""y","\'=SUM(A1)","-5"\r\n');
  });
});

it("demo riggers back Leases that exist on the demo Line", () => {
  const ids = new Set(fixtures.line.map((l) => l.leaseId));
  for (const r of addonFixtures.riggers.leases) expect(ids.has(r.leaseId)).toBe(true);
});

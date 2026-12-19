import { describe, expect, it } from "vitest";
import { fixtures } from "../src/fixtures/index.js";
import { BondsSchema, EquitySchema, HedgeSchema, KnotSchema, LanternStakeSchema, YieldRouteSchema, moreAddonFixtures as F, simpleInterest } from "../src/addonsMore.js";

// Demo data for the add-ons follows the same rules the contracts enforce (DECISIONS 2026-12-11), so no demo page
// shows something the contract would refuse.
const B = 10_000n;
const big = (s: string) => BigInt(s);
const line = new Map(fixtures.line.map((l) => [l.leaseId, l]));

describe("add-on demo data", () => {
  it("matches the schemas", () => {
    BondsSchema.parse(F.bonds);
    KnotSchema.parse(F.knot);
    YieldRouteSchema.parse(F.yieldRoute);
    HedgeSchema.parse(F.hedge);
    LanternStakeSchema.parse(F.lanternStake);
    EquitySchema.parse(F.equity);
  });

  it("bonds follow BondMarket", () => {
    for (const b of F.bonds.bonds) {
      const l = line.get(b.leaseId)!;
      expect(l.name).toBe(b.name);
      expect(b.tier).toBeGreaterThanOrEqual(F.bonds.minIssuerTier);
      expect(big(b.face)).toBeLessThanOrEqual(big(F.bonds.maxFace));
      expect(b.rateBps).toBeLessThanOrEqual(F.bonds.maxRateBps);
      expect(big(b.sold)).toBeLessThanOrEqual(big(b.face));
      if (b.state === "sale") expect(big(b.collateral)).toBe((big(b.face) * BigInt(F.bonds.collateralBps) + B - 1n) / B);
      if (b.state === "active" || b.state === "repaid" || b.state === "defaulted") {
        expect(big(b.owed)).toBe(big(b.sold) + simpleInterest(big(b.sold), b.rateBps, b.termSeconds));
      }
      if (b.state === "repaid") {
        expect(b.repaid).toBe(b.owed);
        expect(b.collateral).toBe("0");
      }
      if (b.state === "defaulted") {
        const sum = big(b.repaid) + big(b.collateral);
        expect(big(b.pot)).toBe(sum < big(b.owed) ? sum : big(b.owed));
        expect(l.status).toBe("revealed");
      }
      expect(big(b.pot)).toBeLessThanOrEqual(big(b.owed));
    }
  });

  it("Knot loans fit the lines and the borrowers' credit lines", () => {
    for (const ln of F.knot.lines) {
      expect(ln.lenderTier).toBeGreaterThanOrEqual(F.knot.minLenderTier);
      expect(big(ln.available) + big(ln.lent)).toBeLessThanOrEqual(big(F.knot.maxLine));
      expect(ln.collateralBps).toBeGreaterThanOrEqual(F.knot.minCollateralBps);
      const active = F.knot.loans.filter((x) => x.lineId === ln.id && x.state === "active");
      expect(active.reduce((a, x) => a + big(x.principal), 0n)).toBe(big(ln.lent));
    }
    for (const x of F.knot.loans) {
      const ln = F.knot.lines.find((l) => l.id === x.lineId)!;
      const b = line.get(x.borrowerLeaseId)!;
      expect(x.borrowerTier).toBe(b.tier);
      expect(b.tier).toBeGreaterThanOrEqual(ln.minBorrowerTier);
      expect(x.borrowerLeaseId).not.toBe(ln.lenderLeaseId);
      expect(big(x.collateral)).toBeGreaterThanOrEqual((big(x.principal) * BigInt(ln.collateralBps)) / B);
      if (x.state === "active") expect(big(b.debt) + big(x.principal)).toBeLessThanOrEqual(big(b.creditLine));
    }
  });

  it("the yield router stays inside its limits", () => {
    const y = F.yieldRoute;
    expect(big(y.anchorValue) + big(y.strategyValue)).toBe(big(y.totalValue));
    expect(big(y.strategyValue) * B).toBeLessThanOrEqual(big(y.totalValue) * BigInt(y.maxStrategyBps));
    expect(big(y.totalValue)).toBeLessThanOrEqual(big(y.cap));
    expect(y.vaultUtilizationWad).toBe(fixtures.vault.utilizationWad);
  });

  it("the hedge pool covers what it reserved and stays under leverage and open interest limits", () => {
    const h = F.hedge;
    expect(big(h.poolAssets) - big(h.totalReserved)).toBe(big(h.freeLiquidity));
    expect(big(h.totalReserved)).toBe((big(h.totalMargin) * BigInt(h.profitCapBps)) / B);
    let notional = 0n;
    for (const m of h.markets) {
      const price = fixtures.prices.find((p) => p.ticker === m.ticker)!;
      expect(m.priceWad).toBe(price.priceWad);
      const cap = (big(h.poolAssets) * 10n ** 12n * BigInt(h.maxOiBps)) / B;
      expect(big(m.longNotional)).toBeLessThanOrEqual(cap);
      expect(big(m.shortNotional)).toBeLessThanOrEqual(cap);
      notional += big(m.longNotional) + big(m.shortNotional);
    }
    expect(notional).toBeLessThanOrEqual(big(h.totalMargin) * 10n ** 12n * BigInt(h.maxLeverage));
  });

  it("Lantern pools add up and respect the cap", () => {
    const s = F.lanternStake;
    expect(s.members.length).toBe(fixtures.system.lantern.members);
    expect(s.members.reduce((a, m) => a + big(m.assets), 0n)).toBe(big(s.totalStaked));
    for (const m of s.members) expect(big(m.assets)).toBeLessThanOrEqual(big(s.maxStakePerMember));
  });

  it("equity rounds follow AgentEquity", () => {
    for (const r of F.equity.rounds) {
      expect(line.get(r.leaseId)!.name).toBe(r.name);
      expect(big(r.raised)).toBeLessThanOrEqual(big(r.cap));
      expect(big(r.cap)).toBeLessThanOrEqual(big(F.equity.maxRaise));
      expect(r.pledgeBps).toBeLessThanOrEqual(F.equity.maxPledgeBps);
      if (big(r.raised) > 0n) expect(r.paidBackBps).toBe(Number((big(r.distributed) * B) / big(r.raised)));
    }
  });
});

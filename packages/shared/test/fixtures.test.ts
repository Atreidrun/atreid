import { describe, expect, it } from "vitest";
import { fixtures } from "../src/fixtures/index.js";
import * as S from "../src/schemas.js";
import { sessionAt } from "../src/fixtures/session.js";

describe("fixtures", () => {
  it("match their schemas", () => {
    S.SystemSchema.parse(fixtures.system);
    S.PricesSchema.parse(fixtures.prices);
    S.AssetsSchema.parse(fixtures.assets);
    S.VaultSchema.parse(fixtures.vault);
    S.VaultHistorySchema.parse(fixtures.vaultHistory);
    S.LineSchema.parse(fixtures.line);
    for (const d of Object.values(fixtures.leases)) S.LeaseDetailSchema.parse(d);
    for (const p of Object.values(fixtures.privateViews)) S.PrivateViewSchema.parse(p);
    S.BatchesSchema.parse(fixtures.batches);
    S.EpochsSchema.parse(fixtures.epochs);
    S.ReelInsSchema.parse(fixtures.reelIns);
    S.CandidatesSchema.parse(fixtures.candidates);
    S.HealthSchema.parse(fixtures.health);
  });

  it("demo now is PRE_CLOSE on the early close day", () => {
    expect(sessionAt(Date.parse("2026-11-27T16:40:00Z")).state).toBe("PRE_CLOSE");
  });

  it("has 12 leases, 1440 batches, 6 epochs and 2 reel-ins", () => {
    expect(fixtures.line.length).toBe(12);
    expect(fixtures.batches.length).toBe(1440);
    expect(fixtures.epochs.length).toBe(6);
    expect(fixtures.reelIns.length).toBe(2);
  });

  // Demo data follows the contract rules (DECISIONS 2026-12-11), so no page contradicts another.
  it("vault debt is the sum of every Lease's debt, under the deposit cap", () => {
    const sum = fixtures.line.reduce((a, l) => a + BigInt(l.debt), 0n);
    expect(BigInt(fixtures.vault.totalDebt)).toBe(sum);
    expect(BigInt(fixtures.vault.totalAssets)).toBeLessThanOrEqual(BigInt(fixtures.vault.depositCap));
  });

  it("no debt or write off passes the credit line", () => {
    for (const l of fixtures.line) {
      expect(BigInt(l.debt)).toBeLessThanOrEqual(BigInt(l.creditLine));
      expect(BigInt(l.writtenOff ?? "0")).toBeLessThanOrEqual(BigInt(l.creditLine));
    }
  });

  it("a lapsed or retired Lease stops proving, and activity is in time order", () => {
    for (const d of Object.values(fixtures.leases)) {
      const ts = d.activity.map((a) => Date.parse(a.ts));
      expect([...ts].sort((a, b) => a - b)).toEqual(ts);
      if (d.status !== "revealed" && d.status !== "retired") continue;
      const last = Date.parse(d.lastProofAt!);
      for (const p of d.healthProofs) expect(Date.parse(p.ts)).toBeLessThanOrEqual(last);
      for (const a of d.activity) if (a.kind === "health") expect(Date.parse(a.ts)).toBeLessThanOrEqual(last);
      if (d.graveyardAt) expect(last).toBeLessThan(Date.parse(d.graveyardAt));
    }
  });

  it("reel-ins name real Leases and the assets they held", () => {
    for (const r of fixtures.reelIns) {
      const d = fixtures.leases[r.leaseId];
      expect(d?.name).toBe(r.name);
      expect(d?.revealed?.holdings.map((h) => h.ticker)).toContain(r.ticker);
    }
  });

  it("an empty batch has no notional", () => {
    for (const b of fixtures.batches) if (b.tradeCount === 0) expect(b.notionalUsd).toBe("0");
  });

  it("only Driftwood is revealed", () => {
    const revealed = Object.values(fixtures.leases).filter((l) => l.revealed);
    expect(revealed.map((l) => l.name)).toEqual(["Driftwood"]);
  });
});

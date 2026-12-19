import { describe, expect, it } from "vitest";
import {
  DEMO_NOW, FleetViewSchema, HERD_DEMO_LISTED, HerdViewSchema, TreatyViewSchema, batchMeet, batchMeetAll, fingerprint, fixtures, fleetBudgetSum, fleetFixture, fleetTree, herdFixture,
  treatyDue, treatyFixture, treatyMarks, unwindBatch, type Batch,
} from "@atreid/shared";
import { agentLayer } from "@atreid/sdk";
import { agentLayerConfig } from "../components/agentlayer/mode";

const NOW = Date.parse(DEMO_NOW);

describe("docs/21 views", () => {
  it("demo data fits the schemas and the contracts' rules", () => {
    FleetViewSchema.parse(fleetFixture);
    TreatyViewSchema.parse(treatyFixture);
    HerdViewSchema.parse(herdFixture);
    for (const f of fleetFixture.fleets) {
      expect(fleetBudgetSum(f)).toBeLessThanOrEqual(BigInt(f.ceilingUsdg));
      for (const s of f.strains) if (s.state === "alive") expect(BigInt(s.budgetUsdg)).toBe(agentLayer.stageBudget(BigInt(f.seedUsdg), s.stage));
    }
    for (const t of treatyFixture.treaties) for (const s of [t.a, t.b]) expect(BigInt(s.bondUsdg)).toBeLessThanOrEqual(BigInt(treatyFixture.maxBondUsdg));
    expect(herdFixture.threats.find((x) => x.fingerprint === fingerprint(HERD_DEMO_LISTED).toString())!.listed).toBe(true);
  });
  it("puts every strain once under its parent, and keeps one whose parent is missing", () => {
    const { strains } = fleetFixture.fleets[1]!;
    const tree = fleetTree(strains);
    expect(tree.map((x) => [x.strain.label, x.depth])).toEqual([["Slack Tide", 0], ["Slack Tide II", 1], ["Slack Tide III", 2], ["Slack Tide II-b", 1]]);
    expect(fleetTree(strains.slice(1)).length).toBe(strains.length - 1);
  });
  it("reads treaty periods like TreatyDesk", () => {
    const t = { ...treatyFixture.treaties[1]!, start: new Date(NOW).toISOString(), periods: 3, a: { ...treatyFixture.treaties[1]!.a, kept: "0" }, b: { ...treatyFixture.treaties[1]!.b, kept: "0" } };
    const at = (kept: number, sec: number) => treatyMarks({ ...t, a: { ...t.a, kept: String(kept) } }, "a", NOW + sec * 1000);
    expect(at(0, 10)).toEqual(["open", "ahead", "ahead"]);
    expect(at(0, 86_400 + 3600)).toEqual(["open", "open", "ahead"]); // the last second of grace
    expect(at(0, 86_400 + 3601)).toEqual(["missed", "open", "ahead"]);
    expect(at(1, 86_400 + 3601)).toEqual(["kept", "open", "ahead"]);
    expect(treatyDue(t, NOW)).toBe(false);
    expect(treatyDue(treatyFixture.treaties[1]!, NOW)).toBe(false);
    expect(treatyDue({ ...t, a: { ...t.a, kept: "7" }, b: { ...t.b, kept: "7" } }, NOW)).toBe(true);
  });
  it("splits a batch into what met and what reached the pool", () => {
    const f = (usdgIn: bigint, assetIn: bigint, sell: bigint): Batch["flows"][number] => ({ ticker: "X", usdgIn: String(usdgIn), assetIn: String(assetIn), buyClearingWad: "1", sellClearingWad: String(sell) });
    const price = 100n * 10n ** 6n; // 100 USDG per token: USDG units per raw unit of an 18 decimal asset, WAD
    const token = 10n ** 18n;
    expect(batchMeet(f(1_000_000_000n, 0n, 0n))).toEqual({ traded: 1_000_000_000n, pool: 1_000_000_000n });
    expect(batchMeet(f(1_000_000_000n, 4n * token, price))).toEqual({ traded: 1_400_000_000n, pool: 600_000_000n });
    // Net sell: 10 tokens against 400 USDG, the pool paid 594 for the other 6.
    expect(batchMeet(f(400_000_000n, 10n * token, (994_000_000n * 10n ** 18n) / (10n * token)))).toEqual({ traded: 1_394_000_000n, pool: 594_000_000n });
    expect(batchMeet(f(0n, token, price))).toEqual({ traded: 100_000_000n, pool: 100_000_000n });
    const all = fixtures.batches.map(batchMeetAll);
    expect(all.every((x) => x.pool <= x.traded)).toBe(true);
    expect(all.some((x) => x.pool < x.traded)).toBe(true);
  });
  it("gives the page and the Helm the same shared batch", () => {
    for (const t of [0, 59, 60, 1_797_326_159]) expect(BigInt(unwindBatch(t))).toBe(agentLayer.meetBatch(BigInt(t)));
  });
  it("takes the new contracts from ADDONS_JSON", () => {
    const a = `0x${"ab".repeat(20)}`;
    expect(agentLayerConfig({ ADDONS_JSON: JSON.stringify({ Fleet: a, TreatyDesk: a, HerdGuard: "0x1" }) }).addresses).toEqual({ Fleet: a, TreatyDesk: a });
  });
});

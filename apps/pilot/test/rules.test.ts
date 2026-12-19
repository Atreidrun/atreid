import { describe, expect, it } from "vitest";
import { judge, DEFAULT_RULES, type Facts } from "../src/rules.js";

const me = "0x33833329faeC06e5e9BF632968DA188715Ae7a45" as const;
const agent = "0x00000000000000000000000000000000000000a1" as const;
const now = 1_797_326_100;
const facts = (over: Partial<Facts> = {}): Facts => ({
  now, me, status: "ACTIVE", leaseActive: true, band: 0, tide: 0, priceNow: 100n * 10n ** 18n, priceThen: 101n * 10n ** 18n, recentForAgent: 0,
  policy: { pilot: me, pilotAboveUsdg: 100_000_000n, pilotInPreClose: true, pilotWhenClosed: true, maxOrderUsdg: 1_000_000_000n, assetMask: 0b110n, slashUsdg: 25_000_000n, budget: 5_000_000n, settledNonce: 0n },
  ...over,
});
const approval = (over: Partial<Parameters<typeof judge>[0]> = {}) => ({
  agent, intentHash: `0x${"11".repeat(32)}` as const, slot: 1, buy: true, orderUsdg: 200_000_000n, tideState: 0, nonce: 1n, deadline: BigInt(now + 300), ...over,
});

describe("reference Pilot rules", () => {
  it("co-signs a calm buy inside the owner's limits", () => expect(judge(approval(), facts())).toEqual({ ok: true }));
  it("refuses an agent it does not pilot", () => expect(judge(approval(), facts({ policy: { ...facts().policy, pilot: agent } })).ok).toBe(false));
  it("refuses a cut agent", () => expect(judge(approval(), facts({ status: "CUT" })).ok).toBe(false));
  it("never signs above the owner's limit, even for a sale", () => expect(judge(approval({ buy: false, orderUsdg: 2_000_000_000n }), facts()).ok).toBe(false));
  it("never signs outside the owner's asset list", () => expect(judge(approval({ slot: 3 }), facts()).ok).toBe(false));
  it("refuses a long lived approval", () => expect(judge(approval({ deadline: BigInt(now + 3600) }), facts()).ok).toBe(false));
  it("refuses a stale tide", () => expect(judge(approval({ tideState: 1 }), facts({ tide: 0 })).ok).toBe(false));
  it("refuses buys when the band is not Slack", () => expect(judge(approval(), facts({ band: 1 })).ok).toBe(false));
  it("allows a sale when the band is not Slack", () => expect(judge(approval({ buy: false }), facts({ band: 2 })).ok).toBe(true));
  it("refuses a large buy before the close", () => expect(judge(approval({ tideState: 1, orderUsdg: 300_000_000n }), facts({ tide: 1 })).ok).toBe(false));
  it("refuses buys at low tide", () => expect(judge(approval({ tideState: 2, orderUsdg: 1n }), facts({ tide: 2 })).ok).toBe(false));
  it("refuses a buy after a fast move", () => expect(judge(approval(), facts({ priceThen: 110n * 10n ** 18n })).ok).toBe(false));
  it("refuses a buy without a price", () => expect(judge(approval(), facts({ priceNow: 0n })).ok).toBe(false));
  it("limits co-signs per hour", () => expect(judge(approval(), facts({ recentForAgent: DEFAULT_RULES.maxPerHour })).ok).toBe(false));
});

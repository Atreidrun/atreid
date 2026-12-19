import { describe, expect, it } from "vitest";
import { agentLayer } from "@atreid/sdk";
import { nextLoopMs, standingOrderFromEnv } from "../src/helm.js";

const K = agentLayer.OrderKind, NOW = 1_797_700_000n;
const p = (s: string, key = 5n) => standingOrderFromEnv(NOW, key, s);

describe("AGENT_STANDING_ORDER", () => {
  it("reads every kind", () => {
    expect(p("")).toBeNull();
    expect(p("pre-close:1:5000")).toMatchObject({ salt: null, order: { slot: 1, kind: K.TIDE, tideState: 1, actionBps: 5000, reduce: true, expiresAt: NOW + 2_592_000n } });
    expect(p("open:1:500:buy:2026-12-24")!.order).toEqual({ slot: 1, kind: K.TIDE, triggerWad: 0n, tideState: 0, actionBps: 500, reduce: false, expiresAt: 1_798_070_400n });
    expect(p("below:2:155.5:1000:sell:2026-12-24")!.order).toMatchObject({ slot: 2, kind: K.PRICE_BELOW, triggerWad: 155_500_000_000_000_000_000n, reduce: true });
    expect(p("above:2:155:1000:buy:2026-12-24")!.order).toMatchObject({ kind: K.PRICE_ABOVE, reduce: false });
  });
  it("gives the same salt for the same key and text, and another for anything else", () => {
    const s = "open:1:500:buy:2026-12-24";
    expect(p(s)!.salt).toBe(p(s)!.salt);
    expect(new Set([p(s)!.salt, p(s, 6n)!.salt, p("open:1:501:buy:2026-12-24")!.salt]).size).toBe(3);
  });
  it("refuses anything it can't read, so no order is armed by mistake", () => {
    for (const s of ["open:1:500:buy", "open:0:500:buy:2026-12-24", "open:1:10001:buy:2026-12-24", "open:1:500:hold:2026-12-24", "open:1:500:buy:soon", "below:1:1000:sell:2026-12-24", "below:1:0:1000:sell:2026-12-24", "below:1:-5:1000:sell:2026-12-24", "pre-close:1", "stop:1:500"]) {
      expect(() => p(s), s).toThrow(/not valid/);
    }
  });
});

it("wakes at the start of a waiting order's batch, so a 66 second loop can't miss it", () => {
  expect(nextLoopMs([], 0)).toBe(60_000);
  expect(nextLoopMs([{}, { meet: { at: 1_000 } }], 970_000)).toBe(33_000);
  expect(nextLoopMs([{ meet: { at: 1_000 } }], 800_000)).toBe(60_000);
  expect(nextLoopMs([{ meet: { at: 1_000 } }], 1_020_000)).toBe(60_000); // already there
});

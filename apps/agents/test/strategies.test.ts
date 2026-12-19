import { describe, expect, it } from "vitest";
import { actionRisk, liquidationRisk, type ChainParams } from "@atreid/sdk";
import { thetaProofWad } from "@atreid/shared";
import { tideKeeper, meanReverter, indexWeaver, stormChaser, cutRiskFirst, type View } from "../src/strategies.js";

const WAD = 10n ** 18n;
const base: View = {
  balances: [1_000_000_000n, 0n, 0n, 0n, 0n, 0n, 0n], prices: [WAD, 180n * WAD, 300n * WAD, 200n * WAD, 500n * WAD, 600n * WAD, 500n * WAD],
  decimals: [6, 18, 18, 18, 18, 18, 18], enabled: [true, true, true, true, true, true, true], debt: 0n, creditLine: 0n,
  tensionWad: 0n, borrowTensionWad: 0n, session: "OPEN", minutesSinceOpen: 60, tier: 0, nyHour: 11,
};

describe("reference agents", () => {
  it("tide keeper buys SPY toward 60% at high tide", () => {
    const a = tideKeeper(base);
    expect(a.kind).toBe("trade");
    if (a.kind === "trade") {
      expect(a.slotOut).toBe(5);
      expect(a.amountIn).toBe(600_000_000n);
    }
  });
  it("tide keeper aims for 35% from PRE_CLOSE", () => {
    const v = { ...base, session: "PRE_CLOSE" as const, balances: [400_000_000n, 0n, 0n, 0n, 0n, WAD, 0n] };
    const a = tideKeeper(v);
    expect(a.kind === "trade" && a.slotIn === 5).toBe(true);
  });
  it("above 70% tension the first move cuts risk", () => {
    const v = { ...base, tensionWad: (WAD * 71n) / 100n, debt: 500_000_000n };
    expect(cutRiskFirst(v)?.kind).toBe("repay");
    expect(tideKeeper(v).kind).toBe("repay");
  });
  it("mean reverter buys a 0.6% gap and opens nothing while closed", () => {
    const pool = [...base.prices];
    pool[1] = (180n * WAD * 9_940n) / 10_000n;
    expect(meanReverter({ ...base, poolPrices: pool }).kind).toBe("trade");
    expect(meanReverter({ ...base, poolPrices: pool, session: "CLOSED" }).kind).toBe("none");
  });
  it("index weaver rebalances once a day at 15:00 New York", () => {
    expect(indexWeaver({ ...base, nyHour: 15 }, 0, 1).kind).toBe("trade");
    expect(indexWeaver({ ...base, nyHour: 15 }, 1, 1).kind).toBe("none");
  });
});

describe("storm chaser", () => {
  const n = base.prices.length;
  const stock = (usdg: bigint, x: bigint) => [usdg, ...Array(n - 1).fill(x)];
  const params: ChainParams = {
    decimals: base.decimals, enabled: base.enabled, ltvOpenBps: stock(9_500n, 5_000n), ltvClosedBps: stock(9_500n, 3_500n), ltOpenBps: stock(9_500n, 6_500n), ltClosedBps: stock(9_500n, 5_000n),
    maxExposureUsd: Array(n).fill(2_500n * WAD), minEquityBps: 0n, maxSlippageBps: 100n, epochMoveBps: 300n,
  };
  const high = { prices: base.prices, sessionOpen: true, closedAfterGrace: false };
  const low = { prices: base.prices, sessionOpen: false, closedAfterGrace: true };
  const limit = thetaProofWad(300n);
  it("holds USDG until it has a credit line", () => expect(stormChaser(base).kind).toBe("none"));
  it("stays inside every limit at high tide and can't prove health at low tide, with no price move", () => {
    for (const start of [60_000_000n, 1_000_000_000n]) {
      let v: View = { ...base, balances: [start, ...Array(n - 1).fill(0n)], tier: 1, creditLine: 1_000_000_000n, ltvOpenBps: params.ltvOpenBps };
      for (let i = 0; i < 6; i++) {
        const a = stormChaser(v);
        if (a.kind === "none") break;
        const b = [...v.balances];
        let debt = v.debt;
        if (a.kind === "borrow") { b[0] += a.amount; debt += a.amount; }
        else if (a.kind === "trade") { b[0] -= a.amountIn; b[a.slotOut] += (((a.amountIn * 9_950n) / 10_000n) * 10n ** 30n) / v.prices[a.slotOut]; }
        const ceiling = (debt * 101n) / 100n;
        const r = actionRisk(params, high, b, ceiling);
        expect(r.borrowTensionWad <= WAD && r.tensionWad <= limit, `${a.kind} passes the circuit's limits`).toBe(true);
        v = { ...v, balances: b, debt };
      }
      expect(stormChaser(v)).toMatchObject({ kind: "none", reason: "fully invested, holding" });
      expect(liquidationRisk(params, low, v.balances, (v.debt * 101n) / 100n).tensionWad).toBeGreaterThan(limit);
    }
  });
  it("never sells or repays, whatever the tension", () => {
    const v = { ...base, tier: 1, creditLine: 1n, debt: 5n, tensionWad: 2n * WAD, ltvOpenBps: params.ltvOpenBps, balances: [0n, WAD, 0n, 0n, 0n, 0n, 0n] };
    for (const session of ["OPEN", "PRE_CLOSE", "CLOSED"] as const) expect(stormChaser({ ...v, session }).kind).toBe("none");
  });
});

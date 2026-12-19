import { describe, expect, it } from "vitest";
import { windowsToLoad, batchesToSettle, isPastDeadline, reelWorthIt, buildAssociation, depositorOf } from "../src/logic.js";

const sessions = [
  { openUtc: "2026-11-27T14:30:00Z", closeUtc: "2026-11-27T18:00:00Z" },
  { openUtc: "2026-11-30T14:30:00Z", closeUtc: "2026-11-30T21:00:00Z" },
  { openUtc: "2027-01-05T14:30:00Z", closeUtc: "2027-01-05T21:00:00Z" },
];
const ts = (s: string) => BigInt(Date.parse(s) / 1000);

describe("keeper logic", () => {
  it("loads only future windows within 30 days, after the last one", () => {
    const now = ts("2026-11-27T15:00:00Z");
    const w = windowsToLoad(sessions, 0n, now);
    expect(w.map((x) => x.openTs)).toEqual([ts("2026-11-30T14:30:00Z")]);
  });
  it("does nothing while more than 21 days are loaded", () => {
    expect(windowsToLoad(sessions, ts("2026-12-30T00:00:00Z"), ts("2026-11-27T00:00:00Z"))).toEqual([]);
  });
  it("settles only past batches with trades", () => {
    expect(batchesToSettle(10n, [{ batchId: 9n, settled: false, trades: 2 }, { batchId: 10n, settled: false, trades: 1 }, { batchId: 8n, settled: true, trades: 1 }])).toEqual([9n]);
  });
  it("no deadline never lapses", () => {
    expect(isPastDeadline(2n ** 64n - 1n, 10n ** 12n)).toBe(false);
    expect(isPastDeadline(100n, 101n)).toBe(true);
  });
  it("never reels when simulation fails or it loses money", () => {
    expect(reelWorthIt({ ok: false, seizeValueUsd: 10n, repayUsd: 1n, gasCostUsd: 1n })).toBe(false);
    expect(reelWorthIt({ ok: true, seizeValueUsd: 10n, repayUsd: 9n, gasCostUsd: 1n })).toBe(false);
    expect(reelWorthIt({ ok: true, seizeValueUsd: 11n, repayUsd: 9n, gasCostUsd: 1n })).toBe(true);
  });
});

describe("association set", () => {
  it("keeps chain order and leaves out sanctioned senders", () => {
    const s = [
      { commitment: 3n, from: "0xBB", block: 10n, logIndex: 2 },
      { commitment: 1n, from: "0xaa", block: 9n, logIndex: 0 },
      { commitment: 2n, from: "0xcc", block: 10n, logIndex: 1 },
    ];
    expect(buildAssociation(s, new Set(["0xbb"]))).toEqual({ leaves: [1n, 2n], excluded: 1 });
    expect(buildAssociation(s, new Set()).leaves).toEqual([1n, 2n, 3n]);
  });
});

describe("association depositor", () => {
  const T = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const usdg = "0x00000000000000000000000000000000000000aA";
  const pool = "0x00000000000000000000000000000000000000Bb";
  const vault = "0x00000000000000000000000000000000000000cc";
  const topic = (a: string) => `0x${"0".repeat(24)}${a.slice(2).toLowerCase()}`;
  const amt = (v: bigint) => `0x${v.toString(16).padStart(64, "0")}`;
  const transfer = (token: string, from: string, to: string, v: bigint, logIndex: number) => ({ address: token, topics: [T, topic(from), topic(to)], data: amt(v), logIndex });
  const smartAccount = "0x1111111111111111111111111111111111111111";
  const bundler = "0x2222222222222222222222222222222222222222";

  it("is the sender of the USDG transfer into the pool, not the transaction sender", () => {
    // shieldDeposit: USDG account -> pool, then pool -> vault, then the ShieldedDeposit log (index 5).
    const logs = [transfer(usdg, smartAccount, pool, 100n, 1), transfer(usdg, pool, vault, 100n, 2), transfer(vault, "0x0000000000000000000000000000000000000000", pool, 100n * 10n ** 6n, 3)];
    const dep = depositorOf(logs, usdg, pool, 100n, 5);
    expect(dep).toBe(smartAccount);
    expect(dep).not.toBe(bundler);
    // A sanctioned depositor is left out even when a clean bundler sent the transaction.
    expect(buildAssociation([{ commitment: 1n, from: dep!, block: 1n, logIndex: 5 }], new Set([smartAccount])).leaves).toEqual([]);
  });

  it("picks the transfer just before each deposit when one transaction holds two", () => {
    const other = "0x3333333333333333333333333333333333333333";
    const logs = [transfer(usdg, smartAccount, pool, 100n, 1), transfer(usdg, other, pool, 100n, 6)];
    expect(depositorOf(logs, usdg, pool, 100n, 5)).toBe(smartAccount);
    expect(depositorOf(logs, usdg, pool, 100n, 9)).toBe(other);
  });

  it("ignores other tokens, other amounts and transfers after the deposit", () => {
    const logs = [transfer(vault, smartAccount, pool, 100n, 1), transfer(usdg, smartAccount, pool, 99n, 2), transfer(usdg, smartAccount, pool, 100n, 7)];
    expect(depositorOf(logs, usdg, pool, 100n, 5)).toBeUndefined();
  });
});

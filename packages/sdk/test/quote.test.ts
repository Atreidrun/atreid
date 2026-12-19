import { describe, expect, it } from "vitest";
import { quoteTrade, quoteBorrow, healthBand, type ChainParams, type Market } from "../src/quote.js";
import { decodeAccount, successor } from "../src/notes.js";
import { onHealthProof } from "../src/stats.js";
import { accountFields, emptyStats, nextSalt, SLOTS } from "@atreid/veil";

const WAD = 10n ** 18n;
const pad = (xs: bigint[]): bigint[] => [...xs, ...Array(SLOTS - xs.length).fill(0n)];
const p: ChainParams = {
  decimals: [6, ...Array(SLOTS - 1).fill(18)],
  enabled: [true, true, ...Array(SLOTS - 2).fill(false)],
  ltvOpenBps: pad([9500n, 5000n]), ltvClosedBps: pad([9500n, 3500n]),
  ltOpenBps: pad([9500n, 6500n]), ltClosedBps: pad([9500n, 5000n]),
  maxExposureUsd: pad([0n, 2500n * WAD]), minEquityBps: 3000n, maxSlippageBps: 100n, epochMoveBps: 300n,
};
const open: Market = { prices: pad([WAD, 180n * WAD]), sessionOpen: true, closedAfterGrace: false };
const low: Market = { ...open, sessionOpen: false };
const bal = pad([500_000_000n, 10n * WAD]);

describe("sdk quotes follow the circuit rules", () => {
  it("allows a small buy with no debt", () => {
    expect(quoteTrade(p, open, bal, 0n, 0, 1, 100_000_000n, 50n).allowed).toBe(true);
  });
  it("refuses non-USDG pairs and unlisted assets", () => {
    expect(quoteTrade(p, open, bal, 0n, 1, 2, 1n, 50n).allowed).toBe(false);
    expect(quoteTrade(p, open, bal, 0n, 0, 2, 1n, 50n).allowed).toBe(false);
  });
  it("minOut is at least the oracle limit plus one", () => {
    const q = quoteTrade(p, open, bal, 0n, 0, 1, 180_000_000n, 5_000n);
    expect(q.minOut).toBe((WAD * 9_900n) / 10_000n + 1n);
  });
  it("borrow is tighter at low tide", () => {
    // Borrowed USDG lands in the note (docs/05 section 2), so start from existing debt.
    // 1200 owed + 100 more: open capacity 1470 passes, low tide capacity 1200 does not.
    expect(quoteBorrow(p, open, bal, 1_200_000_000n, 2_000_000_000n, 100_000_000n).allowed).toBe(true);
    const lowQ = quoteBorrow(p, low, bal, 1_200_000_000n, 2_000_000_000n, 100_000_000n);
    expect(lowQ.allowed).toBe(false);
    expect(lowQ.tide).toBe("low");
  });
  it("respects the credit line", () => {
    expect(quoteBorrow(p, open, bal, 0n, 100_000_000n, 200_000_000n).allowed).toBe(false);
  });
  it("bands match the circuit edges", () => {
    expect(healthBand(599_999_999_999_999_999n)).toBe(0);
    expect(healthBand(600_000_000_000_000_000n)).toBe(1);
    expect(healthBand(850_000_000_000_000_000n)).toBe(2);
  });
});

describe("notes", () => {
  const n = { kind: 1 as const, leaseId: 5n, leaseKeyHash: 6n, ownerKeyHash: 7n, operatorKeyHash: 8n, debtCeiling: 9n, balances: bal, stats: { ...emptyStats(), netDepositsUsd: -3n }, nonce: 2n, salt: 11n };
  it("round trips through plaintext", () => {
    expect(decodeAccount(accountFields(n))).toEqual(n);
  });
  it("successor follows the salt chain", () => {
    const s = successor(n);
    expect(s.nonce).toBe(3n);
    expect(s.salt).toBe(nextSalt(n));
  });
  it("health stats count a new day once", () => {
    const a = onHealthProof(emptyStats(), 100, 1000n * WAD, 0, false);
    const b = onHealthProof(a, 100, 900n * WAD, 1, true);
    expect(b.activeDays).toBe(1);
    expect(b.maxDrawdownBps).toBe(1000);
    expect(b.closedSessionUse).toBe(1);
  });
});

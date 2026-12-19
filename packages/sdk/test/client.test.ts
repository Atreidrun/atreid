import { describe, expect, it } from "vitest";
import { encodeErrorResult } from "viem";
import { anchorVaultAbi } from "@atreid/shared";
import { emptyStats } from "@atreid/veil";
import { fetchNoteRows, NOTE_PAGE } from "../src/pages.js";
import { scoreOf, TIER_RULES } from "../src/stats.js";
import { decodeAtreidError } from "../src/errors.js";
import { atreidChain } from "../src/net.js";

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ leafIndex: i, commitment: String(i + 1), ciphertext: null, blockNumber: "1" }));

/** A fake API that serves `all` rows NOTE_PAGE at a time from the `from` leaf index. */
function api(all: ReturnType<typeof rows>) {
  const calls: number[] = [];
  const f = (async (url: string) => {
    const from = Number(new URL(url, "http://x").searchParams.get("from"));
    calls.push(from);
    return new Response(JSON.stringify(all.slice(from, from + NOTE_PAGE)));
  }) as typeof fetch;
  return { f, calls };
}

describe("note list paging", () => {
  it("reads every page until a short one", async () => {
    const all = rows(2 * NOTE_PAGE + 7);
    const { f, calls } = api(all);
    const got = await fetchNoteRows("", undefined, f);
    expect(got.length).toBe(all.length);
    expect(calls).toEqual([0, NOTE_PAGE, 2 * NOTE_PAGE]);
  });
  it("asks once more after an exactly full page", async () => {
    const { f, calls } = api(rows(NOTE_PAGE));
    expect((await fetchNoteRows("", undefined, f)).length).toBe(NOTE_PAGE);
    expect(calls).toEqual([0, NOTE_PAGE]);
  });
  it("refuses a list with a missing leaf", async () => {
    const broken = rows(10).filter((r) => r.leafIndex !== 4);
    const f = (async () => new Response(JSON.stringify(broken))) as unknown as typeof fetch;
    await expect(fetchNoteRows("", undefined, f)).rejects.toThrow(/gap/);
  });
});

describe("score port", () => {
  it("matches stats.nr for empty stats", () => {
    // raw = 750 (T, R, D, L full), age and size multipliers both 0.5
    expect(scoreOf(emptyStats(), 20_000).score).toBe(187);
  });
  it("reaches the Taut threshold with a month of clean proofs and 1,000 USD equity", () => {
    const WAD = 10n ** 18n;
    const s = { ...emptyStats(), firstDay: 20_000, activeDays: 30, lastActiveDay: 20_030, healthProofs: 60, peakEquityUsd: 1000n * WAD, equityStartUsd: 1000n * WAD, equityNowUsd: 1000n * WAD, netDepositsUsd: 0n };
    const r = scoreOf(s, 20_030);
    expect(r.score).toBe(900);
    expect(r.score).toBeGreaterThanOrEqual(TIER_RULES[1].score);
    expect(r.components).toEqual({ A: 1, T: 1, R: 1, D: 1, L: 1, C: 0 });
  });
});

describe("errors and chains", () => {
  it("names an error raised by another Atreid contract", () => {
    const data = encodeErrorResult({ abi: anchorVaultAbi, errorName: "InsufficientLiquidity", args: [5n] });
    expect(decodeAtreidError(data)).toEqual({ errorName: "InsufficientLiquidity", args: [5n] });
    expect(decodeAtreidError("0xdeadbeef")).toBeUndefined();
  });
  it("builds the testnet chain with its explorer", () => {
    const c = atreidChain(46630, "https://rpc.example");
    expect(c.id).toBe(46630);
    expect(c.blockExplorers?.default.url).toContain("testnet");
    expect(c.rpcUrls.default.http[0]).toBe("https://rpc.example");
  });
});

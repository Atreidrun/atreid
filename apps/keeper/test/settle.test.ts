import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { settleJob, SCAN_STEP, type SettleCtx, type SettleScan } from "../src/settle.js";

/** A chain with trades in some batches, an optional indexer view and a record of every settle sent. */
function world(o: { current: bigint; head: bigint; trades: Record<string, bigint[]>; indexed?: bigint[] | "down"; settled?: bigint[]; failing?: bigint[]; logsDown?: boolean }) {
  const settled = new Set(o.settled ?? []);
  const sent: bigint[] = [];
  const ranges: [bigint, bigint][] = [];
  const ctx: SettleCtx = {
    current: async () => o.current,
    head: async () => o.head,
    tradeBatches: async (from, to) => {
      if (o.logsDown) throw new Error("rpc down");
      ranges.push([from, to]);
      return Object.entries(o.trades).filter(([b]) => BigInt(b) >= from && BigInt(b) <= to).flatMap(([, ids]) => ids);
    },
    indexedOpen: async (current) => {
      if (o.indexed === "down") throw new Error('relation "atreid_live.batch" does not exist');
      return (o.indexed ?? []).filter((b) => b < current && !settled.has(b));
    },
    settled: async (b) => settled.has(b),
    settle: async (b) => {
      if (o.failing?.includes(b)) throw new Error("execution reverted");
      sent.push(b);
      settled.add(b);
      return `0x${b.toString(16)}` as Hex;
    },
    log: () => {},
  };
  return { ctx, sent, ranges };
}

describe("settle job", () => {
  it("settles batches older than the last 2,000 blocks (a keeper outage no longer drops them)", async () => {
    // Trades at blocks 100 and 50,000; the head is far past both.
    const w = world({ current: 20n, head: 2_000_000n, trades: { "100": [3n], "50000": [7n] } });
    const st: SettleScan = { from: 0n, seen: new Set() };
    await settleJob(w.ctx, st);
    expect(w.sent).toEqual([3n, 7n]);
    expect(st.from).toBe(2_000_001n);
    expect(st.seen.size).toBe(0);
  });

  it("uses the indexer view for batches before the scan start (after a restart)", async () => {
    const w = world({ current: 20n, head: 1_000n, trades: {}, indexed: [4n, 9n] });
    await settleJob(w.ctx, { from: 900n, seen: new Set() });
    expect(w.sent).toEqual([4n, 9n]);
  });

  it("checks batchSettled before sending and never settles the open batch", async () => {
    const w = world({ current: 10n, head: 10n, trades: { "1": [5n, 6n, 10n] }, settled: [5n] });
    await settleJob(w.ctx, { from: 0n, seen: new Set() });
    expect(w.sent).toEqual([6n]);
  });

  it("keeps a batch still open for a later run", async () => {
    const w = world({ current: 10n, head: 10n, trades: { "1": [10n] } });
    const st: SettleScan = { from: 0n, seen: new Set() };
    await settleJob(w.ctx, st);
    expect(w.sent).toEqual([]);
    expect([...st.seen]).toEqual([10n]);
  });

  it("falls back to the log scan when the view is missing", async () => {
    const w = world({ current: 20n, head: 10n, trades: { "2": [8n] }, indexed: "down" });
    const r = await settleJob(w.ctx, { from: 0n, seen: new Set() });
    expect(w.sent).toEqual([8n]);
    expect(r).toMatch(/indexer view unavailable/);
  });

  it("still settles from the view when the log scan fails, and retries the scan from the same block", async () => {
    const w = world({ current: 20n, head: 10n, trades: {}, indexed: [2n], logsDown: true });
    const st: SettleScan = { from: 5n, seen: new Set() };
    await settleJob(w.ctx, st);
    expect(w.sent).toEqual([2n]);
    expect(st.from).toBe(5n);
  });

  it("goes on after one batch fails, and reports the failure", async () => {
    const w = world({ current: 20n, head: 10n, trades: { "1": [3n, 4n] }, failing: [3n] });
    const st: SettleScan = { from: 0n, seen: new Set() };
    await expect(settleJob(w.ctx, st)).rejects.toThrow(/batch 3/);
    expect(w.sent).toEqual([4n]);
    expect([...st.seen]).toEqual([3n]); // tried again next run
  });

  it("reads logs in ranges under the RPC limit", async () => {
    const w = world({ current: 1n, head: 2n * SCAN_STEP + 5n, trades: {} });
    await settleJob(w.ctx, { from: 0n, seen: new Set() });
    expect(w.ranges).toEqual([[0n, SCAN_STEP - 1n], [SCAN_STEP, 2n * SCAN_STEP - 1n], [2n * SCAN_STEP, 2n * SCAN_STEP + 5n]]);
  });
});

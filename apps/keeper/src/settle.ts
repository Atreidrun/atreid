// docs/07 job 3: settle every batch that has trades once its window has passed. Only the keeper settles, so a batch it
// misses stays open: its trades cannot be claimed, the Lease has no note to prove health with, and it lapses. Two
// sources, so neither a keeper outage nor an indexer outage can drop a batch:
// 1. the indexer view of open batches (covers anything before this process started), and
// 2. a forward scan of TradeRecorded logs from where the last run stopped (the deploy block after a restart).
// Every batch is checked onchain (batchSettled) right before it is sent.
import type { Hex } from "viem";
import { batchesToSettle } from "./logic.js";

/** The RPC limits getLogs to 10M blocks per request. */
export const SCAN_STEP = 5_000_000n;

/** Forward scan state, kept for the life of the process. `seen`: batch ids with trades not yet known settled. */
export type SettleScan = { from: bigint; seen: Set<bigint> };

export type SettleCtx = {
  current(): Promise<bigint>;
  head(): Promise<bigint>;
  /** Batch ids from TradeRecorded logs in [from, to]. */
  tradeBatches(from: bigint, to: bigint): Promise<bigint[]>;
  /** Open batches below `current` from the indexer view; throws when the view cannot be read. */
  indexedOpen(current: bigint): Promise<bigint[]>;
  settled(batchId: bigint): Promise<boolean>;
  /** Sends settle(batchId) and waits for a successful receipt. */
  settle(batchId: bigint): Promise<Hex>;
  log(o: object): void;
};

export async function settleJob(c: SettleCtx, st: SettleScan): Promise<string> {
  const problems: string[] = [];
  const current = await c.current();

  try {
    const head = await c.head();
    while (st.from <= head) {
      const to = st.from + SCAN_STEP - 1n < head ? st.from + SCAN_STEP - 1n : head;
      for (const id of await c.tradeBatches(st.from, to)) st.seen.add(id);
      st.from = to + 1n; // only after the range was read, so a failed read is retried next run
    }
  } catch (e) {
    problems.push(`log scan stopped at block ${st.from}: ${msg(e)}`);
  }

  let indexed: bigint[] = [];
  try {
    indexed = await c.indexedOpen(current);
  } catch (e) {
    problems.push(`indexer view unavailable: ${msg(e)}`);
  }

  const ids = [...new Set([...st.seen, ...indexed])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const todo = batchesToSettle(current, ids.map((batchId) => ({ batchId, settled: false, trades: 1 })));
  let done = 0;
  for (const id of todo) {
    try {
      if (await c.settled(id)) {
        st.seen.delete(id);
        continue;
      }
      const tx = await c.settle(id);
      c.log({ job: "settle", batchId: String(id), tx });
      st.seen.delete(id);
      done++;
    } catch (e) {
      // One batch that fails must not hold back the others.
      problems.push(`batch ${id}: ${msg(e)}`);
    }
  }
  const summary = `${done} settled, ${todo.length} past batches checked`;
  // Neither source alone is fatal; failing both, or any settle, marks the job unhealthy on /api/health.
  if (problems.some((p) => p.startsWith("batch")) || problems.length === 2) throw new Error(`${summary}; ${problems.join("; ")}`.slice(0, 200));
  return problems.length ? `${summary} (${problems[0]})`.slice(0, 200) : summary;
}

const msg = (e: unknown) => String(e instanceof Error ? e.message : e).split("\n")[0].slice(0, 120);

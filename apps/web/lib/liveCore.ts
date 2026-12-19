// Shared plumbing for DATA_MODE=live: Postgres (Ponder tables), the RPC client with request batching,
// a short in-memory cache and block timestamps. Column names are snake_case as Ponder writes them.
import "server-only";
import postgres from "postgres";
import { createPublicClient, http, type Address, type PublicClient } from "viem";

export const chainId = Number(process.env.CHAIN_ID ?? 46630);
const schema = process.env.DATABASE_SCHEMA ?? "atreid";
// Keeper and web tables (metadata, snapshots, health, blobs) live apart from the indexer tables.
export const ops = process.env.OPS_SCHEMA ?? `${schema}_ops`;
export const sql = postgres(process.env.DATABASE_URL!, { max: 5, idle_timeout: 20 });
export const addrs: Record<string, Address> = JSON.parse(process.env.CONTRACTS_JSON ?? "{}");
export const T = (name: string) => sql(`${schema}.${name}`);
export const O = (name: string) => sql(`${ops}.${name}`);

// JSON-RPC batching sends the reads of one page in a few HTTP requests. No third party contract is involved
// (no Multicall3 address to verify, R1). If the RPC refuses batches, reads fall back to one request each.
const batched = createPublicClient({ transport: http(process.env.RPC_URL, { batch: { batchSize: 64, wait: 10 } }) }) as PublicClient;
export const client = createPublicClient({ transport: http(process.env.RPC_URL) }) as PublicClient;
let batchOk = true;

export async function read<R>(address: Address, abi: unknown, functionName: string, args: unknown[] = []): Promise<R> {
  const call = (c: PublicClient) => c.readContract({ address, abi: abi as never, functionName: functionName as never, args: args as never }) as Promise<R>;
  if (!batchOk) return call(client);
  try {
    return await call(batched);
  } catch (e) {
    const r = await call(client); // throws again for a real revert
    batchOk = false; // the single request worked where the batch failed: stop batching
    void e;
    return r;
  }
}

/** Promise cache with a time to live. A failed promise is dropped at once, so the next call retries. */
const memo = new Map<string, { at: number; p: Promise<unknown> }>();
export function cached<V>(key: string, ttlMs: number, fn: () => Promise<V>): Promise<V> {
  const now = Date.now();
  const hit = memo.get(key);
  if (hit && now - hit.at < ttlMs) return hit.p as Promise<V>;
  if (memo.size > 2_000) for (const [k, v] of memo) if (now - v.at > 600_000) memo.delete(k);
  const p = fn();
  memo.set(key, { at: now, p });
  p.catch(() => {
    if (memo.get(key)?.p === p) memo.delete(key);
  });
  return p;
}

/** Block timestamps never change, so they are kept for the life of the process (bounded). */
const blockTimes = new Map<string, Promise<number>>();
export function blockTs(block: bigint | string | number): Promise<number> {
  const k = String(block);
  let p = blockTimes.get(k);
  if (!p) {
    if (blockTimes.size > 50_000) blockTimes.clear();
    p = (batchOk ? batched : client).getBlock({ blockNumber: BigInt(k) }).then((b) => Number(b.timestamp));
    blockTimes.set(k, p);
    p.catch(() => blockTimes.delete(k));
  }
  return p;
}

/** Seconds (bigint, number or numeric string from Postgres) to an ISO date. */
export const iso = (s: bigint | number | string | null | undefined) => (s === null || s === undefined ? null : new Date(Number(s) * 1000).toISOString());

/** Rows of a table that may not exist yet (added in a later indexer version): empty instead of an error. */
export const maybe = <R>(q: Promise<R[]>): Promise<R[]> => q.catch(() => [] as R[]);

export const STATES = ["OPEN", "PRE_CLOSE", "CLOSED"] as const;
export const BAND = ["slack", "taut", "strained"] as const;
export const RANGES: Record<number, string> = { 0: "under 400", 1: "550+", 2: "700+", 3: "820+" };
// Slot order from docs/18 section 4 (listing order in deployments/config/4663.json). Testnet lists mocks in slots 1 to 3.
const TICKERS = ["USDG", "NVDA", "TSLA", "AAPL", "MSFT", "SPY", "QQQ", "SPCX", "TSM", "INTC", "META", "SNDK", "AMZN", "CRCL", "GOOGL", "BABA", "PLTR", "MU", "AMD", "USO", "COIN", "GME", "MSTR", "SLV", "ASML"];
export const tickerOf = (slot: number) => TICKERS[slot] ?? `Slot ${slot}`;

import "server-only";
// Market history and 24 hour statistics from GeckoTerminal's public API (network "robinhood"), live mode only.
// The chain itself has no candle history: a pool keeps only its current price, and rebuilding candles from swap logs
// would take thousands of RPC calls per page. GeckoTerminal indexes the same Uniswap pools on Robinhood Chain. Every
// value here is shown with its source; Atreid's own numbers (price, oracle, gap, swaps, quotes) come from the chain.
//
// The public API allows about 30 calls a minute, shared by every visitor: calls go through one budget of 24 a minute
// and answers are cached (candles 60 s, pool stats 60 s). Out of budget or on error, the last answer is served, or
// nothing, and the caller falls back to chain data.
import { WAD } from "@atreid/shared";

const API = "https://api.geckoterminal.com/api/v2/networks/robinhood";
const BUDGET_PER_MIN = 24;
const TTL_MS = 60_000;

export const TIMEFRAMES = ["1m", "5m", "15m", "1h", "4h", "1d"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];
const TF: Record<Timeframe, { path: "minute" | "hour" | "day"; agg: number; sec: number }> = {
  "1m": { path: "minute", agg: 1, sec: 60 },
  "5m": { path: "minute", agg: 5, sec: 300 },
  "15m": { path: "minute", agg: 15, sec: 900 },
  "1h": { path: "hour", agg: 1, sec: 3600 },
  "4h": { path: "hour", agg: 4, sec: 14_400 },
  "1d": { path: "day", agg: 1, sec: 86_400 },
};
export const tfSeconds = (tf: Timeframe) => TF[tf].sec;
export const isTimeframe = (x: string | null | undefined): x is Timeframe => !!x && (TIMEFRAMES as readonly string[]).includes(x);

/** One candle. Prices and volume are display values (R14 allows numbers for display only); no math on money uses them. */
export type Bar = { t: number; o: number; h: number; l: number; c: number; v: number };

export type PoolStats = {
  changeBps: { m5: number | null; h1: number | null; h6: number | null; h24: number | null };
  volumeUsd24: string; // WAD
  buys24: number;
  sells24: number;
  traders24: number | null;
  reserveUsd: string; // WAD
  fdvUsd: string | null; // WAD
  marketCapUsd: string | null; // WAD
  /** The pool's base token (lower case): GeckoTerminal's price changes are the base token's. */
  base: string;
  at: number;
};

let calls: number[] = [];
function spend(): boolean {
  const now = Date.now();
  calls = calls.filter((t) => now - t < 60_000);
  if (calls.length >= BUDGET_PER_MIN) return false;
  calls.push(now);
  return true;
}

async function get(path: string): Promise<unknown | null> {
  if (!spend()) return null;
  try {
    const r = await fetch(API + path, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8_000), cache: "no-store" });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

/** A decimal string (as the API sends USD values) to WAD, without float math. */
export function decToWad(s: string | number | null | undefined): bigint {
  if (s === null || s === undefined) return 0n;
  const str = typeof s === "number" ? s.toFixed(18) : s;
  const m = /^(-?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(str.trim());
  if (!m) return 0n;
  if (m[4]) return decToWad(Number(str).toFixed(18));
  const v = BigInt(m[2] || "0") * WAD + BigInt(((m[3] ?? "") + "0".repeat(18)).slice(0, 18));
  return m[1] ? -v : v;
}
const pctToBps = (s: unknown): number | null => (s === null || s === undefined || s === "" ? null : Math.round(Number(s) * 100));

const candleCache = new Map<string, { at: number; bars: Bar[] }>();
/** Candles for `token` (USD) in `pool`, oldest first, up to 300. Null when unavailable. */
export async function candles(pool: string, token: string, tf: Timeframe): Promise<{ bars: Bar[]; at: number } | null> {
  const key = `${pool}:${token}:${tf}`.toLowerCase();
  const hit = candleCache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit;
  const { path, agg } = TF[tf];
  const d = (await get(`/pools/${pool}/ohlcv/${path}?aggregate=${agg}&limit=300&currency=usd&token=${token}`)) as
    | { data?: { attributes?: { ohlcv_list?: [number, number, number, number, number, number][] } } }
    | null;
  const list = d?.data?.attributes?.ohlcv_list;
  if (!list) return hit ?? null;
  const bars = list
    .map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
    .filter((b) => b.t > 0 && b.o > 0 && b.c > 0)
    .sort((a, b) => a.t - b.t);
  const out = { bars, at: Date.now() };
  candleCache.set(key, out);
  return out;
}

const statsCache = new Map<string, PoolStats>();
type PoolAttr = {
  address: string;
  reserve_in_usd?: string;
  fdv_usd?: string | null;
  market_cap_usd?: string | null;
  price_change_percentage?: Record<string, string>;
  volume_usd?: Record<string, string>;
  transactions?: Record<string, { buys: number; sells: number; unique_traders?: number }>;
};

/** 24 hour statistics for up to 30 pools per call, by pool address (lower case). */
export async function poolStats(pools: string[]): Promise<Map<string, PoolStats>> {
  const out = new Map<string, PoolStats>();
  const want: string[] = [];
  for (const p of pools.map((x) => x.toLowerCase())) {
    const hit = statsCache.get(p);
    if (hit) out.set(p, hit);
    if (!hit || Date.now() - hit.at >= TTL_MS) want.push(p);
  }
  for (let i = 0; i < want.length; i += 30) {
    const part = want.slice(i, i + 30);
    const d = (await get(`/pools/multi/${part.join(",")}`)) as { data?: { attributes: PoolAttr; relationships?: { base_token?: { data?: { id?: string } } } }[] } | null;
    if (!d?.data) continue;
    for (const x of d.data) {
      const a = x.attributes;
      const base = (x.relationships?.base_token?.data?.id ?? "").split("_").pop()?.toLowerCase() ?? "";
      const tx = a.transactions?.h24;
      const s: PoolStats = {
        changeBps: { m5: pctToBps(a.price_change_percentage?.m5), h1: pctToBps(a.price_change_percentage?.h1), h6: pctToBps(a.price_change_percentage?.h6), h24: pctToBps(a.price_change_percentage?.h24) },
        volumeUsd24: decToWad(a.volume_usd?.h24).toString(),
        buys24: tx?.buys ?? 0,
        sells24: tx?.sells ?? 0,
        traders24: tx?.unique_traders ?? null,
        reserveUsd: decToWad(a.reserve_in_usd).toString(),
        fdvUsd: a.fdv_usd ? decToWad(a.fdv_usd).toString() : null,
        marketCapUsd: a.market_cap_usd ? decToWad(a.market_cap_usd).toString() : null,
        base,
        at: Date.now(),
      };
      statsCache.set(a.address.toLowerCase(), s);
      out.set(a.address.toLowerCase(), s);
    }
  }
  return out;
}

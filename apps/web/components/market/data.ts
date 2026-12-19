import "server-only";
// Market data for Robinhood Chain mainnet. Demo mode serves the committed snapshot (deployments/market, refreshed by
// ops/scripts/market-universe.ts) and reads no chain (R10). Live mode with MARKET_RPC_URL refreshes prices from the
// Chainlink feeds and pools, reads round history, quotes trades with the Uniswap quoter and follows swaps block by
// block. Live mode never shows demo values: what the chain does not answer is shown as missing.
import { createPublicClient, http, parseAbi, parseAbiItem, type Address } from "viem";
import { MarketUniverseSchema, impactBps, SLIPPAGE_SIZES_USD, usableUsdgPool, WAD, type MarketToken, type MarketUniverse } from "@atreid/shared";
import snapshot from "@/content/market/4663.universe.json";
import { DATA_MODE } from "@/lib/data";

const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11" as Address;
// Uniswap v3 QuoterV2 on Robinhood Chain mainnet, from ops/scripts/candidates.json (same source as the factory).
const QUOTER = "0x33e885ed0ec9bf04ecfb19341582aadcb4c8a9e7" as Address;
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Address;
const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73" as Address;

const feedAbi = parseAbi([
  "function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)",
  "function getRoundData(uint80) view returns (uint80,int256,uint256,uint256,uint80)",
]);
const poolAbi = parseAbi(["function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)", "function token0() view returns (address)"]);
const quoterAbi = parseAbi(["function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96)) returns (uint256 amountOut, uint160, uint32, uint256)"]);
const SWAP = parseAbiItem("event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)");

export const marketLive = () => DATA_MODE === "live" && !!process.env.MARKET_RPC_URL;
let client: ReturnType<typeof createPublicClient> | undefined;
const rpc = () => (client ??= createPublicClient({ transport: http(process.env.MARKET_RPC_URL, { timeout: 15_000, retryCount: 1, batch: { batchSize: 50 } }), batch: { multicall: { wait: 16 } } }));

const base: MarketUniverse = MarketUniverseSchema.parse(snapshot);
let cache: { at: number; u: MarketUniverse } | undefined;

/** Price per whole token in WAD from a pool's sqrtPrice, valued in USD through its quote asset. */
function poolPriceWad(sqrt: bigint, tokenIs0: boolean, dec: number, quoteDec: number, quoteUsdWad: bigint): bigint {
  const raw = (sqrt * sqrt * WAD) >> 192n;
  const scale = (10n ** BigInt(dec) * WAD) / 10n ** BigInt(quoteDec);
  const inQuote = tokenIs0 ? (raw * scale) / WAD : raw === 0n ? 0n : (scale * WAD) / raw;
  return (inQuote * quoteUsdWad) / WAD;
}

/** The universe with fresh prices in live mode (cached for 30 seconds), the snapshot otherwise. */
export async function universe(): Promise<MarketUniverse & { liveAt: string | null }> {
  if (!marketLive()) return { ...base, liveAt: null };
  if (cache && Date.now() - cache.at < 30_000) return { ...cache.u, liveAt: new Date(cache.at).toISOString() };
  try {
    const c = rpc();
    const eth = base.tokens.find((t) => t.address === WETH)?.feed;
    const ethRound = eth ? await c.readContract({ address: eth.proxy as Address, abi: feedAbi, functionName: "latestRoundData" }) : null;
    const ethUsd = ethRound ? (ethRound[1] * WAD) / 10n ** BigInt(eth!.decimals) : BigInt(base.ethUsd);
    const fed = base.tokens.filter((t) => t.feed);
    const rounds = await c.multicall({ multicallAddress: MULTICALL3, allowFailure: true, contracts: fed.map((t) => ({ address: t.feed!.proxy as Address, abi: feedAbi, functionName: "latestRoundData" as const })) });
    // Every pool's price from slot0 (depth stays as in the snapshot: it needs two balance reads per pool).
    const pairs = base.tokens.flatMap((t) => t.pools.map((p) => ({ t, p })));
    const slots = await c.multicall({ multicallAddress: MULTICALL3, allowFailure: true, contracts: pairs.map(({ p }) => ({ address: p.pool as Address, abi: poolAbi, functionName: "slot0" as const })) });
    const poolPrice = new Map<string, bigint>();
    pairs.forEach(({ t, p }, i) => {
      const r = slots[i];
      if (r.status !== "success") return;
      const sq = (r.result as readonly unknown[])[0] as bigint;
      const tokenIs0 = t.address.toLowerCase() < (p.quote === "USDG" ? USDG : WETH).toLowerCase();
      const px = poolPriceWad(sq, tokenIs0, t.decimals, p.quote === "USDG" ? 6 : 18, p.quote === "USDG" ? WAD : ethUsd);
      if (px > 0n) poolPrice.set(p.pool, px);
    });
    const feedNow = new Map<string, { p: bigint; at: number }>();
    fed.forEach((t, i) => {
      const r = rounds[i];
      if (r.status !== "success") return;
      const v = r.result as readonly [bigint, bigint, bigint, bigint, bigint];
      feedNow.set(t.address, { p: (v[1] * WAD) / 10n ** BigInt(t.feed!.decimals), at: Number(v[3]) });
    });
    const tokens = base.tokens.map((t): MarketToken => {
      const pools = t.pools.map((p) => (poolPrice.has(p.pool) ? { ...p, priceUsd: String(poolPrice.get(p.pool)) } : p));
      const f = feedNow.get(t.address);
      const feed = t.feed && f ? { ...t.feed, answerUsd: String(f.p), updatedAt: f.at } : t.feed;
      const next: MarketToken = { ...t, pools, feed, priceUsd: f ? String(f.p) : pools[0] ? pools[0].priceUsd : t.priceUsd };
      // The pool against feed check, read again on live prices (docs/03 step 4).
      const usable = usableUsdgPool(next);
      if (feed && usable && BigInt(feed.answerUsd) > 0n) {
        const a = BigInt(feed.answerUsd), b = BigInt(usable.priceUsd);
        const gap = Number(((b > a ? b - a : a - b) * 10_000n) / a);
        next.gapBps = gap;
        next.checks = { ...t.checks, priceGap: gap <= base.rules.maxGapBps };
        next.listable = t.listable && gap <= base.rules.maxGapBps;
      }
      return next;
    });
    const u: MarketUniverse = { ...base, ethUsd: String(ethUsd), tokens };
    cache = { at: Date.now(), u };
    return { ...u, liveAt: new Date().toISOString() };
  } catch {
    return { ...base, liveAt: null };
  }
}

export type PricePoint = { t: number; p: bigint };
export type Series = { points: PricePoint[]; source: "feed" | "pool" | "demo" | "none"; intervalHint: number };

/** Deterministic demo series: a seeded walk that ends at the snapshot price, with class sized moves. */
function demoSeries(t: MarketToken, endAt: number): Series {
  let seed = [...t.address.toLowerCase()].reduce((s, ch) => (s * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32) - 0.5;
  const vol = t.class === "meme" ? 0.035 : t.class === "crypto" ? 0.012 : 0.006; // per hourly step
  const n = 96;
  const raw = Array.from({ length: n }, () => rnd() * 2 * vol);
  const mean = raw.reduce((s, x) => s + x, 0) / n;
  const steps = raw.map((x) => x - mean); // no drift: the demo shows movement, not a trend
  const end = BigInt(t.priceUsd);
  const pts: PricePoint[] = [];
  let f = 1;
  for (let k = n - 1; k >= 0; k--) {
    pts.unshift({ t: endAt - (n - 1 - k) * 3_600_000, p: (end * BigInt(Math.round(f * 1e6))) / 1_000_000n });
    f = f / (1 + steps[k]);
  }
  return { points: pts, source: "demo", intervalHint: 3600 };
}

/** Chainlink rounds back from the latest (same phase), or recent pool swaps for a token without a feed. Demo mode
 * serves a demo series; live mode an empty one when the chain does not answer. */
export async function history(t: MarketToken, now: number): Promise<Series> {
  if (!marketLive()) return DATA_MODE === "dummy" ? demoSeries(t, now) : { points: [], source: "none", intervalHint: 0 };
  const c = rpc();
  try {
    if (t.feed) {
      const latest = await c.readContract({ address: t.feed.proxy as Address, abi: feedAbi, functionName: "latestRoundData" });
      const id = latest[0];
      const ids = Array.from({ length: 80 }, (_, k) => id - BigInt(k)).filter((x) => (x & ((1n << 64n) - 1n)) > 0n);
      const res = await c.multicall({ multicallAddress: MULTICALL3, allowFailure: true, contracts: ids.map((r) => ({ address: t.feed!.proxy as Address, abi: feedAbi, functionName: "getRoundData" as const, args: [r] })) });
      const points = res
        .map((r) => (r.status === "success" ? (r.result as readonly [bigint, bigint, bigint, bigint, bigint]) : null))
        .filter((v): v is readonly [bigint, bigint, bigint, bigint, bigint] => !!v && v[1] > 0n && v[3] > 0n)
        .map((v) => ({ t: Number(v[3]) * 1000, p: (v[1] * WAD) / 10n ** BigInt(t.feed!.decimals) }))
        .sort((a, b) => a.t - b.t);
      if (points.length >= 2) return { points, source: "feed", intervalHint: 0 };
    }
    const tape = await swaps(t);
    if (tape.length >= 2) return { points: tape.map((s) => ({ t: s.t, p: s.priceWad })).reverse(), source: "pool", intervalHint: 0 };
  } catch {
    /* nothing from the chain */
  }
  return { points: [], source: "none", intervalHint: 0 };
}

export type Swap = { t: number; side: "buy" | "sell"; usd: bigint; amount: bigint; priceWad: bigint; tx: string; block: bigint };
const TAPE = 60;
type SwapState = { at: number; head: bigint; tape: Swap[] };
const swapCache = new Map<string, SwapState>();

/** The last swaps in one of the token's pools (default the deepest), newest first, up to 60. Live only. After the
 * first read only new blocks are asked for, so the tape follows the chain every few seconds. */
export async function swaps(t: MarketToken, poolAddr?: string): Promise<Swap[]> {
  const pool = (poolAddr && t.pools.find((p) => p.pool.toLowerCase() === poolAddr.toLowerCase())) || t.pools[0];
  if (!marketLive() || !pool) return [];
  const key = pool.pool.toLowerCase();
  const hit = swapCache.get(key);
  if (hit && Date.now() - hit.at < 4_000) return hit.tape;
  try {
    const c = rpc();
    const quoteUsd = pool.quote === "USDG" ? WAD : BigInt((await universe()).ethUsd);
    const qDec = pool.quote === "USDG" ? 6 : 18;
    const tokenIs0 = t.address.toLowerCase() < (pool.quote === "USDG" ? USDG : WETH).toLowerCase();
    const head = await c.getBlockNumber();
    type SwapLog = Awaited<ReturnType<typeof c.getLogs<typeof SWAP>>>[number];
    let logs: SwapLog[] = [];
    if (hit && head - hit.head < 9_000n) {
      if (head > hit.head) logs = await c.getLogs({ address: pool.pool as Address, event: SWAP, fromBlock: hit.head + 1n, toBlock: head });
    } else {
      // A busy pool can pass the RPC's 10,000 log limit in a day, a quiet one has a few swaps a week: widen the
      // window until 60 swaps are found or a query is refused, and keep what the last good query returned.
      for (const span of [2_000n, 20_000n, 200_000n, 2_000_000n]) {
        try {
          logs = await c.getLogs({ address: pool.pool as Address, event: SWAP, fromBlock: head > span ? head - span : 0n, toBlock: head });
        } catch {
          break;
        }
        if (logs.length >= TAPE) break;
      }
    }
    const fresh = logs.slice(-TAPE).reverse();
    const blocks = [...new Set(fresh.map((l) => l.blockNumber).filter((b): b is bigint => b !== null))];
    const times = new Map(await Promise.all(blocks.map(async (b) => [b, Number((await c.getBlock({ blockNumber: b })).timestamp) * 1000] as const)));
    const add = fresh.map((l): Swap => {
      const a0 = l.args.amount0 ?? 0n, a1 = l.args.amount1 ?? 0n;
      const tokenDelta = tokenIs0 ? a0 : a1, quoteDelta = tokenIs0 ? a1 : a0;
      const q = quoteDelta < 0n ? -quoteDelta : quoteDelta;
      return {
        t: times.get(l.blockNumber ?? 0n) ?? 0,
        side: tokenDelta < 0n ? "buy" : "sell", // the pool paid out the token: a trader bought it
        usd: (q * quoteUsd) / 10n ** BigInt(qDec),
        amount: tokenDelta < 0n ? -tokenDelta : tokenDelta,
        priceWad: poolPriceWad(l.args.sqrtPriceX96 ?? 0n, tokenIs0, t.decimals, qDec, quoteUsd),
        tx: l.transactionHash ?? "",
        block: l.blockNumber ?? 0n,
      };
    });
    const tape = (hit && head - hit.head < 9_000n ? [...add, ...hit.tape] : add).slice(0, TAPE);
    swapCache.set(key, { at: Date.now(), head, tape });
    return tape;
  } catch {
    return hit?.tape ?? [];
  }
}

export type LiveToken = { priceWad: bigint; feedWad: bigint | null; feedAt: number | null; pools: Map<string, bigint>; at: number };
const tokenCache = new Map<string, LiveToken>();
/** One token's feed and every pool price, read in one multicall, cached for 5 seconds. Null outside live mode. */
export async function liveToken(t: MarketToken): Promise<LiveToken | null> {
  if (!marketLive()) return null;
  const key = t.address.toLowerCase();
  const hit = tokenCache.get(key);
  if (hit && Date.now() - hit.at < 5_000) return hit;
  try {
    const u = await universe();
    const ethUsd = BigInt(u.ethUsd);
    const calls = [
      ...(t.feed ? [{ address: t.feed.proxy as Address, abi: feedAbi, functionName: "latestRoundData" as const }] : []),
      ...t.pools.map((p) => ({ address: p.pool as Address, abi: poolAbi, functionName: "slot0" as const })),
    ];
    const res = await rpc().multicall({ multicallAddress: MULTICALL3, allowFailure: true, contracts: calls });
    let feedWad: bigint | null = null, feedAt: number | null = null;
    let i = 0;
    if (t.feed) {
      const r = res[i++];
      if (r.status === "success") {
        const v = r.result as readonly [bigint, bigint, bigint, bigint, bigint];
        feedWad = (v[1] * WAD) / 10n ** BigInt(t.feed.decimals);
        feedAt = Number(v[3]);
      }
    }
    const pools = new Map<string, bigint>();
    for (const p of t.pools) {
      const r = res[i++];
      if (r.status !== "success") continue;
      const sq = (r.result as readonly unknown[])[0] as bigint;
      const tokenIs0 = t.address.toLowerCase() < (p.quote === "USDG" ? USDG : WETH).toLowerCase();
      const px = poolPriceWad(sq, tokenIs0, t.decimals, p.quote === "USDG" ? 6 : 18, p.quote === "USDG" ? WAD : ethUsd);
      if (px > 0n) pools.set(p.pool.toLowerCase(), px);
    }
    const priceWad = pools.get(t.pools[0]?.pool.toLowerCase() ?? "") ?? feedWad ?? BigInt(t.priceUsd);
    const out = { priceWad, feedWad, feedAt, pools, at: Date.now() };
    tokenCache.set(key, out);
    return out;
  } catch {
    return hit ?? null;
  }
}

export type Quote = { side: "buy" | "sell"; usd: bigint; out: bigint; costBps: bigint; source: "quoter" | "estimate"; pool: string | null };
const quoteCache = new Map<string, { at: number; q: Quote }>();
/** What a trade of `usd` (WAD) gets in the deepest usable USDG pool: tokens out for a buy, USD out for a sell. Live
 * quotes from the Uniswap quoter, else the depth estimate. */
export async function quote(t: MarketToken, side: "buy" | "sell", usd: bigint): Promise<Quote> {
  const pool = usableUsdgPool(t);
  const price = BigInt(t.priceUsd);
  if (!pool || price === 0n || usd <= 0n) return { side, usd, out: 0n, costBps: 0n, source: "estimate", pool: pool?.pool ?? null };
  const costEst = BigInt(pool.fee) / 100n + impactBps(usd, BigInt(pool.depthUsd));
  const estOut = side === "buy" ? (((usd * (10_000n - costEst)) / 10_000n) * 10n ** BigInt(t.decimals)) / price : (usd * (10_000n - costEst)) / 10_000n;
  const estimate: Quote = { side, usd, out: estOut, costBps: costEst, source: "estimate", pool: pool.pool };
  if (!marketLive()) return estimate;
  const key = `${t.address}:${side}:${usd}`.toLowerCase();
  const hit = quoteCache.get(key);
  if (hit && Date.now() - hit.at < 8_000) return hit.q;
  try {
    const live = (await liveToken(t))?.priceWad ?? price;
    const amountIn = side === "buy" ? usd / 10n ** 12n : (usd * 10n ** BigInt(t.decimals)) / live;
    const { result } = await rpc().simulateContract({
      address: QUOTER, abi: quoterAbi, functionName: "quoteExactInputSingle",
      args: [{ tokenIn: side === "buy" ? USDG : (t.address as Address), tokenOut: side === "buy" ? (t.address as Address) : USDG, amountIn, fee: pool.fee, sqrtPriceLimitX96: 0n }],
    });
    const raw = result[0];
    const valueOut = side === "buy" ? (raw * live) / 10n ** BigInt(t.decimals) : (raw * WAD) / 10n ** 6n;
    const cost = valueOut >= usd ? 0n : ((usd - valueOut) * 10_000n) / usd;
    const q: Quote = { side, usd, out: side === "buy" ? raw : valueOut, costBps: cost, source: "quoter", pool: pool.pool };
    quoteCache.set(key, { at: Date.now(), q });
    return q;
  } catch {
    return estimate;
  }
}

export type ExitCost = { sizeUsd: bigint; costBps: bigint; source: "quoter" | "estimate" };
/** Cost of selling each size into the deepest usable USDG pool: live quotes where the quoter answers, else the estimate. */
export async function exitCosts(t: MarketToken): Promise<ExitCost[]> {
  const pool = usableUsdgPool(t);
  if (!pool) return [];
  const depth = BigInt(pool.depthUsd);
  const fee = BigInt(pool.fee) / 100n;
  const estimate = SLIPPAGE_SIZES_USD.map((s) => ({ sizeUsd: s, costBps: fee + impactBps(s, depth), source: "estimate" as const }));
  if (!marketLive()) return estimate;
  const price = BigInt(t.priceUsd);
  if (price === 0n) return estimate;
  try {
    const res = await rpc().multicall({
      multicallAddress: MULTICALL3, allowFailure: true,
      contracts: SLIPPAGE_SIZES_USD.map((s) => ({
        address: QUOTER, abi: quoterAbi, functionName: "quoteExactInputSingle" as const,
        args: [{ tokenIn: t.address as Address, tokenOut: USDG, amountIn: (s * 10n ** BigInt(t.decimals)) / price, fee: pool.fee, sqrtPriceLimitX96: 0n }],
      })),
    });
    return SLIPPAGE_SIZES_USD.map((s, i) => {
      const r = res[i];
      if (r.status !== "success") return estimate[i];
      const out = (((r.result as readonly unknown[])[0] as bigint) * WAD) / 10n ** 6n;
      const cost = out >= s ? 0n : ((s - out) * 10_000n) / s;
      return { sizeUsd: s, costBps: cost, source: "quoter" as const };
    });
  } catch {
    return estimate;
  }
}

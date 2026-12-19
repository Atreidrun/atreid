import "server-only";
// Everything the asset terminal shows that changes by the second, in one serializable shape. The page renders it
// first; the client asks /api/market/<asset> for a fresh copy every few seconds. Sources, in order of trust:
//  - the chain (live mode): pool prices from slot0, the Chainlink feed, swaps, quotes;
//  - GeckoTerminal (live mode): candle history and 24 hour statistics of the same pools;
//  - the committed snapshot and a demo series, in demo mode only (R10).
import { WAD, displayName, displaySymbol, slugOf, type MarketToken } from "@atreid/shared";
import { logoFor } from "./logos";
import { DATA_MODE } from "@/lib/data";
import { history, liveToken, marketLive, swaps, universe } from "./data";
import { candles, poolStats, tfSeconds, type Bar, type Timeframe } from "./gecko";

export type TapeRow = { t: number; side: "buy" | "sell"; usd: string; amount: string; price: string; tx: string };
export type TerminalData = {
  at: number;
  mode: "live" | "demo";
  pool: { address: string; quote: string; fee: number } | null;
  price: string; // WAD: the selected pool's price, else the feed's
  feed: { price: string; updatedAt: number | null } | null;
  gapBps: number | null;
  pools: { address: string; price: string }[];
  stats: {
    changeBps24: number | null;
    high24: string | null;
    low24: string | null;
    volumeUsd24: string | null;
    buys24: number | null;
    sells24: number | null;
    traders24: number | null;
    liquidityUsd: string | null;
    fdvUsd: string | null;
    marketCapUsd: string | null;
    source: "geckoterminal" | "snapshot" | "demo" | "none";
  };
  chart: { tf: Timeframe; bars: Bar[]; source: "geckoterminal" | "feed" | "swaps" | "demo" | "none" };
  oracle: { t: number; p: number }[]; // feed rounds, display values for the chart overlay
  tape: TapeRow[];
  tapeSource: "chain" | "demo";
};

const wadNum = (v: bigint) => Number(v / 10n ** 6n) / 1e12; // display only (R14)

function seeded(s: string) {
  let seed = [...s.toLowerCase()].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);
  return () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32) - 0.5;
}

/** Demo candles that end at the snapshot price, class sized moves, no drift. Demo mode only. */
export function demoBars(t: MarketToken, tf: Timeframe, now: number): Bar[] {
  const rnd = seeded(`${t.address}:${tf}`);
  const step = tfSeconds(tf);
  const n = 240;
  const hourly = t.class === "meme" ? 0.035 : t.class === "crypto" ? 0.012 : 0.006;
  const vol = hourly * Math.sqrt(step / 3600);
  const raw = Array.from({ length: n }, () => rnd() * 2 * vol);
  const mean = raw.reduce((a, x) => a + x, 0) / n;
  const end = wadNum(BigInt(t.priceUsd));
  const closes: number[] = new Array(n);
  let p = end;
  for (let k = n - 1; k >= 0; k--) {
    closes[k] = p;
    p = p / (1 + raw[k] - mean);
  }
  const last = Math.floor(now / 1000 / step) * step;
  const depth = wadNum(BigInt(t.depthUsd));
  return closes.map((c, k) => {
    const o = k === 0 ? c / (1 + (raw[0] - mean)) : closes[k - 1];
    const wick = Math.abs(rnd()) * vol * c;
    return { t: last - (n - 1 - k) * step, o, h: Math.max(o, c) + wick, l: Math.max(0, Math.min(o, c) - wick), c, v: Math.max(0, depth * (0.002 + Math.abs(rnd()) * 0.01) * Math.sqrt(step / 3600)) };
  });
}

/** Candles from points (feed rounds or swaps), for when GeckoTerminal does not answer. */
function bucket(points: { t: number; p: number; v?: number }[], step: number): Bar[] {
  const out: Bar[] = [];
  for (const x of [...points].sort((a, b) => a.t - b.t)) {
    const t = Math.floor(x.t / 1000 / step) * step;
    const b = out.at(-1);
    if (b && b.t === t) {
      b.h = Math.max(b.h, x.p);
      b.l = Math.min(b.l, x.p);
      b.c = x.p;
      b.v += x.v ?? 0;
    } else out.push({ t, o: b ? b.c : x.p, h: x.p, l: x.p, c: x.p, v: x.v ?? 0 });
  }
  return out;
}

/** 24 hour change, high and low from hourly candles (the last 24). */
function dayFromBars(bars: Bar[], now: number) {
  const from = now / 1000 - 86_400;
  const day = bars.filter((b) => b.t >= from);
  const before = bars.filter((b) => b.t < from).at(-1) ?? day[0];
  if (!day.length || !before) return null;
  const last = day.at(-1)!.c;
  return { changeBps: Math.round(((last - before.c) / before.c) * 10_000), high: Math.max(...day.map((b) => b.h)), low: Math.min(...day.map((b) => b.l)), volume: day.reduce((a, b) => a + b.v, 0) };
}
const numToWad = (x: number) => (BigInt(Math.round(x * 1e9)) * 10n ** 9n).toString();

export async function terminalData(t: MarketToken, tf: Timeframe, poolAddr: string | null, now: number): Promise<TerminalData> {
  const pool = (poolAddr && t.pools.find((p) => p.pool.toLowerCase() === poolAddr.toLowerCase())) || t.pools[0] || null;
  const poolOut = pool ? { address: pool.pool, quote: pool.quote, fee: pool.fee } : null;

  if (!marketLive()) {
    // Demo mode builds demo candles and swaps. Live mode without MARKET_RPC_URL shows the snapshot, nothing made up.
    const demo = DATA_MODE === "dummy";
    const bars = demo ? demoBars(t, tf, now) : [];
    const hourly = tf === "1h" ? bars : demo ? demoBars(t, "1h", now) : [];
    const d = demo ? dayFromBars(hourly, now) : null;
    const rnd = seeded(`${t.address}:tape`);
    const tape: TapeRow[] = Array.from({ length: demo ? 24 : 0 }, (_, k) => {
      const usd = BigInt(Math.round(40 + Math.abs(rnd()) * 4_000)) * WAD;
      const px = (BigInt(t.priceUsd) * BigInt(Math.round((1 + rnd() * 0.004) * 1e6))) / 1_000_000n;
      return { t: now - k * 47_000 - Math.round(Math.abs(rnd()) * 30_000), side: rnd() > 0 ? "buy" : "sell", usd: usd.toString(), amount: px > 0n ? ((usd * 10n ** BigInt(t.decimals)) / px).toString() : "0", price: px.toString(), tx: "" };
    });
    return {
      at: now,
      mode: demo ? "demo" : "live",
      pool: poolOut,
      price: pool?.priceUsd ?? t.priceUsd,
      feed: t.feed ? { price: t.feed.answerUsd, updatedAt: t.feed.updatedAt } : null,
      gapBps: t.gapBps,
      pools: t.pools.map((p) => ({ address: p.pool, price: p.priceUsd })),
      stats: {
        changeBps24: d?.changeBps ?? null,
        high24: d ? numToWad(d.high) : null,
        low24: d ? numToWad(d.low) : null,
        // Demo only: trade counts follow the demo volume at about 1,500 USD a trade, a little more buying than selling.
        volumeUsd24: d ? numToWad(d.volume) : null,
        buys24: d ? Math.round((d.volume / 1_500) * 0.52) : null,
        sells24: d ? Math.round((d.volume / 1_500) * 0.48) : null,
        traders24: d ? Math.round((d.volume / 1_500) * 0.35) : null,
        liquidityUsd: t.depthUsd,
        fdvUsd: null,
        marketCapUsd: null,
        source: demo ? "demo" : "snapshot",
      },
      chart: { tf, bars, source: demo ? "demo" : "none" },
      // A demo feed updates less often than the pool trades: one point every sixth candle.
      oracle: t.feed ? bars.filter((_, k) => k % 6 === 5 || k === bars.length - 1).map((b) => ({ t: b.t, p: b.c * (1 - (t.gapBps ?? 0) / 10_000) })) : [],
      tape,
      tapeSource: demo ? "demo" : "chain",
    };
  }

  const [live, u, tape, feedHist, statsMap, chart, hourly] = await Promise.all([
    liveToken(t),
    universe(),
    swaps(t, pool?.pool),
    t.feed ? history(t, now) : Promise.resolve(null),
    pool ? poolStats([pool.pool]) : Promise.resolve(new Map()),
    pool ? candles(pool.pool, t.address, tf) : Promise.resolve(null),
    pool && tf !== "1h" ? candles(pool.pool, t.address, "1h") : Promise.resolve(null),
  ]);
  void u;
  const st = pool ? statsMap.get(pool.pool.toLowerCase()) : undefined;
  const price = (pool && live?.pools.get(pool.pool.toLowerCase())) ?? live?.priceWad ?? BigInt(pool?.priceUsd ?? t.priceUsd);
  const feedWad = live?.feedWad ?? null;
  const gap = feedWad && feedWad > 0n ? Number(((price > feedWad ? price - feedWad : feedWad - price) * 10_000n) / feedWad) : null;

  let bars: Bar[] = chart?.bars ?? [];
  let source: TerminalData["chart"]["source"] = bars.length ? "geckoterminal" : "none";
  if (!bars.length && feedHist && feedHist.points.length > 1) {
    bars = bucket(feedHist.points.map((x) => ({ t: x.t, p: wadNum(x.p) })), tfSeconds(tf));
    source = "feed";
  }
  if (!bars.length && tape.length > 1) {
    bars = bucket(tape.map((s) => ({ t: s.t, p: wadNum(s.priceWad), v: wadNum(s.usd) })), tfSeconds(tf));
    source = "swaps";
  }
  // The newest candle follows the live pool price between GeckoTerminal refreshes.
  const last = bars.at(-1);
  if (last && source === "geckoterminal") {
    const p = wadNum(price);
    const step = tfSeconds(tf);
    const nowBucket = Math.floor(now / 1000 / step) * step;
    if (nowBucket === last.t) bars = [...bars.slice(0, -1), { ...last, c: p, h: Math.max(last.h, p), l: Math.min(last.l, p) }];
    else if (nowBucket > last.t) bars = [...bars, { t: nowBucket, o: last.c, h: Math.max(last.c, p), l: Math.min(last.c, p), c: p, v: 0 }];
  }
  const d = dayFromBars(tf === "1h" ? bars : (hourly?.bars ?? []), now);
  const isBase = !!st && st.base === t.address.toLowerCase();

  return {
    at: now,
    mode: "live",
    pool: poolOut,
    price: price.toString(),
    feed: t.feed ? { price: (feedWad ?? BigInt(t.feed.answerUsd)).toString(), updatedAt: live?.feedAt ?? t.feed.updatedAt } : null,
    gapBps: gap,
    pools: t.pools.map((p) => ({ address: p.pool, price: (live?.pools.get(p.pool.toLowerCase()) ?? BigInt(p.priceUsd)).toString() })),
    stats: {
      changeBps24: isBase && st!.changeBps.h24 !== null ? st!.changeBps.h24 : (d?.changeBps ?? null),
      high24: d ? numToWad(d.high) : null,
      low24: d ? numToWad(d.low) : null,
      volumeUsd24: st?.volumeUsd24 ?? null,
      buys24: st?.buys24 ?? null,
      sells24: st?.sells24 ?? null,
      traders24: st?.traders24 ?? null,
      liquidityUsd: st?.reserveUsd ?? null,
      fdvUsd: isBase ? (st?.fdvUsd ?? null) : null,
      marketCapUsd: isBase ? (st?.marketCapUsd ?? null) : null,
      source: st ? "geckoterminal" : "none",
    },
    chart: { tf, bars, source },
    oracle: feedHist ? feedHist.points.map((x) => ({ t: Math.round(x.t / 1000), p: wadNum(x.p) })) : [],
    tape: tape.map((s) => ({ t: s.t, side: s.side, usd: s.usd.toString(), amount: s.amount.toString(), price: s.priceWad.toString(), tx: s.tx })),
    tapeSource: "chain",
  };
}

export type WatchRow = { slug: string; symbol: string; name: string; logo: string | null; cls: MarketToken["class"]; listed: boolean; price: string; changeBps24: number | null; volumeUsd24: string | null };

/** Every token for the terminal's market list: live price, 24 hour change and volume where known. */
export async function watchlist(u: { tokens: MarketToken[] }, now: number): Promise<WatchRow[]> {
  const live = marketLive();
  const stats = live ? await poolStats(u.tokens.flatMap((t) => (t.pools[0] ? [t.pools[0].pool] : []))) : new Map();
  return Promise.all(
    u.tokens.map(async (t): Promise<WatchRow> => {
      const p0 = t.pools[0];
      const st = p0 ? stats.get(p0.pool.toLowerCase()) : undefined;
      let change: number | null = null;
      if (st && st.base === t.address.toLowerCase()) change = st.changeBps.h24;
      else if (live && p0 && st) {
        const c = await candles(p0.pool, t.address, "1h");
        change = c ? (dayFromBars(c.bars, now)?.changeBps ?? null) : null;
      } else if (DATA_MODE === "dummy") change = dayFromBars(demoBars(t, "1h", now), now)?.changeBps ?? null;
      return { slug: slugOf(t), symbol: displaySymbol(t), name: displayName(t), logo: logoFor(t.address), cls: t.class, listed: t.listed, price: t.priceUsd, changeBps24: change, volumeUsd24: st?.volumeUsd24 ?? null };
    }),
  );
}

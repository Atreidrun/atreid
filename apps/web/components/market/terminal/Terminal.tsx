"use client";
// The asset terminal (docs/08 section 7.1): market list, live price and 24 hour figures, candles with the Chainlink
// line, the order ticket and tabs for trades, pools, oracle, liquidity, limits, agents and token facts. Live data is
// polled from /api/market/<asset> every few seconds while the tab is visible.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { marketsCopy } from "@atreid/shared";
import { formatUnits } from "@/lib/format";
import { fmtPrice } from "@/components/market/fmt";
import { PriceChart, fmtCompact } from "./PriceChart";
import { OrderTicket, type TicketProps } from "./OrderTicket";
import type { TerminalData, WatchRow } from "@/components/market/terminal";

const c = marketsCopy.terminal;
const TFS = ["1m", "5m", "15m", "1h", "4h", "1d"] as const;
type Tf = (typeof TFS)[number];
const CLASSES = [["all", c.all], ["stock", "Stocks"], ["etf", "ETFs"], ["crypto", "Crypto"], ["meme", "Memecoins"]] as const;
const wadNum = (s: string | null) => (s === null ? NaN : Number(BigInt(s) / 10n ** 6n) / 1e12); // display only
const pct = (b: number | null) => (b === null ? "n/a" : `${b >= 0 ? "+" : ""}${(b / 100).toFixed(2)}%`);
const usdC = (s: string | null) => (s === null ? "n/a" : `$${fmtCompact(wadNum(s))}`);
const ago = (ms: number) => (ms < 60_000 ? `${Math.max(0, Math.round(ms / 1000))}s` : ms < 3_600_000 ? `${Math.round(ms / 60_000)}m` : `${Math.round(ms / 3_600_000)}h`);

export function Logo({ src, symbol, size = 22 }: { src: string | null; symbol: string; size?: number }) {
  return src ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" aria-hidden width={size} height={size} className="tok-ic logo" loading="lazy" decoding="async" />
  ) : (
    <span aria-hidden className="tok-ic mono tl-mono" style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}>{symbol.replace(/[^A-Za-z0-9$]/g, "").slice(0, 1) || "?"}</span>
  );
}

export type TerminalProps = {
  asset: string;
  symbol: string;
  name: string;
  logo: string | null;
  address: string;
  explorer: string;
  badges: ReactNode;
  notes: ReactNode;
  initial: TerminalData;
  watch: WatchRow[];
  ticket: Omit<TicketProps, "priceWad" | "asset">;
  pools: { address: string; label: string }[];
  panels: { pools: ReactNode; oracle: ReactNode; liquidity: ReactNode; limits: ReactNode; agents: ReactNode; info: ReactNode };
};

type TabKey = keyof typeof c.tabs;

export function Terminal(p: TerminalProps) {
  const [d, setD] = useState<TerminalData>(p.initial);
  const [tf, setTf] = useState<Tf>(p.initial.chart.tf as Tf);
  const [pool, setPool] = useState<string | null>(p.initial.pool?.address ?? null);
  const [kind, setKind] = useState<"candles" | "line">("candles");
  const [oracleOn, setOracleOn] = useState(true);
  const [tab, setTab] = useState<TabKey>("trades");
  const [watch, setWatch] = useState<WatchRow[]>(p.watch);
  const [cls, setCls] = useState<(typeof CLASSES)[number][0]>("all");
  const [qText, setQText] = useState("");
  const [drawer, setDrawer] = useState(false);
  const [visible, setVisible] = useState(true);
  const [now, setNow] = useState(p.initial.at);
  const [flash, setFlash] = useState<"up" | "dn" | null>(null);
  const lastPrice = useRef(p.initial.price);
  const seen = useRef(new Set(p.initial.tape.map((x) => x.tx + x.t)));
  const [fresh, setFresh] = useState<Set<string>>(new Set());

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const qs = new URLSearchParams({ tf });
      if (pool) qs.set("pool", pool);
      const r = await fetch(`/api/market/${encodeURIComponent(p.asset)}?${qs}`, { signal, cache: "no-store" }).catch(() => null);
      if (!r?.ok) return;
      const j = (await r.json()) as TerminalData;
      const prev = BigInt(lastPrice.current), next = BigInt(j.price);
      if (next !== prev) {
        setFlash(next > prev ? "up" : "dn");
        setTimeout(() => setFlash(null), 700);
      }
      lastPrice.current = j.price;
      const nf = new Set<string>();
      for (const x of j.tape) if (!seen.current.has(x.tx + x.t)) nf.add(x.tx + x.t);
      j.tape.forEach((x) => seen.current.add(x.tx + x.t));
      setFresh(nf);
      setD(j);
    },
    [p.asset, tf, pool],
  );

  useEffect(() => {
    const on = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  // Timeframe or pool changed: load now.
  useEffect(() => {
    if (tf === d.chart.tf && (pool ?? null) === (d.pool?.address ?? null)) return;
    const ctl = new AbortController();
    load(ctl.signal);
    return () => ctl.abort();
  }, [tf, pool]); // eslint-disable-line react-hooks/exhaustive-deps
  // Poll while visible: every 5 s with live data, every 30 s on the demo.
  useEffect(() => {
    if (!visible) return;
    const every = p.initial.mode === "live" ? 5_000 : 30_000;
    const id = setInterval(() => load(), every);
    const tick = setInterval(() => setNow(Date.now()), 1_000);
    return () => {
      clearInterval(id);
      clearInterval(tick);
    };
  }, [visible, load, p.initial.mode]);
  useEffect(() => {
    if (!visible) return;
    const id = setInterval(() => {
      fetch("/api/market/watchlist", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((j) => j && setWatch(j)).catch(() => {});
    }, 60_000);
    return () => clearInterval(id);
  }, [visible]);
  useEffect(() => setNow(Date.now()), []);

  const list = useMemo(() => {
    const s = qText.trim().toLowerCase();
    return watch.filter((w) => (cls === "all" || w.cls === cls) && (!s || w.symbol.toLowerCase().includes(s) || w.name.toLowerCase().includes(s)));
  }, [watch, cls, qText]);

  const st = d.stats;
  const live = d.mode === "live";
  const ticket: TicketProps = { ...p.ticket, asset: p.asset, priceWad: d.price };

  const watchPanel = (
    <aside className={`term-watch${drawer ? " open" : ""}`} aria-label={c.markets}>
      <div className="tw-head">
        <b>{c.markets}</b>
        <button type="button" className="tw-close" onClick={() => setDrawer(false)} aria-label="Close markets">×</button>
      </div>
      <input className="tw-search" placeholder={c.search} aria-label={c.search} value={qText} onChange={(e) => setQText(e.target.value)} />
      <div className="tw-cls" role="group" aria-label="Class">
        {CLASSES.map(([k, l]) => (
          <button key={k} type="button" aria-pressed={cls === k} onClick={() => setCls(k)}>{l}</button>
        ))}
      </div>
      <ul className="tw-list">
        {list.length ? list.map((w) => (
          <li key={w.slug}>
            <Link href={`/tension/${encodeURIComponent(w.slug)}`} className={w.slug === p.asset ? "on" : ""} aria-current={w.slug === p.asset ? "page" : undefined} prefetch={false}>
              <Logo src={w.logo} symbol={w.symbol} size={24} />
              <span className="tw-sym"><b>{w.symbol}</b><small>{w.listed ? "Listed" : w.cls === "meme" ? "Memecoin" : ""}</small></span>
              <span className="tw-px mono">{fmtPrice(w.price)}<small className={w.changeBps24 === null ? "muted" : w.changeBps24 >= 0 ? "up" : "dn"}>{pct(w.changeBps24)}</small></span>
            </Link>
          </li>
        )) : <li className="muted tw-none">{c.noMatch}</li>}
      </ul>
    </aside>
  );

  return (
    <div className="term">
      {watchPanel}
      {drawer ? <button type="button" className="tw-scrim" aria-label="Close markets" onClick={() => setDrawer(false)} /> : null}

      <section className="term-head" aria-label={`${p.symbol} market`}>
        <button type="button" className="tw-open" onClick={() => setDrawer(true)} aria-label="Open markets">☰<span>{c.markets}</span></button>
        <div className="th-id">
          <Logo src={p.logo} symbol={p.symbol} size={40} />
          <div className="th-name">
            <h1><span>{p.symbol}</span><small>{p.name}</small></h1>
            <div className="th-badges">{p.badges}</div>
          </div>
        </div>
        <div className="th-price">
          <div className={`th-last mono${flash ? ` fl-${flash}` : ""}`} aria-live="polite">{fmtPrice(d.price)}</div>
          <div className="th-sub">
            <span className={st.changeBps24 === null ? "muted" : st.changeBps24 >= 0 ? "up" : "dn"}>{pct(st.changeBps24)}</span>
            <span className={`th-live${live ? "" : " demo"}`}>{live ? (visible ? c.live : c.paused) : c.demo}</span>
            {live ? <span className="muted">{c.updated} {ago(Math.max(0, now - d.at))} ago</span> : null}
          </div>
        </div>
        <dl className="th-stats">
          {d.feed ? <div><dt>{c.oracle}</dt><dd className="mono">{fmtPrice(d.feed.price)}</dd></div> : null}
          {d.feed ? <div><dt>{c.stat.gap}</dt><dd className={`mono${d.gapBps !== null && d.gapBps > 500 ? " dn" : ""}`}>{d.gapBps === null ? "n/a" : `${(d.gapBps / 100).toFixed(2)}%`}</dd></div> : null}
          <div><dt>{c.stat.high}</dt><dd className="mono">{st.high24 ? fmtPrice(st.high24) : "n/a"}</dd></div>
          <div><dt>{c.stat.low}</dt><dd className="mono">{st.low24 ? fmtPrice(st.low24) : "n/a"}</dd></div>
          <div><dt>{c.stat.volume}</dt><dd className="mono">{usdC(st.volumeUsd24)}</dd></div>
          <div><dt>{c.stat.trades}</dt><dd className="mono">{st.buys24 === null ? "n/a" : <><span className="up">{st.buys24.toLocaleString("en-US")}</span> / <span className="dn">{(st.sells24 ?? 0).toLocaleString("en-US")}</span></>}</dd></div>
          <div><dt>{c.stat.liquidity}</dt><dd className="mono">{usdC(st.liquidityUsd)}</dd></div>
          {st.marketCapUsd || st.fdvUsd ? <div><dt>{st.marketCapUsd ? c.stat.mcap : c.stat.fdv}</dt><dd className="mono">{usdC(st.marketCapUsd ?? st.fdvUsd)}</dd></div> : null}
        </dl>
      </section>

      <section className="term-chart" id="chart" aria-label="Chart">
        <div className="tc-bar">
          <div className="tc-tfs" role="group" aria-label="Timeframe">
            {TFS.map((x) => <button key={x} type="button" aria-pressed={tf === x} onClick={() => setTf(x)}>{x}</button>)}
          </div>
          <div className="tc-tools">
            <div role="group" aria-label="Chart type" className="tc-seg">
              <button type="button" aria-pressed={kind === "candles"} onClick={() => setKind("candles")}>{c.candles}</button>
              <button type="button" aria-pressed={kind === "line"} onClick={() => setKind("line")}>{c.line}</button>
            </div>
            {d.oracle.length > 1 ? (
              <label className="tc-check"><input type="checkbox" checked={oracleOn} onChange={(e) => setOracleOn(e.target.checked)} /> {c.oracleOverlay}</label>
            ) : null}
            {p.pools.length > 1 ? (
              <label className="tc-pool"><span className="sr-only">{c.pool}</span>
                <select value={pool ?? ""} onChange={(e) => setPool(e.target.value || null)}>
                  {p.pools.map((x) => <option key={x.address} value={x.address}>{x.label}</option>)}
                </select>
              </label>
            ) : null}
          </div>
        </div>
        {d.chart.bars.length ? (
          <PriceChart bars={d.chart.bars} oracle={d.oracle} kind={kind} showOracle={oracleOn} label={`${p.symbol} price, ${d.chart.tf} candles, last ${fmtPrice(d.price)}`} />
        ) : (
          <div className="tchart-empty">{c.chartSource.none}</div>
        )}
        <p className="tc-src">{c.chartSource[d.chart.source]} {c.statsSource[st.source]}.</p>
      </section>

      <section className="term-ticket" id="ticket" aria-label={c.ticketTitle}>
        <h2 className="tt-title">{c.ticketTitle}</h2>
        <OrderTicket {...ticket} />
      </section>

      <section className="term-tabs" id="details" aria-label="Details">
        {p.notes}
        <div
          className="tt-tabs"
          role="tablist"
          aria-label="Details"
          onKeyDown={(e) => {
            if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
            const keys = Object.keys(c.tabs) as TabKey[];
            const next = keys[(keys.indexOf(tab) + (e.key === "ArrowRight" ? 1 : keys.length - 1)) % keys.length];
            setTab(next);
            document.getElementById(`tab-${next}`)?.focus();
          }}
        >
          {(Object.keys(c.tabs) as TabKey[]).map((k) => (
            <button key={k} type="button" role="tab" id={`tab-${k}`} aria-controls={`panel-${k}`} aria-selected={tab === k} tabIndex={tab === k ? 0 : -1} onClick={() => setTab(k)}>{c.tabs[k]}</button>
          ))}
        </div>
        <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="tt-panel">
          {tab === "trades" ? (
            <>
              <p className="muted tt-desc">{d.tapeSource === "demo" ? c.tradesDemo : c.tradesLive}</p>
              {d.tape.length ? (
                <div className="tscroll">
                  <table className="mini tape" aria-label="Recent swaps">
                    <thead><tr><th scope="col">{c.tradeCols.time}</th><th scope="col">{c.tradeCols.side}</th><th scope="col">{c.tradeCols.price}</th><th scope="col">{c.tradeCols.amount}</th><th scope="col">{c.tradeCols.value}</th><th scope="col">{c.tradeCols.tx}</th></tr></thead>
                    <tbody>
                      {d.tape.map((x) => (
                        <tr key={x.tx + x.t} className={fresh.has(x.tx + x.t) ? `new ${x.side}` : x.side}>
                          <th scope="row" className="rowh mono" title={new Date(x.t).toISOString()}>{ago(Math.max(0, (live ? now : d.at) - x.t))} ago</th>
                          <td><span className={x.side === "buy" ? "up" : "dn"}>{x.side === "buy" ? c.buy : c.sell}</span></td>
                          <td className="n mono">{fmtPrice(x.price)}</td>
                          <td className="n mono">{formatUnits(BigInt(x.amount), ticket.decimals, BigInt(x.amount) >= 10n ** BigInt(ticket.decimals) ? 2 : 6, true)}</td>
                          <td className="n mono">${formatUnits(BigInt(x.usd), 18, 2, true)}</td>
                          <td className="mono">{x.tx ? <a className="alink" href={`${p.explorer}/tx/${x.tx}`} target="_blank" rel="noopener noreferrer">{x.tx.slice(0, 6)}…{x.tx.slice(-4)}</a> : "n/a"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="muted">{c.noTrades}</p>}
            </>
          ) : (
            p.panels[tab as Exclude<TabKey, "trades">]
          )}
        </div>
      </section>
    </div>
  );
}

"use client";
// Candlestick chart for the asset terminal: candles or a line, volume underneath, the Chainlink price as an overlay,
// an OHLC legend that follows the crosshair. Values are display numbers (R14 allows them for display only).
import { useEffect, useRef, useState } from "react";
import {
  AreaSeries, CandlestickSeries, ColorType, CrosshairMode, HistogramSeries, LineSeries, LineStyle, createChart,
  type IChartApi, type ISeriesApi, type SeriesType, type Time, type UTCTimestamp,
} from "lightweight-charts";

export type ChartBar = { t: number; o: number; h: number; l: number; c: number; v: number };

function precisionFor(p: number): number {
  if (!(p > 0)) return 2;
  if (p >= 1) return 2;
  return Math.min(12, Math.max(4, Math.ceil(-Math.log10(p)) + 3));
}
export function fmtNum(x: number, digits?: number): string {
  if (!Number.isFinite(x)) return "n/a";
  const d = digits ?? precisionFor(x);
  return x.toLocaleString("en-US", { minimumFractionDigits: Math.min(d, 2), maximumFractionDigits: d });
}
export function fmtCompact(x: number): string {
  if (!Number.isFinite(x)) return "n/a";
  const a = Math.abs(x);
  if (a >= 1e9) return `${(x / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(x / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${(x / 1e3).toFixed(1)}K`;
  return x.toFixed(a >= 1 ? 2 : 4);
}

type Palette = { text: string; grid: string; up: string; down: string; upA: string; downA: string; oracle: string; line: string; lineTop: string; cross: string };
function palette(): Palette {
  const dusk = typeof document !== "undefined" && document.body.classList.contains("dusk");
  return dusk
    ? { text: "#B4C6CC", grid: "rgba(220,240,235,.06)", up: "#3DD6AE", down: "#EF7C72", upA: "rgba(61,214,174,.35)", downA: "rgba(239,124,114,.35)", oracle: "#C9C6F2", line: "#6FE6CB", lineTop: "rgba(111,230,203,.28)", cross: "rgba(220,240,235,.35)" }
    : { text: "#4A5E6A", grid: "rgba(10,21,32,.06)", up: "#119C79", down: "#C2453D", upA: "rgba(17,156,121,.32)", downA: "rgba(194,69,61,.32)", oracle: "#6B5FD0", line: "#119C79", lineTop: "rgba(17,156,121,.22)", cross: "rgba(30,47,58,.35)" };
}

export function PriceChart({ bars, oracle, kind, showOracle, label, height = 440 }: {
  bars: ChartBar[];
  oracle: { t: number; p: number }[];
  kind: "candles" | "line";
  showOracle: boolean;
  label: string;
  height?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const main = useRef<ISeriesApi<SeriesType> | null>(null);
  const vol = useRef<ISeriesApi<"Histogram"> | null>(null);
  const orc = useRef<ISeriesApi<"Line"> | null>(null);
  const fitted = useRef<string>("");
  const [hover, setHover] = useState<ChartBar | null>(null);
  const [theme, setTheme] = useState(0);

  // Follow the site theme (body.dusk).
  useEffect(() => {
    const mo = new MutationObserver(() => setTheme((x) => x + 1));
    mo.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  }, []);

  useEffect(() => {
    if (!box.current) return;
    const p = palette();
    const c = createChart(box.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: p.text, fontFamily: "var(--font-mono), 'DM Mono', ui-monospace, monospace", fontSize: 11, attributionLogo: true },
      grid: { vertLines: { color: p.grid }, horzLines: { color: p.grid } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.08, bottom: 0.24 } },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 4 },
      crosshair: { mode: CrosshairMode.Normal, vertLine: { color: p.cross, labelBackgroundColor: p.line }, horzLine: { color: p.cross, labelBackgroundColor: p.line } },
      localization: { timeFormatter: (t: Time) => new Date((t as number) * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) },
    });
    chart.current = c;
    vol.current = c.addSeries(HistogramSeries, { priceFormat: { type: "volume" }, priceScaleId: "vol", lastValueVisible: false, priceLineVisible: false });
    c.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    c.subscribeCrosshairMove((param) => {
      const s = main.current;
      if (!param.time || !s) return setHover(null);
      const d = param.seriesData.get(s) as { open?: number; high?: number; low?: number; close?: number; value?: number } | undefined;
      const v = param.seriesData.get(vol.current!) as { value?: number } | undefined;
      if (!d) return setHover(null);
      const close = d.close ?? d.value ?? 0;
      setHover({ t: param.time as number, o: d.open ?? close, h: d.high ?? close, l: d.low ?? close, c: close, v: v?.value ?? 0 });
    });
    return () => {
      c.remove();
      chart.current = null;
      main.current = null;
      orc.current = null;
      fitted.current = "";
    };
  }, [theme]);

  // Main series: rebuilt when the kind, the theme or the price scale changes.
  const prec = precisionFor(bars.at(-1)?.c ?? 1);
  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    const p = palette();
    if (main.current) c.removeSeries(main.current);
    const priceFormat = { type: "price" as const, precision: prec, minMove: 10 ** -prec };
    main.current =
      kind === "candles"
        ? c.addSeries(CandlestickSeries, { upColor: p.up, downColor: p.down, borderVisible: false, wickUpColor: p.up, wickDownColor: p.down, priceFormat })
        : c.addSeries(AreaSeries, { lineColor: p.line, topColor: p.lineTop, bottomColor: "rgba(0,0,0,0)", lineWidth: 2, priceFormat });
    fitted.current = "";
  }, [kind, theme, prec]); // eslint-disable-line react-hooks/exhaustive-deps

  // Data.
  useEffect(() => {
    const c = chart.current, s = main.current, v = vol.current;
    if (!c || !s || !v) return;
    const p = palette();
    const uniq = bars.filter((b, i) => i === 0 || b.t > bars[i - 1].t);
    if (kind === "candles") (s as ISeriesApi<"Candlestick">).setData(uniq.map((b) => ({ time: b.t as UTCTimestamp, open: b.o, high: b.h, low: b.l, close: b.c })));
    else (s as ISeriesApi<"Area">).setData(uniq.map((b) => ({ time: b.t as UTCTimestamp, value: b.c })));
    v.setData(uniq.map((b) => ({ time: b.t as UTCTimestamp, value: b.v, color: b.c >= b.o ? p.upA : p.downA })));
    const key = `${kind}:${uniq[0]?.t ?? 0}:${uniq.length > 0}`;
    if (fitted.current !== key && uniq.length) {
      c.timeScale().fitContent();
      fitted.current = key;
    }
  }, [bars, kind, theme]);

  // Chainlink overlay.
  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    if (orc.current) {
      c.removeSeries(orc.current);
      orc.current = null;
    }
    if (!showOracle || oracle.length < 2 || !bars.length) return;
    const p = palette();
    const from = bars[0].t;
    const pts = oracle.filter((x, i) => x.t >= from - 86_400 && (i === 0 || x.t > oracle[i - 1].t));
    if (pts.length < 2) return;
    const precision = precisionFor(bars.at(-1)!.c);
    orc.current = c.addSeries(LineSeries, { color: p.oracle, lineWidth: 2, lineStyle: LineStyle.Dashed, lineType: 1, priceLineVisible: false, lastValueVisible: true, title: "Chainlink", priceFormat: { type: "price", precision, minMove: 10 ** -precision } });
    orc.current.setData(pts.map((x) => ({ time: x.t as UTCTimestamp, value: x.p })));
  }, [oracle, showOracle, bars, theme]);

  const shown = hover ?? bars.at(-1) ?? null;
  const ch = shown ? ((shown.c - shown.o) / (shown.o || 1)) * 100 : 0;
  return (
    <div className="tchart" style={{ height }}>
      <div className="tchart-legend mono" aria-hidden>
        {shown ? (
          <>
            <span>O <b>{fmtNum(shown.o)}</b></span>
            <span>H <b>{fmtNum(shown.h)}</b></span>
            <span>L <b>{fmtNum(shown.l)}</b></span>
            <span>C <b className={ch >= 0 ? "up" : "dn"}>{fmtNum(shown.c)}</b></span>
            <span className={ch >= 0 ? "up" : "dn"}>{ch >= 0 ? "+" : ""}{ch.toFixed(2)}%</span>
            {shown.v > 0 ? <span>Vol <b>{fmtCompact(shown.v)}</b></span> : null}
          </>
        ) : null}
      </div>
      <div ref={box} className="tchart-box" role="img" aria-label={label} />
    </div>
  );
}

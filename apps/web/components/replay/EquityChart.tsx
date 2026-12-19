"use client";
// Three equity lines on one axis, with a crosshair, a legend and a table of the same numbers. Lines stop at a snap.
// Colors validated for both themes; each line also has its own dash, so identity never rests on color alone.
import { useState } from "react";
import { replayCopy as k, type ReplayResult } from "@atreid/shared";
import { usd } from "@/lib/format";

const money = (wad: string) => usd(wad, BigInt(wad) < 100n * 10n ** 18n ? 2 : 0);
const IDS = ["hold", "agent", "you"] as const; // the player's line is drawn last, on top
const num = (wad: string) => Number(BigInt(wad) / 10n ** 12n) / 1e6; // display only
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });

export function EquityChart({ r }: { r: ReplayResult }) {
  const [at, setAt] = useState<number | null>(null);
  const n = r.epochs.length;
  const all = IDS.flatMap((id) => r[id].equity.map(num));
  // 1, 2 or 5 times a power of ten, so any account size gets about four lines.
  const low = Math.min(...all), high = Math.max(...all);
  const rough = Math.max(high - low, high * 0.01, 0.01) / 4;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= rough)!;
  const lo = Math.floor(low / step) * step, hi = Math.max(Math.ceil(high / step) * step, lo + step);
  const digits = Math.max(0, -Math.floor(Math.log10(step)));
  const x = (i: number) => (i / (n - 1)) * 100;
  const y = (v: number) => ((hi - v) / (hi - lo || 1)) * 100;
  const ticks: number[] = [];
  for (let i = 0; i <= Math.round((hi - lo) / step); i++) ticks.push(lo + i * step);
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    setAt(Math.max(0, Math.min(n - 1, Math.round(((e.clientX - b.left) / b.width) * (n - 1)))));
  };
  const key = (e: React.KeyboardEvent) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (d) { e.preventDefault(); setAt((i) => Math.max(0, Math.min(n - 1, (i ?? (d > 0 ? -1 : n)) + d))); }
  };
  return (
    <figure className="rp-chart">
      <ul className="rp-legend">{(["you", "agent", "hold"] as const).map((id) => <li key={id}><i className={`rp-key rp-${id}`} aria-hidden />{k.result.runs[id]}</li>)}</ul>
      <div className="rp-frame">
        <div className="rp-y" aria-hidden>{ticks.map((t) => <span key={t} style={{ top: `${y(t)}%` }}>${t.toFixed(digits)}</span>)}</div>
        <div className="rp-plot" role="img" aria-label={k.result.chartLabel} tabIndex={0} onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)} onKeyDown={key} onBlur={() => setAt(null)}>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
            {ticks.map((t) => <line key={t} className="rp-grid" x1="0" x2="100" y1={y(t)} y2={y(t)} />)}
            {IDS.map((id) => <polyline key={id} className={`rp-${id}`} points={r[id].equity.map((v, i) => `${x(i)},${y(num(v))}`).join(" ")} />)}
            {at !== null ? <line className="rp-cross" x1={x(at)} x2={x(at)} y1="0" y2="100" /> : null}
          </svg>
          {IDS.map((id) => {
            const e = r[id].equity;
            return <i key={id} className={`rp-dot rp-${id}`} style={{ left: `${x(e.length - 1)}%`, top: `${y(num(e[e.length - 1]!))}%` }} />;
          })}
          {at !== null ? (
            <div className="rp-tip" style={x(at) > 50 ? { right: `${100 - x(at)}%` } : { left: `${x(at)}%` }}>
              <small>{when(r.epochs[at]!.at)} UTC</small>
              {(["you", "agent", "hold"] as const).map((id) => <span key={id}><i className={`rp-key rp-${id}`} />{k.result.runs[id]} <b>{r[id].equity[at] ? money(r[id].equity[at]!) : "Snapped"}</b></span>)}
            </div>
          ) : null}
        </div>
      </div>
      <div className="rp-x" aria-hidden><span>{when(r.epochs[0]!.at).split(",")[0]}</span><span>{when(r.epochs[n - 1]!.at).split(",")[0]}</span></div>
      <details>
        <summary>{k.result.numbers}</summary>
        <div className="tscroll">
          <table className="mini">
            <thead><tr><th>{k.result.time}</th><th>{k.result.runs.you}</th><th>{k.result.runs.agent}</th><th>{k.result.runs.hold}</th></tr></thead>
            <tbody>{r.epochs.map((e, i) => <tr key={e.at}><td>{when(e.at)}</td>{(["you", "agent", "hold"] as const).map((id) => <td key={id} className="mono">{r[id].equity[i] ? money(r[id].equity[i]!) : "Snapped"}</td>)}</tr>)}</tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

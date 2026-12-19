"use client";
// /anchor history: total anchored, total borrowed and utilization, each over 7, 30 or 90 days. Series are display
// numbers prepared on the server from bigint values; only the choice of metric and range lives here.
import { useState, type ReactNode } from "react";
import { AreaChart } from "./ui/primitives";
import { Segmented } from "./ui/AgentTable";

type Series = { pts: number[]; ticks: string[] };
export type VaultSeries = Record<"assets" | "debt" | "util", { label: string; head: ReactNode; ranges: Record<string, Series> }>;

export function VaultCharts({ series, initial = "30d" }: { series: VaultSeries; initial?: string }) {
  const [m, setM] = useState<keyof VaultSeries>("assets");
  const [r, setR] = useState(initial);
  const cur = series[m];
  const s = cur.ranges[r] ?? Object.values(cur.ranges)[0];
  return (
    <>
      <div className="ch" style={{ flexWrap: "wrap", gap: 10 }}>
        <div>{cur.head}</div>
        <span className="sp" />
        <Segmented label="Range" value={r} onChange={setR} options={Object.keys(cur.ranges).map((v) => ({ v, l: v }))} />
      </div>
      <div style={{ overflowX: "auto", marginBottom: 10 }}>
        <Segmented label="Chart" value={m} onChange={setM} options={(Object.keys(series) as (keyof VaultSeries)[]).map((v) => ({ v, l: series[v].label }))} />
      </div>
      <AreaChart pts={s.pts} h={200} id={`vault-${m}`} label={`${cur.label}, ${r}`} />
      {s.ticks.length ? <div style={{ display: "flex", justifyContent: "space-between", marginTop: 8 }} className="muted mono">{s.ticks.map((t, i) => <span key={i}>{t}</span>)}</div> : null}
    </>
  );
}

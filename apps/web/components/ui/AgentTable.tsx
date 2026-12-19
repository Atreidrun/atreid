"use client";
// Sortable, filterable agent table (prototype drawLine()). Rows come from LeaseSummary on the server.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import { copy, stormCopy, type LeaseSummary } from "@atreid/shared";
import { Orb, orbIndex, BandPill, ScoreMeter, scorePct, Tip, AreaChart } from "./primitives";

export type AgentRow = {
  id: string; name: string; sub: string; seed: string; logo?: string | null; tier: number; debt: string; debtRaw: string; band: LeaseSummary["band"]; scoreRange: string;
  // The docs/08 section 4 table view columns, set by toRow(l, now) on the Line.
  proofAge?: string; line?: string; age?: string; lapses?: number;
  /** A storm rating that counts right now (docs/20 section 2.9). */
  storm?: { level: number; at: string };
};

const HEALTH_TIP = "Health band of the Lease: Slack, Taut, Strained, or Snapped when it lapsed.";

type Key = "name" | "tier" | "debt" | "score";

export function Segmented<T extends string>({ options, value, onChange, label, full }: { options: { v: T; l: ReactNode }[]; value: T; onChange: (v: T) => void; label: string; full?: boolean }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label} style={full ? { width: "100%" } : undefined}>
      {options.map((o) => (
        <button key={o.v} type="button" role="radio" aria-checked={value === o.v} className={value === o.v ? "on" : ""} style={full ? { flex: 1, textAlign: "center" } : undefined} onClick={() => onChange(o.v)}>{o.l}</button>
      ))}
    </div>
  );
}

/** detail: the full Line table of docs/08 section 4 (rank, agent, tier, score range, band, proof age, credit used of the
 *  line, age, lapses). Without it, the short table used on the landing page and the Anchor page. */
export function AgentTable({ rows, rank, controls, hint, detail, empty = "No agents on the Line yet." }: { rows: AgentRow[]; rank?: boolean; controls?: boolean; hint?: boolean; detail?: boolean; empty?: string }) {
  const router = useRouter();
  const [tier, setTier] = useState<"all" | "0" | "1" | "2" | "3">("all");
  const [q, setQ] = useState("");
  const [k, setK] = useState<Key>("score");
  const [dir, setDir] = useState(-1);

  const list = useMemo(() => {
    const r = rows.filter((a) => (tier === "all" || String(a.tier) === tier) && `${a.name} ${a.sub}`.toLowerCase().includes(q.toLowerCase()));
    if (!controls) return r;
    const val = (a: AgentRow): number | string => (k === "name" ? a.name.toLowerCase() : k === "tier" ? a.tier : k === "debt" ? Number(BigInt(a.debtRaw) / 10_000n) : scorePct(a.scoreRange) * 10 + a.tier);
    return [...r].sort((x, y) => { const A = val(x), B = val(y); return (A > B ? 1 : A < B ? -1 : 0) * dir; });
  }, [rows, tier, q, k, dir, controls]);

  const sortBy = (key: Key) => { setDir(k === key ? -dir : -1); setK(key); };
  const ar = (key: Key) => (k === key ? (dir > 0 ? " ↑" : " ↓") : "");
  const aria = (key: Key) => (k === key ? (dir > 0 ? "ascending" : "descending") : "none");
  const Th = ({ id, children }: { id: Key; children: ReactNode }) =>
    controls ? <th className="sort" aria-sort={aria(id)}><button type="button" onClick={() => sortBy(id)}>{children}{ar(id)}</button></th> : <th>{children}</th>;

  return (
    <>
      {controls ? (
        <div className="ch" style={{ flexWrap: "wrap" }}>
          <Segmented label="Filter by tier" value={tier} onChange={setTier} options={[{ v: "all", l: "All" }, ...([3, 2, 1, 0] as const).map((t) => ({ v: String(t) as "0" | "1" | "2" | "3", l: copy.tiers[t] }))]} />
          <span className="sp" />
          <input className="inp" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search agents…" aria-label="Search agents" style={{ width: 260, maxWidth: "100%", padding: "10px 16px", borderRadius: 99 }} />
        </div>
      ) : null}
      {list.length ? (
        <div className="tscroll agents-wrap">
          {/* Below 600 px each row stacks into a card (globals.css .agents), so tier, debt, band and score stay in view. */}
          <table className="agents">
            <thead>
              {detail ? (
                <tr>
                  <th>#</th>
                  <Th id="name">Agent</Th>
                  <Th id="tier">Tier</Th>
                  <Th id="score">Score</Th>
                  <th><Tip tip={HEALTH_TIP}>Health</Tip></th>
                  <th>Proof age</th>
                  <Th id="debt">Credit used / line</Th>
                  <th>Age</th>
                  <th>Lapses</th>
                  {controls ? <th><span className="sr-only">Open</span></th> : null}
                </tr>
              ) : (
                <tr>
                  {rank ? <th>#</th> : null}
                  <Th id="name">Agent</Th>
                  <Th id="tier">Tier</Th>
                  <Th id="debt">Debt</Th>
                  <th><Tip tip={HEALTH_TIP}>Health</Tip></th>
                  <Th id="score">Score</Th>
                  {controls ? <th><span className="sr-only">Open</span></th> : null}
                </tr>
              )}
            </thead>
            <tbody>
              {list.map((a, i) => {
                const who = (
                  <td className="c-who">
                    <div className="who">
                      <Orb i={orbIndex(a.seed)} name={a.name} logo={a.logo} />
                      <div style={{ minWidth: 0 }}><Link href={`/agent/${a.id}`} onClick={(e) => e.stopPropagation()}><b>{a.name}</b></Link><span>{a.sub}</span></div>
                    </div>
                  </td>
                );
                const rankCell = <td className="n c-rank" style={{ color: "var(--mute)" }}>{String(i + 1).padStart(2, "0")}</td>;
                const go = controls ? <td className="c-go" style={{ color: "var(--mute)" }}><span aria-hidden>→</span></td> : null;
                return detail ? (
                  <tr key={a.id} className="clickrow" onClick={() => router.push(`/agent/${a.id}`)}>
                    {rankCell}
                    {who}
                    <td className="c-tier"><span className="tag">{copy.tiers[a.tier]}</span></td>
                    <td className="c-score"><ScoreMeter range={a.scoreRange} /></td>
                    <td className="c-band"><BandPill band={a.band} />{a.storm ? <span className="tag st-mark" title={stormCopy.markTip(a.storm.level, a.storm.at)}>{stormCopy.mark(a.storm.level)}<small>as of {a.storm.at}</small></span> : null}</td>
                    <td className="n c-meta" data-label="Proof">{a.proofAge ?? "never"}</td>
                    <td className="n c-debt">{a.debt} <span style={{ color: "var(--mute)" }}>/ {a.line ?? "0"} USDG</span></td>
                    <td className="n c-meta" data-label="Age">{a.age ?? ""}</td>
                    <td className="n c-meta" data-label="Lapses">{a.lapses ?? 0}</td>
                    {go}
                  </tr>
                ) : (
                  <tr key={a.id} className="clickrow" onClick={() => router.push(`/agent/${a.id}`)}>
                    {rank ? rankCell : null}
                    {who}
                    <td className="c-tier"><span className="tag">{copy.tiers[a.tier]}</span></td>
                    <td className="n c-debt">{a.debt} <span style={{ color: "var(--mute)" }}>USDG</span></td>
                    <td className="c-band"><BandPill band={a.band} /></td>
                    <td className="c-score"><ScoreMeter range={a.scoreRange} /></td>
                    {go}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : q ? (
        <div className="empty">No agent matches &ldquo;{q}&rdquo;.<br /><button type="button" className="btn ghost sm" style={{ marginTop: 12 }} onClick={() => setQ("")}>Clear search</button></div>
      ) : (
        <div className="empty">{empty}</div>
      )}
      {hint && list.length ? <p className="muted" style={{ marginTop: 14 }}>Tip: click a column title to sort, click a row for the agent&apos;s details.</p> : null}
    </>
  );
}

/** Area chart with a range switch; every series is prepared on the server. */
export function RangeChart({ series, h, id, label, initial, head }: {
  series: Record<string, { pts: number[]; ticks?: string[]; headline?: ReactNode }>; h: number; id: string; label: string; initial: string; head: ReactNode;
}) {
  const keys = Object.keys(series);
  const [r, setR] = useState(initial);
  const s = series[r] ?? series[keys[0]];
  return (
    <>
      <div className="ch" style={{ flexWrap: "wrap" }}>
        <div>{head}{s.headline}</div>
        <span className="sp" />
        <Segmented label={`${label} range`} value={r} onChange={setR} options={keys.map((v) => ({ v, l: v }))} />
      </div>
      <AreaChart pts={s.pts} h={h} id={id} label={`${label}, ${r}`} />
      {s.ticks?.length ? (
        <div style={{ display: "flex", justifyContent: "space-between", marginTop: 8 }} className="muted mono">{s.ticks.map((t, i) => <span key={i}>{t}</span>)}</div>
      ) : null}
    </>
  );
}

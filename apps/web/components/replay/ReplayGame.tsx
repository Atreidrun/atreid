"use client";
// The replay game (docs/20 section 3). One decision at a time: the moves so far go to the API and the next hidden
// decision comes back, so this page never holds a later price, a name or a date. Playing stores nothing and needs no wallet; only a
// place on a board does.
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ReplayAnswerSchema, ratioBps, replayCopy as k, stormCopy, type ReplayAnswer, type ReplayResult, type ReplayView } from "@atreid/shared";
import { Card } from "@/components/ui/primitives";
import { ShareButtons } from "@/components/ui/Share";
import { pct, usd } from "@/lib/format";
import { stormLink } from "@/components/agentlayer/storm";
import type { LiveCfg } from "@/components/lenderView";
import { Boards } from "./Boards";
import { EquityChart } from "./EquityChart";
import { keptPct, moveText, resultText, verdict } from "./text";

type Kind = "hold" | "sell" | "buy" | "repay";
const KINDS: Kind[] = ["hold", "sell", "buy", "repay"];
const PCTS: Record<Exclude<Kind, "hold">, number[]> = { sell: [25, 50, 100], buy: [25, 50], repay: [25, 50, 100] };
const price = (h: string) => (Number(h) / 100).toFixed(1);
/** Small accounts need cents. */
const money = (wad: string) => usd(wad, BigInt(wad) < 100n * 10n ** 18n ? 2 : 0);
const signed = (h: string) => { const d = (Number(h) - 10_000) / 100; return `${d > 0 ? "+" : ""}${d.toFixed(1)}%`; };

export function ReplayGame({ first, cfg }: { first: ReplayView; cfg: LiveCfg | null }) {
  const [moves, setMoves] = useState<string[]>([]);
  const [a, setA] = useState<ReplayAnswer>(first);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const head = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  // After each move the new state starts at its heading, for the eye and for a screen reader.
  useEffect(() => { if (moved.current) { head.current?.focus({ preventScroll: true }); head.current?.scrollIntoView({ block: "start" }); } }, [a]);

  const play = async (move: string) => {
    setBusy(true);
    setErr(false);
    try {
      const next = [...moves, move];
      const res = await fetch(`/api/replay/cases/${first.hash}/answers`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ actions: next.join(".") }) });
      if (!res.ok) throw new Error(String(res.status));
      const answer = ReplayAnswerSchema.parse(await res.json());
      moved.current = true;
      setMoves(next);
      setA(answer);
    } catch {
      setErr(true);
    } finally {
      setBusy(false);
    }
  };
  const restart = () => { moved.current = true; setMoves([]); setErr(false); setA(first); };

  return a.done ? <Result r={a} head={head} restart={restart} cfg={cfg} /> : <Decision key={a.decision} v={a} head={head} busy={busy} err={err} play={play} restart={restart} />;
}

type HeadRef = React.RefObject<HTMLHeadingElement | null>;

function Decision({ v, head, busy, err, play, restart }: { v: ReplayView; head: HeadRef; busy: boolean; err: boolean; play: (m: string) => void; restart: () => void }) {
  const over = BigInt(v.tensionWad) > BigInt(v.limitWad);
  const overLow = BigInt(v.tensionLowTideWad) > BigInt(v.limitWad);
  // One scale for every price line, so a 1% fall never looks like a 16% one.
  const prices = v.assets.flatMap((x) => x.path.map(Number));
  const scale: [number, number] = [Math.min(...prices, 9_500), Math.max(...prices, 10_500)];
  const width = Math.min(100, ratioBps(v.tensionWad) / 100);
  return (
    <div className="rp">
      <Card className="rp-main">
        <div className="rp-top">
          <h2 ref={head} tabIndex={-1}>{k.progress(v.decision + 1, v.decisions)}</h2>
          <span className="muted">{k.day(v.day)}</span>
          <span className={`pill ${v.tide === 0 ? "p-ok" : "p-wa"}`}>{k.tide[v.tide]}</span>
        </div>
        {v.last ? (
          <p className={v.last.refused ? "help warn" : "muted"} role="status">
            <span>{v.last.refused ? k.refusedAs(moveText(v.last.action), k.refused[v.last.refused]) : k.lastWas(moveText(v.last.action))}</span>
          </p>
        ) : null}

        {v.debtUsd !== "0" ? <div className="rp-tension">
          <div className="rp-line"><span>{k.tension}</span><b className="rp-big">{pct(v.tensionWad)}</b><span className="muted">{k.limit(pct(v.limitWad, 2))}</span></div>
          <div className="rp-bar" aria-hidden><i className={over ? "ba" : overLow ? "wa" : ""} style={{ width: `${width}%` }} /><u style={{ left: `${ratioBps(v.limitWad) / 100}%` }} /></div>
          <p className="muted">{k.lowTide(pct(v.tensionLowTideWad))}.</p>
          {over ? <p className="rp-alert ba">{k.over}</p> : overLow ? <p className="rp-alert wa">{k.overLow}</p> : null}
        </div> : null}

        <dl className="rp-sums">
          <div><dt>{k.equity}</dt><dd>{money(v.equityUsd)}</dd></div>
          <div><dt>{k.cash}</dt><dd>{money(v.cashUsd)}</dd></div>
          <div><dt>{k.debt}</dt><dd>{money(v.debtUsd)}</dd></div>
        </dl>

        <ul className="rp-assets">
          {v.assets.map((x) => {
            const now = x.path[x.path.length - 1]!;
            return (
              <li key={x.index}>
                <b className="rp-letter" aria-label={k.asset(x.letter)}>{x.letter}</b>
                <span><small>{k.priceNow}</small><b>{price(now)}</b> <em className={now === "10000" ? "muted" : Number(now) < 10_000 ? "dn" : "up"}>{signed(now)}</em></span>
                <Spark path={x.path} scale={scale} label={k.pathLabel(x.letter, price(now))} />
                <span className="rp-held"><small>{k.held}</small><b>{money(x.valueUsd)}</b></span>
              </li>
            );
          })}
        </ul>
      </Card>
      <Mover v={v} busy={busy} err={err} play={play} restart={restart} />
    </div>
  );
}

function Mover({ v, busy, err, play, restart }: { v: ReplayView; busy: boolean; err: boolean; play: (m: string) => void; restart: () => void }) {
  const [kind, setKind] = useState<Kind>("hold");
  const [asset, setAsset] = useState(1);
  const [part, setPart] = useState(50);
  const sellable = v.assets.filter((x) => x.valueUsd !== "0");
  const choices = kind === "sell" ? sellable : v.assets;
  const pick = choices.some((x) => x.index === asset) ? asset : (choices[0]?.index ?? 1);
  const p = kind === "hold" ? 0 : PCTS[kind].includes(part) ? part : 50;
  const move = kind === "hold" ? "h" : kind === "repay" ? `r${p}` : `${kind[0]}${pick}-${p}`;
  const off: Record<Kind, boolean> = { hold: false, sell: !sellable.length, buy: v.cashUsd === "0", repay: v.cashUsd === "0" || v.debtUsd === "0" };
  return (
    <Card className="rp-move">
      <h2>{k.choose}</h2>
      <Chips label={k.choose} options={KINDS.filter((x) => x !== "repay" || v.debtUsd !== "0").map((x) => [x, k.kinds[x], off[x]])} value={kind} onChange={setKind} />
      {kind === "sell" || kind === "buy" ? <><p className="rp-q">{k.which}</p><Chips label={k.which} options={choices.map((x) => [x.index, x.letter, false])} value={pick} onChange={setAsset} /></> : null}
      {kind !== "hold" ? <><p className="rp-q">{k.how[kind]}</p><Chips label={k.how[kind]} options={PCTS[kind].map((x) => [x, `${x}%`, false])} value={p} onChange={setPart} /></> : null}
      {kind === "repay" ? <p className="muted rp-small">{k.repayNote}</p> : null}
      <button type="button" className="btn block" disabled={busy} onClick={() => play(move)}>{busy ? k.sending : `${k.confirm}: ${moveText(move)}`}</button>
      {err ? <p className="err" role="alert">{k.failed}</p> : null}
      {v.decision > 0 ? <button type="button" className="rp-restart" disabled={busy} onClick={restart}>{k.restart}</button> : null}
    </Card>
  );
}

function Chips<T extends string | number>({ label, options, value, onChange }: { label: string; options: [T, string, boolean][]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="rp-chips" role="group" aria-label={label}>
      {options.map(([id, text, off]) => <button key={id} type="button" aria-pressed={id === value} disabled={off} onClick={() => onChange(id)}>{text}</button>)}
    </div>
  );
}

function Spark({ path, scale: [lo, hi], label }: { path: string[]; scale: [number, number]; label: string }) {
  const n = path.map(Number);
  const pts = n.map((y, i) => `${n.length === 1 ? 50 : (i / (n.length - 1)) * 100},${2 + ((hi - y) / (hi - lo)) * 28}`);
  return (
    <svg className="rp-spark" viewBox="0 0 100 32" preserveAspectRatio="none" role="img" aria-label={label}>
      {n.length > 1 ? <polyline points={pts.join(" ")} /> : <line x1="0" x2="100" y1={pts[0]!.split(",")[1]} y2={pts[0]!.split(",")[1]} />}
    </svg>
  );
}

function Result({ r, head, restart, cfg }: { r: ReplayResult; head: HeadRef; restart: () => void; cfg: LiveCfg | null }) {
  const ticker = (i: number) => r.reveal.tickers[i] ?? "";
  const kept = r.you.snappedDay === null;
  const rows = (["you", "agent", "hold"] as const).map((id) => ({ id, run: r[id] }));
  return (
    <div className="rp-result" data-testid="replay-result">
      <Card>
        <span className={`pill ${kept ? "p-ok" : "p-ba"}`}>{k.notReal}</span>
        <h2 ref={head} tabIndex={-1} className="rp-verdict">{verdict(r)}</h2>
        <p>{k.result.line(money(r.you.endEquityUsd), money(r.startEquityUsd))}</p>
        <div className="rp-actions">
          <ShareButtons path={`/log/replay/${r.hash}?a=${r.actions}`} text={k.share(k.shareYou(resultText(r)))} card={`/api/og/replay/${r.hash}?a=${r.actions}`} />
          <button type="button" className="btn sm" onClick={restart}>{k.result.again}</button>
        </div>
      </Card>

      <Card>
        <h3>{k.result.chart}</h3>
        <EquityChart r={r} />
        <div className="tscroll">
          <table className="mini rp-table">
            <thead><tr><th><span className="sr-only">Run</span></th>{r.debt ? <th>{k.result.outcome}</th> : null}<th>{k.result.end}</th><th>{k.result.fall}</th></tr></thead>
            <tbody>
              {rows.map(({ id, run }) => (
                <tr key={id}>
                  <th scope="row" className="rowh"><i className={`rp-key rp-${id}`} aria-hidden />{k.result.runs[id]}</th>
                  {r.debt ? <td>{run.snappedDay === null ? k.result.kept : k.result.snappedShort(run.snappedDay)}</td> : null}
                  <td className="mono">{money(run.endEquityUsd)} <span className="muted">{keptPct(run.endEquityUsd, r.startEquityUsd)}</span></td>
                  <td className="mono">{(run.maxFallBps / 100).toFixed(1)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted rp-small">{r.debt ? `${k.result.snapNote} ` : ""}{k.result.limits}</p>
      </Card>

      <Card>
        <h3>{k.result.who(r.reveal.agentName, r.reveal.leaseId)}</h3>
        <p>{r.reveal.ending}</p>
        <p className="muted rp-small">{k.result.assets}: {r.reveal.tickers.slice(1).map((t, i) => `${String.fromCharCode(65 + i)} ${t}`).join(", ")}. <Link className="alink" href={`/agent/${r.reveal.leaseId}`}>{k.result.more}</Link></p>
        <p className="rp-storm"><Link className="btn ghost sm" href={stormLink(r.reveal.falls)}>{stormCopy.replay.button}</Link> <span className="muted rp-small">{stormCopy.replay.note}</span></p>
        <h3>{k.result.moves}</h3>
        <ol className="rp-moves">
          {r.decisions.map((d, i) => (
            <li key={d.at}>
              <span className="muted mono">{d.at.slice(0, 10)}</span>
              <p><b>{k.result.agentMove}:</b> {moveText(d.agentAction, ticker)}. <q>{d.agentReason}</q></p>
              <p><b>{k.result.yourMove}:</b> {r.you.steps[i] ? `${moveText(r.you.steps[i]!.action, ticker)}.${r.you.steps[i]!.refused ? ` ${k.refused[r.you.steps[i]!.refused!]}` : ""}` : `${k.result.noMove}.`}</p>
            </li>
          ))}
        </ol>
      </Card>
      <Boards hash={r.hash} actions={r.actions} engine={r.engine} cfg={cfg} />
    </div>
  );
}

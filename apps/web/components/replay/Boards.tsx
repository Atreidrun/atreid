"use client";
// The three boards of a case (docs/20 section 3.7), shown after a finished run. A place needs one wallet signature over
// the moves; the server replays them. Demo mode shows made up players and sends nothing (R10).
import { useEffect, useState } from "react";
import { REPLAY_ANSWER_TYPES, ReplayBoardSchema, replayAnswerDomain, replayCopy, type ReplayBoard, type ReplayEntry } from "@atreid/shared";
import { DemoAction } from "@/components/client";
import type { LiveCfg } from "@/components/lenderView";
import { useTx, TxStatus } from "@/components/txs";
import { Card } from "@/components/ui/primitives";

const k = replayCopy.board, R = replayCopy.result;
type Tab = keyof typeof k.tabs;
const pc = (bps: number) => `${(bps / 100).toFixed(1)}%`;
const short = (a: string) => `${a.slice(0, 6)}...${a.slice(-4)}`;
const outcome = (d: number | null) => (d === null ? R.kept : R.snappedShort(d));

export function Boards({ hash, actions, engine, cfg }: { hash: string; actions: string; engine: number; cfg: LiveCfg | null }) {
  const [b, setB] = useState<ReplayBoard | null>(null);
  const [tab, setTab] = useState<Tab>("people");
  const [sent, setSent] = useState(false);
  const { tx, busy, run } = useTx(cfg?.chainId);
  const url = `/api/replay/cases/${hash}/board`;
  useEffect(() => {
    const c = new AbortController();
    fetch(url, { signal: c.signal }).then(async (r) => { if (r.ok) setB(ReplayBoardSchema.parse(await r.json())); }).catch(() => undefined);
    return () => c.abort();
  }, [url]);
  if (!b) return null;

  const send = () => void run("replay-send", k.send, async () => {
    const s = await (await import("@/components/lender")).connect(cfg!);
    const signature = await s.wc.signTypedData({
      account: s.account, domain: replayAnswerDomain(cfg!.chainId), types: REPLAY_ANSWER_TYPES, primaryType: "ReplayAnswer",
      message: { caseHash: hash as `0x${string}`, actions, board: "people", engine },
    });
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ actions, board: "people", wallet: s.account, signature }) });
    const out = (await res.json().catch(() => null)) as { error?: string } | null;
    if (!res.ok) throw new (await import("@atreid/sdk")).AtreidRuleError("Replay", out?.error ?? k.failed);
    setB(ReplayBoardSchema.parse(out));
    setTab("people");
    setSent(true);
  }, k.sent);

  return (
    <Card>
      <h3>{k.title}</h3>
      <p className="muted rp-small">{k.line}</p>
      {!b.open ? <p>{k.closed}</p> : (
        <>
          <div className="rp-chips" role="group" aria-label={k.title}>
            {(Object.keys(k.tabs) as Tab[]).map((t) => <button key={t} type="button" aria-pressed={t === tab} onClick={() => setTab(t)}>{k.tabs[t]}</button>)}
          </div>
          {b[tab].length === 0 ? <p className="muted">{k.empty[tab]}</p> : (
            <div className="tscroll">
              <table className="mini rp-table rp-board" data-testid="replay-board">
                {tab === "models" ? (
                  <>
                    <thead><tr><th>{k.model}</th><th>{k.result}</th><th>{k.equity}</th><th>{k.range}</th></tr></thead>
                    <tbody>{b.models.map((m) => <tr key={`${m.name}-${m.version}`}><td><b>{m.name}</b> <span className="muted mono">{m.version}</span><div className="muted rp-small st-note">{m.newerCase ? k.newer : k.older}</div></td><td>{k.runs(m.kept, m.runs)}{m.invalid ? <div className="muted rp-small st-note">{k.invalid(m.invalid)}</div> : null}</td><td className="mono">{pc(m.medianBps)}</td><td className="mono">{pc(m.lowBps)} to {pc(m.highBps)}</td></tr>)}</tbody>
                  </>
                ) : (
                  <>
                    <thead><tr><th>{k.rank}</th><th>{k.player}</th><th>{k.result}</th><th>{k.equity}</th></tr></thead>
                    <tbody>{(b[tab] as ReplayEntry[]).map((e, i) => <tr key={e.wallet}><td className="mono">{i + 1}</td><td className="mono" title={e.wallet}>{short(e.wallet)}</td><td>{outcome(e.snappedDay)}</td><td className="mono">{pc(e.equityBps)}</td></tr>)}</tbody>
                  </>
                )}
              </table>
            </div>
          )}
          <div style={{ marginTop: 14 }}>
            {cfg ? <button type="button" className="btn sm" disabled={busy || sent} onClick={send}>{k.send}</button>
              : <DemoAction label={k.send} fn="ReplayAnswer (signature only)" args={{ caseHash: `${hash.slice(0, 14)}...`, moves: actions, board: "people" }} result={k.sent} className="btn sm" />}
            <TxStatus tx={tx} chainId={cfg?.chainId} k="replay-send" />
          </div>
          <p className="muted rp-small">{k.sendNote}</p>
        </>
      )}
    </Card>
  );
}

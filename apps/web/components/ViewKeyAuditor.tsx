"use client";
// "Open with a view key" (docs/18 section 11): an auditor pastes a view key the owner shared. The page downloads the
// public note list and decrypts it in this browser. The key is never sent anywhere and is not stored.
import { useId, useState } from "react";
import { actionsCopy } from "@atreid/shared";
import type { LiveCfg } from "./lenderView";
import { useTx, TxStatus } from "./txs";
import { PrivatePanel, type OwnerView } from "./PrivatePanel";
import type { AssetLite } from "./LiveOwnerPanel";
import { parseKey } from "./mcpConfig";
import { Note, Buttons } from "./ownerUi";
import { Icon } from "./ui/icons";

const A = actionsCopy.auditor;

export function ViewKeyAuditor({ leaseId, cfg, assets }: { leaseId: string; cfg: LiveCfg | null; assets: AssetLite[] }) {
  const id = useId();
  const [text, setText] = useState("");
  const [bad, setBad] = useState(false);
  const [view, setView] = useState<OwnerView | null>(null);
  const [none, setNone] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const { tx, busy, run, clear } = useTx(cfg?.chainId);

  if (!cfg) return <p className="muted">{A.demo}</p>;

  const open = () => {
    const key = parseKey(text);
    setBad(key === null);
    setNone(false);
    if (key === null) return;
    void run("audit", A.title, async (c) => {
      c.step(A.working);
      const L = await import("./ownerSession");
      const v = await L.auditLease(cfg, BigInt(leaseId), key);
      setView(v);
      setNone(v === null);
      setNow(Date.now());
    }, A.done);
  };
  const reset = () => {
    setText("");
    setView(null);
    setNone(false);
    setBad(false);
    clear();
  };

  if (view) {
    return (
      <div>
        <PrivatePanel v={view} assets={assets} now={now} title={A.title} head={<button type="button" className="btn ghost sm" onClick={reset}>{A.clear}</button>} />
        <Note>{A.latest}</Note>
      </div>
    );
  }
  return (
    <div>
      <p className="muted" style={{ marginBottom: 12 }}>{A.intro}</p>
      <div className="field" style={{ marginBottom: 8 }}>
        <label htmlFor={id}>{A.label}</label>
        <input id={id} className="inp mono" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" spellCheck={false} aria-invalid={bad} style={{ width: "100%", minWidth: 0 }} />
        {bad ? <div className="err" role="alert">{A.bad}</div> : null}
      </div>
      <Buttons>
        <button type="button" className="btn ghost" disabled={busy || !text.trim()} onClick={open}><Icon name="eye" size={16} />{A.open}</button>
      </Buttons>
      {none ? <p className="err" role="alert" style={{ marginTop: 10 }}>{A.none}</p> : null}
      <TxStatus tx={none ? null : tx} chainId={cfg.chainId} />
    </div>
  );
}

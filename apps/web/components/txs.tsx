"use client";
// Transaction lifecycle for every live action (docs/08 section 2, ProofButton): building the proof with the time it
// takes, waiting for the wallet, sent with an explorer link, confirmed, or failed with a plain error.
import { useCallback, useEffect, useState } from "react";
import { actionsCopy } from "@atreid/shared";
import type { TxPhase } from "@atreid/sdk";
import { explainError } from "./explain";
import { explorerTx } from "./lenderView";
import { Icon } from "./ui/icons";

const T = actionsCopy.tx;

export type TxState = {
  key: string;
  label: string;
  state: "step" | "proving" | "wallet" | "sent" | "confirmed" | "failed";
  text?: string;
  hashes: string[];
  provingSince?: number;
  provedMs?: number;
  error?: { text: string; detail?: string };
};

export type TxControl = { step(text: string): void; phase(p: TxPhase): void };

/** One running action at a time per panel. `run` never throws: failures end in the "failed" state. */
export function useTx(chainId?: number) {
  const [tx, setTx] = useState<TxState | null>(null);
  const busy = tx !== null && tx.state !== "confirmed" && tx.state !== "failed";
  const run = useCallback(async <R,>(key: string, label: string, fn: (c: TxControl) => Promise<R>, done?: string): Promise<{ ok: true; value: R } | { ok: false }> => {
    let cur: TxState = { key, label, state: "step", text: T.preparing, hashes: [] };
    const set = (p: Partial<TxState>) => {
      cur = { ...cur, ...p };
      setTx(cur);
    };
    set({});
    const c: TxControl = {
      step: (text) => set({ state: "step", text }),
      phase: (p) => {
        if (p.phase === "proving") set({ state: "proving", provingSince: Date.now(), provedMs: undefined, text: undefined });
        else if (p.phase === "wallet") set({ state: "wallet", text: undefined, provedMs: cur.provingSince !== undefined && cur.provedMs === undefined ? Date.now() - cur.provingSince : cur.provedMs });
        else if (p.phase === "sent") set({ state: "sent", text: undefined, hashes: cur.hashes.includes(p.hash) ? cur.hashes : [...cur.hashes, p.hash] });
        else set({ state: "confirmed", text: undefined, hashes: cur.hashes.includes(p.hash) ? cur.hashes : [...cur.hashes, p.hash] });
      },
    };
    try {
      const value = await fn(c);
      set({ state: "confirmed", text: done });
      return { ok: true, value };
    } catch (e) {
      const x = explainError(e, chainId);
      set({ state: "failed", error: { text: x.text, detail: x.detail }, hashes: x.hash && !cur.hashes.includes(x.hash) ? [...cur.hashes, x.hash] : cur.hashes });
      return { ok: false };
    }
  }, [chainId]);
  const clear = useCallback(() => setTx(null), []);
  return { tx, busy, run, clear };
}

/** Status line for one action. Pass `k` to show it only under the control that started it. */
export function TxStatus({ tx, chainId, k }: { tx: TxState | null; chainId?: number; k?: string | string[] }) {
  const [now, setNow] = useState(() => Date.now());
  const proving = tx?.state === "proving";
  useEffect(() => {
    if (!proving) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [proving]);
  if (!tx || (k !== undefined && !(Array.isArray(k) ? k : [k]).includes(tx.key))) return null;
  const failed = tx.state === "failed";
  const ok = tx.state === "confirmed";
  const color = failed ? "var(--bad)" : ok ? "var(--mintT)" : "var(--ink2)";
  const icon = failed ? "alert" : ok ? "check" : "spin";
  const main =
    tx.state === "step" ? tx.text :
    tx.state === "proving" ? T.proving :
    tx.state === "wallet" ? T.wallet :
    tx.state === "sent" ? T.sent :
    tx.state === "confirmed" ? tx.text ?? T.confirmed :
    tx.error?.text;
  const secs = proving && tx.provingSince ? Math.max(0, Math.round((now - tx.provingSince) / 1000)) : null;
  return (
    <div role="status" aria-live="polite" style={{ display: "flex", gap: 10, alignItems: "flex-start", fontSize: 13.5, lineHeight: 1.5, marginTop: 10, color, minWidth: 0 }}>
      <span style={{ display: "inline-flex", paddingTop: 2 }}><Icon name={icon} size={16} /></span>
      <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
        <b>{tx.label}</b>. {main}
        {secs !== null ? <span aria-hidden> · {T.seconds(secs)}</span> : null}
        {tx.provedMs !== undefined && !proving ? <span className="muted"> · {T.provedIn((tx.provedMs / 1000).toFixed(1))}</span> : null}
        {tx.hashes.length && chainId ? (
          <span>
            {tx.hashes.map((h, i) => (
              <span key={h}> · <a className="alink" href={explorerTx(chainId, h)} target="_blank" rel="noopener noreferrer">{tx.hashes.length > 1 ? `${T.viewTx} ${i + 1}` : T.viewTx}</a></span>
            ))}
          </span>
        ) : null}
        {failed && tx.error?.detail ? (
          <details style={{ marginTop: 4 }}>
            <summary className="muted" style={{ cursor: "pointer", fontSize: 12.5 }}>{T.details}</summary>
            <span className="mono muted" style={{ fontSize: 12 }}>{tx.error.detail}</span>
          </details>
        ) : null}
      </div>
    </div>
  );
}

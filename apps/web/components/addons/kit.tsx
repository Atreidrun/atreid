"use client";
// Shared pieces for the add-on panels: one wallet session and transaction line per panel, a segmented control,
// a select and plain number fields. Same rules as wallet.ts: explicit chain, exact approvals, receipts awaited.
import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import type { Address } from "viem";
import { connectAddon, onWalletChange, usdgBalance, plainError, type AddonCfg, type AddonSession } from "./wallet";
import type { Tx } from "./TxLine";

export const fmtUsdg = (v: bigint, frac = 2) => {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const f = frac > 0 ? `.${(a % 1_000_000n).toString().padStart(6, "0").slice(0, frac)}` : "";
  return `${neg ? "-" : ""}${(a / 1_000_000n).toLocaleString("en-US")}${f} USDG`;
};

/** A wallet session, the last transaction's state and a runner that connects, sends and refreshes. */
export function useAddon(live: AddonCfg | null, addr: string | null, refresh?: (s: AddonSession) => Promise<void>) {
  const [s, setS] = useState<AddonSession | null>(null);
  const [tx, setTx] = useState<Tx>({ state: "idle" });
  const [wallet, setWallet] = useState<bigint | null>(null);

  useEffect(() => onWalletChange(() => { setS(null); setWallet(null); }), []);

  const reload = useCallback(async (sess: AddonSession) => {
    setWallet(await usdgBalance(sess));
    if (refresh) await refresh(sess);
  }, [refresh]);

  const run = async (f: (sess: AddonSession, sent: (h: string) => void) => Promise<string>, done: string) => {
    if (!live || !addr) return;
    try {
      const sess = s ?? (await connectAddon(live));
      setS(sess);
      setTx({ state: "wallet" });
      const h = await f(sess, (hash) => setTx({ state: "sent", hash }));
      setTx({ state: "done", hash: h, msg: done });
      await reload(sess);
    } catch (e) {
      setTx({ state: "failed", msg: plainError(e) });
    }
  };

  const connect = async (): Promise<AddonSession | null> => {
    if (!live) return null;
    try {
      const sess = s ?? (await connectAddon(live));
      setS(sess);
      await reload(sess);
      return sess;
    } catch (e) {
      setTx({ state: "failed", msg: plainError(e) });
      return null;
    }
  };

  const busy = tx.state === "wallet" || tx.state === "sent";
  return { s, tx, setTx, wallet, run, connect, busy, address: addr as Address | null };
}

export function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label} style={{ marginBottom: 14, flexWrap: "wrap" }}>
      {options.map(([v, text]) => (
        <button key={v} type="button" aria-pressed={value === v} className={value === v ? "on" : ""} onClick={() => onChange(v)}>{text}</button>
      ))}
    </div>
  );
}

const control = { width: "100%", padding: "10px 12px", borderRadius: 12, border: "1px solid var(--line2)", background: "var(--cardS)", color: "var(--ink)", font: "inherit" } as const;

export function Select({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} style={control}>
        {options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
      </select>
    </div>
  );
}

/** A whole or decimal number field (rates, days, sizes). Calls back with the text; callers parse it. */
export function NumField({ label, value, onChange, unit, hint, step = "any" }: { label: string; value: string; onChange: (v: string) => void; unit?: string; hint?: ReactNode; step?: string }) {
  const id = useId();
  const bad = value !== "" && !/^\d*(\.\d*)?$/.test(value);
  return (
    <div className="field">
      <label htmlFor={id}>{label}{hint ? <small>{hint}</small> : null}</label>
      <div className="big-inp">
        <input id={id} inputMode="decimal" value={value} placeholder="0" data-step={step} onChange={(e) => onChange(e.target.value.trim())} aria-invalid={bad} />
        {unit ? <span className="tok" style={{ fontSize: 13 }}>{unit}</span> : null}
      </div>
      {bad ? <p className="err" style={{ margin: "4px 0 0", fontSize: 12.5 }}>Enter a number.</p> : null}
    </div>
  );
}

/** Percent text ("12.5") to basis points, or null. */
export const toBps = (t: string): number | null => {
  if (!/^\d+(\.\d{0,2})?$/.test(t)) return null;
  const [w, f = ""] = t.split(".");
  return Number(w) * 100 + Number((f + "00").slice(0, 2));
};

/** Whole days text to seconds, or null. */
export const daysToSec = (t: string): number | null => (/^\d+$/.test(t) && Number(t) > 0 ? Number(t) * 86400 : null);

export function Note({ children }: { children: ReactNode }) {
  return <p className="muted" style={{ fontSize: 12.5, marginTop: 14 }}>{children}</p>;
}

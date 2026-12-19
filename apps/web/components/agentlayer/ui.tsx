"use client";
// Small form pieces for the agent layer panels: a text field, a copyable code block, an asset picker and a read only
// chain client for checks that need no wallet (status lookups, HandshakeGate.verify, Lease owners).
import { useId, useMemo, useState, type ReactNode } from "react";
import { createPublicClient, http, type PublicClient } from "viem";

export function TextField({ label, value, onChange, hint, error, multiline, rows = 4, placeholder, mono = true }: {
  label: string; value: string; onChange: (v: string) => void; hint?: ReactNode; error?: string | null; multiline?: boolean; rows?: number; placeholder?: string; mono?: boolean;
}) {
  const id = useId();
  const props = {
    id, value, placeholder, className: `inp ${mono ? "mono" : ""}`, "aria-invalid": !!error, "aria-describedby": error ? `${id}-e` : undefined,
    spellCheck: false, autoComplete: "off",
  };
  return (
    <div className="field">
      <label htmlFor={id}>{label}{hint ? <small>{hint}</small> : null}</label>
      {multiline ? <textarea {...props} rows={rows} onChange={(e) => onChange(e.target.value)} style={{ resize: "vertical", fontSize: 12.5 }} />
        : <input {...props} onChange={(e) => onChange(e.target.value.trim())} style={{ fontSize: 13.5 }} />}
      {error ? <p id={`${id}-e`} className="err" style={{ margin: "4px 0 0" }}>{error}</p> : null}
    </div>
  );
}

export function CopyBlock({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="field">
      <div className="lab"><span>{label}</span>
        <button type="button" className="btn ghost sm" style={{ padding: "4px 10px" }} onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          } catch {
            setDone(false);
          }
        }}>{done ? "Copied" : "Copy"}</button>
      </div>
      <pre className="code pre al-code" tabIndex={0} aria-label={label}>{text}</pre>
    </div>
  );
}

/** Checkboxes for listed assets; `allowed` limits the choice to a parent's assets. */
export function AssetPicker({ label, assets, value, onChange, allowed }: { label: string; assets: { slot: number; ticker: string }[]; value: number[]; onChange: (v: number[]) => void; allowed?: number[] | null }) {
  const id = useId();
  const list = assets.filter((a) => a.slot !== 0 && (!allowed || allowed.includes(a.slot)));
  return (
    <fieldset className="field al-assets" aria-describedby={`${id}-n`}>
      <legend className="lab"><span>{label}</span><small id={`${id}-n`}>{value.length} chosen</small></legend>
      <div className="al-asset-grid">
        {list.map((a) => (
          <label key={a.slot} className={`tag ${value.includes(a.slot) ? "on" : ""}`}>
            <input type="checkbox" checked={value.includes(a.slot)} onChange={(e) => onChange(e.target.checked ? [...value, a.slot].sort((x, y) => x - y) : value.filter((s) => s !== a.slot))} />
            {a.ticker}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** A read only client on the public RPC. */
export function useReadClient(rpcUrl: string | null | undefined): PublicClient | null {
  return useMemo(() => (rpcUrl ? (createPublicClient({ transport: http(rpcUrl) }) as PublicClient) : null), [rpcUrl]);
}

export const DEADLINES: [string, string][] = [["15", "15 minutes"], ["60", "1 hour"], ["1440", "24 hours"]];
export const deadlineFrom = (minutes: string) => BigInt(Math.floor(Date.now() / 1000) + Number(minutes) * 60);

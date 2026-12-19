"use client";
// Client components: wallet connect, demo action dialog, proof button, amount input.
import { useEffect, useId, useRef, useState } from "react";
import type { LiveCfg } from "./lenderView";
import { actionsCopy, copy } from "@atreid/shared";
import { useToast } from "./ui/Toast";
import { browserWallet, listenWallet, setWallet, useWallet } from "./wallet";
import { explainError } from "./explain";

/**
 * One injected wallet connector (docs/08: one connector). Read-only pages work without it. It shares one wallet state
 * with every panel, so connecting here once is enough, and it flags a wallet that moved to another network.
 */
export function ConnectButton({ live }: { live?: LiveCfg | null }) {
  const w = useWallet();
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const wrong = !!live && !!w.account && w.chainId !== null && w.chainId !== live.chainId;
  const connect = async () => {
    const eth = browserWallet();
    if (!eth) return toast(actionsCopy.errors.noWallet, "error");
    setBusy(true);
    try {
      if (live) {
        await (await import("./lender")).connect(live); // loaded on click, keeps viem out of every page
      } else {
        listenWallet(eth);
        const [account] = (await eth.request({ method: "eth_requestAccounts" })) as `0x${string}`[];
        if (!account) throw new Error(actionsCopy.wallet.noAccount);
        setWallet(account, Number(await eth.request({ method: "eth_chainId" })));
      }
      toast(actionsCopy.wallet.connected, "ok");
    } catch (e) {
      toast(explainError(e, live?.chainId).text, "error");
    } finally {
      setBusy(false);
    }
  };
  const label = wrong ? actionsCopy.wallet.wrongNetwork : w.account ? `${w.account.slice(0, 6)}…${w.account.slice(-4)}` : actionsCopy.wallet.connect;
  return (
    <button type="button" onClick={() => void connect()} disabled={busy} className="wallet" aria-label={wrong ? `${actionsCopy.wallet.wrongNetwork}. Switch the wallet network` : w.account ? `Wallet ${w.account}` : "Connect wallet"} style={wrong ? { color: "var(--warn)" } : undefined}>
      <i aria-hidden style={wrong ? { background: "var(--warn)" } : undefined} />{label}
    </button>
  );
}

export function DemoAction({ label, fn, args, result, danger, className, arrow }: { label: string; fn: string; args: Record<string, string>; result: string; danger?: boolean; className?: string; arrow?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const toast = useToast();
  // Content mounts only while open, so closed dialogs add no hidden headings, and ids stay unique
  // when the same function appears twice on a page.
  const [open, setOpen] = useState(false);
  const headingId = `dlg-${fn}-${useId().replace(/:/g, "")}`;
  useEffect(() => {
    if (open) ref.current?.showModal();
  }, [open]);
  return (
    <>
      <button type="button" className={className ?? `btn ${danger ? "danger" : ""}`} onClick={() => setOpen(true)}>
        {label}{arrow ? <span className="ar" aria-hidden>→</span> : null}
      </button>
      <dialog ref={ref} onClose={() => { setOpen(false); toast("Nothing was sent", "info"); }} className="dlg" aria-labelledby={headingId}>
        {open && (
          <>
            <div className="eyebrow">Preview</div>
            <h2 id={headingId} style={{ fontSize: 20, fontWeight: 600, letterSpacing: "-.02em", margin: "10px 0 14px" }}>{copy.demoAction}</h2>
            <div className="code pre">{`${fn}(\n${Object.entries(args).map(([k, v]) => `  ${k}: ${v}`).join("\n")}\n)`}</div>
            <p className="muted" style={{ marginTop: 14 }}>Simulated result: {result}</p>
            <form method="dialog" style={{ marginTop: 18, textAlign: "right" }}>
              <button className="btn ghost sm">Close</button>
            </form>
          </>
        )}
      </dialog>
    </>
  );
}

/** Proof preview: a 3 second progress bar labeled "Proof preview" (docs/11 section 4). */
export function ProofButton({ label, ghost }: { label: string; ghost?: boolean }) {
  const [state, setState] = useState<"idle" | "proving" | "done">("idle");
  const [p, setP] = useState(0);
  const toast = useToast();
  useEffect(() => {
    if (state !== "proving") return;
    const t0 = Date.now();
    const id = setInterval(() => {
      const f = Math.min(1, (Date.now() - t0) / 3000);
      setP(f);
      if (f >= 1) {
        clearInterval(id);
        setState("done");
        toast("Proof ready. Nothing was sent.", "info");
      }
    }, 100);
    return () => clearInterval(id);
  }, [state, toast]);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
      <button type="button" className={`btn ${ghost ? "ghost" : ""}`} disabled={state === "proving"} onClick={() => { setP(0); setState("proving"); }}>
        {label}
      </button>
      {state !== "idle" ? <div className="meter" style={{ width: 120, minWidth: 120 }} aria-hidden><i style={{ width: `${Math.round(p * 100)}%` }} /></div> : null}
      <span aria-live="polite" className="muted">
        {state === "proving" ? `${copy.demoProof}: building proof ${Math.round(p * 100)}%` : state === "done" ? `${copy.demoProof}: confirmed in 3.0 s` : ""}
      </span>
    </div>
  );
}

/** Parse a decimal string into base units; null when it is not a valid amount. */
export function parseAmount(t: string, decimals: number): bigint | null {
  const s = t.replace(/,/g, "");
  if (!/^\d*(\.\d*)?$/.test(s) || s === "" || s === ".") return null;
  const [w, f = ""] = s.split(".");
  if (f.length > decimals) return null;
  return BigInt(w || "0") * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
}

/** Token amount input with Max and bigint validation. Remount it (React key) when the token or decimals change. */
export function AmountInput({ decimals, max, onChange, label, token = "USDG" }: { decimals: number; max?: bigint; onChange?: (v: bigint | null) => void; label: string; token?: string }) {
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const id = useId();
  const set = (t: string) => {
    setText(t);
    const v = parseAmount(t, decimals);
    setErr(t && v === null ? "Enter a number with at most " + decimals + " decimals." : v !== null && max !== undefined && v > max ? "More than the maximum." : null);
    onChange?.(v);
  };
  const maxText = (m: bigint) => {
    const base = 10n ** BigInt(decimals);
    const frac = (m % base).toString().padStart(decimals, "0").replace(/0+$/, "");
    return `${m / base}${frac ? `.${frac}` : ""}`;
  };
  return (
    <div className="field">
      <label htmlFor={id}>{label}{max !== undefined ? <small>Max {maxText(max)}</small> : null}</label>
      <div className="big-inp">
        <input id={id} inputMode="decimal" value={text} placeholder="0" onChange={(e) => set(e.target.value)} aria-invalid={!!err} />
        {max !== undefined ? <button type="button" className="tag" data-pct="100" onClick={() => set(maxText(max))}>Max</button> : null}
        <span className="tok"><i aria-hidden>{token === "USDG" ? "$" : token.slice(0, 1)}</i>{token}</span>
      </div>
      {err ? <div className="err" role="alert">{err}</div> : null}
    </div>
  );
}

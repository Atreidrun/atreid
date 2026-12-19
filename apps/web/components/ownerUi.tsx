"use client";
// Small pieces shared by the live and the demo owner panels, so both modes show the same controls (R10).
import { useId, useState, type ReactNode } from "react";
import { actionsCopy } from "@atreid/shared";
import { Icon, IconHelp } from "./ui/icons";
import { useToast } from "./ui/Toast";

const O = actionsCopy.owner;

export function Sec({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={{ paddingTop: 16, marginTop: 16, borderTop: "1px solid var(--line)", minWidth: 0 }}>
      <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 10 }}>{title}</h3>
      {children}
    </section>
  );
}

export const Note = ({ children }: { children: ReactNode }) => <p className="muted" style={{ fontSize: 12.5, marginTop: 8 }}>{children}</p>;

export const Buttons = ({ children }: { children: ReactNode }) => <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>{children}</div>;

/** A typed confirmation: the button only works once the exact text is typed. */
export function Confirm({ label, expect, button, danger, disabled, onConfirm, render }: {
  label: string; expect: string; button: string; danger?: boolean; disabled?: boolean; onConfirm?: () => void; render?: (ready: boolean) => ReactNode;
}) {
  const [t, setT] = useState("");
  const id = useId();
  const ready = t === expect;
  return (
    <div className="field" style={{ marginTop: 12, marginBottom: 0 }}>
      <label htmlFor={id} style={{ display: "block" }}>{label}</label>
      <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input id={id} className="inp" style={{ flex: "1 1 140px", width: "auto", minWidth: 0 }} value={t} onChange={(e) => setT(e.target.value)} autoComplete="off" spellCheck={false} />
        {render ? render(ready && !disabled) : (
          <button type="button" className={`btn sm ${danger ? "danger" : "ghost"}`} disabled={disabled || !ready} onClick={() => { onConfirm?.(); setT(""); }}>{button}</button>
        )}
      </span>
    </div>
  );
}

export function useCopy() {
  const toast = useToast();
  return async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(O.copiedToast, "ok");
    } catch {
      toast(O.copyFailed, "error");
    }
  };
}

/** A secret behind a warning: shown only on request, with a copy button. `value` null means demo data. */
export function Secret({ warn, show, value, pre }: { warn: string; show: string; value: string | null; pre?: boolean }) {
  const [open, setOpen] = useState(false);
  const toast = useToast();
  const copyIt = useCopy();
  return (
    <div>
      <IconHelp icon="alert" warn>{warn}</IconHelp>
      {open && value !== null ? (
        <>
          <pre className={`code ${pre ? "pre" : ""}`} style={{ marginTop: 10, whiteSpace: pre ? "pre" : "normal", wordBreak: "break-all", maxHeight: 280 }}>{value}</pre>
          <Buttons>
            <button type="button" className="btn ghost sm" style={{ marginTop: 8 }} onClick={() => void copyIt(value)}><Icon name="copy" size={15} />{O.copy}</button>
            <button type="button" className="btn ghost sm" style={{ marginTop: 8 }} onClick={() => setOpen(false)}>{O.hide}</button>
          </Buttons>
        </>
      ) : (
        <button type="button" className="btn ghost sm" style={{ marginTop: 10 }} onClick={() => (value === null ? toast(O.demoNote, "info") : setOpen(true))}><Icon name="eye" size={15} />{show}</button>
      )}
    </div>
  );
}

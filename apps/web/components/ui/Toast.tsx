"use client";
import { createContext, useCallback, useContext, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Icon } from "./icons";

export type ToastKind = "ok" | "error" | "info";
const Ctx = createContext<(msg: string, kind?: ToastKind) => void>(() => {});

const LOOK: Record<ToastKind, { icon: "check" | "alert" | "info"; style?: CSSProperties }> = {
  ok: { icon: "check" },
  error: { icon: "alert", style: { background: "var(--badS)", color: "var(--bad)" } },
  info: { icon: "info", style: { background: "var(--line)", color: "var(--ink2)" } },
};

/** One toast at a time, bottom center, 2.6 s (prototype `toast()`). A check mark only shows for a success. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState("");
  const [kind, setKind] = useState<ToastKind>("info");
  const [show, setShow] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toast = useCallback((m: string, k: ToastKind = "info") => {
    setMsg(m);
    setKind(k);
    setShow(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setShow(false), 2600);
  }, []);
  return (
    <Ctx.Provider value={toast}>
      {children}
      <div className={`toast ${show ? "show" : ""}`} role="status" aria-live="polite">
        <i aria-hidden style={LOOK[kind].style}><Icon name={LOOK[kind].icon} size={15} /></i>
        <span>{msg}</span>
      </div>
    </Ctx.Provider>
  );
}

export const useToast = () => useContext(Ctx);

/** Server pages can drop this in to toast after a click without becoming client components. */
export function ToastButton({ msg, children, className = "btn sm" }: { msg: string; children: ReactNode; className?: string }) {
  const toast = useToast();
  return <button type="button" className={className} onClick={() => toast(msg)}>{children}</button>;
}

"use client";
// Lender alerts and CSV export for /lend. Alerts run in this tab with the browser's Notification API and read only
// the public /api/vault and /api/line routes; nothing about the visitor is sent anywhere. Thresholds stay in this tab.
import { useEffect, useRef, useState } from "react";
import { moreAddonsCopy, proofCoverage, toCsv, type LeaseSummary, type Vault } from "@atreid/shared";
import { NumField } from "./addons/kit";

const c = moreAddonsCopy.lend;
const POLL_MS = 60_000;

type Snapshot = { idleBps: number; coverageBps: number };

function snapshot(v: Vault, line: LeaseSummary[], now: number): Snapshot {
  const total = BigInt(v.totalAssets);
  return { idleBps: total > 0n ? Number((BigInt(v.idle) * 10_000n) / total) : 0, coverageBps: proofCoverage(line, now).coverageBps };
}

const pctText = (bps: number) => `${(bps / 100).toFixed(bps % 100 ? 2 : 0)}%`;

export function LenderAlerts({ initial, live, demoNow }: { initial: Snapshot; live: boolean; demoNow: number | null }) {
  const [on, setOn] = useState(false);
  const [denied, setDenied] = useState(false);
  const [idleMin, setIdleMin] = useState("20");
  const [covMin, setCovMin] = useState("90");
  const [snap, setSnap] = useState<Snapshot>(initial);
  const [checked, setChecked] = useState<number | null>(null);
  const fired = useRef<{ idle: boolean; cov: boolean }>({ idle: false, cov: false });

  useEffect(() => {
    if (!on) return;
    let stop = false;
    const tick = async () => {
      let s = snap;
      if (live) {
        try {
          const [v, l] = await Promise.all([fetch("/api/vault").then((r) => r.json()), fetch("/api/line").then((r) => r.json())]);
          s = snapshot(v as Vault, l as LeaseSummary[], Date.now());
        } catch {
          return;
        }
      }
      if (stop) return;
      setSnap(s);
      setChecked(demoNow ?? Date.now());
      const idleLimit = Math.round(Number(idleMin) * 100);
      const covLimit = Math.round(Number(covMin) * 100);
      // One notification per crossing: it fires when a value falls under the level and rearms when it is back above.
      if (Number.isFinite(idleLimit) && s.idleBps < idleLimit) {
        if (!fired.current.idle) new Notification("Atreid", { body: c.alertIdle(pctText(idleLimit)), tag: "atreid-idle" });
        fired.current.idle = true;
      } else fired.current.idle = false;
      if (Number.isFinite(covLimit) && s.coverageBps < covLimit) {
        if (!fired.current.cov) new Notification("Atreid", { body: c.alertCoverage(pctText(covLimit)), tag: "atreid-coverage" });
        fired.current.cov = true;
      } else fired.current.cov = false;
    };
    void tick();
    const t = setInterval(tick, POLL_MS);
    return () => {
      stop = true;
      clearInterval(t);
    };
    // snap is read as the fallback for demo data only; re-running on it would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, live, idleMin, covMin, demoNow]);

  const toggle = async () => {
    if (on) return setOn(false);
    if (typeof Notification === "undefined") return setDenied(true);
    const p = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
    if (p !== "granted") return setDenied(true);
    setDenied(false);
    fired.current = { idle: false, cov: false };
    setOn(true);
  };

  return (
    <div>
      <div className="grid g2" style={{ gap: 10 }}>
        <NumField label="Free cash under" value={idleMin} onChange={setIdleMin} unit="%" />
        <NumField label="Proof coverage under" value={covMin} onChange={setCovMin} unit="%" />
      </div>
      <button type="button" className={`btn ${on ? "ghost" : ""}`} onClick={toggle} aria-pressed={on}>{on ? c.alertsOff : c.alertsOn}</button>
      {denied ? <p className="err" role="alert" style={{ fontSize: 13 }}>{c.alertsDenied}</p> : null}
      <p className="muted" role="status" aria-live="polite" style={{ fontSize: 13 }}>
        Now: free cash {pctText(snap.idleBps)}, proof coverage {pctText(snap.coverageBps)}.
        {on && checked ? ` Checked ${new Date(checked).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}${live ? ", every minute" : ""}.` : ""}
      </p>
    </div>
  );
}

export function CsvButton({ rows, name }: { rows: string[][]; name: string }) {
  const save = () => {
    const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <button type="button" className="btn ghost" onClick={save}>{c.exportBtn}</button>;
}

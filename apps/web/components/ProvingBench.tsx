"use client";
import { useState } from "react";
import { copy } from "@atreid/shared";
import { Ring, Meter } from "./ui/primitives";
import { useToast } from "./ui/Toast";

const CIRCUITS = [
  "lender_deposit", "lender_withdraw", "lease_open", "fund", "trade", "claim", "borrow", "repay",
  "health", "withdraw", "tier", "operator", "reel", "retire",
] as const;

type Row = { circuit: string; millis?: number; state: "waiting" | "running" | "done" | "failed" };

/** Proves each circuit in the same Web Worker the app uses and records the time. */
export function ProvingBench() {
  const [rows, setRows] = useState<Row[]>(CIRCUITS.map((c) => ({ circuit: c, state: "waiting" })));
  const [busy, setBusy] = useState(false);
  const [threads, setThreads] = useState("");
  const toast = useToast();

  const run = async () => {
    setBusy(true);
    setRows(CIRCUITS.map((c) => ({ circuit: c, state: "waiting" })));
    setThreads(`${navigator.hardwareConcurrency ?? "?"} cores, cross origin isolated: ${String(globalThis.crossOriginIsolated ?? false)}`);
    const worker = new Worker(new URL("../lib/prove.worker.ts", import.meta.url), { type: "module" });
    let id = 0;
    let total = 0;
    for (const circuit of CIRCUITS) {
      setRows((r) => r.map((x) => (x.circuit === circuit ? { ...x, state: "running" } : x)));
      const inputs = await (await fetch(`/bench/${circuit}.json`)).json();
      const res = await new Promise<{ millis?: number; error?: string }>((resolve) => {
        const my = ++id;
        const on = (e: MessageEvent) => {
          if (e.data.id !== my) return;
          worker.removeEventListener("message", on);
          resolve(e.data);
        };
        worker.addEventListener("message", on);
        worker.postMessage({ id: my, circuit, inputs });
      });
      total += res.millis ?? 0;
      setRows((r) => r.map((x) => (x.circuit === circuit ? { ...x, millis: res.millis, state: res.error ? "failed" : "done" } : x)));
    }
    worker.terminate();
    setBusy(false);
    toast(`Bench finished · ${(total / 1000).toFixed(1)} s in total`);
  };

  const done = rows.filter((r) => r.state === "done" || r.state === "failed").length;
  const p = Math.round((done / rows.length) * 100);
  const times = rows.filter((r) => r.millis !== undefined).map((r) => r.millis!);
  const slowest = times.length ? Math.max(...times) : 1;
  const sum = times.reduce((a, b) => a + b, 0);

  return (
    <div className="grid g12">
      <div className="card c8" style={{ padding: 30, textAlign: "center" }}>
        <div style={{ position: "relative", width: 220, height: 220, margin: "10px auto 20px" }}>
          <Ring p={p} />
          <div style={{ position: "absolute", inset: 0, display: "grid", placeContent: "center" }}>
            <div style={{ fontSize: 48, fontWeight: 500, letterSpacing: "-.04em" }}>{p}%</div>
            <div className="muted" aria-live="polite">{busy ? "building proofs…" : done ? "finished" : "ready"}</div>
          </div>
        </div>
        <div className="grid g3" style={{ maxWidth: 460, margin: "0 auto 24px" }}>
          <div><div className="muted">Circuits</div><b className="mono" style={{ fontSize: 20 }}>{done}/{rows.length}</b></div>
          <div><div className="muted">Total</div><b className="mono" style={{ fontSize: 20 }}>{(sum / 1000).toFixed(1)}s</b></div>
          <div><div className="muted">Slowest</div><b className="mono" style={{ fontSize: 20 }}>{times.length ? `${(slowest / 1000).toFixed(1)}s` : "0.0s"}</b></div>
        </div>
        <button type="button" className="btn" disabled={busy} onClick={() => void run()}>{copy.bench.run}</button>
        <p className="muted" style={{ marginTop: 12 }} data-testid="bench-env">{threads}</p>
      </div>
      <div className="card c4">
        <div className="ch"><h3>Per circuit</h3></div>
        <table data-testid="bench-table">
          <tbody>
            {rows.map((r) => (
              <tr key={r.circuit} data-state={r.state}>
                <th style={{ padding: "10px 0", fontWeight: 500, color: "var(--ink2)", fontSize: 13 }}>{r.circuit}</th>
                <td style={{ padding: "10px 0 10px 10px" }}>{r.millis !== undefined ? <Meter pct={(r.millis / slowest) * 100} width={60} /> : null}</td>
                <td className="n" style={{ padding: "10px 0 10px 10px", textAlign: "right" }}>
                  {r.millis !== undefined ? `${(r.millis / 1000).toFixed(1)}s` : r.state === "running" ? copy.bench.running : ""}
                  {r.state === "failed" ? ` ${copy.bench.failed}` : r.state === "done" ? <span className="sr-only"> {copy.bench.done}</span> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted" style={{ marginTop: 12 }}>Web Worker · WebAssembly · nothing leaves this browser</p>
      </div>
    </div>
  );
}

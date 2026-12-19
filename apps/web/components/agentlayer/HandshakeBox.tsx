"use client";
// Check a Proof Handshake presentation with HandshakeGate.verify as an eth_call (docs/19 section 4.3). Nothing is
// sent and nothing is spent. Demo data has no gate to call, so it checks the format and shows the inputs.
import { useState } from "react";
import type { Address } from "viem";
import { agentLayerCopy } from "@atreid/shared";
import { plainError } from "@/components/addons/wallet";
import { handshakeGateAbi } from "./abi";
import { parsePresentation, presentationInputs, PRESENTATION_FIELDS } from "./lib";
import { TextField, useReadClient } from "./ui";

const k = agentLayerCopy.handshake;

export function HandshakeBox({ gate, rpcUrl, sample }: { gate: string | null; rpcUrl: string | null; sample: string | null }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ ok: boolean; msg: string; inputs?: string[] } | null>(null);
  const pc = useReadClient(rpcUrl);
  const check = async () => {
    const r = parsePresentation(text);
    if (!r.ok) return setOut({ ok: false, msg: r.error });
    const inputs = presentationInputs(r.p);
    if (!pc || !gate) return setOut({ ok: true, msg: k.demoChecked, inputs });
    setBusy(true);
    try {
      const valid = (await pc.readContract({ address: gate as Address, abi: handshakeGateAbi, functionName: "verify", args: [r.p, r.proof] })) as boolean;
      setOut({ ok: valid, msg: valid ? k.valid : k.invalid, inputs });
    } catch (e) {
      setOut({ ok: false, msg: `${k.invalid} ${plainError(e)}`, inputs });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <p className="muted" style={{ fontSize: 13.5, margin: "0 0 14px" }}>{k.verifyHint}</p>
      <TextField label={k.verifyLabel} value={text} onChange={setText} multiline rows={9} placeholder={`{ "root": "0x...", "epoch": 498832, ..., "proof": "0x..." }`} />
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="btn sm" disabled={!text.trim() || busy} onClick={check}>{k.verify}</button>
        {sample ? <button type="button" className="btn ghost sm" onClick={() => { setText(sample); setOut(null); }}>{k.sample}</button> : null}
      </div>
      {out ? (
        <div role="status" aria-live="polite" className="al-result">
          <p className={out.ok ? "" : "err"} style={{ fontSize: 13.5 }}><span className={`pill ${out.ok ? "p-ok" : "p-ba"}`}>{out.ok ? "Checked" : "Failed"}</span> {out.msg}</p>
          {out.inputs ? (
            <details>
              <summary className="muted" style={{ fontSize: 13, cursor: "pointer" }}>{k.fields}</summary>
              <ol className="al-inputs mono">{out.inputs.map((x, i) => <li key={PRESENTATION_FIELDS[i]}><span>{PRESENTATION_FIELDS[i]}</span> {x}</li>)}</ol>
            </details>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

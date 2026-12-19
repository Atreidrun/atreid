"use client";
// Herd Immunity actions (docs/21 section 4). Manifests are built, kept and proven in this browser; only a hash, a proof
// or one reported part is ever sent. Demo data sends nothing (R10).
import { useState } from "react";
import { COMPONENT_KINDS, HERD_DEMO_LISTED, fingerprint, herdCopy as k, herdGuardAbi, type Component, type Threat } from "@atreid/shared";
import { DemoAction } from "@/components/client";
import { plainError, sendTx, type AddonCfg } from "@/components/addons/wallet";
import { TxLine } from "@/components/addons/TxLine";
import { Note, Seg, Select, useAddon } from "@/components/addons/kit";
import { isAddr } from "./lib";
import { LoadFile, SaveFile } from "./files";
import { TextField } from "./ui";

const sdk = async () => (await import("@atreid/sdk")).agentLayer;
type Sdk = Awaited<ReturnType<typeof sdk>>;
type Manifest = ReturnType<Sdk["manifestFromJson"]>;
const KINDS: [string, string][] = COMPONENT_KINDS.map((x) => [x, k.kinds[x]]);
type A = ReturnType<typeof useAddon>;

/** Anyone: is this component on the list? */
export function CheckComponent({ threats, demo }: { threats: Threat[]; demo: boolean }) {
  const [kind, setKind] = useState<Component["kind"]>("model");
  const [name, setName] = useState("");
  const [msg, setMsg] = useState<{ text: string; tone: string } | null>(null);
  const check = () => {
    const t = threats.find((x) => x.fingerprint === fingerprint({ kind, name }).toString());
    setMsg(!t ? { text: k.check.no, tone: "p-mu" } : t.listed ? { text: k.check.yes(t.reports), tone: "p-ba" } : { text: k.check.some, tone: "p-wa" });
  };
  return (
    <div>
      <p className="muted" style={{ marginTop: 0 }}>{k.check.intro}</p>
      <Select label={k.check.kind} value={kind} onChange={(v) => { setKind(v as Component["kind"]); setMsg(null); }} options={KINDS} />
      <TextField label={k.check.name} value={name} onChange={(v) => { setName(v); setMsg(null); }} mono={false} multiline rows={1} />
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="btn sm" disabled={!name.trim()} onClick={check}>{k.check.go}</button>
        {demo ? <button type="button" className="btn ghost sm" onClick={() => { setKind(HERD_DEMO_LISTED.kind); setName(HERD_DEMO_LISTED.name); setMsg(null); }}>{k.check.example}</button> : null}
      </div>
      {msg ? <p role="status" style={{ marginBottom: 0 }}><span className={`pill ${msg.tone}`}>{msg.text}</span></p> : null}
    </div>
  );
}

export function HerdPanel({ address, live }: { address: string | null; live: AddonCfg | null }) {
  const [tab, setTab] = useState<"seal" | "prove" | "report">("seal");
  const a = useAddon(live, address);
  return (
    <div>
      <Seg label={k.actions} value={tab} onChange={setTab} options={[["seal", k.seal.tab], ["prove", k.prove.tab], ["report", k.report.tab]]} />
      {tab === "seal" ? <SealForm a={a} live={live} /> : <FromFile key={tab} tab={tab} a={a} live={live} />}
      {live ? <TxLine tx={a.tx} explorer={live.explorer} /> : null}
    </div>
  );
}

function SealForm({ a, live }: { a: A; live: AddonCfg | null }) {
  const [agent, setAgent] = useState("");
  const [parts, setParts] = useState<Component[]>([{ kind: "model", name: "" }, { kind: "prompt", name: "" }]);
  const [made, setMade] = useState<{ json: string; commitment: bigint } | null>(null);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const change = (i: number, p: Partial<Component>) => { setParts((xs) => xs.map((x, j) => (j === i ? { ...x, ...p } : x))); setMade(null); setSaved(false); };
  const filled = parts.filter((p) => p.name.trim());
  const make = async () => {
    setErr(null);
    try {
      const L = await sdk();
      const m = L.newManifest(agent as `0x${string}`, filled);
      // The names go into the file too, so the owner can tell the parts apart later.
      setMade({ json: JSON.stringify({ ...JSON.parse(L.manifestToJson(m)), names: filled }), commitment: L.manifestCommitment(m) });
    } catch (e) {
      setErr(plainError(e));
    }
  };
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>{k.seal.intro}</p>
      <TextField label={k.seal.agent} value={agent} onChange={(v) => { setAgent(v); setMade(null); setSaved(false); }} placeholder="0x" error={agent && !isAddr(agent) ? "Enter a 0x address of 40 hex characters." : null} />
      {parts.map((p, i) => (
        <div key={i} className="hg-part">
          <Select label={`${k.seal.part(i + 1)}: ${k.check.kind.toLowerCase()}`} value={p.kind} onChange={(v) => change(i, { kind: v as Component["kind"] })} options={KINDS} />
          <TextField label={k.check.name} value={p.name} onChange={(v) => change(i, { name: v })} mono={false} multiline rows={1} />
        </div>
      ))}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {parts.length < 8 ? <button type="button" className="btn ghost sm" onClick={() => setParts((x) => [...x, { kind: "tool", name: "" }])}>{k.seal.more}</button> : null}
        <button type="button" className={made ? "btn ghost sm" : "btn sm"} disabled={!isAddr(agent) || !filled.length} onClick={make}>{k.seal.make}</button>
      </div>
      {err ? <p className="err" role="alert">{err}</p> : null}
      {made ? (
        <div data-testid="herd-manifest" style={{ marginTop: 14 }}>
          <Note>{k.seal.fileNote}</Note>
          <p><SaveFile ghost name={`manifest-${agent.slice(2, 8)}.json`} label={k.seal.file} text={made.json} onSaved={() => setSaved(true)} /></p>
          {live || !saved ? <button type="button" className="btn" disabled={!saved || a.busy} onClick={() => a.run((s, sent) => sendTx(s, a.address!, herdGuardAbi, "seal", [agent, made.commitment], sent), k.seal.done)}>{k.seal.send}</button>
            : <DemoAction label={k.seal.send} fn="HerdGuard.seal" args={{ agent, commitment: made.commitment.toString() }} result={k.seal.done} />}
        </div>
      ) : null}
    </>
  );
}

function FromFile({ tab, a, live }: { tab: "prove" | "report"; a: A; live: AddonCfg | null }) {
  const t = k[tab];
  const [m, setM] = useState<{ manifest: Manifest; names: string[] } | null>(null);
  const [place, setPlace] = useState("0");
  const [err, setErr] = useState<string | null>(null);
  const load = async (text: string) => {
    setErr(null);
    setM(null);
    try {
      const manifest = (await sdk()).manifestFromJson(text);
      const names = ((JSON.parse(text) as { names?: Component[] }).names ?? []).map((c) => `${k.kinds[c.kind]}: ${c.name}`);
      setM({ manifest, names });
    } catch {
      setErr(k.prove.bad);
    }
  };
  const send = () => a.run(async (s, sent) => {
    const L = await sdk();
    const agent = m!.manifest.agent;
    if (tab === "prove") {
      const { workerProver } = await import("@/components/workerProver");
      return sendTx(s, a.address!, herdGuardAbi, "prove", [agent, await L.proveImmunity({ client: s.pc, guard: a.address!, manifest: m!.manifest, prove: workerProver() })], sent);
    }
    const o = L.openPlace(m!.manifest, m!.manifest.fingerprints[Number(place)]!);
    return sendTx(s, a.address!, herdGuardAbi, "report", [agent, o.place, o.fingerprint, o.blind, o.leaves], sent);
  }, t.done);
  const places = m?.manifest.fingerprints.flatMap((f, i): [string, string][] => (f === 0n ? [] : [[String(i), m.names[i] ?? k.seal.part(i + 1)]])) ?? [];
  const label = t.send;
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>{t.intro}</p>
      <LoadFile label={k.prove.load} onText={load} />
      {err ? <p className="err" role="alert">{err}</p> : null}
      {tab === "report" && m ? <Select label={k.report.part} value={place} onChange={setPlace} options={places} /> : null}
      {live || !m ? <button type="button" className={`btn ${tab === "report" ? "danger" : ""}`} disabled={!m || a.busy} onClick={send}>{label}</button>
        : <DemoAction label={label} fn={`HerdGuard.${tab}`} args={tab === "prove" ? { agent: m.manifest.agent, proof: "built in your browser" } : { agent: m.manifest.agent, part: places.find(([i]) => i === place)?.[1] ?? "" }} result={t.done} danger={tab === "report"} />}
    </>
  );
}

"use client";
// "Tether an agent" as a four step wizard (prototype drawStep). In live mode the last step saves the metadata,
// derives the Veil key, builds the lease_open proof in this browser, opens the Lease and waits for it to confirm,
// reads the new Lease id from the LeaseOpened event, then links the metadata with an owner signature (docs/08 section 9).
import Link from "next/link";
import { useState, type ReactNode } from "react";
import type { Address } from "viem";
import { actionsCopy, copy } from "@atreid/shared";
import { openLease, newOperatorKey, AtreidRuleError } from "@atreid/sdk";
import { connect, veilKeys } from "./lender";
import { workerProver } from "./workerProver";
import { LogoPicker } from "./LogoPicker";
import { DemoAction, ProofButton } from "./client";
import { useTx, TxStatus } from "./txs";
import { useCopy } from "./ownerUi";
import { Icon, IconHelp } from "./ui/icons";
import { Orb, Live, Row } from "./ui/primitives";
import { useToast } from "./ui/Toast";

const B = actionsCopy.build;

type Cfg = { chainId: number; rpcUrl: string; contracts: Record<string, Address>; deployBlock: string };
const STEPS = ["Identity", "Operator key", "Starting capital", "Review"];

/** Field checks from docs/08: name 3 to 32, tagline up to 120, https URL, operator hash set and not zero. */
export function validate(w: { name: string; tagline: string; url: string; opHash: string }) {
  const e: Partial<Record<"name" | "tagline" | "url" | "opHash", string>> = {};
  if (w.name.trim().length < 3 || w.name.trim().length > 32) e.name = "Use 3 to 32 characters.";
  if (w.tagline.length > 120) e.tagline = "Keep it to 120 characters.";
  if (w.url && !/^https:\/\/[^\s]+\.[^\s]+$/.test(w.url)) e.url = "Use an https link, or leave it empty.";
  let h: bigint | null = null;
  try { h = w.opHash.trim() ? BigInt(w.opHash.trim()) : null; } catch { h = null; }
  if (h === null) e.opHash = "Paste the operator key hash, or generate one.";
  else if (h === 0n) e.opHash = "The operator key hash can't be zero.";
  return e;
}

export function BuildWizard({ live, cfg, side }: { live: boolean; cfg: Cfg | null; side?: ReactNode }) {
  const [step, setStep] = useState(0);
  const [w, setW] = useState({ name: "", tagline: "", url: "", opHash: "", capital: 1000 });
  const [logo, setLogo] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const [generated, setGenerated] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const [opened, setOpened] = useState<{ id: string; linked: boolean } | null>(null);
  const { tx, busy, run } = useTx(cfg?.chainId);
  const toast = useToast();
  const copyIt = useCopy();
  const errs = validate(w);
  const stepErr = [errs.name ?? errs.tagline ?? errs.url, errs.opHash, undefined, consent ? undefined : "Tick the box first."][step];
  const set = (k: keyof typeof w) => (v: string | number) => setW((o) => ({ ...o, [k]: v }));

  const next = () => {
    setTouched(true);
    if (stepErr) return;
    setTouched(false);
    setStep((s) => s + 1);
  };
  const genKey = () => {
    const k = newOperatorKey();
    set("opHash")(k.operatorKeyHash.toString());
    // Shown once for the builder to copy into the agent's environment. Never sent anywhere.
    setGenerated(k.operatorKey.toString());
  };

  const submitLive = () => {
    if (!cfg) return toast(actionsCopy.errors.noWallet, "error");
    setOpened(null);
    void run("open", B.openTitle, async (c) => {
      const s = await connect(cfg);
      c.step(B.savingMeta);
      const meta = { name: w.name.trim(), tagline: w.tagline, url: w.url || null, ...(logo ? { logo } : {}) };
      const saved = await fetch("/api/metadata", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(meta) });
      const body = (await saved.json().catch(() => ({}))) as { hash?: `0x${string}`; error?: string };
      if (!saved.ok || !body.hash) throw new AtreidRuleError("Plain", body.error ?? actionsCopy.errors.network);
      c.step(actionsCopy.owner.signing);
      const keys = await veilKeys(s);
      const { leaseId } = await openLease({
        client: s.pc, wallet: s.wc, prove: workerProver(), keys, operatorKeyHash: BigInt(w.opHash), chain: s.wc.chain, onPhase: c.phase,
        addresses: { pool: cfg.contracts.ShieldedPool, leases: cfg.contracts.LeaseRegistry, lantern: cfg.contracts.LanternRegistry },
        fromBlock: BigInt(cfg.deployBlock),
      });
      const id = String(leaseId);
      // The Lease is open from here on. A failed link only needs the identity saved again from its Build page.
      let linked = false;
      try {
        c.step(B.linkingMeta);
        const signature = await s.wc.signMessage({ account: s.account, message: `Atreid metadata ${body.hash} for Lease ${id}` });
        const res = await fetch("/api/metadata", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...meta, leaseId: id, signature }) });
        linked = res.ok && ((await res.json().catch(() => ({}))) as { linked?: boolean }).linked === true;
      } catch {
        linked = false;
      }
      setOpened({ id, linked });
      toast(B.opened(id), "ok");
    }, actionsCopy.tx.confirmed);
  };

  const err = (k: keyof typeof errs) => (touched && errs[k] ? <div className="err" role="alert">{errs[k]}</div> : null);
  const bodies = [
    <div key="0">
      <div className="grid g2" style={{ gap: "0 16px" }}>
        <div className="field">
          <label htmlFor="wn">Name <small>{w.name.length}/32</small></label>
          <input id="wn" className="inp" value={w.name} maxLength={32} onChange={(e) => set("name")(e.target.value)} aria-invalid={touched && !!errs.name} />
          {err("name")}
        </div>
        <div className="field">
          <label htmlFor="wu">URL <small>https only</small></label>
          <input id="wu" className="inp" value={w.url} onChange={(e) => set("url")(e.target.value)} placeholder="https://" aria-invalid={touched && !!errs.url} />
          {err("url")}
        </div>
      </div>
      <div className="field">
        <label htmlFor="wt">Tagline <small>{w.tagline.length}/120</small></label>
        <input id="wt" className="inp" value={w.tagline} maxLength={120} onChange={(e) => set("tagline")(e.target.value)} aria-invalid={touched && !!errs.tagline} />
        {err("tagline")}
      </div>
      <LogoPicker value={logo} onChange={setLogo} name={w.name} seed={w.name.length % 6} />
    </div>,
    <div key="1">
      <div style={{ marginBottom: 18 }}><IconHelp icon="lock">Enter the <b>hash</b> of the key your agent uses, never your own wallet key. {copy.operatorGuide}</IconHelp></div>
      <div className="field">
        <label htmlFor="wh">Operator key hash <small>not your own key, not zero</small></label>
        <input id="wh" className="inp mono" value={w.opHash} onChange={(e) => set("opHash")(e.target.value)} aria-invalid={touched && !!errs.opHash} />
        {err("opHash")}
      </div>
      <button type="button" className="btn ghost sm" onClick={genKey}>Generate an operator key</button>
      {generated ? (
        <div style={{ marginTop: 14 }}>
          <IconHelp icon="alert" warn>{B.keyWarn} <span className="mono" style={{ wordBreak: "break-all" }}>{generated}</span></IconHelp>
          <button type="button" className="btn ghost sm" style={{ marginTop: 8 }} onClick={() => void copyIt(generated)}><Icon name="copy" size={15} />{B.copyKey}</button>
        </div>
      ) : null}
    </div>,
    <div key="2">
      <div className="field">
        <label htmlFor="wc">Starting capital you plan to fund <small>USDG</small></label>
        <div className="big-inp"><input id="wc" value={w.capital} inputMode="numeric" onChange={(e) => set("capital")(Number(e.target.value.replace(/\D/g, "")) || 0)} /><span className="tok"><i aria-hidden>$</i>USDG</span></div>
      </div>
      <input type="range" min={0} max={50000} step={500} value={Math.min(w.capital, 50000)} onChange={(e) => set("capital")(Number(e.target.value))} aria-label="Starting capital" style={{ width: "100%", accentColor: "#2BB596" }} />
      <div className="row" style={{ marginTop: 12 }}><span>New Leases start at tier</span><b>{copy.tiers[0]}</b></div>
      <div style={{ marginTop: 12 }}><IconHelp icon="anchor">{copy.short.firstLoss} You fund the Lease from its Build page after it opens. Credit grows only as the Lease earns a tier with proofs.</IconHelp></div>
    </div>,
    <div key="3">
      <div className="card flat" style={{ padding: 20 }}>
        <Row label="Name"><b>{w.name}</b></Row>
        <Row label="Logo"><b>{logo ? "Added" : "Initials"}</b></Row>
        <Row label="URL"><b>{w.url || "none"}</b></Row>
        <Row label="Operator key hash"><b className="mono" style={{ wordBreak: "break-all", textAlign: "right" }}>{w.opHash.length > 24 ? `${w.opHash.slice(0, 10)}…${w.opHash.slice(-8)}` : w.opHash}</b></Row>
        <Row label="Planned starting capital"><b className="mono">{w.capital.toLocaleString("en-US")} USDG</b></Row>
      </div>
      <p className="muted" style={{ marginTop: 14 }}>{copy.veilKeyGate}</p>
      <label style={{ display: "flex", gap: 10, alignItems: "flex-start", marginTop: 12, fontSize: 14 }}>
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} style={{ marginTop: 3, accentColor: "#2BB596" }} /> {copy.lapseConsent}
      </label>
      {touched && !consent ? <div className="err" role="alert">Tick the box first.</div> : null}
      <div style={{ marginTop: 14 }}><IconHelp icon="anchor">A Lease can only send money <b>back to you</b>. You can retire it whenever its debt is zero.</IconHelp></div>
      {!live && consent ? <div style={{ marginTop: 16 }}><ProofButton label={B.buildProof} ghost /></div> : null}
      <TxStatus tx={tx} chainId={cfg?.chainId} k="open" />
      {opened ? (
        <div style={{ marginTop: 12 }}>
          {opened.linked ? <IconHelp icon="check">{B.opened(opened.id)}</IconHelp> : <IconHelp icon="alert" warn>{actionsCopy.errors.metadataLink}</IconHelp>}
          <div style={{ marginTop: 10 }}><Link className="btn sm" href={`/build/${opened.id}`}>{B.openBuild}</Link></div>
        </div>
      ) : null}
    </div>,
  ];

  return (
    <div className="grid g12">
      <div className="card c8" style={{ padding: 30 }}>
        <ol style={{ display: "flex", gap: 8, marginBottom: 28 }} aria-label="Steps">
          {STEPS.map((s, i) => (
            <li key={s} style={{ flex: 1 }}>
              <button type="button" onClick={() => i < step && setStep(i)} aria-current={i === step ? "step" : undefined} style={{ border: 0, background: "none", width: "100%", textAlign: "left", padding: 0, cursor: i < step ? "pointer" : "default" }}>
                <div style={{ height: 5, borderRadius: 5, background: i <= step ? "var(--mintD)" : "var(--line2)", transition: ".4s" }} />
                <div style={{ fontSize: 12.5, marginTop: 9, color: i <= step ? "var(--ink)" : "var(--mute)", fontWeight: 600 }}>{i < step ? <Icon name="check" size={13} style={{ verticalAlign: "-2px", marginRight: 4 }} /> : `${i + 1}. `}{s}</div>
              </button>
            </li>
          ))}
        </ol>
        <div className="stepbody" key={step}>
          {bodies[step]}
          <div style={{ display: "flex", gap: 10, marginTop: 22, flexWrap: "wrap" }}>
            {step ? <button type="button" className="btn ghost" onClick={() => setStep(step - 1)}>← Back</button> : null}
            <span style={{ flex: 1 }} />
            {step < 3 ? (
              <button type="button" className="btn" onClick={next}>Next <span className="ar" aria-hidden>→</span></button>
            ) : live ? (
              <button type="button" className="btn" disabled={busy || !!opened} onClick={() => { setTouched(true); if (consent && !Object.keys(errs).length) submitLive(); }}>Open the Lease <span className="ar" aria-hidden>→</span></button>
            ) : consent && !Object.keys(errs).length ? (
              <DemoAction label="Open the Lease" arrow fn="ShieldedPool.openLease" args={{ owner: "your wallet", operatorKeyHash: "from operator key", escape: "encrypted to Lantern" }} result="a new Lease with an empty note" />
            ) : (
              <button type="button" className="btn" onClick={() => setTouched(true)}>Open the Lease <span className="ar" aria-hidden>→</span></button>
            )}
          </div>
        </div>
      </div>
      <div className="c4 grid" style={{ alignContent: "start" }}>
        <div className="card">
          <div className="ch"><h3>Card preview</h3><span className="sp" />{live ? <Live>{B.preview}</Live> : <span className="tag">{B.preview}</span>}</div>
          <div className="card flat" style={{ padding: 18 }}>
            <div className="who"><Orb i={w.name.length % 6} name={w.name || "Your agent"} logo={logo} /><div style={{ minWidth: 0 }}><b>{w.name || "Your agent"}</b><span>{w.tagline || "Tagline"}</span></div></div>
            <div style={{ display: "flex", gap: 6, marginTop: 14 }}><span className="tag">{copy.tiers[0]}</span><span className="pill p-mu">No proof yet</span></div>
          </div>
        </div>
        {side}
      </div>
    </div>
  );
}

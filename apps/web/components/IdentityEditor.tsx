"use client";
// Agent identity for a Lease that already exists: name, tagline, link and logo. In live mode the owner signs
// "Atreid metadata <hash> for Lease <id>" and the server checks the signature against the Lease owner before
// linking the new metadata. Nothing moves onchain and no transaction is sent.
import { useEffect, useState } from "react";
import { actionsCopy, copy } from "@atreid/shared";
import type { LiveCfg } from "./lenderView";
import { explainError } from "./explain";
import { LogoPicker } from "./LogoPicker";
import { useToast } from "./ui/Toast";

export function IdentityEditor({ leaseId, name, tagline, url, logo, seed, live }: { leaseId: string; name: string; tagline: string; url: string | null; logo: string | null; seed: number; live: LiveCfg | null }) {
  const [w, setW] = useState({ name, tagline, url: url ?? "" });
  const [img, setImg] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  // Keep the current logo when the owner edits other fields: load it back as a data URL.
  useEffect(() => {
    if (!logo) return;
    let gone = false;
    void fetch(logo).then((r) => (r.ok ? r.blob() : null)).then((b) => {
      if (!b || gone) return;
      const fr = new FileReader();
      fr.onload = () => { if (!gone && typeof fr.result === "string") setImg(fr.result); };
      fr.readAsDataURL(b);
    }).catch(() => undefined);
    return () => { gone = true; };
  }, [logo]);

  const bad = w.name.trim().length < 3 || w.name.trim().length > 32 ? "Use 3 to 32 characters for the name." : w.tagline.length > 120 ? "Keep the tagline to 120 characters." : w.url && !/^https:\/\/[^\s]+\.[^\s]+$/.test(w.url) ? "Use an https link, or leave it empty." : null;

  const save = async () => {
    if (bad) return setStatus(bad);
    if (!live) { toast("Nothing was saved", "info"); return setStatus("Nothing was saved."); }
    setBusy(true);
    try {
      const { connect } = await import("./lender");
      const { wc, account } = await connect(live); // reuses the wallet session of this tab
      const meta = { name: w.name.trim(), tagline: w.tagline, url: w.url || null, ...(img ? { logo: img } : {}) };
      setStatus("Saving");
      const saved = await fetch("/api/metadata", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(meta) });
      const body = (await saved.json().catch(() => ({}))) as { hash?: string; error?: string };
      if (!saved.ok || !body.hash) return setStatus(body.error ?? actionsCopy.errors.network);
      setStatus("Sign in your wallet to confirm you own this Lease");
      const signature = await wc.signMessage({ account, message: `Atreid metadata ${body.hash} for Lease ${leaseId}` });
      const linked = await fetch("/api/metadata", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...meta, leaseId, signature }) });
      const res = (await linked.json().catch(() => ({}))) as { linked?: boolean; error?: string };
      if (!linked.ok || res.linked !== true) return setStatus(res.error ?? actionsCopy.errors.notOwner);
      setStatus("Saved. The Line shows the new identity on the next refresh.");
      toast("Agent identity saved", "ok");
    } catch (e) {
      const x = explainError(e, live.chainId);
      setStatus(x.text);
      toast(x.text, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="grid g2" style={{ gap: "0 16px" }}>
        <div className="field">
          <label htmlFor="in">Name <small>{w.name.length}/32</small></label>
          <input id="in" className="inp" value={w.name} maxLength={32} onChange={(e) => setW({ ...w, name: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="iu">URL <small>https only</small></label>
          <input id="iu" className="inp" value={w.url} placeholder="https://" onChange={(e) => setW({ ...w, url: e.target.value })} />
        </div>
      </div>
      <div className="field">
        <label htmlFor="it">Tagline <small>{w.tagline.length}/120</small></label>
        <input id="it" className="inp" value={w.tagline} maxLength={120} onChange={(e) => setW({ ...w, tagline: e.target.value })} />
      </div>
      <LogoPicker value={img} onChange={setImg} name={w.name} seed={seed} />
      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", marginTop: 6 }}>
        <button type="button" className="btn" disabled={busy} onClick={() => void save()}>Save identity</button>
        <span aria-live="polite" className="muted" style={{ minWidth: 0, overflowWrap: "anywhere" }}>{status}</span>
      </div>
    </div>
  );
}

"use client";
// Association sets for shielded lender withdrawals (docs/18 section 10). Anyone can see them; only the guardian wallet
// can publish one, and the contract enforces that. A published root is usable 24 hours later.
import { useEffect, useState } from "react";
import type { Association } from "@atreid/shared";
import type { LiveCfg } from "./lenderView";
import { useTx, TxStatus } from "./txs";
const lib = () => import("./lender");

export function GuardianPanel({ cfg }: { cfg: LiveCfg }) {
  const [a, setA] = useState<Association | null>(null);
  const [loadErr, setLoadErr] = useState(false);
  const { tx, busy, run } = useTx(cfg.chainId);
  const load = () => lib().then((L) => L.association()).then((x) => { setA(x); setLoadErr(false); }).catch(() => setLoadErr(true));
  useEffect(() => { void load(); }, []);
  const latest = a?.sets[0];
  const publish = () => {
    if (!latest) return;
    void run("publish", "Publish as guardian", async (c) => {
      const L = await lib();
      const s = await L.connect(cfg);
      await L.proposeAssociationRoot(s, latest.root, c);
      await load();
    }, "Published. Usable in 24 hours.");
  };
  if (!a) return <p className="muted">{loadErr ? "Could not load the association sets. Refresh to try again." : "Loading…"}</p>;
  return (
    <div>
      <div className="row"><span>Shielded deposits</span><b className="mono">{a.next != null ? `${a.deposits.length.toLocaleString("en-US")}+` : a.deposits.length.toLocaleString("en-US")}</b></div>
      <div className="row"><span>Latest set</span><b className="mono">{latest ? `${latest.leaves.length} deposits · ${latest.root.slice(0, 10)}…` : "none yet"}</b></div>
      <div className="row"><span>Onchain</span><b className="mono">{latest ? (latest.activeAt ? `usable from ${latest.activeAt.slice(0, 16).replace("T", " ")} UTC` : "not published") : "nothing to publish"}</b></div>
      {latest && !latest.activeAt ? (
        <button type="button" className="btn ghost sm" style={{ marginTop: 12 }} disabled={busy} onClick={publish}>Publish as guardian</button>
      ) : null}
      <TxStatus tx={tx} chainId={cfg.chainId} />
    </div>
  );
}

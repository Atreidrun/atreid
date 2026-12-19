"use client";
// Owner gate on /agent/[lease] in live mode: connect, sign once, find the Lease among the wallet's Lease slots and
// show the private panel. Everything is built in this browser; nothing private is sent anywhere.
import Link from "next/link";
import { useEffect, useState } from "react";
import { actionsCopy } from "@atreid/shared";
import type { LiveCfg } from "./lenderView";
import type { OwnerSession } from "./ownerSession";
import { useTx, TxStatus } from "./txs";
import { cached, useWallet } from "./wallet";
import { PrivatePanel, type OwnerView } from "./PrivatePanel";
import type { AssetLite } from "./LiveOwnerPanel";
import { Icon } from "./ui/icons";

const O = actionsCopy.owner;

export function OwnerGate({ leaseId, cfg, assets }: { leaseId: string; cfg: LiveCfg; assets: AssetLite[] }) {
  const w = useWallet();
  const { tx, busy, run } = useTx(cfg.chainId);
  const [view, setView] = useState<OwnerView | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = async (o: OwnerSession) => {
    const L = await import("./ownerSession");
    setView(await L.ownerViewOf(o));
    setNow(Date.now());
  };

  useEffect(() => {
    setView(null);
    const hit = cached<OwnerSession>(`lease:${leaseId}`);
    if (hit) void load(hit).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [w.epoch, leaseId]);

  const open = () => void run("unlock", O.panel, async (c) => {
    const L = await import("./ownerSession");
    await load(await L.unlockLease(cfg, leaseId, c.step));
  });

  if (view) {
    return (
      <PrivatePanel v={view} assets={assets} now={now} head={<Link className="btn ghost sm" href={`/build/${leaseId}`}>{O.panel}</Link>} />
    );
  }
  return (
    <div>
      <p className="muted">{O.gateOnAgent}</p>
      <button type="button" className="btn ghost" style={{ marginTop: 12 }} disabled={busy} onClick={open}><Icon name="lock" size={16} />{O.signToOpen}</button>
      <TxStatus tx={tx} chainId={cfg.chainId} />
    </div>
  );
}

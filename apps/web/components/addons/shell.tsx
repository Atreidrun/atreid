// Server pieces every add-on page shares: the wallet config for its panel, the "not on this chain" card, the
// contract line and the add-on notes. Keeps the six pages consistent.
import Link from "next/link";
import type { ReactNode } from "react";
import { addonsCopy } from "@atreid/shared";
import { DATA_MODE } from "@/lib/data";
import { liveClientConfig } from "@/lib/liveConfig";
import { EXPLORERS } from "@/components/lenderView";
import { Card, PageHeader } from "@/components/ui/primitives";
import { usdgAddress } from "./data";
import type { AddonCfg } from "./wallet";

/** Wallet settings for an add-on panel in live mode, or null (demo data, or the add-on is not here). */
export async function panelConfig(available: boolean): Promise<AddonCfg | null> {
  const lc = DATA_MODE === "live" ? liveClientConfig() : null;
  const u = lc && available ? await usdgAddress() : null;
  return lc && u ? { chainId: lc.chainId, rpcUrl: lc.rpcUrl, explorer: EXPLORERS[lc.chainId] ?? "", usdg: u } : null;
}

export function AddonHeader({ eyebrow, title, desc }: { eyebrow: string; title: string; desc: string }) {
  return <PageHeader eyebrow={eyebrow} title={<>{title}</>} desc={desc} extra={<span className="pill p-wa">{addonsCopy.addonTag}</span>} />;
}

export function NotHere() {
  return (
    <Card>
      <p style={{ margin: 0 }}>{addonsCopy.notOnThisChain}</p>
      <p className="muted">{addonsCopy.docsLead} <Link className="alink" href="/docs/addons">{addonsCopy.docsLink}</Link></p>
    </Card>
  );
}

export function ContractLine({ address, chainId, label = "Contract" }: { address: string | null; chainId: number; label?: string }) {
  const explorer = EXPLORERS[chainId] ?? "";
  if (address) {
    return (
      <p className="muted" style={{ fontSize: 13 }}>
        {label}: <a className="alink mono" style={{ wordBreak: "break-all" }} href={`${explorer}/address/${address}`} target="_blank" rel="noreferrer">{address}</a>
      </p>
    );
  }
  return null;
}

export function AddonFootnote() {
  return <p className="muted" style={{ fontSize: 13 }}>{addonsCopy.separateContract} {addonsCopy.notAudited} {addonsCopy.publicPositions}</p>;
}

export function Kpi({ label, value, sub }: { label: ReactNode; value: ReactNode; sub?: ReactNode }) {
  return (
    <div>
      <div className="muted" style={{ fontSize: 13 }}>{label}</div>
      <b style={{ fontSize: 22, letterSpacing: "-.01em" }}>{value}</b>
      {sub ? <div className="muted" style={{ fontSize: 12.5 }}>{sub}</div> : null}
    </div>
  );
}

export const days = (sec: number) => (sec % 86400 === 0 ? `${sec / 86400} ${sec === 86400 ? "day" : "days"}` : `${Math.round(sec / 3600)} hours`);
export const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC" : "Not set");

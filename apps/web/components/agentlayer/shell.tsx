// Server pieces every agent layer page shares (docs/19 section 10): the header with the Soon or Live mark, the
// problem, how it works, what runs onchain, the limits that apply and the docs link. The data goes below.
import Link from "next/link";
import type { ReactNode } from "react";
import { agentLayerCopy as c, type AgentLayerModuleId } from "@atreid/shared";
import { Card, CardHead, PageHeader } from "@/components/ui/primitives";
import { EXPLORERS } from "@/components/lenderView";
import { DATA_MODE } from "@/lib/data";
import type { AgentLayerMode } from "./data";

export function MarkPill({ live }: { live: boolean }) {
  return <span className={`pill ${live ? "p-wa" : "p-mu"}`} data-testid="al-mark">{c.mark(live)}</span>;
}

export function ModuleHeader({ id, mode }: { id: AgentLayerModuleId; mode: AgentLayerMode }) {
  const m = c.modules[id];
  return <PageHeader eyebrow={c.eyebrow} title={<>{m.name}</>} desc={m.line} extra={<MarkPill live={mode === "live"} />} />;
}

/** The explanation, shown in every mode. `addresses` maps a contract name to its address where one is known. */
export function ModuleIntro({ id, mode, addresses = {}, chainId, extra }: { id: AgentLayerModuleId; mode: AgentLayerMode; addresses?: Record<string, string | null>; chainId?: number; extra?: ReactNode }) {
  const m = c.modules[id];
  const explorer = chainId ? (EXPLORERS[chainId] ?? "") : "";
  return (
    <div className="grid g12 al-intro">
      <Card className="c7">
        <p className="muted al-status">{mode === "live" ? c.liveNote : c.soonNote}</p>
        <CardHead level={2} title={c.problemTitle} />
        <p className="al-problem">{m.problem}</p>
        <CardHead level={2} title={c.howTitle} />
        <ol className="al-steps">{m.steps.map((s) => <li key={s}>{s}</li>)}</ol>
        {m.note ? <p className="help al-note"><span>{m.note}</span></p> : null}
      </Card>
      <div className="c5 grid al-side">
        <Card as="section" label={c.onchainTitle}>
          <CardHead level={2} title={c.onchainTitle} />
          <ul className="al-contracts">
            {m.contracts.map((n) => {
              const a = addresses[n.split(" ")[0]!] ?? null;
              return (
                <li key={n}>
                  <span className="mono">{n}</span>
                  {a ? <a className="alink mono" href={`${explorer}/address/${a}`} target="_blank" rel="noreferrer" title={a}>{`${a.slice(0, 6)}...${a.slice(-4)}`}</a> : null}
                </li>
              );
            })}
          </ul>
          <p className="muted" style={{ fontSize: 13, marginTop: 10 }}><b>{c.offchainTitle}:</b> {m.offchain}</p>
          {extra ? <div className="muted" style={{ fontSize: 13, marginTop: 8 }}>{extra}</div> : null}
        </Card>
        <Card as="section" label={c.limitsTitle}>
          <CardHead level={2} title={c.limitsTitle} />
          <ul className="checks al-limits" data-testid="al-limits">
            {m.limits.map((k) => <li key={k}><b>{c.limits[k].title}.</b> {c.limits[k].body}</li>)}
          </ul>
          <p className="muted" style={{ fontSize: 13, marginTop: 12 }}>{c.docsLead} <Link className="alink" href="/docs/agent-layer">{c.docsLink}</Link></p>
        </Card>
      </div>
    </div>
  );
}

/** Heading over the data, the same in both modes; live mode adds the not audited note. */
export function DataHead({ title, children }: { title?: ReactNode; children?: ReactNode }) {
  const live = DATA_MODE === "live";
  return (
    <div className="sec-h al-data-h">
      <div>
        <div className="eyebrow">{c.dataTitle}</div>
        {title ? <h2>{title}</h2> : null}
      </div>
      {live || children ? <p className="muted" style={{ maxWidth: 460 }}>{live ? c.liveNote : null} {children}</p> : null}
    </div>
  );
}

export function NotHereAL() {
  return <Card style={{ marginTop: 16 }}><p style={{ margin: 0 }}>{c.notHere}</p></Card>;
}

export const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC" : "Never");
export const shortAddr = (a: string) => `${a.slice(0, 6)}...${a.slice(-4)}`;

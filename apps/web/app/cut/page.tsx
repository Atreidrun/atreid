import { agentLayerCopy } from "@atreid/shared";
import { Card, CardHead, Empty } from "@/components/ui/primitives";
import { Kpi } from "@/components/addons/shell";
import { agentLayerConfig, agentLayerMode, registry, agentPanel } from "@/components/agentlayer/data";
import { ModuleHeader, ModuleIntro, DataHead, NotHereAL, when, shortAddr } from "@/components/agentlayer/shell";
import { CutPanel, StatusPill } from "@/components/agentlayer/CutPanel";
import { DATA_MODE } from "@/lib/data";
import { herd } from "@/components/agentlayer/fleetData";
import { HerdSection } from "@/components/agentlayer/FleetSections";

export const metadata = { title: "Cut" };
export const dynamic = "force-dynamic";

const c = agentLayerCopy;
const k = c.cut;

export default async function CutPage() {
  const mode = agentLayerMode();
  const [reg, guard] = await Promise.all([registry(), herd()]);
  const live = await agentPanel(reg.available);
  const label = (a: string) => reg.agents.find((x) => x.address === a)?.label ?? shortAddr(a);
  return (
    <div className="page">
      <ModuleHeader id="cut" mode={mode} />
      <ModuleIntro id="cut" mode={mode} addresses={{ AgentRegistry: reg.address, CutEnforcer: reg.enforcer, HerdGuard: guard.address, HerdVerifier: guard.address ? (agentLayerConfig().addresses.HerdVerifier ?? null) : null }} chainId={reg.chainId} extra={<p data-testid="card-route">{k.cardRoute}</p>} />
      {reg.available ? (
        <section aria-labelledby="al-data">
          <DataHead title={<span id="al-data">{k.agents}</span>} />
          <div className="grid g12">
            <Card className="c8">
              <div className="grid g2" style={{ marginBottom: 18 }}>
                <Kpi label={k.registered} value={String(reg.registered)} sub={k.registeredSub} />
                <Kpi label={k.cutCount} value={String(reg.cut)} sub={k.cutSub} />
              </div>
              {reg.agents.length === 0 ? <Empty>{k.noAgents}</Empty> : (
                <div className="tscroll stack-wrap">
                  <table className="stack">
                    <thead><tr><th>{c.cols.agent}</th><th>{c.cols.owner}</th><th>{c.cols.lease}</th><th>{c.cols.status}</th><th>{c.cols.registered}</th></tr></thead>
                    <tbody>
                      {reg.agents.map((a) => (
                        <tr key={a.address}>
                          <td className="s-main">
                            <b>{a.label ?? shortAddr(a.address)}</b> <span className="muted mono" title={a.address}>{shortAddr(a.address)}</span>
                            {a.parent ? <div className="muted" style={{ fontSize: 12.5 }}>{k.under(label(a.parent))}</div> : null}
                          </td>
                          <td className="mono" data-label={c.cols.owner} title={a.owner}>{shortAddr(a.owner)}</td>
                          <td data-label={c.cols.lease}>{a.leaseId === "0" ? <span className="muted">{c.none}</span> : <>{a.leaseName} <span className="muted mono">{a.leaseId}</span></>}</td>
                          <td data-label={c.cols.status}><StatusPill s={a.status} />{a.cutAt ? <div className="muted" style={{ fontSize: 12 }}>{when(a.cutAt)}</div> : null}</td>
                          <td data-label={c.cols.registered}>{when(a.registeredAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
            <Card className="c4" style={{ padding: 24 }}>
              <CardHead level={2} title={c.actions} />
              <CutPanel agents={reg.agents} registry={reg.address} chainId={reg.chainId} live={live} />
            </Card>
          </div>
        </section>
      ) : mode === "live" ? <NotHereAL /> : null}
      <HerdSection view={guard} live={guard.available ? live : null} demo={DATA_MODE === "dummy"} />
    </div>
  );
}

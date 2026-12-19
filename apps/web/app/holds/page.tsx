import { agentLayerCopy } from "@atreid/shared";
import { Card, CardHead, Empty } from "@/components/ui/primitives";
import { usdg } from "@/lib/format";
import { agentLayerMode, registry, agentPanel, assetSlots } from "@/components/agentlayer/data";
import { ModuleHeader, ModuleIntro, DataHead, NotHereAL, when, shortAddr } from "@/components/agentlayer/shell";
import { StatusPill } from "@/components/agentlayer/CutPanel";
import { BulkheadPanel } from "@/components/agentlayer/BulkheadPanel";
import { agentTrees, maskNames } from "@/components/agentlayer/lib";
import { fleets } from "@/components/agentlayer/fleetData";
import { FleetSection } from "@/components/agentlayer/FleetSections";

export const metadata = { title: "Holds" };
export const dynamic = "force-dynamic";

const c = agentLayerCopy;
const k = c.bulkheads;

export default async function BulkheadsPage() {
  const mode = agentLayerMode();
  const reg = await registry();
  const [live, assets, fleet] = await Promise.all([agentPanel(reg.available), assetSlots(), fleets()]);
  const trees = agentTrees(reg.agents);
  const withKids = trees.filter((t) => t.nodes.length);
  const names = (m: string) => {
    const n = maskNames(m, assets);
    return n === "all" ? k.all : n.join(", ");
  };
  return (
    <div className="page">
      <ModuleHeader id="bulkheads" mode={mode} />
      <ModuleIntro id="bulkheads" mode={mode} addresses={{ AgentRegistry: reg.address, Fleet: fleet.address }} chainId={reg.chainId} />
      {reg.available ? (
        <section aria-labelledby="al-data">
          <DataHead title={<span id="al-data">{k.trees}</span>}>{k.limitsLine(reg.maxDepth, reg.maxChildren)}</DataHead>
          <div className="grid g12">
            <div className="c8 grid" style={{ alignContent: "start" }}>
              {withKids.length === 0 ? <Card><Empty>{k.noTrees}</Empty></Card> : withKids.map(({ top, nodes }) => (
                <Card key={top.address} as="section" label={k.treeLabel(top.label ?? shortAddr(top.address))}>
                  <CardHead level={3} title={<>{top.label ?? shortAddr(top.address)} <span className="muted mono" style={{ fontWeight: 400 }}>{shortAddr(top.address)}</span></>}>
                    {top.leaseId !== "0" ? <span className="tag">{top.leaseName} {top.leaseId}</span> : null}
                    <StatusPill s={top.status} />
                  </CardHead>
                  <div className="tscroll stack-wrap">
                    <table className="stack al-tree">
                      <thead><tr><th>{k.compartment}</th><th>{k.assets}</th><th>{k.maxOrder}</th><th>{k.expires}</th><th>{c.cols.status}</th></tr></thead>
                      <tbody>
                        {nodes.map((n) => (
                          <tr key={n.address} data-depth={n.depth}>
                            <td className="s-main" style={{ paddingLeft: `${(n.depth - 2) * 22 + 8}px` }}>
                              <span aria-hidden className="al-branch">{n.depth > 2 ? "└" : "├"}</span> <b>{n.label ?? shortAddr(n.address)}</b>{" "}
                              <span className="muted mono" title={n.address}>{shortAddr(n.address)}</span> <span className="muted" style={{ fontSize: 12 }}>{k.depth(n.depth)}</span>
                            </td>
                            <td data-label={k.assets}>{names(n.assetMask)}</td>
                            <td className="mono" data-label={k.maxOrder}>{n.maxOrderUsdg === "0" ? k.noLimit : usdg(n.maxOrderUsdg)}</td>
                            <td data-label={k.expires}>{n.expiresAt ? when(n.expiresAt) : k.never}</td>
                            <td data-label={c.cols.status}><StatusPill s={n.status} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
              ))}
              {trees.length > withKids.length ? <p className="muted" style={{ fontSize: 13 }}>{k.bare(trees.length - withKids.length)}</p> : null}
            </div>
            <Card className="c4" style={{ padding: 24 }}>
              <CardHead level={2} title={k.addTitle} />
              <BulkheadPanel agents={reg.agents} assets={assets} registry={reg.address} chainId={reg.chainId} maxDepth={reg.maxDepth} live={live} />
            </Card>
          </div>
        </section>
      ) : mode === "live" ? <NotHereAL /> : null}
      <FleetSection view={fleet} live={fleet.available ? live : null} />
    </div>
  );
}

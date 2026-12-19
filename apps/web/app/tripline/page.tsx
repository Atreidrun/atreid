import { agentLayerCopy, type RevealedOrder } from "@atreid/shared";
import { Card, CardHead, Empty } from "@/components/ui/primitives";
import { formatUnits } from "@/lib/format";
import { liveClientConfig } from "@/lib/liveConfig";
import { DATA_MODE, data } from "@/lib/data";
import { pageNow } from "@/lib/page";
import { agentLayerMode, orders, agentPanel, assetSlots } from "@/components/agentlayer/data";
import { ModuleHeader, ModuleIntro, DataHead, NotHereAL, when } from "@/components/agentlayer/shell";
import { OrdersPanel } from "@/components/agentlayer/OrdersPanel";
import { UnwindSection } from "@/components/agentlayer/FleetSections";

export const metadata = { title: "Tripline" };
export const dynamic = "force-dynamic";

const c = agentLayerCopy;
const k = c.orders;

export default async function OrdersPage() {
  const mode = agentLayerMode();
  const [view, assets, batches, now] = await Promise.all([orders(), assetSlots(), (await data()).batches(), pageNow()]);
  const live = await agentPanel(view.available);
  const ticker = (slot: number) => assets.find((a) => a.slot === slot)?.ticker ?? `Slot ${slot}`;
  const trigger = (o: RevealedOrder) => (o.kind === "tide" ? `${k.kinds.tide}: ${k.tide[o.tideState] ?? o.tideState}` : `${k.kinds[o.kind]} ${formatUnits(o.triggerWad, 18, 2, true)} USD`);
  const fires = view.slips.filter((s) => s.state === "fired" && s.revealed && s.order);
  const sealed = view.slips.filter((s) => s.state === "fired" && !s.revealed).length;
  const leaseRegistry = DATA_MODE === "live" ? (liveClientConfig().contracts.LeaseRegistry ?? null) : null;
  return (
    <div className="page">
      <ModuleHeader id="orders" mode={mode} />
      <ModuleIntro id="orders" mode={mode} addresses={{ StandingOrders: view.address }} chainId={view.chainId} />
      {view.available ? (
        <section aria-labelledby="al-data">
          <DataHead title={<span id="al-data">{k.perLease}</span>}>{k.limitsLine(view.maxArmed, view.maxDays)}</DataHead>
          <div className="grid g12">
            <div className="c8 grid" style={{ alignContent: "start" }}>
              <Card>
                <CardHead level={3} title={k.perLease} />
                {view.leases.length === 0 ? <Empty>{k.noOrders}</Empty> : (
                  <div className="tscroll stack-wrap">
                    <table className="stack">
                      <thead><tr><th>{c.cols.lease}</th><th>{k.armed}</th><th>{k.fired}</th><th>{k.cancelled}</th></tr></thead>
                      <tbody>
                        {view.leases.map((l) => (
                          <tr key={l.leaseId}>
                            <td className="s-main"><b>{l.leaseName}</b> <span className="muted mono">{l.leaseId}</span></td>
                            <td className="mono" data-label={k.armed}>{l.armed}</td>
                            <td className="mono" data-label={k.fired}>{l.fired}</td>
                            <td className="mono" data-label={k.cancelled}>{l.cancelled}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
              <Card>
                <CardHead level={3} title={k.fires} />
                {fires.length === 0 ? <Empty>{k.noFires}</Empty> : (
                  <div className="tscroll stack-wrap">
                    <table className="stack">
                      <thead><tr><th>{c.cols.lease}</th><th>{k.trigger}</th><th>{k.action}</th><th>{k.epoch}</th><th>{k.firedAt}</th></tr></thead>
                      <tbody>
                        {fires.map((s) => (
                          <tr key={s.id}>
                            <td className="s-main"><b>{s.leaseName}</b> <span className="muted">{k.slip} {s.id}</span></td>
                            <td data-label={k.trigger}><b>{ticker(s.order!.slot)}</b> {trigger(s.order!)}</td>
                            <td data-label={k.action}>{k.actionText(s.order!.actionBps / 100, s.order!.reduce)}</td>
                            <td className="mono" data-label={k.epoch}>{s.epoch}</td>
                            <td data-label={k.firedAt}>{s.firedAt ? when(s.firedAt) : ""}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {sealed ? <p className="muted" style={{ fontSize: 13, marginTop: 12 }}>{k.sealedFires(sealed)}</p> : null}
              </Card>
            </div>
            <Card className="c4" style={{ padding: 24 }}>
              <CardHead level={2} title={k.cancelTitle} />
              <OrdersPanel slips={view.slips} address={view.address} leaseRegistry={leaseRegistry} live={live} />
            </Card>
          </div>
        </section>
      ) : mode === "live" ? <NotHereAL /> : null}
      <UnwindSection batches={batches} now={now} />
    </div>
  );
}

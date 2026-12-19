import { agentLayerCopy, thetaProofWad, type StormView } from "@atreid/shared";
import { agentLayer } from "@atreid/sdk";
import { Card, CardHead, Empty } from "@/components/ui/primitives";
import { usdg } from "@/lib/format";
import { agentLayerMode, pilots, registry, agentPanel, assetSlots, storms } from "@/components/agentlayer/data";
import { ModuleHeader, ModuleIntro, DataHead, NotHereAL, when, shortAddr } from "@/components/agentlayer/shell";
import { PilotPanel } from "@/components/agentlayer/PilotPanel";
import { maskNames } from "@/components/agentlayer/lib";
import { StormSection } from "@/components/agentlayer/StormSection";
import { parseStormLink } from "@/components/agentlayer/storm";
import type { DemoLease } from "@/components/agentlayer/StormPanel";
import { data, DATA_MODE, ownerViewFor } from "@/lib/data";
import { liveClientConfig } from "@/lib/liveConfig";
import { pageNow } from "@/lib/page";

export const metadata = { title: "Pilot" };
export const dynamic = "force-dynamic";

const c = agentLayerCopy;
const k = c.pilot;

/** Demo Leases with debt, tested with the real storm math against the demo storms. */
async function demoLeases(storm: StormView): Promise<DemoLease[]> {
  if (DATA_MODE !== "dummy") return [];
  const d = await data();
  const [list, prices, line] = await Promise.all([d.assets(), d.prices(), d.line()]);
  const at = <T,>(f: (a: (typeof list)[number]) => T, none: T): T[] => Array.from({ length: 32 }, (_, i) => { const a = list.find((x) => x.slot === i); return a ? f(a) : none; });
  const p = {
    decimals: at((a) => a.decimals, 18), enabled: at((a) => a.enabled, false), ltvOpenBps: at((a) => BigInt(a.high.ltvBps), 0n), ltvClosedBps: at((a) => BigInt(a.low.ltvBps), 0n),
    ltOpenBps: at((a) => BigInt(a.high.ltBps), 0n), ltClosedBps: at((a) => BigInt(a.low.ltBps), 0n), maxExposureUsd: at((a) => BigInt(a.maxExposureUsd), 0n), minEquityBps: 3000n, maxSlippageBps: 100n, epochMoveBps: 300n,
  };
  const price = Array.from({ length: 32 }, (_, i) => BigInt(prices.find((x) => x.slot === i)?.priceWad ?? 0));
  const drops = storm.storms.map((s) => Array.from({ length: 32 }, (_, i) => BigInt(s.dropBps[i] ?? 0)));
  return line.flatMap((l) => {
    const v = ownerViewFor(l.name);
    if (!v || l.debt === "0" || l.graveyardReason) return [];
    const balances = Array.from({ length: 32 }, (_, i) => BigInt(v.balances[i] ?? "0"));
    const ceiling = (BigInt(l.debt) * 10_100n + 9_999n) / 10_000n;
    const tests = agentLayer.testStorms(p, price, balances, ceiling, drops).map((t) => ({ level: t.level, worstTensionWad: t.worstTensionWad.toString(), passes: t.passes }));
    return [{ leaseId: l.leaseId, name: l.name, limitWad: thetaProofWad(p.epochMoveBps).toString(), tests }];
  });
}

export default async function PilotPage({ searchParams }: { searchParams: Promise<{ storm?: string | string[] }> }) {
  const mode = agentLayerMode();
  const [view, reg, assets, storm, now, sp] = await Promise.all([pilots(), registry(), assetSlots(), storms(), pageNow(), searchParams]);
  const demo = await demoLeases(storm);
  const prefill = parseStormLink(typeof sp.storm === "string" ? sp.storm : undefined, storm.listed);
  const live = await agentPanel(view.available);
  const yes = (b: boolean) => (b ? c.yes : c.no);
  const pilotName = (a: string) => shortAddr(a);
  const names = (m: string) => {
    const n = maskNames(m, assets);
    return n === "all" ? k.allAssets : n.join(", ");
  };
  return (
    <div className="page">
      <ModuleHeader id="pilot" mode={mode} />
      <ModuleIntro id="pilot" mode={mode} addresses={{ PilotDesk: view.address }} chainId={view.chainId} />
      {view.available ? (
        <section aria-labelledby="al-data">
          <DataHead title={<span id="al-data">{k.pilots}</span>} />
          <div className="grid g12">
            <div className="c8 grid" style={{ alignContent: "start" }}>
              <Card>
                <CardHead level={3} title={k.pilots} />
                {view.pilots.length === 0 ? <Empty>{k.noPilots}</Empty> : (
                  <div className="tscroll stack-wrap">
                    <table className="stack">
                      <thead><tr><th>{k.pilot}</th><th>{k.bond}</th><th>{k.fee}</th><th>{k.cosigns}</th><th>{k.claimsLost}</th><th>{k.earned}</th><th>{c.cols.status}</th></tr></thead>
                      <tbody>
                        {view.pilots.map((p) => (
                          <tr key={p.address}>
                            <td className="s-main"><b className="mono" title={p.address}>{pilotName(p.address)}</b><div className="muted" style={{ fontSize: 12.5, maxWidth: 300 }}>{p.meta}</div></td>
                            <td className="mono" data-label={k.bond}>{usdg(p.bond)}</td>
                            <td className="mono" data-label={k.fee}>{usdg(p.feeUsdg, 2)}</td>
                            <td className="mono" data-label={k.cosigns}>{p.cosigns}</td>
                            <td className="mono" data-label={k.claimsLost}>{p.claimsLost}</td>
                            <td className="mono" data-label={k.earned}>{usdg(p.earned, 2)}</td>
                            <td data-label={c.cols.status}>{p.active ? <span className="pill p-ok">{k.active}</span> : <span className="pill p-wa" title={p.exitAt ? when(p.exitAt) : undefined}>{k.exiting}</span>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
              <Card>
                <CardHead level={3} title={k.appointments} />
                {view.appointments.length === 0 ? <Empty>{k.noAppointments}</Empty> : (
                  <div className="tscroll stack-wrap">
                    <table className="stack">
                      <thead><tr><th>{k.agent}</th><th>{k.pilot}</th><th>{k.above}</th><th>{k.preClose}</th><th>{k.closed}</th><th>{k.maxOrder}</th><th>{k.assets}</th><th>{k.slash}</th><th>{k.budget}</th></tr></thead>
                      <tbody>
                        {view.appointments.map((x) => (
                          <tr key={x.agent}>
                            <td className="s-main"><b>{x.agentLabel ?? shortAddr(x.agent)}</b>{x.leaseName ? <div className="muted" style={{ fontSize: 12.5 }}>{x.leaseName}, Lease {x.leaseId}</div> : null}</td>
                            <td className="mono" data-label={k.pilot} title={x.pilot}>{pilotName(x.pilot)}</td>
                            <td className="mono" data-label={k.above}>{usdg(x.pilotAboveUsdg)}</td>
                            <td data-label={k.preClose}>{yes(x.pilotInPreClose)}</td>
                            <td data-label={k.closed}>{yes(x.pilotWhenClosed)}</td>
                            <td className="mono" data-label={k.maxOrder}>{x.maxOrderUsdg === "0" ? k.noLimit : usdg(x.maxOrderUsdg)}</td>
                            <td data-label={k.assets}>{names(x.assetMask)}</td>
                            <td className="mono" data-label={k.slash}>{usdg(x.slashUsdg)}</td>
                            <td className="mono" data-label={k.budget}>{usdg(x.budget, 2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            </div>
            <Card className="c4" style={{ padding: 24 }}>
              <CardHead level={2} title={c.actions} />
              <PilotPanel view={view} agents={reg.agents} assets={assets} live={live} />
            </Card>
          </div>
        </section>
      ) : mode === "live" ? <NotHereAL /> : null}
      <StormSection view={storm} assets={assets} live={await agentPanel(storm.available)} cfg={DATA_MODE === "live" ? liveClientConfig() : null} demo={demo} prefill={prefill} now={now} />
    </div>
  );
}

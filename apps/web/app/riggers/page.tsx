import Link from "next/link";
import { addonsCopy } from "@atreid/shared";
import { data, DATA_MODE } from "@/lib/data";
import { liveClientConfig } from "@/lib/liveConfig";
import { usdg } from "@/lib/format";
import { EXPLORERS } from "@/components/lenderView";
import { riggers, usdgAddress } from "@/components/addons/data";
import { RiggerPanel } from "@/components/addons/RiggerPanel";
import { PageHeader, Card, CardHead, Row, Timeline, TierTag, BandPill, Pill, Empty } from "@/components/ui/primitives";

export const metadata = { title: "Riggers" };
export const dynamic = "force-dynamic";

const c = addonsCopy.riggers;
const days = (sec: number) => (sec % 86400 === 0 ? `${sec / 86400} days` : `${Math.round(sec / 3600)} hours`);

export default async function RiggersPage() {
  const r = await riggers();
  const d = await data();
  const line = (await d.line({ graveyard: false })).filter((l) => l.status === "active" || l.status === "frozen" || l.status === "cut");
  const lc = DATA_MODE === "live" ? liveClientConfig() : null;
  const u = lc && r.available ? await usdgAddress() : null;
  const live = lc && u ? { chainId: lc.chainId, rpcUrl: lc.rpcUrl, explorer: EXPLORERS[lc.chainId] ?? "", usdg: u } : null;
  const explorer = EXPLORERS[r.chainId] ?? "";
  const candidates = line.map((l) => ({ leaseId: l.leaseId, name: l.name }));

  return (
    <div className="page">
      <PageHeader eyebrow={c.eyebrow} title={<>{c.title}</>} desc={c.desc} extra={<span className="pill p-wa">{addonsCopy.addonTag}</span>} />
      {!r.available ? (
        <Card><p style={{ margin: 0 }}>{addonsCopy.notOnThisChain}</p><p className="muted">{addonsCopy.docsLead} <Link className="alink" href="/docs/addons">{addonsCopy.docsLink}</Link></p></Card>
      ) : (
        <div className="grid g12">
          <Card className="c8">
            <CardHead level={2} title="Backed agents" />
            {r.leases.length === 0 ? <Empty>{c.none}</Empty> : (
              <div className="tscroll stack-wrap">
                <table className="stack">
                  <thead><tr><th>Agent</th><th>Tier</th><th>Health</th><th>Debt</th><th>{c.backing}</th><th>{c.riggersCount}</th><th>State</th></tr></thead>
                  <tbody>
                    {r.leases.map((x) => (
                      <tr key={x.leaseId}>
                        <td className="s-main"><Link className="alink" href={`/agent/${x.leaseId}`}>{x.name}</Link></td>
                        <td data-label="Tier"><TierTag tier={x.tier} /></td>
                        <td data-label="Health"><BandPill band={x.band} /></td>
                        <td className="mono" data-label="Debt">{usdg(x.debt)}</td>
                        <td className="mono" data-label={c.backing}>{usdg(x.backing)}</td>
                        <td className="mono" data-label={c.riggersCount}>{x.riggers}</td>
                        <td data-label="State"><Pill tone={x.loss.state === "none" ? "ok" : x.loss.state === "settled" ? "mu" : "wa"}>{c.lossStates[x.loss.state]}</Pill></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="grid g3" style={{ marginTop: 18 }}>
              <div><div className="muted">Total backing</div><b style={{ fontSize: 22 }}>{usdg(r.totalBacking)}</b></div>
              <div><div className="muted">{c.maxPerLease}</div><b style={{ fontSize: 22 }}>{usdg(r.maxBackingPerLease)}</b></div>
              <div><div className="muted">{c.cooldown}</div><b style={{ fontSize: 22 }}>{days(r.exitCooldownSeconds)}</b></div>
            </div>
          </Card>
          <Card className="c4" style={{ padding: 24 }}>
            {candidates.length ? <RiggerPanel r={r} candidates={candidates} live={live} /> : <Empty>No agent is open for backing right now.</Empty>}
            <p style={{ fontSize: 13, marginTop: 12 }}><Link className="alink" href="/risk">{c.risk}</Link></p>
          </Card>

          <Card className="c6">
            <CardHead level={2} title={c.howTitle} />
            <Timeline items={c.how.map((x) => ({ title: x }))} />
            <p className="muted" style={{ marginTop: 12, fontSize: 13.5 }}>{c.noCredit}</p>
          </Card>
          <Card className="c6">
            <CardHead level={2} title="Loss order for a backed agent" />
            <Timeline items={c.lossOrder.map((x, i) => ({ title: x, sub: c.lossOrderSub[i], off: i === c.lossOrder.length - 1 }))} />
            <p className="muted" style={{ marginTop: 12, fontSize: 13.5 }}>{c.trust}</p>
            <Row label="Veto window"><b className="mono">{days(r.disputeSeconds)}</b></Row>
            <Row label="Report window after the debt is cleared"><b className="mono">{days(r.reportWindowSeconds)}</b></Row>
            <p className="muted" style={{ fontSize: 13 }}>{addonsCopy.separateContract} {addonsCopy.notAudited}</p>
            {r.address ? <p className="muted" style={{ fontSize: 13 }}>Contract: <a className="alink mono" style={{ wordBreak: "break-all" }} href={`${explorer}/address/${r.address}`} target="_blank" rel="noreferrer">{r.address}</a></p> : null}
          </Card>
        </div>
      )}
    </div>
  );
}

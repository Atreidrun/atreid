import Link from "next/link";
import { moreAddonsCopy, copy } from "@atreid/shared";
import { data } from "@/lib/data";
import { usdg, bps } from "@/lib/format";
import { equity } from "@/components/addons/dataMore";
import { EquityPanel } from "@/components/addons/EquityPanel";
import { AddonHeader, NotHere, ContractLine, AddonFootnote, Kpi, panelConfig, days, when } from "@/components/addons/shell";
import { Card, CardHead, Timeline, TierTag, BandPill, Pill, Empty, Meter, HelpBox } from "@/components/ui/primitives";

export const metadata = { title: "Crew" };
export const dynamic = "force-dynamic";

const c = moreAddonsCopy.equity;
const TONE = { sale: "wa", live: "ok", cancelled: "mu" } as const;

export default async function EquityPage() {
  const e = await equity();
  const d = await data();
  const line = (await d.line({ graveyard: false })).filter((l) => l.status === "active" && l.tier >= e.minTier && l.lapses === 0);
  const live = await panelConfig(e.available);
  const raised = e.rounds.filter((r) => r.state === "live").reduce((s, r) => s + BigInt(r.raised), 0n);
  const paid = e.rounds.reduce((s, r) => s + BigInt(r.distributed), 0n);

  return (
    <div className="page">
      <AddonHeader eyebrow={c.eyebrow} title={c.title} desc={c.desc} />
      {!e.available ? <NotHere /> : (
        <div className="grid g12">
          <Card className="c12" style={{ padding: "14px 20px" }}>
            <HelpBox icon="!" warn>{c.legal} {c.trust}</HelpBox>
          </Card>
          <Card className="c8">
            <CardHead level={2} title="Rounds" />
            {e.rounds.length === 0 ? <Empty>{c.none}</Empty> : (
              <div className="tscroll stack-wrap">
                <table className="stack">
                  <thead><tr><th>Agent</th><th>Tier</th><th>Health</th><th>{c.raised}</th><th>{c.pledge}</th><th>{c.period}</th><th>{c.paidBack}</th><th>State</th></tr></thead>
                  <tbody>
                    {e.rounds.map((r) => (
                      <tr key={r.id}>
                        <td className="s-main"><Link className="alink" href={`/agent/${r.leaseId}`}>{r.name}</Link> <span className="muted">round {r.id}</span></td>
                        <td data-label="Tier"><TierTag tier={r.tier} /></td>
                        <td data-label="Health"><BandPill band={r.band} /></td>
                        <td className="mono" data-label={c.raised}>{usdg(r.raised)} <span className="muted">of {usdg(r.cap)}</span></td>
                        <td className="mono" data-label={c.pledge}>{bps(r.pledgeBps)}</td>
                        <td data-label={c.period}>{days(r.termSeconds)}<div className="muted" style={{ fontSize: 12 }}>{r.state === "sale" ? `Sale ends ${when(r.saleEndsAt)}` : r.endsAt ? `Ends ${when(r.endsAt)}` : ""}</div></td>
                        <td data-label={c.paidBack}><span className="mono">{bps(r.paidBackBps)}</span><Meter pct={r.paidBackBps / 100} width={70} /></td>
                        <td data-label="State"><Pill tone={TONE[r.state]}>{c.states[r.state]}</Pill></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="grid g3" style={{ marginTop: 18 }}>
              <Kpi label="Raised by live rounds" value={usdg(raised)} />
              <Kpi label="Paid to holders" value={usdg(paid, 2)} />
              <Kpi label="Most per round" value={usdg(e.maxRaise)} sub={`Issuers need ${copy.tiers[e.minTier]} or higher`} />
            </div>
          </Card>
          <Card className="c4" style={{ padding: 24 }}>
            <EquityPanel e={e} leases={line.map((l) => ({ leaseId: l.leaseId, name: l.name }))} live={live} />
            <p style={{ fontSize: 13, marginTop: 12 }}><Link className="alink" href="/risk">{c.risk}</Link></p>
          </Card>
          <Card className="c6">
            <CardHead level={2} title={c.howTitle} />
            <Timeline items={c.how.map((x) => ({ title: x }))} />
          </Card>
          <Card className="c6">
            <CardHead level={2} title="What a certificate is" />
            <p className="muted" style={{ fontSize: 13.5 }}>{c.trust}</p>
            <p className="muted" style={{ fontSize: 13 }}>Most profit share pledged: {bps(e.maxPledgeBps)}. Sale window: {days(e.saleWindowSeconds)}. A lapsed Lease can't start its round, and anyone can then cancel it so buyers get a refund.</p>
            <AddonFootnote />
            <ContractLine address={e.address} chainId={e.chainId} />
          </Card>
        </div>
      )}
    </div>
  );
}

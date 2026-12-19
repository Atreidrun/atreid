import Link from "next/link";
import { moreAddonsCopy, copy } from "@atreid/shared";
import { data } from "@/lib/data";
import { usdg, bps } from "@/lib/format";
import { bonds } from "@/components/addons/dataMore";
import { BondPanel } from "@/components/addons/BondPanel";
import { AddonHeader, NotHere, ContractLine, AddonFootnote, Kpi, panelConfig, days, when } from "@/components/addons/shell";
import { Card, CardHead, Timeline, TierTag, BandPill, Pill, Empty, Meter } from "@/components/ui/primitives";

export const metadata = { title: "Bonds" };
export const dynamic = "force-dynamic";

const c = moreAddonsCopy.bonds;
const TONE = { sale: "wa", active: "ok", repaid: "mu", defaulted: "ba", cancelled: "mu" } as const;

export default async function BondsPage() {
  const b = await bonds();
  const d = await data();
  const line = (await d.line({ graveyard: false })).filter((l) => l.status === "active" && l.tier >= b.minIssuerTier && l.lapses === 0);
  const live = await panelConfig(b.available);

  const running = b.bonds.filter((x) => x.state === "active");
  const outstanding = running.reduce((s, x) => s + BigInt(x.owed) - BigInt(x.repaid), 0n);
  const raised = b.bonds.filter((x) => x.state !== "cancelled" && x.state !== "sale").reduce((s, x) => s + BigInt(x.sold), 0n);
  const defaulted = b.bonds.filter((x) => x.state === "defaulted");
  const owedD = defaulted.reduce((s, x) => s + BigInt(x.owed), 0n);
  const potD = defaulted.reduce((s, x) => s + BigInt(x.repaid) + BigInt(x.collateral), 0n);
  const recovery = owedD > 0n ? Number(((potD < owedD ? potD : owedD) * 10_000n) / owedD) : null;

  return (
    <div className="page">
      <AddonHeader eyebrow={c.eyebrow} title={c.title} desc={c.desc} />
      {!b.available ? <NotHere /> : (
        <div className="grid g12">
          <Card className="c8">
            <CardHead level={2} title="Bonds" />
            {b.bonds.length === 0 ? <Empty>{c.none}</Empty> : (
              <div className="tscroll stack-wrap">
                <table className="stack">
                  <thead><tr><th>Agent</th><th>Tier</th><th>Health</th><th>{c.rate}</th><th>{c.term}</th><th>{c.sold}</th><th>{c.repaid}</th><th>State</th></tr></thead>
                  <tbody>
                    {b.bonds.map((x) => {
                      const owed = BigInt(x.owed);
                      const pctRepaid = owed > 0n ? Number((BigInt(x.repaid) * 100n) / owed) : 0;
                      return (
                        <tr key={x.id}>
                          <td className="s-main"><Link className="alink" href={`/agent/${x.leaseId}`}>{x.name}</Link> <span className="muted">bond {x.id}</span></td>
                          <td data-label="Tier"><TierTag tier={x.tier} /></td>
                          <td data-label="Health"><BandPill band={x.band} /></td>
                          <td className="mono" data-label={c.rate}>{bps(x.rateBps)}</td>
                          <td className="mono" data-label={c.term}>{days(x.termSeconds)}</td>
                          <td className="mono" data-label={c.sold}>{usdg(x.sold)} <span className="muted">of {usdg(x.face)}</span></td>
                          <td data-label={c.repaid}>{owed > 0n ? <><span className="mono">{usdg(x.repaid)}</span><Meter pct={pctRepaid} width={70} /></> : <span className="muted">Not started</span>}</td>
                          <td data-label="State">
                            <Pill tone={TONE[x.state]}>{c.states[x.state]}</Pill>
                            <div className="muted" style={{ fontSize: 12 }}>{x.state === "sale" ? `Sale ends ${when(x.saleEndsAt)}` : x.maturity ? `Matures ${when(x.maturity)}` : ""}</div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <div className="grid g3" style={{ marginTop: 18 }}>
              <Kpi label="Still owed on running bonds" value={usdg(outstanding)} />
              <Kpi label="Raised by agents" value={usdg(raised)} />
              <Kpi label={c.recovery} value={recovery === null ? "No default" : bps(recovery)} sub={recovery === null ? undefined : `${defaulted.length} bond${defaulted.length === 1 ? "" : "s"} in default`} />
            </div>
          </Card>
          <Card className="c4" style={{ padding: 24 }}>
            <BondPanel b={b} leases={line.map((l) => ({ leaseId: l.leaseId, name: l.name }))} live={live} />
            <p className="muted" style={{ fontSize: 13, marginTop: 12 }}>{c.eligible(copy.tiers[b.minIssuerTier] ?? `tier ${b.minIssuerTier}`)}</p>
            <p style={{ fontSize: 13, marginTop: 8 }}><Link className="alink" href="/risk">{c.risk}</Link></p>
          </Card>
          <Card className="c6">
            <CardHead level={2} title={c.howTitle} />
            <Timeline items={c.how.map((x) => ({ title: x }))} />
          </Card>
          <Card className="c6">
            <CardHead level={2} title="Loss order for a bond" />
            <Timeline items={c.lossOrder.map((x, i) => ({ title: x, sub: c.lossOrderSub[i], off: i === c.lossOrder.length - 1 }))} />
            <p className="muted" style={{ marginTop: 12, fontSize: 13.5 }}>{c.trust}</p>
            <p className="muted" style={{ fontSize: 13 }}>Collateral: {bps(b.collateralBps)} of the size. Grace after maturity: {days(b.graceSeconds)}. Sale window: {days(b.saleWindowSeconds)}. Most per bond: {usdg(b.maxFace)}.</p>
            <AddonFootnote />
            <ContractLine address={b.address} chainId={b.chainId} />
          </Card>
        </div>
      )}
    </div>
  );
}

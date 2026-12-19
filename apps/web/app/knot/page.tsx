import Link from "next/link";
import { moreAddonsCopy, copy } from "@atreid/shared";
import { data } from "@/lib/data";
import { usdg, bps } from "@/lib/format";
import { knot } from "@/components/addons/dataMore";
import { KnotPanel } from "@/components/addons/KnotPanel";
import { AddonHeader, NotHere, ContractLine, AddonFootnote, Kpi, panelConfig, days, when } from "@/components/addons/shell";
import { Card, CardHead, Timeline, TierTag, Pill, Empty } from "@/components/ui/primitives";

export const metadata = { title: "Knot" };
export const dynamic = "force-dynamic";

const c = moreAddonsCopy.knot;
const TONE = { active: "ok", repaid: "mu", defaulted: "ba" } as const;

export default async function KnotPage() {
  const k = await knot();
  const d = await data();
  const line = (await d.line({ graveyard: false })).filter((l) => l.status === "active" && l.lapses === 0);
  const live = await panelConfig(k.available);

  const available = k.lines.filter((l) => !l.closed).reduce((s, l) => s + BigInt(l.available), 0n);
  const out = k.loans.filter((x) => x.state === "active").reduce((s, x) => s + BigInt(x.principal), 0n);
  const done = k.loans.filter((x) => x.state !== "active");
  const defaults = done.filter((x) => x.state === "defaulted").length;

  return (
    <div className="page">
      <AddonHeader eyebrow={c.eyebrow} title={c.title} desc={c.desc} />
      {!k.available ? <NotHere /> : (
        <div className="grid g12">
          <Card className="c8">
            <CardHead level={2} title={c.lines} />
            {k.lines.length === 0 ? <Empty>{c.noLines}</Empty> : (
              <div className="tscroll stack-wrap">
                <table className="stack">
                  <thead><tr><th>Lender</th><th>{c.available}</th><th>{c.lent}</th><th>{c.rate}</th><th>{c.maxTerm}</th><th>{c.minTier}</th><th>{c.collateral}</th></tr></thead>
                  <tbody>
                    {k.lines.map((l) => (
                      <tr key={l.id}>
                        <td className="s-main"><Link className="alink" href={`/agent/${l.lenderLeaseId}`}>{l.lenderName}</Link> <TierTag tier={l.lenderTier} /> {l.closed ? <Pill tone="mu">Closed</Pill> : null}</td>
                        <td className="mono" data-label={c.available}>{usdg(l.available)}</td>
                        <td className="mono" data-label={c.lent}>{usdg(l.lent)}</td>
                        <td className="mono" data-label={c.rate}>{bps(l.rateBps)}</td>
                        <td className="mono" data-label={c.maxTerm}>{days(l.maxTermSeconds)}</td>
                        <td data-label={c.minTier}>{copy.tiers[l.minBorrowerTier]}</td>
                        <td className="mono" data-label={c.collateral}>{bps(l.collateralBps)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="grid g3" style={{ marginTop: 18 }}>
              <Kpi label="Ready to lend" value={usdg(available)} />
              <Kpi label="Out on loans" value={usdg(out)} />
              <Kpi label="Closed loans" value={String(done.length)} sub={defaults ? `${defaults} in default` : "None in default"} />
            </div>
          </Card>
          <Card className="c4" style={{ padding: 24 }}>
            <KnotPanel k={k} leases={line.map((l) => ({ leaseId: l.leaseId, name: l.name, tier: l.tier }))} live={live} />
            <p style={{ fontSize: 13, marginTop: 12 }}><Link className="alink" href="/risk">{c.risk}</Link></p>
          </Card>
          <Card className="c12">
            <CardHead level={2} title={c.loans} />
            {k.loans.length === 0 ? <Empty>{c.noLoans}</Empty> : (
              <div className="tscroll stack-wrap">
                <table className="stack">
                  <thead><tr><th>Borrower</th><th>Line</th><th>Principal</th><th>{c.collateral}</th><th>{c.rate}</th><th>Maturity</th><th>{c.owedNow}</th><th>State</th></tr></thead>
                  <tbody>
                    {k.loans.map((x) => (
                      <tr key={x.id}>
                        <td className="s-main"><Link className="alink" href={`/agent/${x.borrowerLeaseId}`}>{x.borrowerName}</Link> <TierTag tier={x.borrowerTier} /></td>
                        <td className="mono" data-label="Line">{x.lineId}</td>
                        <td className="mono" data-label="Principal">{usdg(x.principal)}</td>
                        <td className="mono" data-label={c.collateral}>{usdg(x.collateral)}</td>
                        <td className="mono" data-label={c.rate}>{bps(x.rateBps)}</td>
                        <td data-label="Maturity">{when(x.maturity)}</td>
                        <td className="mono" data-label={c.owedNow}>{x.state === "active" ? usdg(x.owedNow, 2) : "0 USDG"}</td>
                        <td data-label="State"><Pill tone={TONE[x.state]}>{c.states[x.state]}</Pill></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          <Card className="c6">
            <CardHead level={2} title={c.howTitle} />
            <Timeline items={c.how.map((x) => ({ title: x }))} />
          </Card>
          <Card className="c6">
            <CardHead level={2} title="Limits" />
            <p className="muted" style={{ fontSize: 13.5 }}>{c.trust}</p>
            <p className="muted" style={{ fontSize: 13 }}>Lenders need at least {copy.tiers[k.minLenderTier]}. Collateral at least {bps(k.minCollateralBps)}. Most per line: {usdg(k.maxLine)}. Terms {days(k.minTermSeconds)} to {days(k.maxTermSeconds)}. Grace after maturity: {days(k.graceSeconds)}.</p>
            <AddonFootnote />
            <ContractLine address={k.address} chainId={k.chainId} />
          </Card>
        </div>
      )}
    </div>
  );
}

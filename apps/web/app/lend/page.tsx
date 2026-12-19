import Link from "next/link";
import { moreAddonsCopy, gapStress, breakEvenGapBps, proofCoverage, liquidityOutlook } from "@atreid/shared";
import { data, DATA_MODE } from "@/lib/data";
import { pageNow } from "@/lib/page";
import { usdg, pct, bps } from "@/lib/format";
import { duration } from "@/lib/format";
import { addonsAvailable } from "@/components/frame";
import { tranches, riggers } from "@/components/addons/data";
import { bonds, knot, yieldRoute } from "@/components/addons/dataMore";
import { LenderAlerts, CsvButton } from "@/components/LenderTools";
import { PageHeader, Card, CardHead, Ring, Row, Pill, Empty, Meter } from "@/components/ui/primitives";

export const metadata = { title: "Lend" };
export const dynamic = "force-dynamic";

const c = moreAddonsCopy.lend;
const GAPS = [500, 1000, 1500, 2000, 3000, 4000, 5000];

export default async function LendPage() {
  const d = await data();
  const [vault, line, now] = await Promise.all([d.vault(), d.line({ graveyard: true }), pageNow()]);
  const addons = addonsAvailable(DATA_MODE);
  const [tr, rg, bd, kn, yr] = addons ? await Promise.all([tranches(), riggers(), bonds(), knot(), yieldRoute()]) : [null, null, null, null, null];

  const backing = Object.fromEntries((rg?.available ? rg.leases : []).map((r) => [r.leaseId, BigInt(r.backing)]));
  const stressArgs = { line, backingByLease: backing, insuranceFund: BigInt(vault.insuranceFund), totalAssets: BigInt(vault.totalAssets) };
  const stress = gapStress({ ...stressArgs, gapsBps: GAPS });
  const breakEven = breakEvenGapBps(stressArgs);
  const cov = proofCoverage(line, now);
  const liq = liquidityOutlook(vault, line, now);

  const saleRates = bd?.available ? bd.bonds.filter((b) => b.state === "sale").map((b) => b.rateBps) : [];
  const lineRates = kn?.available ? kn.lines.filter((l) => !l.closed).map((l) => l.rateBps) : [];
  const range = (xs: number[]) => (xs.length === 0 ? c.varies : Math.min(...xs) === Math.max(...xs) ? bps(xs[0]!) : `${bps(Math.min(...xs))} to ${bps(Math.max(...xs))}`);
  const rate: Record<string, string> = {
    anchor: pct(vault.lenderRateWad, 2),
    senior: tr?.available ? `Up to ${pct(tr.seniorRateWad)}` : c.varies,
    junior: c.varies,
    riggers: pct(vault.lenderRateWad, 2) + " plus premiums",
    bonds: range(saleRates),
    knot: range(lineRates),
    yield: yr?.available ? `${pct(yr.vaultLenderRateWad)} / ${yr.strategyReserve === "0" ? "0%" : pct(yr.strategyRateWad)}` : c.varies,
    hedge: c.varies,
    lantern: c.varies,
  };
  const ways = c.ways.filter((w) => w.core || addons);

  const csv: string[][] = [
    ["Section", "Item", "Value"],
    ["Vault", "Total assets (USDG base units)", vault.totalAssets],
    ["Vault", "Debt", vault.totalDebt],
    ["Vault", "Free cash", vault.idle],
    ["Vault", "Insurance Fund", vault.insuranceFund],
    ["Coverage", "Proof coverage (bps)", String(cov.coverageBps)],
    ["Coverage", "Debt behind a fresh proof", cov.debtFresh.toString()],
    ...stress.map((r) => ["Gap stress", `Drop ${r.gapBps} bps: shortfall / riggers / fund / lenders`, `${r.shortfall} / ${r.byRiggers} / ${r.byFund} / ${r.toLenders}`]),
    ["Gap stress", "Smallest drop that reaches lenders (bps)", String(breakEven)],
    ...ways.map((w) => ["Ways to lend", w.option, rate[w.key] ?? ""]),
  ];

  return (
    <div className="page">
      <PageHeader eyebrow={c.eyebrow} title={<><em>{c.title}</em></>} desc={c.desc} />
      <div className="grid g12">
        <Card className="c3"><div className="muted" style={{ fontSize: 13 }}>Anchor lender rate</div><b style={{ fontSize: 28 }}>{pct(vault.lenderRateWad, 2)}</b><div className="muted" style={{ fontSize: 12.5 }}>Changes with usage</div></Card>
        <Card className="c3"><div className="muted" style={{ fontSize: 13 }}>{c.coverageTitle}</div><b style={{ fontSize: 28 }}>{bps(cov.coverageBps)}</b><div className="muted" style={{ fontSize: 12.5 }}>of lent money, last 24 hours</div></Card>
        <Card className="c3"><div className="muted" style={{ fontSize: 13 }}>{c.idle}</div><b style={{ fontSize: 28 }}>{bps(liq.idleBps)}</b><div className="muted" style={{ fontSize: 12.5 }}>{usdg(liq.idle)}</div></Card>
        <Card className="c3"><div className="muted" style={{ fontSize: 13 }}>Drop before lenders lose</div><b style={{ fontSize: 28 }}>{breakEven >= 10_000 ? "None" : bps(breakEven)}</b><div className="muted" style={{ fontSize: 12.5 }}>Upper bound model, see below</div></Card>

        <Card className="c12">
          <CardHead level={2} title={c.waysTitle} />
          <div className="tscroll stack-wrap">
            <table className="stack">
              <thead><tr><th>{c.cols.option}</th><th>{c.rateNow}</th><th>{c.cols.earns}</th><th>{c.cols.loss}</th><th>{c.cols.exit}</th><th>{c.cols.where}</th></tr></thead>
              <tbody>
                {ways.map((w) => (
                  <tr key={w.key}>
                    <td className="s-main"><Link className="alink" href={w.href}><b>{w.option}</b></Link></td>
                    <td className="mono" data-label={c.rateNow}>{rate[w.key]}</td>
                    <td data-label={c.cols.earns}>{w.earns}</td>
                    <td data-label={c.cols.loss}>{w.loss}</td>
                    <td data-label={c.cols.exit}>{w.exit}</td>
                    <td data-label={c.cols.where}><Pill tone={w.core ? "ok" : "wa"}>{w.core ? c.core : c.addon}</Pill></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ fontSize: 13, marginTop: 10 }}>Rates move. None of these is a promise of a return, and every option here can lose money. <Link className="alink" href="/risk">Read the risks.</Link></p>
        </Card>

        <Card className="c5">
          <CardHead level={2} title={c.coverageTitle} />
          <div style={{ display: "flex", gap: 18, alignItems: "center", flexWrap: "wrap" }}>
            <div style={{ position: "relative", width: 140, height: 140 }}>
              <Ring p={cov.coverageBps / 100} s={140} />
              <b style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", fontSize: 24 }}>{bps(cov.coverageBps)}</b>
            </div>
            <div style={{ flex: 1, minWidth: 180 }}>
              <p className="muted" style={{ fontSize: 13.5, marginTop: 0 }}>{c.coverageDesc}</p>
              <Row label="Debt behind a fresh proof"><b className="mono">{usdg(cov.debtFresh)}</b></Row>
              <Row label="All lent money"><b className="mono">{usdg(cov.debtTotal)}</b></Row>
            </div>
          </div>
          <h3 style={{ fontSize: 14, margin: "16px 0 6px", fontWeight: 600 }}>{c.staleTitle}</h3>
          {cov.stale.length === 0 ? <Empty>Every Lease with debt proved its health in the last 24 hours.</Empty> : cov.stale.map((s) => (
            <Row key={s.leaseId} label={<Link className="alink" href={`/agent/${s.leaseId}`}>{s.name}</Link>}>
              <span className="mono">{usdg(s.debt)}</span> <span className="muted" style={{ fontSize: 12.5 }}>{s.ageMs === null ? "no proof" : `${duration(s.ageMs)} ago`}</span>
            </Row>
          ))}
        </Card>

        <Card className="c7">
          <CardHead level={2} title={c.stressTitle} />
          <p className="muted" style={{ fontSize: 13.5, marginTop: 0 }}>{c.stressDesc}</p>
          <div className="tscroll stack-wrap">
            <table className="stack">
              <thead><tr><th>{c.stressCols.gap}</th><th>{c.stressCols.short}</th><th>{c.stressCols.shortfall}</th><th>{c.stressCols.riggers}</th><th>{c.stressCols.fund}</th><th>{c.stressCols.lenders}</th></tr></thead>
              <tbody>
                {stress.map((r) => (
                  <tr key={r.gapBps}>
                    <td className="s-main"><b>{bps(r.gapBps)}</b></td>
                    <td className="mono" data-label={c.stressCols.short}>{r.leasesShort}</td>
                    <td className="mono" data-label={c.stressCols.shortfall}>{usdg(r.shortfall)}</td>
                    <td className="mono" data-label={c.stressCols.riggers}>{usdg(r.byRiggers)}</td>
                    <td className="mono" data-label={c.stressCols.fund}>{usdg(r.byFund)}</td>
                    <td data-label={c.stressCols.lenders}>
                      <span className={r.toLenders > 0n ? "mono err" : "mono"}>{usdg(r.toLenders)}</span>{" "}
                      <span className="muted" style={{ fontSize: 12 }}>{r.toLenders > 0n ? `${bps(r.lenderLossBps)} of the vault` : ""}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ fontSize: 13 }}>{breakEven >= 10_000 ? "Under these assumptions no drop reaches lenders." : c.breakEven(bps(breakEven))} {c.fundNote}</p>
        </Card>

        <Card className="c4">
          <CardHead level={2} title={c.liquidityTitle} />
          <Row label={c.idle}><b className="mono">{usdg(liq.idle)}</b></Row>
          <div style={{ padding: "4px 0 8px" }}><Meter pct={liq.idleBps / 100} /></div>
          <Row label={c.dueSoon}><b className="mono">{usdg(liq.dueSoon)}</b></Row>
          <Row label={c.fullDraw}><b className="mono">{bps(liq.fullDrawBps)}</b></Row>
          <Row label="Insurance Fund, a limited reserve"><b className="mono">{usdg(vault.insuranceFund)}</b></Row>
          <p className="muted" style={{ fontSize: 13 }}>{c.liquidityNote}</p>
        </Card>
        <Card className="c4">
          <CardHead level={2} title={c.alertsTitle} />
          <p className="muted" style={{ fontSize: 13.5, marginTop: 0 }}>{c.alertsDesc}</p>
          <LenderAlerts initial={{ idleBps: liq.idleBps, coverageBps: cov.coverageBps }} live={DATA_MODE === "live"} demoNow={DATA_MODE === "dummy" ? now : null} />
        </Card>
        <Card className="c4">
          <CardHead level={2} title={c.exportTitle} />
          <p className="muted" style={{ fontSize: 13.5, marginTop: 0 }}>{c.exportDesc}</p>
          <CsvButton rows={csv} name={`atreid-lender-${new Date(now).toISOString().slice(0, 10)}.csv`} />
          <p className="muted" style={{ fontSize: 13 }}>{c.publicOnly}</p>
        </Card>
      </div>
    </div>
  );
}

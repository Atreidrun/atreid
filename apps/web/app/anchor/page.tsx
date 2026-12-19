import Link from "next/link";
import { copy, baseRateWad, proofCoverage, breakEvenGapBps, moreAddonsCopy, type VaultPoint } from "@atreid/shared";
import { data, DATA_MODE } from "@/lib/data";
import { liveClientConfig } from "@/lib/liveConfig";
import { usdg, pct, bps, formatUnits } from "@/lib/format";
import { toRow, chartNum } from "@/lib/view";
import { AnchorPanel } from "@/components/AnchorPanel";
import { AgentTable } from "@/components/ui/AgentTable";
import { VaultCharts, type VaultSeries } from "@/components/VaultCharts";
import { PageHeader, Card, CardHead, Timeline, Row, Ring, ButtonLink } from "@/components/ui/primitives";
import { pageNow } from "@/lib/page";

export const metadata = { title: "Anchor" };

const WAD = 10n ** 18n;

/** Borrow rate (before tier premium) across utilization, drawn from the live rate model. */
function RateCurve({ m, uNow }: { m: { base: bigint; slope1: bigint; kink: bigint; slope2: bigint }; uNow: bigint }) {
  const W = 600, H = 150, steps = 50;
  const pts = Array.from({ length: steps + 1 }, (_, i) => {
    const u = (WAD * BigInt(i)) / BigInt(steps);
    return [u, baseRateWad(m, u)] as const;
  });
  const top = pts[steps][1] > 0n ? pts[steps][1] : 1n;
  const x = (u: bigint) => Number((u * BigInt(W)) / WAD);
  const y = (r: bigint) => H - 6 - Number((r * BigInt(H - 20)) / top);
  const d = pts.map(([u, r], i) => `${i ? "L" : "M"}${x(u)},${y(r)}`).join(" ");
  const nowR = baseRateWad(m, uNow > WAD ? WAD : uNow);
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ height: H }} role="img"
      aria-label={`Borrow rate before tier premium: ${pct(m.base, 1)} at 0% utilization, ${pct(baseRateWad(m, m.kink), 1)} at ${pct(m.kink, 0)}, ${pct(pts[steps][1], 1)} at 100%. Now ${pct(nowR, 2)} at ${pct(uNow, 1)}.`}>
      <line x1={x(m.kink)} x2={x(m.kink)} y1={8} y2={H} stroke="var(--line2)" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
      <path d={d} fill="none" stroke="#2BB596" strokeWidth="2.2" vectorEffect="non-scaling-stroke" />
      <circle cx={x(uNow > WAD ? WAD : uNow)} cy={y(nowR)} r="5" fill="#2BB596" stroke="#fff" strokeWidth="2" />
    </svg>
  );
}

export default async function Anchor() {
  const d = await data();
  const [vault, line, h7, h30, h90, assets] = await Promise.all([d.vault(), d.line({ graveyard: true }), d.vaultHistory("7d"), d.vaultHistory("30d"), d.vaultHistory("90d"), d.assets()]);
  // Every Lease that owes the vault, Wrecks ones included, so the per tier totals add up to "Borrowed by agents".
  const borrowers = line.filter((l) => l.debt !== "0");
  const ticks = (h: VaultPoint[]) => (h.length > 3 ? [0, Math.floor(h.length / 3), Math.floor((2 * h.length) / 3), h.length - 1].map((i) => h[i].ts.slice(5, 10)) : []);
  const ranges = (f: (p: VaultPoint) => number) => Object.fromEntries(([["7d", h7], ["30d", h30], ["90d", h90]] as const).map(([k, h]) => [k, { pts: h.map(f), ticks: ticks(h) }]));
  const big = (label: string, v: string) => <><div className="muted">{label}</div><div style={{ fontSize: 44, fontWeight: 500, letterSpacing: "-.04em" }}>{v}</div></>;
  const series: VaultSeries = {
    assets: { label: "Total anchored", head: big("Total anchored", usdg(vault.totalAssets)), ranges: ranges((p) => chartNum(p.totalAssets, 6)) },
    debt: { label: "Borrowed", head: big("Borrowed by agents", usdg(vault.totalDebt)), ranges: ranges((p) => chartNum(p.totalDebt, 6)) },
    util: { label: "Utilization", head: big("Utilization", pct(vault.utilizationWad)), ranges: ranges((p) => chartNum(p.utilizationWad, 16)) },
  };
  const usdgAddr = assets.find((a) => a.ticker === "USDG")?.address ?? null;
  // Lender checks from public data only: share of debt behind a fresh proof, and the market drop that would reach lenders.
  const now = await pageNow();
  const cov = proofCoverage(line, now);
  const breakEven = breakEvenGapBps({ line, insuranceFund: BigInt(vault.insuranceFund), totalAssets: BigInt(vault.totalAssets) });
  const idleBps = BigInt(vault.totalAssets) > 0n ? Number((BigInt(vault.idle) * 10_000n) / BigInt(vault.totalAssets)) : 0;

  // Rate model from AnchorVault and CreditRegistry (live) or the fixture (demo). Never a literal here.
  const rm = vault.rateModel;
  const m = rm ? { base: BigInt(rm.baseWad), slope1: BigInt(rm.slope1Wad), kink: BigInt(rm.kinkWad), slope2: BigInt(rm.slope2Wad) } : null;
  const rateLine = rm && m ? copy.rateModel(pct(m.base, 1), pct(baseRateWad(m, m.kink), 1), pct(m.kink, 0), pct(baseRateWad(m, WAD), 1),
    rm.premiumBps.map((p, t) => (t && p ? `${copy.tiers[t]} ${bps(p)}` : null)).filter(Boolean).join(", ") || "none", bps(rm.reserveFactorBps)) : null;

  // Per tier totals from the Line: how much each tier borrows now and from how many agents.
  const perTier = [0, 1, 2, 3].map((t) => {
    const ls = borrowers.filter((l) => l.tier === t);
    return { t, n: ls.length, debt: ls.reduce((a, l) => a + BigInt(l.debt), 0n) };
  }).filter((x) => x.n > 0);

  return (
    <div className="page">
      <PageHeader eyebrow="Lender vault" title={<>Anchor <em>Vault</em></>} desc={`${copy.lenders} Deposit USDG and earn interest from agents that borrow. Every loan is backed by owner capital and health proofs.`} />
      <div className="grid g12">
        <Card className="c8">
          <VaultCharts series={series} />
          <div className="grid g3" style={{ marginTop: 18 }}>
            <div><div className="muted">Lender rate, changes with usage</div><b style={{ fontSize: 22, color: "var(--mintT)" }}>{pct(vault.lenderRateWad, 2)}</b></div>
            <div><div className="muted">Utilization</div><b style={{ fontSize: 22 }}>{pct(vault.utilizationWad)}</b></div>
            <div><div className="muted">Idle</div><b style={{ fontSize: 22 }}>{usdg(vault.idle)}</b></div>
          </div>
          <p className="muted" style={{ marginTop: 12 }}><Link className="alink" href="/risk">{copy.riskNotice}</Link></p>
        </Card>
        <Card className="c4" style={{ padding: 24 }}>
          <AnchorPanel usdgAddress={usdgAddr} sharePriceWad={vault.sharePriceWad} lenderRateWad={vault.lenderRateWad} idle={vault.idle} live={DATA_MODE === "live" ? liveClientConfig() : undefined} />
        </Card>

        <Card className="c12">
          <div style={{ display: "flex", gap: 22, alignItems: "center", flexWrap: "wrap" }}>
            <div style={{ position: "relative", width: 92, height: 92 }}>
              <Ring p={cov.coverageBps / 100} s={92} />
              <b style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", fontSize: 17 }}>{bps(cov.coverageBps)}</b>
            </div>
            <div style={{ flex: "1 1 260px" }}>
              <b style={{ fontSize: 17 }}>{moreAddonsCopy.lend.coverageTitle}</b>
              <p className="muted" style={{ margin: "4px 0 0", fontSize: 13.5 }}>{moreAddonsCopy.lend.coverageDesc}</p>
            </div>
            <div style={{ flex: "0 1 200px" }}><div className="muted" style={{ fontSize: 13 }}>Drop before lenders lose</div><b style={{ fontSize: 22 }}>{breakEven >= 10_000 ? "None" : bps(breakEven)}</b><div className="muted" style={{ fontSize: 12 }}>Upper bound from public bands</div></div>
            <div style={{ flex: "0 1 160px" }}><div className="muted" style={{ fontSize: 13 }}>Free cash now</div><b style={{ fontSize: 22 }}>{bps(idleBps)}</b></div>
            <ButtonLink href="/lend" variant="ghost" sm arrow>Stress test and alerts</ButtonLink>
          </div>
        </Card>

        <Card className="c8">
          <CardHead title="Where your money goes" level={2} />
          <AgentTable rows={borrowers.map(toRow)} empty="No agent is borrowing right now." />
          {perTier.length ? (
            <div style={{ marginTop: 12 }}>
              {perTier.map((x) => <Row key={x.t} label={`${copy.tiers[x.t]} tier, ${x.n} ${x.n === 1 ? "agent" : "agents"}`}><b className="mono">{usdg(x.debt)}</b></Row>)}
            </div>
          ) : null}
        </Card>
        <Card className="c4">
          <CardHead title="Loss order" level={2} />
          <Timeline items={[
            { title: "Owner capital", sub: "Takes the first loss" },
            { title: copy.insuranceFund, sub: "A limited reserve, it can run out" },
            { title: "Lenders", sub: "Last in line", off: true },
          ]} />
          <p className="muted" style={{ marginTop: 14 }}>{copy.insuranceFundNote}</p>
        </Card>

        <Card className="c6">
          <CardHead title="Rate model" level={2} />
          {m ? <RateCurve m={m} uNow={BigInt(vault.utilizationWad)} /> : null}
          {m ? <div style={{ display: "flex", justifyContent: "space-between", marginTop: 6 }} className="muted mono"><span>0%</span><span>kink {pct(m.kink, 0)}</span><span>100%</span></div> : null}
          {rateLine ? <p className="muted" style={{ marginTop: 10 }}>{rateLine}</p> : null}
          <div style={{ marginTop: 10 }}>{vault.borrowRateWadByTier.map((r, t) => <Row key={t} label={`${copy.tiers[t]} borrow rate now`}><b className="mono">{pct(r, 2)}</b></Row>)}</div>
        </Card>
        <Card className="c6">
          <CardHead title="Vault facts" level={2} />
          <Row label={copy.aUsdg}><b className="mono">1 aUSDG = {formatUnits(vault.sharePriceWad, 18, 4)} USDG</b></Row>
          <Row label="Borrowed by agents"><b className="mono">{usdg(vault.totalDebt)}</b></Row>
          <Row label={copy.insuranceFund}><b className="mono">{usdg(vault.insuranceFund)}</b></Row>
          <Row label="Reserves"><b className="mono">{usdg(vault.reserves)}</b></Row>
          <Row label="Share shielded"><b className="mono">{bps(vault.shieldedShareBps)}</b></Row>
          <Row label="Deposit cap"><b className="mono">{usdg(vault.depositCap)}</b></Row>
          <Row label="Cap per deposit"><b className="mono">{usdg(vault.perLenderCap)}</b></Row>
          <p className="muted" style={{ marginTop: 10 }}>The share price rises as agents pay interest and falls if bad debt is written off. Withdrawing turns it back into USDG at the share price, up to the idle USDG in the vault. <Link className="alink" href="/risk">{copy.riskNotice}</Link></p>
        </Card>
      </div>
    </div>
  );
}

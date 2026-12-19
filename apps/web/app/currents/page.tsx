import Link from "next/link";
import { moreAddonsCopy } from "@atreid/shared";
import { usdg, pct, bps, formatUnits } from "@/lib/format";
import { yieldRoute } from "@/components/addons/dataMore";
import { YieldPanel } from "@/components/addons/YieldPanel";
import { AddonHeader, NotHere, ContractLine, AddonFootnote, Kpi, panelConfig, when } from "@/components/addons/shell";
import { Card, CardHead, Timeline, Pill } from "@/components/ui/primitives";

export const metadata = { title: "Currents" };
export const dynamic = "force-dynamic";

const c = moreAddonsCopy.yieldRoute;
const W = 10n ** 18n;
const toPct = (wadV: string) => Number((BigInt(wadV) * 10_000n) / W) / 100;

/** Vault utilization on a 0 to 100% bar, with the router's low and high marks and the middle it never passes. */
function Band({ util, low, high }: { util: number; low: number; high: number }) {
  const mid = (low + high) / 2;
  const clamp = (x: number) => Math.max(0, Math.min(100, x));
  return (
    <figure style={{ margin: "8px 0 4px" }} aria-label={`Vault utilization ${util.toFixed(1)}%, band ${low}% to ${high}%`}>
      <div style={{ position: "relative", height: 34, borderRadius: 12, background: "var(--line)" }}>
        <div style={{ position: "absolute", left: `${clamp(low)}%`, width: `${clamp(high) - clamp(low)}%`, top: 0, bottom: 0, background: "var(--mintS)", borderRadius: 8 }} />
        <div style={{ position: "absolute", left: `${clamp(mid)}%`, top: 4, bottom: 4, borderLeft: "1px dashed var(--mintT)" }} />
        <div style={{ position: "absolute", left: `calc(${clamp(util)}% - 2px)`, top: -4, bottom: -4, width: 4, borderRadius: 4, background: "var(--ink)" }} />
      </div>
      <figcaption className="muted" style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginTop: 6 }}>
        <span>0%</span><span>Low {low}%</span><span>Middle {mid}%</span><span>High {high}%</span><span>100%</span>
      </figcaption>
    </figure>
  );
}

export default async function YieldPage() {
  const y = await yieldRoute();
  const live = await panelConfig(y.available);
  const total = BigInt(y.totalValue);
  const stratShare = total > 0n ? Number((BigInt(y.strategyValue) * 10_000n) / total) : 0;

  return (
    <div className="page">
      <AddonHeader eyebrow={c.eyebrow} title={c.title} desc={c.desc} />
      {!y.available ? <NotHere /> : (
        <div className="grid g12">
          <Card className="c8">
            <CardHead level={2} title="Where the router's money is">
              <Pill tone={y.mode === "hold" ? "mu" : y.mode === "out" ? "ok" : "wa"}>{c.modes[y.mode]}</Pill>
            </CardHead>
            <div className="grid g3">
              <Kpi label={c.inVault} value={usdg(y.anchorValue)} sub={`Earns ${pct(y.vaultLenderRateWad)} now`} />
              <Kpi label={c.inStrategy} value={usdg(y.strategyValue)} sub={`${bps(stratShare)} of the router, at most ${bps(y.maxStrategyBps)}`} />
              <Kpi label={c.liquidNow} value={usdg(y.liquidNow)} sub={`Total ${usdg(y.totalValue)}`} />
            </div>
            <h3 style={{ fontSize: 15, margin: "22px 0 4px", fontWeight: 600 }}>{c.band}</h3>
            <Band util={toPct(y.vaultUtilizationWad)} low={toPct(y.lowUtilWad)} high={toPct(y.highUtilWad)} />
            <p className="muted" style={{ fontSize: 13 }}>Vault utilization now: <b className="mono">{pct(y.vaultUtilizationWad)}</b>. Under the low mark there is room to route; above the high mark money comes back. A move out never pushes utilization past the middle.</p>
            <div className="grid g3" style={{ marginTop: 12 }}>
              <Kpi
                label={c.strategyRate}
                value={y.strategyReserve === "0" ? "0% now" : pct(y.strategyRateWad)}
                sub={y.strategyReserve === null ? y.strategyName : y.strategyReserve === "0" ? `${pct(y.strategyRateWad)} set rate, reserve empty` : `Paid from a reserve of ${usdg(y.strategyReserve, 2)}`}
              />
              <Kpi label="Router share price" value={formatUnits(y.sharePriceWad, 18, 4, true)} sub="USDG per share, started at 1" />
              <Kpi label="Last rebalance" value={y.lastRebalance ? when(y.lastRebalance).replace(" UTC", "") : "Never"} sub={y.lastRebalance ? "UTC" : undefined} />
            </div>
          </Card>
          <Card className="c4" style={{ padding: 24 }}>
            <YieldPanel y={y} live={live} />
            <p style={{ fontSize: 13, marginTop: 12 }}><Link className="alink" href="/risk">{c.risk}</Link></p>
          </Card>
          <Card className="c6">
            <CardHead level={2} title={c.howTitle} />
            <Timeline items={c.how.map((x) => ({ title: x }))} />
          </Card>
          <Card className="c6">
            <CardHead level={2} title="What it can and can't do" />
            <p className="muted" style={{ fontSize: 13.5 }}>{c.trust}</p>
            <p className="muted" style={{ fontSize: 13 }}>Cap on the router: {usdg(y.cap)}. Deposits also follow the Anchor Vault's own caps.</p>
            <AddonFootnote />
            <ContractLine address={y.address} chainId={y.chainId} />
            {y.strategyAddress ? <ContractLine address={y.strategyAddress} chainId={y.chainId} label="Strategy" /> : null}
          </Card>
        </div>
      )}
    </div>
  );
}

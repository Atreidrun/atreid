import Link from "next/link";
import { moreAddonsCopy } from "@atreid/shared";
import { usdg, usd, bps, formatUnits } from "@/lib/format";
import { hedge } from "@/components/addons/dataMore";
import { HedgePanel } from "@/components/addons/HedgePanel";
import { AddonHeader, NotHere, ContractLine, AddonFootnote, Kpi, panelConfig } from "@/components/addons/shell";
import { Card, CardHead, Timeline, Pill, Row, Empty, TokenTicker, Meter } from "@/components/ui/primitives";

export const metadata = { title: "Ebb" };
export const dynamic = "force-dynamic";

const c = moreAddonsCopy.hedge;
const shares = (v: string) => formatUnits(v, 18, 3);

export default async function HedgePage() {
  const h = await hedge();
  const live = await panelConfig(h.available);
  const pool = BigInt(h.poolAssets);
  const oiCap = (pool * 10n ** 12n * BigInt(h.maxOiBps)) / 10_000n;
  const usedPct = (n: string) => (oiCap > 0n ? Number((BigInt(n) * 100n) / oiCap) : 0);

  return (
    <div className="page">
      <AddonHeader eyebrow={c.eyebrow} title={c.title} desc={c.desc} />
      {!h.available ? <NotHere /> : (
        <div className="grid g12">
          <Card className="c8">
            <CardHead level={2} title="Markets">
              <Pill tone={h.tradable ? "ok" : "wa"}>{h.tradable ? "High tide: trading open" : "Low tide: trading paused"}</Pill>
            </CardHead>
            {h.markets.length === 0 ? <Empty>{c.noMarket}</Empty> : (
              <div className="tscroll stack-wrap">
                <table className="stack">
                  <thead><tr><th>Stock</th><th>Price</th><th>Longs</th><th>Shorts</th><th>Of the cap per side</th></tr></thead>
                  <tbody>
                    {h.markets.map((m) => (
                      <tr key={m.asset}>
                        <td className="s-main"><TokenTicker ticker={m.ticker} /> {m.stale ? <Pill tone="wa">Stale</Pill> : null}</td>
                        <td className="mono" data-label="Price">{usd(m.priceWad, 2)}</td>
                        <td className="mono" data-label="Longs">{shares(m.longSize)} <span className="muted">({usd(m.longNotional)})</span></td>
                        <td className="mono" data-label="Shorts">{shares(m.shortSize)} <span className="muted">({usd(m.shortNotional)})</span></td>
                        <td data-label="Of the cap per side">
                          <div style={{ display: "flex", gap: 6, alignItems: "center" }}><span className="muted" style={{ fontSize: 12, width: 34 }}>Long</span><Meter pct={usedPct(m.longNotional)} width={80} /></div>
                          <div style={{ display: "flex", gap: 6, alignItems: "center" }}><span className="muted" style={{ fontSize: 12, width: 34 }}>Short</span><Meter pct={usedPct(m.shortNotional)} width={80} /></div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="grid g4" style={{ marginTop: 18 }}>
              <Kpi label={c.pool} value={usdg(h.poolAssets)} sub={`Cap ${usdg(h.lpCap)}`} />
              <Kpi label={c.reserved} value={usdg(h.totalReserved)} />
              <Kpi label={c.free} value={usdg(h.freeLiquidity)} />
              <Kpi label={c.providerValue} value={usdg(h.lpValue)} />
            </div>
          </Card>
          <Card className="c4" style={{ padding: 24 }}>
            <HedgePanel h={h} live={live} />
            <p style={{ fontSize: 13, marginTop: 12 }}><Link className="alink" href="/risk">{c.risk}</Link></p>
          </Card>
          <Card className="c6">
            <CardHead level={2} title={c.howTitle} />
            <Timeline items={c.how.map((x) => ({ title: x }))} />
          </Card>
          <Card className="c6">
            <CardHead level={2} title="Terms" />
            <Row label={c.leverage}><b className="mono">{h.maxLeverage}x</b></Row>
            <Row label={c.fee}><b className="mono">{bps(h.feeBps)}</b></Row>
            <Row label={c.spread}><b className="mono">{bps(h.spreadBps)}</b></Row>
            <Row label={c.carry}><b className="mono">{bps(h.carryBps)}</b></Row>
            <Row label={c.maint}><b className="mono">{bps(h.maintBps)} of notional</b></Row>
            <Row label={c.gainCap}><b className="mono">{bps(h.profitCapBps)} of margin</b></Row>
            <Row label={c.oiCap}><b className="mono">{bps(h.maxOiBps)} of the pool</b></Row>
            <p className="muted" style={{ marginTop: 12, fontSize: 13.5 }}>{c.trust}</p>
            <AddonFootnote />
            <ContractLine address={h.address} chainId={h.chainId} />
          </Card>
        </div>
      )}
    </div>
  );
}

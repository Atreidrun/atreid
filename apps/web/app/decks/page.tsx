import Link from "next/link";
import { addonsCopy, copy } from "@atreid/shared";
import { DATA_MODE } from "@/lib/data";
import { liveClientConfig } from "@/lib/liveConfig";
import { usdg, pct, bps } from "@/lib/format";
import { EXPLORERS } from "@/components/lenderView";
import { tranches, usdgAddress } from "@/components/addons/data";
import { TranchePanel } from "@/components/addons/TranchePanel";
import { PageHeader, Card, CardHead, Row, Timeline, Meter } from "@/components/ui/primitives";

export const metadata = { title: "Decks" };
export const dynamic = "force-dynamic";

const c = addonsCopy.tranches;

export default async function TranchesPage() {
  const t = await tranches();
  const lc = DATA_MODE === "live" ? liveClientConfig() : null;
  const u = lc && t.available ? await usdgAddress() : null;
  const live = lc && u ? { chainId: lc.chainId, rpcUrl: lc.rpcUrl, explorer: EXPLORERS[lc.chainId] ?? "", usdg: u } : null;
  const total = BigInt(t.senior.value) + BigInt(t.junior.value);
  const floorPct = bps(t.minJuniorBps);
  const explorer = EXPLORERS[t.chainId] ?? "";

  return (
    <div className="page">
      <PageHeader eyebrow={c.eyebrow} title={<>{c.title}</>} desc={c.desc} extra={<span className="pill p-wa">{addonsCopy.addonTag}</span>} />
      {!t.available ? (
        <Card><p style={{ margin: 0 }}>{addonsCopy.notOnThisChain}</p><p className="muted">{addonsCopy.docsLead} <Link className="alink" href="/docs/addons">{addonsCopy.docsLink}</Link></p></Card>
      ) : (
        <div className="grid g12">
          <Card className="c8">
            <CardHead level={2} title="The vault, split in two" />
            <div className="grid g2">
              <div>
                <div className="eyebrow">{c.senior}</div>
                <div style={{ fontSize: 30, fontWeight: 500, letterSpacing: "-.03em" }}>{usdg(t.senior.value)}</div>
                <p className="muted" style={{ fontSize: 13.5 }}>{c.seniorWhat(pct(t.seniorRateWad, 1))}</p>
                <Row label={c.target}><b className="mono">{pct(t.seniorRateWad, 1)} a year, at most</b></Row>
                <Row label={c.cap}><b className="mono">{usdg(t.seniorCap)}</b></Row>
              </div>
              <div>
                <div className="eyebrow">{c.junior}</div>
                <div style={{ fontSize: 30, fontWeight: 500, letterSpacing: "-.03em" }}>{usdg(t.junior.value)}</div>
                <p className="muted" style={{ fontSize: 13.5 }}>{c.juniorWhat}</p>
                <Row label={c.vaultRate}><b className="mono">{pct(t.vaultLenderRateWad, 2)}</b></Row>
                <Row label={c.cap}><b className="mono">{usdg(t.juniorCap)}</b></Row>
              </div>
            </div>
            <div style={{ marginTop: 18 }}>
              <Row label={c.juniorShare}><b className="mono">{total === 0n ? "No deposits yet" : bps(t.juniorRatioBps)}</b></Row>
              <Meter pct={total === 0n ? 0 : Math.min(100, t.juniorRatioBps / 100)} />
              <p className="muted" style={{ fontSize: 13, marginTop: 8 }}>{c.floor(floorPct)}</p>
            </div>
          </Card>
          <Card className="c4" style={{ padding: 24 }}>
            <TranchePanel t={t} live={live} />
            <p style={{ fontSize: 13, marginTop: 12 }}><Link className="alink" href="/risk">{c.risk}</Link></p>
          </Card>

          <Card className="c6">
            <CardHead level={2} title={c.howTitle} />
            <Timeline items={c.how.map((x) => ({ title: x }))} />
          </Card>
          <Card className="c6">
            <CardHead level={2} title="Loss order inside the vault" />
            <Timeline items={[
              { title: "Owner capital", sub: "Takes the first loss on each Lease" },
              { title: copy.insuranceFund, sub: "A limited reserve, it can run out" },
              { title: `Then lenders: ${c.junior.toLowerCase()} first`, sub: "Junior absorbs losses until it is gone" },
              { title: c.senior, sub: "Last in line", off: true },
            ]} />
            <p className="muted" style={{ marginTop: 12, fontSize: 13.5 }}>{addonsCopy.separateContract} {addonsCopy.notAudited}</p>
            {t.address ? <p className="muted" style={{ fontSize: 13 }}>Contract: <a className="alink mono" style={{ wordBreak: "break-all" }} href={`${explorer}/address/${t.address}`} target="_blank" rel="noreferrer">{t.address}</a></p> : null}
          </Card>
        </div>
      )}
    </div>
  );
}

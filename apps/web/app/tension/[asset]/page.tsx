import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ADDRESSES, adviseLimits, displayName, displaySymbol, findToken, limitsNow, liquidationCapacityUsd, marketsCopy, profileFor, roundVolDailyBps, realizedVolDailyBps,
  slugOf, usableUsdgPool, CLASS_LABEL, WAD, type MarketToken,
} from "@atreid/shared";
import { data } from "@/lib/data";
import { pageNow } from "@/lib/page";
import { duration, usdg } from "@/lib/format";
import { universe, history, exitCosts, marketLive } from "@/components/market/data";
import { terminalData, watchlist } from "@/components/market/terminal";
import { logoFor } from "@/components/market/logos";
import { fmtPrice, fmtUsd, pctBps, StatusPill, ClassTag } from "@/components/market/ui";
import { Terminal } from "@/components/market/terminal/Terminal";
import { BandPill, Live, Pill, Row, Tag } from "@/components/ui/primitives";

const c = marketsCopy.terminal;
const MAINNET_EXPLORER = "https://robinhoodchain.blockscout.com";

export async function generateMetadata({ params }: { params: Promise<{ asset: string }> }) {
  const { asset } = await params;
  const t = findToken(await universe(), decodeURIComponent(asset));
  return { title: t ? `${displaySymbol(t)} terminal` : "Asset terminal" };
}

const CHECK_LABEL: Record<keyof MarketToken["checks"], string> = {
  officialSource: "Official address",
  feed: "Chainlink feed on Robinhood Chain",
  feedTier: "Feed risk tier low or medium",
  usdgPool: "USDG pool of 10,000 USD, fee under 1%",
  priceGap: "Pool price within 5% of the feed",
};
const short = (a: string) => `${a.slice(0, 8)}…${a.slice(-6)}`;

export default async function TerminalPage({ params }: { params: Promise<{ asset: string }> }) {
  const { asset } = await params;
  const u = await universe();
  const t = findToken(u, decodeURIComponent(asset));
  if (!t) notFound();
  const now = await pageNow();
  const d = await data();
  const [system, batches, line, epochs] = await Promise.all([d.system(), d.batches(), d.line({ graveyard: false }), d.epochs()]);
  const [initial, watch, series, costs] = await Promise.all([terminalData(t, "15m", null, now), watchlist(u, now), history(t, now), exitCosts(t)]);

  const profile = t.listed ? profileFor(t.class) : null;
  const marketOpen = system.session.state === "OPEN";
  const lim = profile ? limitsNow(profile, marketOpen) : null;
  const pool = usableUsdgPool(t);
  const feeBps = pool ? BigInt(pool.fee) / 100n : 0n;
  const pts = series.points;
  const dailyVol =
    pts.length < 2 ? 0
    : series.source === "feed" ? roundVolDailyBps(pts.map((x) => [Math.round(x.t / 1000), x.p]))
    : realizedVolDailyBps(pts.map((x) => x.p), Math.max(1, Math.round((pts.at(-1)!.t - pts[0].t) / 1000 / Math.max(1, pts.length - 1))));
  const advice = profile && pool && pts.length >= 2 && (t.class === "stock" || t.class === "etf" || t.class === "crypto") ? adviseLimits({ cls: t.class, dailyVolBps: dailyVol, depthUsd: BigInt(pool.depthUsd), feeBps }) : null;
  const sym = displaySymbol(t);
  const slotIdx = ADDRESSES[4663].assets.findIndex((a) => a.token.toLowerCase() === t.address.toLowerCase());
  const slot = t.listed && slotIdx >= 0 ? slotIdx + 1 : null;

  const flows = batches.filter((b) => b.status === "settled").flatMap((b) => b.flows.filter((f) => f.ticker === t.symbol).map((f) => ({ b, f }))).slice(0, 12);
  const myEpochs = epochs.filter((e) => e.triggerAsset === t.symbol).slice(0, 6);
  const working = line.filter((l) => l.status !== "revealed").sort((a, b) => ["slack", "taut", "strained", "snapped"].indexOf(b.band) - ["slack", "taut", "strained", "snapped"].indexOf(a.band)).slice(0, 8);
  const feedAt = initial.feed?.updatedAt ?? null;
  const feedAge = feedAt ? (marketLive() ? now : Date.parse(u.generatedAt)) - feedAt * 1000 : null;
  const feedStale = t.feed && feedAge !== null ? feedAge > t.feed.heartbeat * 1000 : false;
  const poolLabel = (p: MarketToken["pools"][number]) => `${sym} / ${p.quote} ${p.fee / 10_000}%`;

  const badges = (
    <>
      <ClassTag cls={t.class} />
      <StatusPill t={t} />
      {profile ? <Tag>{c.session[profile.session]}</Tag> : null}
      {marketLive() ? <Live>Mainnet live</Live> : <Tag>Snapshot, block {u.block.toLocaleString("en-US")}</Tag>}
    </>
  );
  const notes = (
    <>
      {t.class === "crypto" ? <p className="term-note ink" id="weekend"><b>Around the clock.</b> {c.weekendNote}</p> : null}
      {t.class === "meme" ? <p className="term-note" id="meme-note">{c.memeNote}</p> : null}
    </>
  );

  const panels = {
    pools: (
      <div className="tscroll">
        <table className="mini" aria-label="Pools">
          <thead><tr><th scope="col">Pool</th><th scope="col">Pair</th><th scope="col">Fee</th><th scope="col">Depth at snapshot</th><th scope="col">Price</th></tr></thead>
          <tbody>{t.pools.map((p) => (
            <tr key={p.pool}>
              <th scope="row" className="rowh mono"><a className="alink" href={`${MAINNET_EXPLORER}/address/${p.pool}`} target="_blank" rel="noopener noreferrer">{short(p.pool)}</a></th>
              <td>{sym} / {p.quote}</td>
              <td className="n mono">{p.fee / 10_000}%{p.fee >= 10_000 ? " (not usable)" : ""}</td>
              <td className="n mono">{fmtUsd(p.depthUsd)}</td>
              <td className="n mono">{fmtPrice(initial.pools.find((x) => x.address === p.pool)?.price ?? p.priceUsd)}</td>
            </tr>
          ))}</tbody>
        </table>
        <p className="muted tt-desc">{CLASS_LABEL[t.class]}. Depth counts both sides of each pool at the snapshot of block {u.block.toLocaleString("en-US")}; prices {marketLive() ? "are read live from each pool" : "are at the snapshot"}. ETH at {fmtPrice(u.ethUsd)} for WETH pairs. {BigInt(t.depthUsd) < 10_000n * WAD ? "Thin pools move on small trades." : ""}</p>
      </div>
    ),
    oracle: t.feed ? (
      <div className="tt-cols">
        <div>
          <Row label={c.priceFeed}><span className="mono">{t.feed.name}</span></Row>
          <Row label="Price"><b className="mono">{fmtPrice(initial.feed?.price ?? t.feed.answerUsd)}</b></Row>
          <Row label={marketLive() ? "Age, heartbeat" : "Age at snapshot, heartbeat"}><span className="mono">{feedAge !== null ? duration(feedAge) : "unknown"} · {t.feed.heartbeat / 3600}h {feedStale ? <Pill tone="wa">Stale</Pill> : null}</span></Row>
          <Row label="Deviation trigger"><span className="mono">{t.feed.deviationPct}%</span></Row>
          <Row label="Feed tier"><span className="mono">{t.feed.tier}</span></Row>
          <Row label={c.gap}><span className="mono">{initial.gapBps === null ? "n/a" : pctBps(initial.gapBps)}</span></Row>
          <Row label="Proxy"><a className="alink mono" href={`${MAINNET_EXPLORER}/address/${t.feed.proxy}`} target="_blank" rel="noopener noreferrer">{short(t.feed.proxy)}</a></Row>
          {pts.length >= 2 ? <Row label="Daily volatility"><span className="mono">{(dailyVol / 100).toFixed(2)}%</span></Row> : null}
        </div>
        <div>
          <h3 className="h3">{c.epochTitle}</h3>
          {myEpochs.length ? <ul>{myEpochs.map((e) => <li key={e.epoch} className="row"><span className="mono">#{e.epoch}</span><span className="muted">{e.openedAt.slice(0, 16).replace("T", " ")} UTC</span></li>)}</ul> : <p className="muted">None yet.</p>}
          <p className="muted tt-desc">Atreid prices every Lease with this feed. A move past the epoch trigger opens a new price epoch, and Leases with debt prove their health again.</p>
        </div>
      </div>
    ) : <p className="muted">No Chainlink feed on Robinhood Chain for this token. Without one it can't back credit on Atreid.</p>,
    liquidity: (
      <div className="tt-cols">
        <div>
          <p className="muted tt-desc">{c.liquidityDesc}</p>
          {pool ? (
            <>
              <table className="mini" aria-label="Exit cost by size">
                <thead><tr><th scope="col">Sell</th><th scope="col">Cost</th><th scope="col"><span className="sr-only">Bar</span></th></tr></thead>
                <tbody>{costs.map((x) => (
                  <tr key={x.sizeUsd.toString()}><th scope="row" className="rowh mono">{fmtUsd(x.sizeUsd)}</th><td className="n mono">{pctBps(x.costBps)}</td><td style={{ width: "50%" }}><span className="cost-bar" style={{ width: `${Math.min(100, Number(x.costBps) / 2)}%` }} data-over={x.costBps > 100n ? "1" : undefined} /></td></tr>
                ))}</tbody>
              </table>
              <Row label={c.capacity}><b className="mono">{fmtUsd(liquidationCapacityUsd(BigInt(pool.depthUsd), feeBps))}</b></Row>
              <p className="muted tt-desc">{costs[0]?.source === "quoter" ? c.liquidityQuoter : c.liquidityEstimate}</p>
            </>
          ) : <p className="muted">No USDG pool below the 1% fee tier.</p>}
        </div>
        {advice ? (
          <div>
            <h3 className="h3">{c.advisor} <Pill tone={advice.verdict === "within" ? "ok" : advice.verdict === "tight" ? "wa" : "ba"}>{c.verdict[advice.verdict]}</Pill></h3>
            <p className="muted tt-desc">{c.advisorDesc}</p>
            <Row label={`Worst move over ${advice.horizonDays < 1 ? `${advice.horizonDays * 24} hours` : `${advice.horizonDays} days`} (3σ × ${advice.tailMultiplier})`}><span className="mono">{pctBps(advice.moveBps)}</span></Row>
            <Row label="Exit cost of a full position"><span className="mono">{pctBps(advice.exitCostBps)}</span></Row>
            <Row label="Reel bonus and buffer"><span className="mono">{pctBps(profile!.reelBonusBps)} + {pctBps(advice.bufferBps)}</span></Row>
            <Row label="Highest threshold the model accepts"><b className="mono">{pctBps(advice.ltMaxBps)}</b></Row>
            <Row label="Profile threshold that must hold"><b className="mono">{pctBps(advice.profileLtBps)}</b></Row>
            <p className="muted tt-desc">A read on today&apos;s data, not a promise. The threshold itself only changes through the timelock.</p>
          </div>
        ) : null}
      </div>
    ),
    limits: (
      <div className="tt-cols">
        <div>
          {profile && lim ? (
            <>
              <Row label="Borrow limit (LTV) now"><b className="mono">{pctBps(lim.ltvBps)}</b></Row>
              <Row label="Liquidation threshold (LT) now"><b className="mono">{pctBps(lim.ltBps)}</b></Row>
              {profile.session === "market" ? <Row label="Market closed"><span className="mono">{pctBps(profile.ltvClosedBps)} / {pctBps(profile.ltClosedBps)}</span></Row> : null}
              <Row label="Reel bonus"><span className="mono">{pctBps(profile.reelBonusBps)}</span></Row>
              <Row label="Exposure cap per Lease"><span className="mono">{fmtUsd(profile.maxExposureUsd)}</span></Row>
              {slot ? <Row label="Atreid slot"><span className="mono">#{slot}</span></Row> : null}
            </>
          ) : <p className="muted">{c.notListed}</p>}
          <h3 className="h3" style={{ marginTop: 16 }}>{c.flowTitle}</h3>
          <p className="muted tt-desc">{c.flowDesc}</p>
          {flows.length ? (
            <ul>{flows.map(({ b, f }) => (
              <li key={b.batchId} className="row"><Link className="alink mono" href={`/batches#batch-${b.batchId}`}>Batch #{b.batchId}</Link><span className="mono">{BigInt(f.usdgIn) > 0n ? `buy ${usdg(f.usdgIn)}` : ""}{BigInt(f.usdgIn) > 0n && BigInt(f.assetIn) > 0n ? " · " : ""}{BigInt(f.assetIn) > 0n ? `sell ${fmtPrice(f.sellClearingWad)}` : ""}</span></li>
            ))}</ul>
          ) : <p className="muted">{c.flowNone}</p>}
        </div>
        <div>
          <h3 className="h3">{c.checksTitle}</h3>
          <ul className="checks">
            {(Object.keys(CHECK_LABEL) as (keyof MarketToken["checks"])[]).map((k) => {
              const v = t.checks[k];
              return <li key={k} className="row"><span>{CHECK_LABEL[k]}</span><Pill tone={v === null ? "mu" : v ? "ok" : "ba"}>{v === null ? "n/a" : v ? "Pass" : "Fail"}</Pill></li>;
            })}
          </ul>
          {!t.listed ? <p className="muted tt-desc">{t.listable ? marketsCopy.queue.ready : <>Missing: {t.missing.join(", ")}. <Link className="alink" href="/dock">Dock</Link></>}</p> : null}
        </div>
      </div>
    ),
    agents: (
      <>
        <p className="muted tt-desc">{c.agentsDesc} <Link className="alink" href="/line">The Line</Link></p>
        {working.length ? (
          <div className="tscroll">
            <table className="mini" aria-label="Working agents">
              <thead><tr><th scope="col">Agent</th><th scope="col">Band</th><th scope="col">Debt</th><th scope="col">Last proof</th></tr></thead>
              <tbody>{working.map((l) => (
                <tr key={l.leaseId}><th scope="row" className="rowh"><Link className="alink" href={`/agent/${l.leaseId}`}>{l.name}</Link></th><td><BandPill band={l.band} /></td><td className="n mono">{usdg(l.debt)}</td><td className="n mono">{l.lastProofAt ? `${duration(now - Date.parse(l.lastProofAt))} ago` : "none"}</td></tr>
              ))}</tbody>
            </table>
          </div>
        ) : <p className="muted">{c.agentsNone}</p>}
      </>
    ),
    info: (
      <div className="tt-cols">
        <div>
          <Row label={c.contract}><a className="alink mono" href={`${MAINNET_EXPLORER}/token/${t.address}`} target="_blank" rel="noopener noreferrer" title={t.address}>{short(t.address)}</a></Row>
          <Row label="Name"><span>{displayName(t)}</span></Row>
          <Row label={c.decimals}><span className="mono">{t.decimals}</span></Row>
          <Row label={c.classLabel}><span>{CLASS_LABEL[t.class]}</span></Row>
          {profile ? <Row label={c.hours}><span>{c.session[profile.session]}</span></Row> : null}
          <Row label="Network"><span>Robinhood Chain (4663)</span></Row>
        </div>
        <div>
          <p className="muted tt-desc">{t.officialSource ? <>{c.source}: {t.officialSource}</> : c.noSource}</p>
          <p className="muted tt-desc">The logo names the asset and belongs to its owner. Atreid is not affiliated with the issuer. Sources: Atreid&apos;s token logo list in the repository (public/tokens/SOURCES.md).</p>
        </div>
      </div>
    ),
  };

  return (
    <div className="page term-page">
      <nav aria-label="Breadcrumb" className="muted term-crumbs"><Link className="alink" href="/tension">Tension</Link> / <Link className="alink" href="/tension#markets">Markets</Link> / {sym}</nav>
      <Terminal
        asset={slugOf(t)}
        symbol={sym}
        name={displayName(t)}
        logo={logoFor(t.address)}
        address={t.address}
        explorer={MAINNET_EXPLORER}
        badges={badges}
        notes={notes}
        initial={initial}
        watch={watch}
        ticket={{
          symbol: sym,
          decimals: t.decimals,
          listed: !!(profile && lim && slot),
          slot,
          ltvBps: lim?.ltvBps ?? null,
          ltBps: lim?.ltBps ?? null,
          maxExposureUsd: profile ? profile.maxExposureUsd.toString() : null,
          route: pool ? `Uniswap v3 ${pool.fee / 10_000}%` : null,
        }}
        pools={t.pools.map((p) => ({ address: p.pool, label: poolLabel(p) }))}
        panels={panels}
      />
    </div>
  );
}

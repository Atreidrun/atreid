import Link from "next/link";
import { copy, marketsCopy, type MarketToken } from "@atreid/shared";
import { data } from "@/lib/data";
import { pageNow } from "@/lib/page";
import { usdg, pct, formatUnits, duration, short } from "@/lib/format";
import { tideState } from "@/components/frame";
import { EXPLORERS } from "@/components/lenderView";
import { universe, marketLive } from "@/components/market/data";
import { MarketTable } from "@/components/market/ui";
import { PageHeader, Card, CardHead, TideBars, weekTide, HealthBandScale, Pill, Live, Row, CodeBlock, Tag, TokenTicker } from "@/components/ui/primitives";

export const metadata = { title: "Tension" };

const PAUSE = { newLeases: "New Leases", newBorrows: "New borrowing", deposits: "Deposits" } as const;

const FILTERS = [["all", "All"], ["stock", "Stocks"], ["etf", "ETFs"], ["crypto", "Crypto"], ["meme", "Memecoins"]] as const;
const rank = (t: MarketToken) => (t.listed ? 0 : t.listable ? 1 : 2);

export default async function Tension({ searchParams }: { searchParams: Promise<{ class?: string }> }) {
  const sp = await searchParams;
  const cls = FILTERS.some(([k]) => k === sp.class) ? sp.class! : "all";
  const d = await data();
  const u = await universe();
  const markets = u.tokens
    .filter((t) => t.class !== "stable" && (cls === "all" || t.class === cls))
    .sort((a, b) => rank(a) - rank(b) || (BigInt(b.depthUsd) > BigInt(a.depthUsd) ? 1 : -1))
    .slice(0, cls === "all" ? 40 : 60);
  const counts2 = { listed: u.tokens.filter((t) => t.listed).length, crypto: u.tokens.filter((t) => t.listed && t.class === "crypto").length, queue: u.tokens.filter((t) => !t.listed && t.class !== "stable").length };
  const [system, prices, assets, vault, epochs, line] = await Promise.all([d.system(), d.prices(), d.assets(), d.vault(), d.epochs(), d.line({ graveyard: false })]);
  const now = await pageNow();
  const s = system.session;
  const t = tideState(system, now);
  const changeAt = s.state === "CLOSED" ? s.nextOpen : s.windowClose;
  const counts = { slack: 0, taut: 0, strained: 0, snapped: 0 };
  for (const l of line) counts[l.band]++;
  const soon = line.filter((l) => l.deadline && Date.parse(l.deadline) - now < 3_600_000);
  const pauses = Object.entries(system.pauses).filter(([, v]) => v).map(([k]) => PAUSE[k as keyof typeof PAUSE] ?? k);
  const live = system.dataMode === "live";
  const explorer = live ? EXPLORERS[system.chainId] : undefined;
  const lim = system.limits;
  const exposures = [...new Set(assets.filter((a) => a.ticker !== "USDG" && a.maxExposureUsd !== "0").map((a) => a.maxExposureUsd))];
  const reported = system.lantern.reported !== false;
  const hb = (sec: number) => (sec ? (sec % 3600 === 0 ? `${sec / 3600}h` : sec % 60 === 0 ? `${sec / 60}m` : `${sec}s`) : "fixed");

  return (
    <div className="page">
      <PageHeader eyebrow="Risk parameters" title={<><em>Tension</em> &amp; tide</>} desc="How Atreid measures each Lease's distance from its limit, and how that limit moves with the market." />
      <div className="grid g12">
        <Card variant="ink" className="c4" id="tide" style={{ overflow: "hidden" }}>
          <div className="eyebrow" style={{ color: "#8FA5AE" }}>Tide now</div>
          <div style={{ fontSize: 48, fontWeight: 500, letterSpacing: "-.04em", margin: "14px 0 4px" }}>
            {t.open ? "High" : "Low"} <span className="serif" style={{ fontStyle: "italic", color: "#6FE6CB" }}>tide</span>
          </div>
          <p className="muted">{changeAt ? <>Changes in <b className="mono" style={{ color: "#EAF4F1" }}>{duration(Date.parse(changeAt) - now)}</b></> : t.text}</p>
          <p className="muted" style={{ marginTop: 6 }}>{t.text}</p>
          <div style={{ marginTop: 22 }}><TideBars days={weekTide(now, t.open)} /></div>
          <p className="muted" style={{ marginTop: 14 }}>{copy.short.shortens} From two hours before the close, borrowing uses low tide limits. Liquidation limits tighten two hours after the close.</p>
        </Card>
        <Card className="c8" id="bands">
          <CardHead title="Health bands" level={2} />
          <HealthBandScale counts={counts} />
          <p className="muted" style={{ marginTop: 16 }}>Close to a deadline: {soon.map((l) => `${l.name} (${duration(Date.parse(l.deadline!) - now)})`).join(", ") || "none"}</p>
        </Card>

        <Card className="c12" id="markets">
          <CardHead title={marketsCopy.section.title} level={2}>{marketLive() ? <Live>Mainnet live</Live> : null}<Link className="alink" href="/dock">{marketsCopy.section.queue}</Link></CardHead>
          <p className="muted" style={{ marginBottom: 6 }}>{marketsCopy.section.desc} {counts2.listed} back credit on Atreid ({counts2.crypto} crypto, the rest Stock and ETF Tokens); {counts2.queue} more are in the listing queue.</p>
          <p className="muted" style={{ fontSize: 12.5, marginBottom: 12 }}>{marketLive() ? marketsCopy.section.live : marketsCopy.section.snapshot(u.block, u.generatedAt)}</p>
          <nav className="mkt-filter" aria-label="Filter markets by class">
            {FILTERS.map(([k, label]) => <Link key={k} href={k === "all" ? "/tension#markets" : `/tension?class=${k}#markets`} aria-current={cls === k ? "page" : undefined} scroll={false}>{label}</Link>)}
          </nav>
          {cls !== "all" ? <p className="muted" style={{ fontSize: 13, marginBottom: 8 }}>{marketsCopy.classes[cls as keyof typeof marketsCopy.classes]}</p> : null}
          <MarketTable tokens={markets} label={marketsCopy.section.title} />
        </Card>

        <Card className="c6">
          <CardHead title="Limits per asset" level={2} />
          <p className="muted" style={{ marginBottom: 10 }}>LTV is how much a Lease can borrow against an asset. LT is where its tension reaches 100%. High tide applies while the market is open, low tide around and after the close. Crypto keeps one set of limits around the clock.</p>
          <div className="tscroll stack-wrap">
            <table className="stack">
              <thead><tr><th>Asset</th><th>High tide LTV / LT</th><th>Low tide LTV / LT</th><th>Reel bonus</th></tr></thead>
              <tbody>{assets.map((a) => (
                <tr key={a.ticker}><td className="s-main"><TokenTicker ticker={a.ticker} /></td><td className="n" data-label="High tide LTV / LT">{a.high.ltvBps / 100}% <span style={{ color: "var(--mute)" }}>/ {a.high.ltBps / 100}%</span></td><td className="n" data-label="Low tide LTV / LT">{a.low.ltvBps / 100}% <span style={{ color: "var(--mute)" }}>/ {a.low.ltBps / 100}%</span></td><td className="n" data-label="Reel bonus">{a.ticker === "USDG" ? "none" : `${a.reelBonusBps / 100}%`}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </Card>
        <Card className="c6" id="prices">
          <CardHead title="Prices and heartbeat" level={2}>{live ? <Live warn={prices.some((p) => p.stale)}>{prices.some((p) => p.stale) ? "Some stale" : "Live"}</Live> : null}</CardHead>
          <p className="muted" style={{ fontSize: 12.5, marginBottom: 8 }}>{live ? "The prices this Atreid deployment uses, from its OracleRouter." : "Prices the Leases on the Line use. Markets above show mainnet prices."}</p>
          <div className="tscroll stack-wrap">
            <table className="stack">
              <thead><tr><th>Asset</th><th>Price</th><th>Age</th><th>Heartbeat</th><th>Status</th></tr></thead>
              <tbody>{prices.map((p) => (
                <tr key={p.ticker}><td className="s-main"><TokenTicker ticker={p.ticker} /></td><td className="n" data-label="Price">${formatUnits(p.priceWad, 18, 2, true)}</td><td className="n" data-label="Age">{duration(now - Date.parse(p.updatedAt))}</td><td className="n" data-label="Heartbeat">{hb(p.heartbeatSeconds)}</td><td data-label="Status"><Pill tone={p.stale ? "wa" : "ok"}>{p.stale ? "Stale" : "Fresh"}</Pill></td></tr>
              ))}</tbody>
            </table>
          </div>
        </Card>

        <Card className="c6" id="epochs">
          <CardHead title="Price epochs" level={2}><Tag>#{system.priceEpoch.id}</Tag></CardHead>
          <p className="muted" style={{ marginBottom: 10 }}>Current epoch opened {duration(now - Date.parse(system.priceEpoch.openedAt))} ago. A new one opens when a price moves 3% or the session changes. Crypto trades around the clock, so on mainnet an epoch can open on a weekend: Leases with debt then prove health again within 30 minutes.</p>
          <ul>{epochs.slice(0, 8).map((e) => <li key={e.epoch} className="row"><span className="mono">#{e.epoch} · {e.openedAt.slice(11, 16)} UTC</span><span className="muted">{e.reason}{e.triggerAsset ? ` (${e.triggerAsset})` : ""}</span></li>)}</ul>
        </Card>
        <Card className="c6" id="vault">
          <CardHead title="Vault and limits" level={2} />
          <Row label="Utilization"><b className="mono">{pct(vault.utilizationWad)}</b></Row>
          <Row label="Idle"><b className="mono">{usdg(vault.idle)}</b></Row>
          <Row label="Reserves"><b className="mono">{usdg(vault.reserves)}</b></Row>
          <Row label={copy.insuranceFund}><b className="mono">{usdg(vault.insuranceFund)}</b></Row>
          <Row label="Deposit cap"><b className="mono">{usdg(vault.depositCap)}</b></Row>
          <Row label="Cap per deposit"><b className="mono">{usdg(vault.perLenderCap)}</b></Row>
          {lim ? <Row label="Batch cap, per asset per batch"><b className="mono">${formatUnits(lim.maxBatchNotionalUsd, 18, 0)}</b></Row> : null}
          {exposures.length ? <Row label="Exposure cap, per asset per Lease"><b className="mono">{exposures.map((e) => `$${formatUnits(e, 18, 0)}`).join(" · ")}</b></Row> : null}
          {lim ? <Row label="Batch window"><b className="mono">{lim.batchSeconds} seconds</b></Row> : null}
          {lim ? <Row label="Credit line per tier"><b className="mono" style={{ textAlign: "right" }}>{lim.creditLineByTier.map((c, i) => `${copy.tiers[i]} ${i <= lim.maxReachableTier ? usdg(c) : copy.tierNotOpen}`).slice(1).join(" · ")}</b></Row> : null}
          <Row label="Pauses"><span>{pauses.length ? pauses.map((p) => <Pill key={p} tone="wa">{p}</Pill>) : <Pill tone="ok">none</Pill>}</span></Row>
          <p className="muted" style={{ marginTop: 10 }}>{copy.insuranceFundNote}</p>
        </Card>

        <Card className="c6" id="lantern">
          <CardHead title="Lantern" level={2}>{reported ? <Pill tone={system.lantern.online >= system.lantern.threshold ? "ok" : "wa"}>{system.lantern.online} of {system.lantern.members} online</Pill> : <Pill tone="mu">Not reported</Pill>}</CardHead>
          <Row label="Threshold"><b className="mono">{system.lantern.threshold} of {system.lantern.members}</b></Row>
          <Row label="Open requests"><b className="mono">{system.lantern.openRequests}</b></Row>
          {!reported ? <p className="muted" style={{ marginTop: 10 }}>Lantern members don&apos;t report their status to this site yet. A reveal still needs {system.lantern.threshold} of {system.lantern.members} shares, checked onchain.</p> : null}
        </Card>
        <Card className="c6" id="score">
          <CardHead title="Atreid Score" level={2} />
          <p className="muted" style={{ marginBottom: 12 }}>A tier proof shows only the target tier and the day it was made. Anyone can check it again:</p>
          <CodeBlock>pnpm --filter @atreid/prover verify-tier &lt;txHash&gt; --rpc &lt;url&gt;</CodeBlock>
        </Card>

        <Card className="c12" id="contracts">
          <CardHead title="Contracts" level={2} />
          <div className="grid g3">{Object.entries(system.contracts).map(([n, a]) => <Row key={n} label={n}>{explorer ? <a className="alink mono" href={`${explorer}/address/${a}`} target="_blank" rel="noopener noreferrer" title={a}>{short(a)}</a> : <span className="mono" title={a}>{short(a)}</span>}</Row>)}</div>
        </Card>
      </div>
    </div>
  );
}

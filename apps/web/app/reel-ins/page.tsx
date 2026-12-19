import Link from "next/link";
import { copy } from "@atreid/shared";
import { data } from "@/lib/data";
import { pageNow } from "@/lib/page";
import { formatUnits, short, bps } from "@/lib/format";
import { EXPLORERS } from "@/components/lenderView";
import { compact, ago } from "@/lib/view";
import { PageHeader, Stat, Card, AgentCell, BandPill, Pill, Tag, Empty, TokenTicker } from "@/components/ui/primitives";

export const metadata = { title: "Reel-ins" };

export default async function ReelIns({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const tab = (await searchParams).tab ?? "watch";
  const d = await data();
  const now = await pageNow();
  const [c, feed, line, assets, system] = await Promise.all([d.candidates(), d.reelIns(), d.line({ graveyard: true }), d.assets(), d.system()]);
  const asset = new Map(assets.map((a) => [a.ticker, a]));
  const explorer = system.dataMode === "live" ? EXPLORERS[system.chainId] : undefined;
  const seed = (id: string) => line.find((l) => l.leaseId === id)?.avatarSeed ?? id;
  const month = feed.filter((r) => now - Date.parse(r.ts) < 30 * 86_400_000);
  const repaid = compact(feed.reduce((a, r) => a + BigInt(r.repaid), 0n), 6);
  const bad = compact(feed.reduce((a, r) => a + BigInt(r.badDebt), 0n), 6);
  return (
    <div className="page">
      <PageHeader eyebrow="Liquidation record" title={<><em>Reel</em>-ins</>} desc={`${copy.reelers} When a Lease misses its proof deadline, Lantern reveals its keys and anyone can repay part of its debt for its collateral plus a bonus. Every row is public.`} />
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <Stat label="Reel-ins · 30 days" value={month.length} />
        <Stat label="Repaid" value={repaid.v} unit={repaid.unit} />
        <Stat label="Watching" value={c.watch.length} delta={`${c.lapsed.length} lapsed`} />
        <Stat label="Bad debt" value={bad.v} unit={bad.unit} />
      </div>
      <Card>
        <div className="ch" style={{ flexWrap: "wrap" }}>
          <nav className="seg" aria-label="Tabs">
            {[["watch", "Watch"], ["lapsed", "Lapsed"], ["feed", "Feed"]].map(([k, l]) => (
              <Link key={k} href={`?tab=${k}`} className={tab === k ? "on" : ""} aria-current={tab === k ? "page" : undefined}>{l}</Link>
            ))}
          </nav>
        </div>
        {tab === "watch" ? (c.watch.length ? (
          <div className="tscroll stack-wrap"><table className="stack">
            <thead><tr><th>Agent</th><th>Deadline</th><th>Health</th></tr></thead>
            <tbody>{c.watch.map((w) => <tr key={w.leaseId}><td className="s-main"><AgentCell name={w.name} sub={`Lease ${w.leaseId}`} seed={seed(w.leaseId)} href={`/agent/${w.leaseId}`} /></td><td className="n" data-label="Deadline">{w.minutesLeft}m left</td><td data-label="Health"><BandPill band={w.band} /></td></tr>)}</tbody>
          </table></div>
        ) : <Empty>No Lease is close to its deadline.</Empty>) : null}
        {tab === "lapsed" ? (c.lapsed.length ? (
          <div className="tscroll stack-wrap"><table className="stack">
            <thead><tr><th>Agent</th><th>Lantern shares</th><th>State</th></tr></thead>
            <tbody>{c.lapsed.map((w) => <tr key={w.leaseId}><td className="s-main"><AgentCell name={w.name} sub={`Lease ${w.leaseId}`} seed={seed(w.leaseId)} /></td><td className="n" data-label="Lantern shares">{w.sharesReceived} of {w.threshold}</td><td data-label="State">{w.revealed ? <Link className="btn sm" href={`/reel-ins/${w.leaseId}`}>Revealed, reel in →</Link> : <Pill tone="wa">Waiting for shares</Pill>}</td></tr>)}</tbody>
          </table></div>
        ) : <Empty>No lapsed Leases.</Empty>) : null}
        {tab === "feed" ? (feed.length ? (
          <div className="tscroll stack-wrap"><table className="stack">
            <thead><tr><th>When</th><th>Agent</th><th>Asset</th><th>Repaid, USDG</th><th>Seized</th><th>Bonus</th><th>Bad debt, USDG</th><th>Reeler</th><th>Tx</th></tr></thead>
            <tbody>{feed.map((r) => {
              const a = asset.get(r.ticker);
              return (
                <tr key={r.tx}>
                  <td className="muted" data-label="When">{ago(r.ts, now)}</td>
                  <td className="s-main" style={{ order: -1 }}><AgentCell name={r.name} sub={`Lease ${r.leaseId}`} seed={seed(r.leaseId)} href={`/agent/${r.leaseId}`} /></td>
                  <td data-label="Asset"><TokenTicker ticker={r.ticker} size={20} /></td>
                  <td className="n" data-label="Repaid, USDG">{formatUnits(r.repaid, 6, 2)}</td>
                  <td className="n" data-label="Seized">{BigInt(r.seized) > 0n ? `${formatUnits(r.seized, a?.decimals ?? 18, 4)} ${r.ticker}` : "none"}</td>
                  <td className="n" data-label="Bonus">{a && BigInt(r.seized) > 0n ? bps(a.reelBonusBps) : "none"}</td>
                  <td data-label="Bad debt, USDG"><Pill tone={r.badDebt === "0" ? "ok" : "ba"}>{formatUnits(r.badDebt, 6, 2)}</Pill></td>
                  <td className="mono muted" data-label="Reeler">{short(r.reeler)}</td>
                  <td data-label="Tx">{explorer ? <a className="alink mono" href={`${explorer}/tx/${r.tx}`} target="_blank" rel="noopener noreferrer">{short(r.tx)}</a> : <span className="mono muted">{short(r.tx)}</span>}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        ) : <Empty>No reel-ins yet.</Empty>) : null}
        {tab === "feed" && feed.length ? <p className="muted" style={{ marginTop: 12 }}>Repaid includes the Lease&apos;s own USDG, which repays first with no bonus. Bad debt is what was written off when a reel-in emptied the Lease.</p> : null}
      </Card>
    </div>
  );
}

import Link from "next/link";
import { notFound } from "next/navigation";
import { actionsCopy, copy, stormCopy, type LeaseDetail } from "@atreid/shared";
import { currentStormRatings } from "@/components/agentlayer/data";
import { when } from "@/components/agentlayer/shell";
import { data, DATA_MODE, ownerViewFor } from "@/lib/data";
import { liveClientConfig } from "@/lib/liveConfig";
import { pageNow } from "@/lib/page";
import { usdg, formatUnits, duration } from "@/lib/format";
import { compact, ago, proofStreak } from "@/lib/view";
import { RangeChart } from "@/components/ui/AgentTable";
import { ShareButtons } from "@/components/ui/Share";
import { IconHelp } from "@/components/ui/icons";
import { PrivatePanel, demoOwnerView } from "@/components/PrivatePanel";
import { OwnerGate } from "@/components/OwnerGate";
import { ViewKeyAuditor } from "@/components/ViewKeyAuditor";
import { Card, CardHead, Stat, Orb, orbIndex, BandPill, TierTag, Timeline, Veil, CodeBlock, Tip, ButtonLink } from "@/components/ui/primitives";

const KIND: Record<LeaseDetail["activity"][number]["kind"], string> = {
  health: "Health proof", borrow: "Borrowed", repay: "Repaid", writeoff: "Written off", tier: "Tier changed", reel: "Reeled in", withdraw: "Withdrawal", open: "Lease opened", cut: "Operator cut",
};
const BAND_TIP = "Health band: how close debt is to the Lease's limit, shown as a range. The exact figure stays private.";
const DAY = 86_400_000;
const L = copy.lease;
type Act = LeaseDetail["activity"][number];
/** A tier proof and the later apply are separate events; everything else has one label per kind. */
const label = (a: Act) => (a.kind === "tier" ? (a.detail.change === "proposed" ? L.tierProved : L.tierApplied) : KIND[a.kind]);
/** Activity time, always in UTC with the zone shown. */
const utc = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;

/** Running total of health proofs, the public record of this Lease (exact tension stays private). */
function proofSeries(l: LeaseDetail, now: number, days: number, buckets: number) {
  const size = (days * DAY) / buckets;
  const start = now - days * DAY;
  const pts = Array.from({ length: buckets }, () => 0);
  for (const p of l.healthProofs) {
    const t = Date.parse(p.ts);
    if (t < start || t > now) continue;
    pts[Math.min(buckets - 1, Math.floor((t - start) / size))]++;
  }
  for (let i = 1; i < buckets; i++) pts[i] += pts[i - 1]; // running total: the record grows with every proof
  const fmt = (t: number) => new Date(t).toISOString().slice(5, 10);
  const ticks = [0, 1, 2, 3].map((i) => fmt(start + (i * days * DAY) / 3));
  return { pts, ticks, headline: <div className="muted">{l.healthProofs.filter((p) => Date.parse(p.ts) >= start).length} proofs in {days} days</div> };
}

export async function generateMetadata({ params }: { params: Promise<{ lease: string }> }) {
  const l = await (await data()).lease((await params).lease);
  if (!l) return { title: "Not found" };
  const title = `${l.name}, ${copy.bands[l.band]} on the Line`;
  const description = `${l.name} is a ${copy.tiers[l.tier]} tier agent on Atreid with a score of ${l.scoreRange}. ${l.revealed ? actionsCopy.agent.revealedDesc : actionsCopy.agent.hiddenDesc}`;
  const images = [{ url: `/api/og/agent/${l.leaseId}`, width: 1200, height: 630, alt: title }];
  return { title, description, openGraph: { title, description, images }, twitter: { card: "summary_large_image", title, description, images } };
}

export default async function AgentPage({ params, searchParams }: { params: Promise<{ lease: string }>; searchParams: Promise<{ demoOwner?: string }> }) {
  const { lease } = await params;
  const sp = await searchParams;
  const d = await data();
  const l = await d.lease(lease);
  if (!l) notFound();
  const now = await pageNow();
  const demoView = ownerViewFor(l.name);
  const storm = (await currentStormRatings(now))[l.leaseId];
  const owner = sp.demoOwner === l.name && demoView ? demoOwnerView(l, demoView, (await d.system()).session.state !== "CLOSED") : null;
  const assets = (await d.assets()).map((a) => ({ slot: a.slot, ticker: a.ticker, decimals: a.decimals }));
  const live = DATA_MODE === "live" ? liveClientConfig() : null;
  // The verifier checks a proveTier transaction: the tier proposal, not the later apply.
  const tierTx = [...l.activity].reverse().find((a) => a.kind === "tier" && a.detail.change === "proposed")?.tx ?? null;
  const status = l.status.charAt(0).toUpperCase() + l.status.slice(1);
  const debt = compact(l.debt, 6);
  const line = compact(l.creditLine, 6);
  const acts = [...l.activity].reverse();
  const streak = proofStreak(l.healthProofs, now);
  const lapsed = l.status === "revealed" || l.status === "lapsed";
  const proofNote = l.deadline ? L.nextDue(duration(Date.parse(l.deadline) - now)) : lapsed ? L.lapsedNoDeadline : l.status === "retired" ? L.retiredNoDeadline : L.noDeadline;
  const dec = new Map(assets.map((a) => [a.ticker, a.decimals]));
  const amount = (raw: string, ticker: string) => `${formatUnits(raw, dec.get(ticker) ?? (ticker === "USDG" ? 6 : 18), ticker === "USDG" ? 2 : 4)} ${ticker}`;
  const tl = acts.slice(0, 4).map((a, i, arr) => ({
    title: label(a),
    sub: `${ago(a.ts, now)} · block ${formatUnits(a.block, 0)}`,
    off: i === arr.length - 1 && a.kind === "open",
  }));

  return (
    <div className="page">
      {l.graveyardReason ? <div style={{ marginTop: 18 }}><IconHelp icon="stone" warn>In the Wrecks: <b>{l.graveyardReason}</b></IconHelp></div> : null}
      {l.revealed ? <div style={{ marginTop: 12 }}><IconHelp icon="veil" warn>{copy.veilLifted(l.revealed.revealedAt.slice(0, 10))}</IconHelp></div> : null}

      <Card style={{ margin: "18px 0 16px", padding: 28, overflow: "hidden" }}>
        <div aria-hidden style={{ position: "absolute", right: -60, top: -80, width: 340, height: 340, borderRadius: "50%", background: "radial-gradient(circle,rgba(111,230,203,.35),transparent 65%)" }} />
        <div style={{ display: "flex", gap: 20, alignItems: "center", flexWrap: "wrap", position: "relative" }}>
          <Orb i={orbIndex(l.avatarSeed)} size={72} name={l.name} logo={l.logo} />
          <div style={{ flex: 1, minWidth: 220 }}>
            <div className="eyebrow">Lease {l.leaseId} · {status}</div>
            <h1 style={{ fontSize: 44, fontWeight: 500, letterSpacing: "-.035em", marginTop: 6 }}>{l.name}</h1>
            <p className="muted">{l.tagline ? `${l.tagline} · ` : ""}opened {duration(now - Date.parse(l.createdAt))} ago{l.url ? <> · <a className="alink" href={l.url} rel="noopener noreferrer" target="_blank">{l.url.replace(/^https:\/\//, "")}</a></> : null}</p>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <BandPill band={l.band} />
            <TierTag tier={l.tier} />
            {storm ? <Link href="/pilot#storms" className="tag" title={stormCopy.markTip(storm.level, when(storm.provenAt))}>{stormCopy.mark(storm.level)}, as of {when(storm.provenAt)}</Link> : null}
            <ButtonLink href="#verify" sm>Verify tier</ButtonLink>
            <ShareButtons path={`/agent/${l.leaseId}`} text={actionsCopy.agent.shareText(l.name, copy.tiers[l.tier], copy.bands[l.band], l.scoreRange) + (streak > 1 ? actionsCopy.agent.shareStreak(streak) : "")} card={`/api/og/agent/${l.leaseId}`} />
          </div>
        </div>
      </Card>

      <div className="grid g4" style={{ marginBottom: 16 }}>
        <Stat label={<Tip tip={BAND_TIP}>Health band</Tip>} value={copy.bands[l.band]} delta={copy.bandRanges[l.band]} />
        <Stat label="Debt" value={debt.v} unit={debt.unit} />
        <Stat label="Credit line" value={line.v} unit={line.unit} />
        <Stat label="Score" value={l.scoreRange} delta={`${l.lapses} ${l.lapses === 1 ? "lapse" : "lapses"} · ${L.streak(streak)}`} />
      </div>

      <div className="grid g12">
        <Card className="c8">
          <RangeChart id="ag" h={200} label="Health proofs" initial="7d" head={<h3 style={{ fontSize: 15, fontWeight: 600 }}>Proofs over time</h3>}
            series={{ "7d": proofSeries(l, now, 7, 14), "30d": proofSeries(l, now, 30, 30), "90d": proofSeries(l, now, 90, 45) }} />
        </Card>
        <Card className="c4">
          <CardHead title="Proof timeline" />
          {tl.length ? <Timeline items={tl} /> : <p className="muted">No activity yet.</p>}
          <p className="muted" style={{ marginTop: 14 }}>{L.lastProof(ago(l.lastProofAt, now))} · {proofNote}</p>
        </Card>

        <Card className="c6">
          <CardHead title="Activity" />
          {l.revealed
            ? <IconHelp icon="veil">{L.revealedActivity}</IconHelp>
            : <Veil minHeight={130} label="No trades here, by design" lines={acts.slice(0, 3).map((a) => `${label(a).toUpperCase()} · ${utc(a.ts)}`).concat(["TRADE ••• · TRADE •••"])} />}
          {acts.length ? (
            <ul style={{ marginTop: 14 }}>
              {acts.slice(0, 6).map((a, i) => (
                <li key={i} className="row"><span>{label(a)}</span><span className="mono muted">{utc(a.ts)}</span></li>
              ))}
            </ul>
          ) : null}
        </Card>
        <Card className="c6" id="verify">
          <CardHead title="Verify it yourself" />
          {tierTx ? (
            <>
              <p className="muted" style={{ marginBottom: 12 }}>{actionsCopy.agent.verifyIntro}</p>
              <CodeBlock>{`pnpm --filter @atreid/prover verify-tier ${tierTx} --rpc ${live?.rpcUrl ?? "<rpc url>"}`}</CodeBlock>
            </>
          ) : <p className="muted">{actionsCopy.agent.verifyNone}</p>}
          <p className="muted" style={{ marginTop: 12 }}>{l.revealed ? actionsCopy.agent.revealedPanel : actionsCopy.agent.hiddenPanel} <Link className="alink" href="/privacy">How Veil works</Link></p>
        </Card>

        <Card className="c12" label="Private panel">
          {owner ? (
            <PrivatePanel v={owner} assets={assets} now={now} />
          ) : live ? (
            <>
              <CardHead title={actionsCopy.owner.panel} />
              <OwnerGate leaseId={l.leaseId} cfg={live} assets={assets} />
            </>
          ) : (
            <>
              <CardHead title={actionsCopy.owner.panel} />
              <p className="muted">{actionsCopy.owner.demoGate}</p>
              {demoView ? <ButtonLink href={`/agent/${l.leaseId}?demoOwner=${encodeURIComponent(l.name)}`} sm style={{ marginTop: 12 }}>{actionsCopy.owner.demoGateLink}</ButtonLink> : null}
            </>
          )}
        </Card>

        {l.revealed ? null : (
          <Card className="c12" label={actionsCopy.auditor.title}>
            <CardHead title={actionsCopy.auditor.title} />
            <ViewKeyAuditor leaseId={l.leaseId} cfg={live} assets={assets} />
          </Card>
        )}

        {l.revealed ? (
          <Card className="c12">
            <CardHead title={L.historyTitle} />
            <p className="muted" style={{ marginBottom: 10 }}>{L.holdingsNow}: <span className="mono">{l.revealed.holdings.map((h) => amount(h.amount, h.ticker)).join(" · ")}</span></p>
            <div className="tscroll stack-wrap">
              <table className="stack">
                <thead><tr><th>Date</th><th>{L.sold}</th><th>{L.bought}</th></tr></thead>
                <tbody>{l.revealed.trades.map((t, i) => <tr key={i}><td className="n s-main">{t.ts.slice(0, 10)}</td><td className="n" data-label={L.sold}>{amount(t.amountIn, t.assetIn)}</td><td className="n" data-label={L.bought}>{amount(t.amountOut, t.assetOut)}</td></tr>)}</tbody>
              </table>
            </div>
          </Card>
        ) : null}
      </div>
      <p className="muted" style={{ marginTop: 16 }}>Debt {usdg(l.debt)} of a {usdg(l.creditLine)} line</p>
    </div>
  );
}

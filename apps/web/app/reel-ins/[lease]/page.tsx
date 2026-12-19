import Link from "next/link";
import { notFound } from "next/navigation";
import { ASSET_SLOTS, copy } from "@atreid/shared";
import { data, DATA_MODE } from "@/lib/data";
import { liveClientConfig } from "@/lib/liveConfig";
import { pageNow } from "@/lib/page";
import { reelState, type ReelInput } from "@/lib/reel";
import { usdg, formatUnits, pct } from "@/lib/format";
import { ReelPanel, type ReelInputStr } from "@/components/ReelPanel";
import { PageHeader, Card, CardHead, Stat, Row, TokenTicker, ButtonLink, Empty } from "@/components/ui/primitives";

export const metadata = { title: "Reel in" };

// Preview only, from docs/05 section 6.1. The browser reads the live values from RiskEngine before it builds the proof.
const START = { closeFactorBps: 5_000n, fullCloseTensionWad: 105n * 10n ** 16n, dustUsd: 10n * 10n ** 18n };
const GRACE_MS = 2 * 3_600_000;

export default async function ReelLease({ params }: { params: Promise<{ lease: string }> }) {
  const { lease } = await params;
  const d = await data();
  const l = await d.lease(lease);
  if (!l) notFound();
  if (!l.revealed) {
    return (
      <div className="page">
        <PageHeader eyebrow={`Lease ${l.leaseId} · ${l.status}`} title={<>Reel in <em>{l.name}</em></>} desc="A Lease can be reeled in once it lapses and Lantern reveals its keys." />
        <Card><Empty>This Lease is not revealed, so there is nothing to reel in yet.<br /><Link className="alink" href="/reel-ins?tab=lapsed">See lapsed Leases</Link> · <Link className="alink" href={`/agent/${l.leaseId}`}>Agent page</Link></Empty></Card>
      </div>
    );
  }
  const [assets, epochs, system] = await Promise.all([d.assets(), d.epochs(), d.system()]);
  const now = await pageNow();
  const epoch = epochs.find((e) => e.epoch === system.priceEpoch.id) ?? epochs.reduce((a, b) => (b.epoch > a.epoch ? b : a), epochs[0]);

  // Revealed holdings are public after the reveal. Liquidation uses low tide limits only after the grace period.
  const s = system.session;
  const lowTide = s.calendarStale || (s.state === "CLOSED" && !!s.closedSince && now - Date.parse(s.closedSince) >= GRACE_MS);
  const slotOf = new Map(assets.map((a) => [a.ticker, a]));
  const pad = <V,>(f: (slot: number) => V) => Array.from({ length: ASSET_SLOTS }, (_, slot) => f(slot));
  const bySlot = new Map(assets.map((a) => [a.slot, a]));
  const balances = pad(() => 0n);
  for (const h of l.revealed.holdings) {
    const a = slotOf.get(h.ticker);
    if (a) balances[a.slot] = BigInt(h.amount);
  }
  const input: ReelInput = {
    debt: BigInt(l.debt), balances, prices: pad((slot) => BigInt(epoch?.prices[slot] ?? "0")), decimals: pad((slot) => bySlot.get(slot)?.decimals ?? 18),
    ltBps: pad((slot) => { const a = bySlot.get(slot); return BigInt(!a ? 0 : !a.enabled || lowTide ? a.low.ltBps : a.high.ltBps); }),
    bonusBps: pad((slot) => BigInt(bySlot.get(slot)?.reelBonusBps ?? 0)), ...START,
  };
  const st = reelState(input);
  const str: ReelInputStr = {
    debt: String(input.debt), balances: input.balances.map(String), prices: input.prices.map(String), decimals: input.decimals, ltBps: input.ltBps.map(String), bonusBps: input.bonusBps.map(String),
    closeFactorBps: String(input.closeFactorBps), fullCloseTensionWad: String(input.fullCloseTensionWad), dustUsd: String(input.dustUsd),
  };
  const live = DATA_MODE === "live" ? liveClientConfig() : null;

  return (
    <div className="page">
      <PageHeader eyebrow={`Lease ${l.leaseId} · revealed`} title={<>Reel in <em>{l.name}</em></>} desc={`${copy.veilLifted(l.revealed.revealedAt.slice(0, 10))} Anyone can repay part of its debt and take collateral with a bonus.`} />
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <Stat label="Debt" value={usdg(l.debt)} />
        <Stat label="Tension now" value={pct(st.tensionNow)} />
        <Stat label="Max repay" value={usdg(st.maxRepay)} delta={st.fullClose ? "Whole debt" : "Half the debt after its own USDG"} />
        <Stat label="Assets held" value={l.revealed.holdings.filter((h) => h.amount !== "0").length} />
      </div>
      <div className="grid g12">
        <Card className="c5">
          <CardHead title="Revealed holdings" />
          {l.revealed.holdings.map((h) => (
            <Row key={h.ticker} label={<TokenTicker ticker={h.ticker} size={20} />}><b className="mono">{formatUnits(h.amount, slotOf.get(h.ticker)?.decimals ?? 18, 4)}</b></Row>
          ))}
          <p className="muted" style={{ marginTop: 12 }}>From the Lease&apos;s latest note, read with the keys Lantern published. <Link className="alink" href={`/agent/${l.leaseId}`}>Full history</Link></p>
        </Card>
        <Card className="c7">
          <CardHead title="Reel in" />
          <ReelPanel leaseId={l.leaseId} tickers={pad((slot) => bySlot.get(slot)?.ticker ?? `Slot ${slot}`)} input={str} live={live ? { chainId: live.chainId, rpcUrl: live.rpcUrl, contracts: live.contracts } : null} />
        </Card>
      </div>
      <div style={{ marginTop: 16 }}><ButtonLink href="/reel-ins?tab=feed" variant="ghost" sm>Every reel-in</ButtonLink></div>
    </div>
  );
}

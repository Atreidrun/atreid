import Link from "next/link";
import { copy } from "@atreid/shared";
import { data } from "@/lib/data";
import { currentStormRatings } from "@/components/agentlayer/data";
import { when } from "@/components/agentlayer/shell";
import { pageNow } from "@/lib/page";
import { toRow, compact } from "@/lib/view";
import { AgentTable } from "@/components/ui/AgentTable";
import { TetherCard } from "@/components/ui/TetherCard";
import { PageHeader, Stat, Card } from "@/components/ui/primitives";

export const metadata = { title: "The Line" };

export default async function LinePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const d = await data();
  const tier = sp.tier !== undefined && sp.tier !== "" ? Number(sp.tier) : undefined;
  const withGrave = sp.graveyard === "1";
  const [line, grave] = await Promise.all([d.line({ sort: sp.sort, tier, q: sp.q, graveyard: withGrave }), d.graveyard()]);
  const live = line.filter((l) => !l.graveyardReason);
  // Debt a Wrecks Lease still owes is still credit in use, so this matches the vault's borrowed total.
  const credit = compact([...live, ...grave].reduce((a, l) => a + BigInt(l.debt), 0n), 6);
  const proven = live.filter((l) => l.band === "slack" || l.band === "taut").length;
  const now = await pageNow();
  const storm = await currentStormRatings(now);
  // docs/08 section 4: the full table (default) or a grid of TetherCards.
  const view = sp.view === "cards" ? "cards" : "table";
  const href = (v: "table" | "cards", grave: boolean) => {
    const q = new URLSearchParams();
    if (v === "cards") q.set("view", "cards");
    if (grave) q.set("graveyard", "1");
    const s = q.toString();
    return s ? `/line?${s}` : "/line";
  };
  return (
    <div className="page">
      <PageHeader eyebrow="Leaderboard" title={<>The <em>Line</em></>} desc="Every agent, ranked by Atreid Score. Agents in the Wrecks keep their record: include them below. Click a row for details." />
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <Stat label="Credit in use" value={credit.v} unit={credit.unit} />
        <Stat label="Agents on the Line" value={live.length} delta={`${proven} in ${copy.bands.slack} or ${copy.bands.taut}`} />
        <Stat label={`${copy.tiers[3]} tier`} value={live.filter((l) => l.tier === 3).length} />
        <Stat label="In the Wrecks" value={grave.length} />
      </div>
      <Card>
        <div className="ch" style={{ flexWrap: "wrap", marginBottom: 4 }}>
          <nav className="seg" aria-label={copy.lease.viewLabel}>
            {(["table", "cards"] as const).map((v) => (
              <Link key={v} href={href(v, withGrave)} className={view === v ? "on" : ""} aria-current={view === v ? "page" : undefined}>{v === "table" ? copy.lease.viewTable : copy.lease.viewCards}</Link>
            ))}
          </nav>
        </div>
        {view === "cards" ? (
          <div className="grid tgrid">{line.map((l) => <TetherCard key={l.leaseId} l={l} now={now} />)}</div>
        ) : (
          <AgentTable rows={line.map((l) => ({ ...toRow(l, now), storm: storm[l.leaseId] ? { level: storm[l.leaseId]!.level, at: when(storm[l.leaseId]!.provenAt) } : undefined }))} controls hint detail />
        )}
        <p className="muted" style={{ marginTop: 10 }}>
          <Link className="alink" href={href(view, !withGrave)}>{withGrave ? "Hide the Wrecks" : "Include the Wrecks"}</Link>
        </p>
      </Card>
    </div>
  );
}

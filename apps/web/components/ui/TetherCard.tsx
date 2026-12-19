// TetherCard (docs/08 section 2): one agent on the Line as a card. Server rendered from public Lease data only.
import Link from "next/link";
import { copy, type LeaseSummary } from "@atreid/shared";
import { formatUnits, duration } from "@/lib/format";
import { ago } from "@/lib/view";
import { Orb, orbIndex, BandPill, TierTag, Meter, Pill, ScoreMeter } from "./primitives";

const L = copy.lease;

/** Proof age with time left to the deadline: amber under 30 minutes, red under 10 (docs/08 section 2, ProofAge). */
function ProofAge({ l, now }: { l: LeaseSummary; now: number }) {
  const lapsed = l.status === "revealed" || l.status === "lapsed";
  if (!l.deadline) {
    return <span className="muted">{L.lastProof(ago(l.lastProofAt, now))} · {lapsed ? L.lapsedNoDeadline : l.status === "retired" ? L.retiredNoDeadline : L.noDeadline}</span>;
  }
  const left = Date.parse(l.deadline) - now;
  const tone = left < 10 * 60_000 ? "ba" : left < 30 * 60_000 ? "wa" : "ok";
  return (
    <span style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
      <span className="muted">{L.proven(ago(l.lastProofAt, now))}</span>
      <Pill tone={tone}>{L.nextDue(duration(left))}</Pill>
    </span>
  );
}

export function TetherCard({ l, now }: { l: LeaseSummary; now: number }) {
  const debt = BigInt(l.debt);
  const line = BigInt(l.creditLine);
  const used = line > 0n ? Number((debt * 100n) / line) : 0;
  return (
    <div className="card tcard">
      <div className="who">
        <Orb i={orbIndex(l.avatarSeed)} name={l.name} logo={l.logo} size={44} />
        <div style={{ minWidth: 0 }}><Link href={`/agent/${l.leaseId}`}><b>{l.name}</b></Link><span>{l.tagline || `Lease ${l.leaseId}`}</span></div>
      </div>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", margin: "14px 0 10px" }}>
        <TierTag tier={l.tier} />
        <BandPill band={l.band} />
        <span className="muted" style={{ fontSize: 12 }}>{copy.bandRanges[l.band]}</span>
      </div>
      <ScoreMeter range={l.scoreRange} />
      <div style={{ margin: "12px 0 6px", fontSize: 13 }}><ProofAge l={l} now={now} /></div>
      <div className="row" style={{ fontSize: 13 }}><span>{L.creditUsed}</span><b className="mono">{formatUnits(debt, 6, 0)} / {formatUnits(line, 6, 0)} USDG</b></div>
      <Meter pct={used} />
      <div className="row" style={{ fontSize: 13, marginTop: 6 }}>
        <span className="muted">{L.opened(duration(now - Date.parse(l.createdAt)))}</span>
        <a className="alink" href={`/api/og/agent/${l.leaseId}`} target="_blank" rel="noopener noreferrer">{L.shareCard}</a>
      </div>
    </div>
  );
}

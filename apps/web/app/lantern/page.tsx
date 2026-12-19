import Link from "next/link";
import { moreAddonsCopy } from "@atreid/shared";
import { usdg, bps, short } from "@/lib/format";
import { lanternStake } from "@/components/addons/dataMore";
import { LanternPanel } from "@/components/addons/LanternPanel";
import { AddonHeader, NotHere, ContractLine, AddonFootnote, Kpi, panelConfig, days } from "@/components/addons/shell";
import { EXPLORERS } from "@/components/lenderView";
import { Card, CardHead, Timeline, Meter, Pill } from "@/components/ui/primitives";

export const metadata = { title: "Lantern" };
export const dynamic = "force-dynamic";

const c = moreAddonsCopy.lantern;

export default async function LanternPage() {
  const l = await lanternStake();
  const live = await panelConfig(l.available);
  const cap = BigInt(l.maxStakePerMember);
  const explorer = EXPLORERS[l.chainId] ?? "";
  const slashedAll = l.members.reduce((s, m) => s + BigInt(m.slashed), 0n);
  const faults = l.members.reduce((s, m) => s + m.faults, 0);

  return (
    <div className="page">
      <AddonHeader eyebrow={c.eyebrow} title={c.title} desc={c.desc} />
      {!l.available ? <NotHere /> : (
        <div className="grid g12">
          <Card className="c8">
            <CardHead level={2} title={`Members: any ${l.threshold} of ${l.members.length} unlock a lapsed Lease`} />
            <div className="tscroll stack-wrap">
              <table className="stack">
                <thead><tr><th>{c.member}</th><th>{c.staked}</th><th>{c.stakers}</th><th>{c.faults}</th><th>{c.slashed}</th><th>{c.rewarded}</th></tr></thead>
                <tbody>
                  {l.members.map((m) => (
                    <tr key={m.index}>
                      <td className="s-main">
                        <b>Member {m.index + 1}</b>{" "}
                        {explorer && live ? <a className="alink mono" href={`${explorer}/address/${m.account}`} target="_blank" rel="noreferrer">{short(m.account)}</a> : <span className="mono muted">{short(m.account)}</span>}
                      </td>
                      <td data-label={c.staked}><span className="mono">{usdg(m.assets)}</span><Meter pct={cap > 0n ? Number((BigInt(m.assets) * 100n) / cap) : 0} width={80} /></td>
                      <td className="mono" data-label={c.stakers}>{m.stakers}</td>
                      <td data-label={c.faults}>{m.faults ? <Pill tone="wa">{m.faults}</Pill> : <span className="muted">0</span>}</td>
                      <td className="mono" data-label={c.slashed}>{usdg(m.slashed)}</td>
                      <td className="mono" data-label={c.rewarded}>{usdg(m.rewarded, 2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="grid g3" style={{ marginTop: 18 }}>
              <Kpi label="Total staked" value={usdg(l.totalStaked)} sub={`Up to ${usdg(l.maxStakePerMember)} per member`} />
              <Kpi label="Missed shares" value={String(faults)} sub={`${usdg(slashedAll)} slashed to the Insurance Fund and reporters`} />
              <Kpi label="Slash per missed share" value={bps(l.slashBps)} sub={`of the member's pool. ${c.window}: ${days(l.shareWindowSeconds)}`} />
            </div>
          </Card>
          <Card className="c4" style={{ padding: 24 }}>
            <LanternPanel l={l} live={live} />
            <p style={{ fontSize: 13, marginTop: 12 }}><Link className="alink" href="/risk">{c.risk}</Link></p>
          </Card>
          <Card className="c6">
            <CardHead level={2} title={c.howTitle} />
            <Timeline items={c.how.map((x) => ({ title: x }))} />
          </Card>
          <Card className="c6">
            <CardHead level={2} title="Limits" />
            <p className="muted" style={{ fontSize: 13.5 }}>{c.trust}</p>
            <p className="muted" style={{ fontSize: 13.5 }}>{c.notBuilt} Read how the Lantern works today on <Link className="alink" href="/privacy">Privacy</Link>.</p>
            <p className="muted" style={{ fontSize: 13 }}>{c.cooldown}: {days(l.exitCooldownSeconds)}. The Insurance Fund is a limited reserve; slashes add to it but can't make it whole after a large loss.</p>
            <AddonFootnote />
            <ContractLine address={l.address} chainId={l.chainId} />
          </Card>
        </div>
      )}
    </div>
  );
}

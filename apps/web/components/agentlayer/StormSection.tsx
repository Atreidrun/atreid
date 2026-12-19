// The Storm Market part of /pilot (docs/20 section 2.9): this week's storms, the owner's rating, the Pilot's form and
// the board. Same layout in dummy and live mode (R10).
import Link from "next/link";
import { stormCopy as k, stormCurrent, type Storm, type StormView } from "@atreid/shared";
import { Card, CardHead, Empty } from "@/components/ui/primitives";
import type { AddonCfg } from "@/components/addons/wallet";
import type { LiveCfg } from "@/components/lenderView";
import { usdg } from "@/lib/format";
import { shortAddr, when } from "./shell";
import { pctText, stormFalls } from "./storm";
import { FinalizeStorms, RateStorm, SubmitStorm, type DemoLease } from "./StormPanel";

type Slot = { slot: number; ticker: string };

export function StormSection({ view, assets, live, cfg, demo, prefill, now }: { view: StormView; assets: Slot[]; live: AddonCfg | null; cfg: LiveCfg | null; demo: DemoLease[]; prefill: number[] | null; now: number }) {
  return (
    <section id="storms" aria-labelledby="storms-t" className="st">
      <div className="sec-h">
        <div><h2 id="storms-t">{k.title}</h2></div>
        <p className="muted" style={{ maxWidth: 520 }}>{k.line}</p>
      </div>
      {!view.available ? <Card><p style={{ margin: 0 }}>{k.soon}</p></Card> : (
        <>
          <h3 className="st-h">{k.week.title} <small className="muted">{k.week.until(when(view.endsAt))}</small></h3>
          {view.finalized
            ? <div className="grid g4 st-cards">{view.storms.map((s) => <StormCard key={s.index} s={s} assets={assets} />)}</div>
            : <Card><p style={{ marginTop: 0 }}>{k.week.none}</p><FinalizeStorms view={view} live={live} /></Card>}
          <div className="grid g12" style={{ marginTop: 16 }}>
            <Card className="c6"><CardHead title={k.rate.title} /><RateStorm view={view} cfg={cfg} demo={demo} fee={usdg(view.feeUsdg, 2)} /></Card>
            <Card className="c6"><CardHead title={k.submit.title} /><SubmitStorm view={view} assets={assets} live={live} prefill={prefill} /></Card>
            <Card className="c12">
              <CardHead title={k.board.title} />
              {view.ratings.length === 0 ? <Empty>{k.board.empty}</Empty> : (
                <div className="tscroll stack-wrap">
                  <table className="stack" data-testid="storm-board">
                    <thead><tr><th>{k.board.agent}</th><th>{k.board.level}</th><th>{k.board.week}</th><th>{k.board.proven}</th><th>Status</th></tr></thead>
                    <tbody>
                      {view.ratings.map((r) => (
                        <tr key={`${r.leaseId}-${r.week}`}>
                          <td className="s-main"><Link className="alink" href={`/agent/${r.leaseId}`}><b>{r.leaseName}</b></Link></td>
                          <td className="mono" data-label={k.board.level}>{r.level} / 4</td>
                          <td className="mono" data-label={k.board.week}>{r.week}</td>
                          <td className="mono" data-label={k.board.proven}>{when(r.provenAt)}</td>
                          <td data-label="Status">{stormCurrent(r, now) ? <span className="pill p-ok">{k.board.current}</span> : <span className="pill p-mu">{k.board.past}</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>{k.limits}</p>
            </Card>
          </div>
        </>
      )}
    </section>
  );
}

function StormCard({ s, assets }: { s: Storm; assets: Slot[] }) {
  const name = (slot: number) => assets.find((a) => a.slot === slot)?.ticker ?? `#${slot}`;
  const f = stormFalls(s.dropBps);
  const line = (x: { slot: number; bps: number }) => <li key={x.slot}><span>{name(x.slot)}</span><b className="mono">{pctText(x.bps)}</b></li>;
  return (
    <Card className="st-card">
      <h4>{k.week.names[s.index]}</h4>
      {f.all !== null ? <p>{k.week.all(pctText(f.all))}.</p> : (
        <>
          <ul className="st-falls">{f.top.map(line)}</ul>
          {f.more.length ? <details><summary>{k.week.more(f.more.length)}</summary><ul className="st-falls">{f.more.map(line)}</ul></details> : null}
          {f.rest !== null ? <p className="muted">{k.week.rest(pctText(f.rest))}</p> : null}
        </>
      )}
      <p className="muted st-by">
        {s.pilot ? <>{k.week.by} <span className="mono" title={s.pilot}>{shortAddr(s.pilot)}</span>. <span title={k.week.scoreTip}>{k.week.score} <b className="mono">{s.pilotScoreBps ? pctText(s.pilotScoreBps) : k.week.unscored}</b></span></>
          : s.index < 2 ? k.week.reference : k.week.repeat}
      </p>
    </Card>
  );
}

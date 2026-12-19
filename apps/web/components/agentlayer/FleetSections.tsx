// The sections of docs/21 on the pages they belong to: Evolving Fleet on /holds, Machine Treaties on /hail, Herd Immunity
// on /cut and Silent Unwind on /tripline. Same layout in dummy and live mode (R10).
import Link from "next/link";
import type { ReactNode } from "react";
import {
  FLEET_PASSES, FLEET_STAGES, batchMeetAll, fleetBudgetSum, fleetCopy as f, fleetTree, herdCopy as h, treatyCopy as t, treatyDue, treatyMarks, unwindBatch, unwindCopy as u,
  type Batch, type FleetView, type HerdView, type Strain, type TreatyRow, type TreatyView,
} from "@atreid/shared";
import { Card, CardHead, Empty } from "@/components/ui/primitives";
import { Kpi } from "@/components/addons/shell";
import type { AddonCfg } from "@/components/addons/wallet";
import { usdg } from "@/lib/format";
import { FleetPanel } from "./FleetPanel";
import { CheckComponent, HerdPanel } from "./HerdPanel";
import { TreatyPanel } from "./TreatyPanel";
import { shortAddr, when } from "./shell";

function Section({ id, title, line, soon, children }: { id: string; title: string; line: string; soon: string | null; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-t`} className="st">
      <div className="sec-h">
        <div><h2 id={`${id}-t`}>{title}</h2></div>
        <p className="muted" style={{ maxWidth: 520 }}>{line}</p>
      </div>
      {soon ? <Card><p style={{ margin: 0 }}>{soon}</p></Card> : children}
    </section>
  );
}
const Limits = ({ children }: { children: ReactNode }) => <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>{children}</p>;
/** Whole USDG, with cents below 100 so that a small testnet trade does not read as 0. */
const whole = (v: string | bigint) => usdg(v.toString(), BigInt(v) < 100_000_000n && BigInt(v) % 1_000_000n !== 0n ? 2 : 0);

// ---------- Evolving Fleet ----------

const STRAIN_TONE: Record<Strain["state"], string> = { alive: "p-ok", retired: "p-mu", dead: "p-ba" };

function StageBar({ stage }: { stage: number }) {
  return (
    <span className="fl-stage" role="img" aria-label={f.stage(stage)}>
      {Array.from({ length: FLEET_STAGES }, (_, i) => <i key={i} className={i <= stage ? "on" : ""} style={{ height: 6 + i * 4 }} />)}
    </span>
  );
}

export function FleetSection({ view, live }: { view: FleetView; live: AddonCfg | null }) {
  return (
    <Section id="fleet" title={f.title} line={f.line} soon={view.available ? null : f.soon}>
      <div className="grid g12">
        <div className="c8 grid" style={{ alignContent: "start" }}>
          {view.fleets.length === 0 ? <Card><Empty>{f.none}</Empty></Card> : view.fleets.map((x) => (
            <Card key={x.id} as="section" label={f.fleet(x.id)}>
              <CardHead level={3} title={<>{f.fleet(x.id)} <span className="muted mono" style={{ fontWeight: 400 }} title={x.owner}>{shortAddr(x.owner)}</span></>}>
                <span className="tag">{f.used(whole(fleetBudgetSum(x)), whole(x.ceilingUsdg))}</span>
              </CardHead>
              {x.strains.length ? (
                <div className="tscroll stack-wrap">
                  <table className="stack al-tree" data-testid="fleet-table">
                    <thead><tr><th>{f.cols.strain}</th><th>{f.cols.stage}</th><th>{f.cols.budget}</th><th>{f.cols.storm}</th><th>{f.cols.next}</th></tr></thead>
                    <tbody>
                      {fleetTree(x.strains).map(({ strain: s, depth }) => (
                        <tr key={s.agent} data-depth={depth}>
                          <td className="s-main" style={{ paddingLeft: `${depth * 22 + 8}px` }}>
                            {depth ? <span aria-hidden className="al-branch">└ </span> : null}<b>{s.label ?? shortAddr(s.agent)}</b> {s.label ? <span className="muted mono" title={s.agent}>{shortAddr(s.agent)}</span> : null}
                            <div className="muted" style={{ fontSize: 12 }}>{f.generation(s.generation)}, {s.leaseName}</div>
                          </td>
                          <td data-label={f.cols.stage}>{s.state === "alive" ? <StageBar stage={s.stage} /> : <span className={`pill ${STRAIN_TONE[s.state]}`}>{f.states[s.state]}</span>}</td>
                          <td className="mono" data-label={f.cols.budget}>{whole(s.budgetUsdg)}</td>
                          <td data-label={f.cols.storm}>{s.level ? f.level(s.level) : <span className="muted">{f.noLevel}</span>}</td>
                          <td className="muted" data-label={f.cols.next}>{s.state !== "alive" ? f.states[s.state] : s.stage >= FLEET_STAGES - 1 ? f.top : f.next(s.passes, FLEET_PASSES, s.stage + 1)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <Empty>{f.none}</Empty>}
            </Card>
          ))}
          <Limits>{f.limits}</Limits>
        </div>
        <Card className="c4" style={{ padding: 24 }}>
          <CardHead level={3} title={f.actions} />
          <FleetPanel address={view.address} live={live} />
        </Card>
      </div>
    </Section>
  );
}

// ---------- Machine Treaties ----------

const TREATY_TONE: Record<TreatyRow["state"], string> = { none: "p-mu", offered: "p-wa", signed: "p-ok", withdrawn: "p-mu", kept: "p-ok", broken: "p-ba", void: "p-ba", ended: "p-mu" };

function Marks({ x, side, now }: { x: TreatyRow; side: "a" | "b"; now: number }) {
  // A closed treaty stops where it closed: later periods were never due.
  const m = treatyMarks(x, side, now);
  const stop = x.state === "broken" || x.state === "void" ? Math.min(...(["a", "b"] as const).map((s) => { const i = treatyMarks(x, s, now).findIndex((y) => y !== "kept"); return i < 0 ? x.periods : i; })) : x.state === "ended" ? -1 : x.periods;
  const shown = m.map((y, i) => (y !== "kept" && (stop < 0 || i > stop) ? "ahead" as const : y));
  const count = (w: string) => shown.filter((y) => y === w).length;
  return (
    <span className="tr-marks" role="img" aria-label={t.marksLabel(t.side(side === "a" ? 1 : 2), count("kept"), x.periods, count("missed"))}>
      {shown.map((y, i) => <i key={i} className={y} title={`${i + 1}: ${t.marks[y]}`} />)}
    </span>
  );
}

export function TreatySection({ view, registry, live, now }: { view: TreatyView; registry: string | null; live: AddonCfg | null; now: number }) {
  return (
    <Section id="treaties" title={t.title} line={t.line} soon={view.available ? null : t.soon}>
      <div className="grid g12">
        <Card className="c7">
          {view.treaties.length === 0 ? <Empty>{t.none}</Empty> : (
            <div className="tscroll stack-wrap">
              <table className="stack" data-testid="treaty-table">
                <thead><tr><th>{t.cols.treaty}</th><th>{t.cols.sides}</th><th>{t.cols.proofs}</th><th>{t.cols.state}</th></tr></thead>
                <tbody>
                  {view.treaties.map((x) => (
                    <tr key={x.id}>
                      <td className="s-main"><b>{t.treaty(x.id)}</b><div className="muted" style={{ fontSize: 12 }}>{t.every(x.periodSeconds / 86_400, x.periods)}</div></td>
                      <td className="s-full" data-label={t.cols.sides}>{(["a", "b"] as const).map((s) => <div key={s} style={{ whiteSpace: "nowrap" }}><span className="mono" title={x[s].party}>{shortAddr(x[s].party)}</span> <b className="mono">{whole(x[s].bondUsdg)}</b></div>)}</td>
                      <td className="s-full" data-label={t.cols.proofs}>{x.start ? (["a", "b"] as const).map((s) => <div key={s}><Marks x={x} side={s} now={now} /></div>) : <span className="muted">{when(x.offerUntil)}</span>}</td>
                      <td data-label={t.cols.state}><span className={`pill ${TREATY_TONE[x.state]}`}>{t.states[x.state]}</span>{x.brokenBy ? <div className="muted" style={{ fontSize: 12 }}>{t.side(x.brokenBy as 1 | 2)}</div> : treatyDue(x, now) ? <div className="muted" style={{ fontSize: 12 }}>{t.manage.settle}</div> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="tr-key muted">{(["kept", "open", "missed", "ahead"] as const).map((m) => <span key={m}><i className={m} /> {t.marks[m]}</span>)}</p>
          <Limits>{t.limits}</Limits>
        </Card>
        <Card className="c5" style={{ padding: 24 }}>
          <CardHead level={3} title={t.actions} />
          <TreatyPanel address={view.address} registry={registry} maxBond={view.maxBondUsdg} treaties={view.treaties} live={live} />
        </Card>
      </div>
    </Section>
  );
}

// ---------- Herd Immunity ----------

const fpText = (v: string) => `0x${BigInt(v).toString(16).padStart(64, "0")}`;

export function HerdSection({ view, live, demo }: { view: HerdView; live: AddonCfg | null; demo: boolean }) {
  return (
    <Section id="immunity" title={h.title} line={h.line} soon={view.available ? null : h.soon}>
      <p className="muted" style={{ margin: "0 0 14px" }}>{h.season(view.season, when(view.endsAt))}</p>
      <div className="grid g12">
        <div className="c8 grid" style={{ alignContent: "start" }}>
          <div className="grid g2">
            <Card>
              <CardHead level={3} title={h.list} />
              {view.threats.length === 0 ? <Empty>{h.empty}</Empty> : (
                <table className="stack" data-testid="herd-list">
                  <thead><tr><th>{h.cols.component}</th><th>{h.cols.owners}</th><th>{h.cols.state}</th></tr></thead>
                  <tbody>
                    {view.threats.map((x) => (
                      <tr key={x.fingerprint}>
                        <td className="s-main mono" title={fpText(x.fingerprint)}>{shortAddr(fpText(x.fingerprint))}</td>
                        <td className="mono" data-label={h.cols.owners}>{x.reports}</td>
                        <td data-label={h.cols.state}><span className={`pill ${x.listed ? "p-ba" : "p-wa"}`}>{x.listed ? h.listed : h.pending(view.confirm - x.reports)}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
            <Card><CardHead level={3} title={h.check.title} /><CheckComponent threats={view.threats} demo={demo} /></Card>
          </div>
          <Card>
            <CardHead level={3} title={h.agents} />
            {view.agents.length === 0 ? <Empty>{h.noAgents}</Empty> : (
              <div className="tscroll stack-wrap">
                <table className="stack">
                  <thead><tr><th>{h.cols.agent}</th><th>{h.cols.sealed}</th><th>{h.cols.proof}</th><th>{h.cols.state}</th></tr></thead>
                  <tbody>
                    {view.agents.map((a) => (
                      <tr key={a.agent}>
                        <td className="s-main"><b>{a.label ?? shortAddr(a.agent)}</b> {a.label ? <span className="muted mono" title={a.agent}>{shortAddr(a.agent)}</span> : null}</td>
                        <td data-label={h.cols.sealed}>{when(a.sealedAt)}</td>
                        <td data-label={h.cols.proof}>{a.provenAt ? when(a.provenAt) : <span className="muted">{h.never}</span>}</td>
                        <td data-label={h.cols.state}><span className={`pill ${a.immune ? "p-ok" : "p-mu"}`}>{a.immune ? h.immune : h.notShown}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="muted" style={{ fontSize: 13 }}>{h.notShownNote}</p>
            <Limits>{h.limits}</Limits>
          </Card>
        </div>
        <Card className="c4" style={{ padding: 24 }}>
          <CardHead level={3} title={h.actions} />
          <HerdPanel address={view.address} live={live} />
        </Card>
      </div>
    </Section>
  );
}

// ---------- Silent Unwind ----------

const SHOWN = 8;
/** `batches` newest first. Reads only settled batches with a trade, in either mode. */
export function UnwindSection({ batches, now }: { batches: Batch[]; now: number }) {
  const rows = batches.filter((b) => b.status === "settled" && b.flows.length).map((b) => ({ b, ...batchMeetAll(b) })).filter((r) => r.traded > 0n);
  const traded = rows.reduce((a, r) => a + r.traded, 0n), pool = rows.reduce((a, r) => a + r.pool, 0n);
  const share = (x: { traded: bigint; pool: bigint }) => (x.traded ? `${Number(((x.traded - x.pool) * 100n) / x.traded)}%` : "0%");
  return (
    <Section id="unwind" title={u.title} line={u.line} soon={null}>
      <div className="grid g12">
        <Card className="c8">
          <CardHead level={3} title={u.table} />
          {rows.length === 0 ? <Empty>{u.empty}</Empty> : (
            <div className="tscroll stack-wrap">
              <table className="stack" data-testid="unwind-table">
                <thead><tr><th>{u.cols.batch}</th><th>{u.cols.trades}</th><th>{u.cols.traded}</th><th>{u.cols.pool}</th><th>{u.cols.met}</th></tr></thead>
                <tbody>
                  {rows.slice(0, SHOWN).map((r) => (
                    <tr key={r.b.batchId}>
                      <td className="s-main mono"><Link className="alink" href={`/batches#batch-${r.b.batchId}`}>#{r.b.batchId}</Link></td>
                      <td className="mono" data-label={u.cols.trades}>{r.b.tradeCount}</td>
                      <td className="mono" data-label={u.cols.traded}>{whole(r.traded)}</td>
                      <td className="mono" data-label={u.cols.pool}>{whole(r.pool)}</td>
                      <td data-label={u.cols.met}><span className="un-bar" aria-hidden><i style={{ width: share(r) }} /></span> <b className="mono">{share(r)}</b></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Limits>{u.limits}</Limits>
        </Card>
        <div className="c4 grid" style={{ alignContent: "start" }}>
          <Card>
            <Kpi label={u.total} value={share({ traded, pool })} sub={u.totalSub(rows.length)} />
            <div style={{ height: 14 }} />
            <Kpi label={u.poolKpi} value={whole(pool)} sub={u.poolSub} />
            <div style={{ height: 14 }} />
            <Kpi label={u.next} value={<span className="mono">#{unwindBatch(Math.floor(now / 1000))}</span>} sub={u.nextSub} />
          </Card>
          <Card><p style={{ marginTop: 0 }}>{u.how}</p><p className="muted" style={{ margin: 0 }}>{u.turnOn} <code>new Helm({"{"} meet: true {"}"})</code></p></Card>
        </div>
      </div>
    </Section>
  );
}

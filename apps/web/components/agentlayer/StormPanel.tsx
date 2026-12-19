"use client";
// Storm Market actions (docs/20 section 2.9). The level test runs in this browser: a level that does not pass is shown
// to the owner and never sent. The Veil code loads on the first click. Demo data sends nothing (R10).
import { useEffect, useState } from "react";
import { fitStorm, stormCopy as k, stormDeskAbi, stormProblem, STORM_LEVELS, type StormLevel, type StormView } from "@atreid/shared";
import { DemoAction } from "@/components/client";
import { approveExact, sendTx, type AddonCfg } from "@/components/addons/wallet";
import { Note, Select, useAddon } from "@/components/addons/kit";
import { TxLine } from "@/components/addons/TxLine";
import type { LiveCfg } from "@/components/lenderView";
import type { OwnerSession } from "@/components/ownerSession";
import { useTx, TxStatus } from "@/components/txs";
import { assertEpoch, cached, useWallet } from "@/components/wallet";
import { pct } from "@/lib/format";
import { TextField } from "./ui";
import { fallBps, pctText } from "./storm";

type Slot = { slot: number; ticker: string };
export type LevelTest = { level: number; worstTensionWad: string; passes: boolean };
export type DemoLease = { leaseId: string; name: string; limitWad: string; tests: LevelTest[] };

export function FinalizeStorms({ view, live }: { view: StormView; live: AddonCfg | null }) {
  const a = useAddon(live, view.address);
  return live ? (
    <>
      <button type="button" className="btn" disabled={a.busy} onClick={() => a.run((s, sent) => sendTx(s, a.address!, stormDeskAbi, "finalize", [BigInt(view.week)], sent), k.week.finalizeDone)}>{k.week.finalize}</button>
      <TxLine tx={a.tx} explorer={live.explorer} />
    </>
  ) : <DemoAction label={k.week.finalize} fn="StormDesk.finalize" args={{ week: String(view.week) }} result={k.week.finalizeDone} />;
}

// ---------- rate my agent ----------

export function RateStorm(p: { view: StormView; cfg: LiveCfg | null; demo: DemoLease[]; fee: string }) {
  return p.cfg && p.view.address ? <RateLive view={p.view} cfg={p.cfg} fee={p.fee} /> : <RateDemo {...p} />;
}

function Levels({ tests, limitWad, value, onChange }: { tests: LevelTest[]; limitWad: string; value: number | null; onChange: (n: number) => void }) {
  return (
    <div data-testid="storm-levels">
      <ul className="st-levels">
        {tests.map((t) => (
          <li key={t.level}>
            <label className={value === t.level ? "on" : ""}>
              <input type="radio" name="storm-level" disabled={!t.passes} checked={value === t.level} onChange={() => onChange(t.level)} />
              <span><b>{k.rate.level(t.level)}</b><small className="muted">{k.rate.share(t.level)}</small></span>
              <span className="mono">{k.rate.worst(BigInt(t.worstTensionWad) > 10n ** 21n ? "over 1000%" : pct(t.worstTensionWad))}</span>
              <span className={`pill ${t.passes ? "p-ok" : "p-mu"}`}>{t.passes ? k.rate.passes : k.rate.fails}</span>
            </label>
          </li>
        ))}
      </ul>
      <p className="muted" style={{ fontSize: 13 }}>{k.rate.onlyYou} {k.rate.limit(pct(limitWad))}</p>
      {tests.some((t) => t.passes) ? null : <p>{k.rate.none}</p>}
    </div>
  );
}
const best = (t: LevelTest[]) => t.filter((x) => x.passes).at(-1)?.level ?? null;

function RateDemo({ view, demo, fee }: { view: StormView; demo: DemoLease[]; fee: string }) {
  const [id, setId] = useState(demo[0]?.leaseId ?? "");
  const [open, setOpen] = useState(false);
  const lease = demo.find((x) => x.leaseId === id);
  const [level, setLevel] = useState<number | null>(null);
  const charged = view.storms.some((s) => s.pilot);
  return (
    <div>
      <p className="muted" style={{ marginTop: 0 }}>{k.rate.intro}</p>
      <Select label={k.board.agent} value={id} onChange={(v) => { setId(v); setOpen(false); }} options={demo.map((x) => [x.leaseId, x.name])} />
      {!open || !lease ? <button type="button" className="btn" disabled={!lease} onClick={() => { setOpen(true); setLevel(best(lease!.tests)); }}>{k.rate.test}</button> : (
        <>
          <Levels tests={lease.tests} limitWad={lease.limitWad} value={level} onChange={setLevel} />
          {level ? <DemoAction label={k.rate.prove(level)} fn="StormDesk.rate" args={{ leaseId: id, level: String(level), healthProof: "built in your browser", stormProof: "built in your browser", fee: charged ? fee : "none" }} result={k.rate.done(level)} /> : null}
          <Note>{charged ? k.rate.cost(fee) : k.rate.free} {k.rate.demo}</Note>
        </>
      )}
    </div>
  );
}

function RateLive({ view, cfg, fee }: { view: StormView; cfg: LiveCfg; fee: string }) {
  const w = useWallet();
  const { tx, busy, run } = useTx(cfg.chainId);
  const [id, setId] = useState("");
  const [res, setRes] = useState<{ leaseId: string; tests: LevelTest[]; limitWad: string } | null>(null);
  const [level, setLevel] = useState<number | null>(null);
  const charged = view.storms.some((s) => s.pilot);
  // A wallet change drops the private results.
  useEffect(() => { setRes(null); setLevel(null); }, [w.epoch]);

  const test = () => void run("storm-test", k.rate.test, async (c) => {
    const L = await import("@/components/ownerSession");
    const x: OwnerSession = await L.unlockLease(cfg, id, c.step);
    if (x.veil.hasPending()) throw new L.AtreidRuleError("Pending", k.rate.pending);
    c.step(k.rate.working);
    const r = await x.veil.testStorms(view.storms.map((s) => Array.from({ length: 32 }, (_, i) => BigInt(s.dropBps[i] ?? 0))));
    const tests = r.tests.map((t) => ({ level: t.level, worstTensionWad: t.worstTensionWad.toString(), passes: t.passes }));
    assertEpoch(x.s.epoch);
    setRes({ leaseId: id, tests, limitWad: r.limitWad.toString() });
    setLevel(best(tests));
  }, k.rate.onlyYou);

  const prove = () => void run("storm-rate", k.rate.prove(level!), async (c) => {
    const x = cached<OwnerSession>(`lease:${res!.leaseId}`);
    if (!x) throw new Error(k.rate.open);
    assertEpoch(x.s.epoch);
    const L = await import("@/components/ownerSession");
    if (charged && view.feeUsdg !== "0") await L.approveExact(x.s, await x.veil.usdgAddress(), view.address as `0x${string}`, BigInt(view.feeUsdg), c);
    x.veil.onPhase = c.phase;
    try {
      return await x.veil.rateStorm(x.s.wc, view.address as `0x${string}`, level as StormLevel);
    } finally {
      x.veil.onPhase = undefined;
    }
  }, k.rate.done(level ?? 0)).then(async (r) => {
    if (!r.ok && res) await cached<OwnerSession>(`lease:${res.leaseId}`)?.veil.sync().catch(() => undefined);
  });

  return (
    <div>
      <p className="muted" style={{ marginTop: 0 }}>{k.rate.intro}</p>
      <TextField label={k.rate.lease} value={id} onChange={(v) => { setId(v); setRes(null); }} placeholder="1" />
      <button type="button" className={res ? "btn ghost" : "btn"} disabled={busy || !/^[1-9]\d{0,9}$/.test(id) || !view.finalized} onClick={test}>{k.rate.test}</button>
      <TxStatus tx={tx} chainId={cfg.chainId} k="storm-test" />
      {res ? (
        <>
          <Levels tests={res.tests} limitWad={res.limitWad} value={level} onChange={setLevel} />
          {level ? <button type="button" className="btn" disabled={busy} onClick={prove}>{k.rate.prove(level)}</button> : null}
          <TxStatus tx={tx} chainId={cfg.chainId} k="storm-rate" />
          <Note>{charged ? k.rate.cost(fee) : k.rate.free}</Note>
        </>
      ) : null}
    </div>
  );
}

// ---------- write a storm ----------

export function SubmitStorm({ view, assets, live, prefill }: { view: StormView; assets: Slot[]; live: AddonCfg | null; prefill: number[] | null }) {
  const a = useAddon(live, view.address);
  const slots = assets.filter((x) => x.slot !== 0 && x.slot < view.listed);
  const fitted = prefill ? fitStorm(prefill.map(BigInt), view.listed) : null;
  const txt = (bps: bigint | number) => String(Number(bps) / 100);
  const [all, setAll] = useState("");
  const [each, setEach] = useState<Record<number, string>>(() => (fitted ? Object.fromEntries(slots.map((s) => [s.slot, txt(fitted.drops[s.slot] ?? 0n)])) : {}));
  const [changed, setChanged] = useState<number[]>(fitted?.changed ?? []);
  const setOne = (slot: number, v: string) => { setEach((e) => ({ ...e, [slot]: v.trim() })); setChanged((c) => c.filter((x) => x !== slot)); };

  const drops = Array.from({ length: 32 }, (_, i) => (i === 0 || i >= view.listed ? 0 : fallBps(each[i] ?? "")));
  const missing = drops.some((d) => d === null);
  const raw = missing ? k.submit.number : stormProblem(drops.map((d) => BigInt(d!)), view.listed);
  const problem = raw?.replace(/^slot (\d+)/, (_, n: string) => assets.find((x) => x.slot === Number(n))?.ticker ?? `Asset ${n}`) ?? null;
  const touched = Object.values(each).some(Boolean);
  const send = () => a.run((s, sent) => sendTx(s, a.address!, stormDeskAbi, "submitStorm", [drops], sent), k.submit.done);
  return (
    <div>
      <p className="muted" style={{ marginTop: 0 }}>{k.submit.intro(view.submitted, view.maxSubmissions)}</p>
      {prefill ? <p data-testid="storm-prefill">{k.submit.from}</p> : null}
      <TextField label={k.submit.every} value={all} onChange={(v) => { setAll(v); setChanged([]); setEach(Object.fromEntries(slots.map((s) => [s.slot, v]))); }} placeholder="20" />
      <details open={!!prefill}>
        <summary>{k.submit.each}</summary>
        <div className="st-grid">
          {slots.map((s) => {
            const star = changed.includes(s.slot);
            return (
              <label key={s.slot} title={star ? `${k.submit.changed}, was ${pctText(prefill?.[s.slot] ?? 0)}` : undefined}>
                <span>{s.ticker}{star ? <><b aria-hidden> *</b><span className="sr-only">, {k.submit.changed}</span></> : null}</span>
                <input className="inp mono" inputMode="decimal" value={each[s.slot] ?? ""} placeholder="0" aria-invalid={touched && fallBps(each[s.slot] ?? "") === null} onChange={(e) => setOne(s.slot, e.target.value)} />
              </label>
            );
          })}
        </div>
      </details>
      <div style={{ marginTop: 12 }}>
        {live ? <button type="button" className="btn" disabled={!!problem || a.busy} onClick={send}>{k.submit.send}</button>
          : problem ? <button type="button" className="btn" disabled>{k.submit.send}</button>
          : <DemoAction label={k.submit.send} fn="StormDesk.submitStorm" args={{ week: String(view.week + 1), falls: slots.slice(0, 6).map((s) => `${s.ticker} ${pctText(drops[s.slot] ?? 0)}`).join(", ") + (slots.length > 6 ? `, and ${k.week.more(slots.length - 6)}` : "") }} result={k.submit.done} />}
      </div>
      {touched && problem ? <p className="err" role="status">{problem}{problem.endsWith(".") ? "" : "."}</p> : null}
      {live ? <TxLine tx={a.tx} explorer={live.explorer} /> : null}
      <Note>{k.submit.rule}</Note>
    </div>
  );
}

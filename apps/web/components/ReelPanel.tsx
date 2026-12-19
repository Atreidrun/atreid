"use client";
// Reel-in action panel (docs/08 section 8): pick an asset, enter the USDG to repay, preview what you receive with
// the bonus and tension after, then build the reel proof in this browser and send with an exact approval.
// Dummy mode keeps the demo proof and demo action. Chain code loads on click, so viewing the page stays light.
import { useEffect, useMemo, useRef, useState } from "react";
import type { Hex } from "viem";
import { copy } from "@atreid/shared";
import { reelState, reelQuote, minSeizeOf, type ReelInput } from "@/lib/reel";
import { formatUnits, pct, bps } from "@/lib/format";
import { DemoAction, ProofButton, AmountInput } from "./client";
import { EXPLORERS } from "./lenderView";
import { TokenTicker, HelpBox } from "./ui/primitives";

export type ReelInputStr = { [K in keyof ReelInput]: ReelInput[K] extends bigint ? string : ReelInput[K] extends bigint[] ? string[] : ReelInput[K] };
export type ReelLiveCfg = { chainId: number; rpcUrl: string; contracts: Record<string, `0x${string}`> };
type Plan = Awaited<ReturnType<(typeof import("@/lib/reelPlan"))["proveReel"]>>;
type Chain = Awaited<ReturnType<(typeof import("@/lib/reelPlan"))["loadReel"]>>;
type Phase =
  | { k: "idle" } | { k: "loading" } | { k: "proving"; t0: number } | { k: "ready"; plan: Plan }
  | { k: "sending"; plan: Plan; msg: string; hash?: Hex } | { k: "done"; hash: Hex; block: bigint } | { k: "failed"; msg: string; hash?: Hex };

const big = (i: ReelInputStr): ReelInput => ({
  debt: BigInt(i.debt), balances: i.balances.map(BigInt), prices: i.prices.map(BigInt), decimals: i.decimals, ltBps: i.ltBps.map(BigInt), bonusBps: i.bonusBps.map(BigInt),
  closeFactorBps: BigInt(i.closeFactorBps), fullCloseTensionWad: BigInt(i.fullCloseTensionWad), dustUsd: BigInt(i.dustUsd),
});
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

export function ReelPanel({ leaseId, tickers, input, live }: { leaseId: string; tickers: string[]; input: ReelInputStr; live: ReelLiveCfg | null }) {
  const [exact, setExact] = useState<ReelInput | null>(null); // from the chain, once read
  const i = useMemo(() => exact ?? big(input), [exact, input]);
  const st = useMemo(() => reelState(i), [i]);
  const best = useMemo(() => st.seizable.slice().sort((a, b) => {
    const va = (a.balance * i.prices[a.slot]) / 10n ** BigInt(i.decimals[a.slot]);
    const vb = (b.balance * i.prices[b.slot]) / 10n ** BigInt(i.decimals[b.slot]);
    return va > vb ? -1 : va < vb ? 1 : 0;
  })[0]?.slot ?? 1, [st, i]);
  const [slot, setSlot] = useState<number>(best);
  const [amount, setAmount] = useState<bigint | null>(null);
  const [phase, setPhase] = useState<Phase>({ k: "idle" });
  const [, tick] = useState(0);
  const chain = useRef<Chain | null>(null);
  // Guards a send from the first click: the wallet prompt can take seconds, and a second click must not start another.
  const sending = useRef(false);
  useEffect(() => {
    if (phase.k !== "proving") return;
    const id = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(id);
  }, [phase.k]);

  const repayRequested = amount ?? st.maxRepay;
  const q = reelQuote(i, st.seizable.some((x) => x.slot === slot) ? slot : best, repayRequested);
  const tk = tickers[q.slot] ?? `Slot ${q.slot}`;
  const tooSmall = st.debt1 > 0n && q.repay > 0n && q.seize === 0n;
  const over = amount !== null && amount > st.maxRepay;
  const busy = phase.k === "loading" || phase.k === "proving" || phase.k === "sending";
  const explorer = live ? EXPLORERS[live.chainId] : undefined;
  const txLink = (h: Hex) => (explorer ? <a className="alink" href={`${explorer}/tx/${h}`} target="_blank" rel="noopener noreferrer">View transaction</a> : <span className="mono">{h.slice(0, 10)}...</span>);

  const build = async () => {
    if (!live) return;
    try {
      setPhase({ k: "loading" });
      const L = await import("@/lib/reelPlan");
      const s = await L.loadReel({ ...live, explorer }, BigInt(leaseId));
      chain.current = s;
      setExact(s.input);
      const sNow = reelState(s.input);
      const pick = sNow.seizable.some((x) => x.slot === slot) ? slot : sNow.seizable[0]?.slot ?? 1;
      setPhase({ k: "proving", t0: performance.now() });
      const { workerProver } = await import("./workerProver");
      const plan = await L.proveReel(s, pick, amount ?? sNow.maxRepay, workerProver());
      if (plan.repay > 0n && plan.seize === 0n) throw new Error(copy.reel.errSeizeZero);
      setPhase({ k: "ready", plan });
    } catch (e) {
      setPhase({ k: "failed", msg: (await import("@/lib/reelPlan")).reelError(e) });
    }
  };

  const send = async (plan: Plan) => {
    if (!live || !chain.current || sending.current) return;
    sending.current = true;
    // "sending" from the first click disables the button before the wallet even opens.
    setPhase({ k: "sending", plan, msg: copy.reel.connecting });
    let hash: Hex | undefined;
    try {
      const L = await import("@/lib/reelPlan");
      const w = await L.connectWallet({ ...live, explorer });
      setPhase({ k: "sending", plan, msg: copy.reel.simulate });
      const r = await L.sendReel(w, chain.current, plan, (s) => {
        if (s.step === "approve") setPhase({ k: "sending", plan, msg: copy.reel.approve });
        if (s.step === "approved") setPhase({ k: "sending", plan, msg: copy.reel.approved, hash: s.hash });
        if (s.step === "simulate") setPhase({ k: "sending", plan, msg: copy.reel.simulate });
        if (s.step === "sent") { hash = s.hash; setPhase({ k: "sending", plan, msg: copy.reel.sent, hash: s.hash }); }
      });
      setPhase({ k: "done", hash: r.hash, block: r.block });
    } catch (e) {
      setPhase({ k: "failed", msg: (await import("@/lib/reelPlan")).reelError(e), hash: hash ?? (e as { hash?: Hex }).hash });
    } finally {
      sending.current = false;
    }
  };

  return (
    <>
      {st.debt1 === 0n ? <HelpBox icon="◐">{copy.reel.covered}</HelpBox> : (
        <>
          <div className="field">
            <div className="lab" id="reel-asset">Asset to take</div>
            {st.seizable.length ? (
              <div role="radiogroup" aria-labelledby="reel-asset" style={{ display: "grid", gap: 6 }}>
                {st.seizable.map((x) => {
                  const on = x.slot === q.slot;
                  return (
                    <button key={x.slot} type="button" role="radio" aria-checked={on} disabled={busy} onClick={() => { setSlot(x.slot); if (phase.k === "ready") setPhase({ k: "idle" }); }}
                      className={`tag ${on ? "on" : ""}`} data-pct="" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "8px 12px", borderRadius: 12, flexWrap: "wrap" }}>
                      <TokenTicker ticker={tickers[x.slot] ?? `Slot ${x.slot}`} size={18} />
                      <span className="mono">{formatUnits(x.balance, i.decimals[x.slot], 4)} · bonus {bps(Number(i.bonusBps[x.slot]))}</span>
                    </button>
                  );
                })}
              </div>
            ) : <p className="muted">No Stock Token with a fresh price is left to take.</p>}
          </div>
          <AmountInput label="USDG to repay" decimals={6} max={st.maxRepay} onChange={(v) => { setAmount(v); if (phase.k === "ready") setPhase({ k: "idle" }); }} />
          <p className="muted" style={{ fontSize: 12.5, marginTop: -8, marginBottom: 12 }}>{st.fullClose ? copy.reel.fullClose : copy.reel.closeFactor}</p>
        </>
      )}

      <div className="row"><span>{copy.reel.usdgFirst}</span><b className="mono">{formatUnits(st.usdgFirst, 6, 2)} USDG</b></div>
      <div className="row"><span>You repay</span><b className="mono">{formatUnits(q.repay, 6, 2)} USDG</b></div>
      <div className="row"><span>You receive</span><b className="mono">{formatUnits(q.seize, i.decimals[q.slot] ?? 18, 4)} {tk} <span className="muted">(${formatUnits(q.seizeValueUsd, 18, 2)})</span></b></div>
      <div className="row"><span>At least</span><b className="mono">{formatUnits(minSeizeOf(q.seize), i.decimals[q.slot] ?? 18, 4)} {tk}</b></div>
      <div className="row"><span>Tension after</span><b className="mono">{pct(q.tensionAfterWad)}</b></div>
      {st.debt1 > 0n ? (
        <p className="muted" style={{ fontSize: 12.5, marginTop: 8 }}>
          {amount === null ? `${copy.reel.previewMax} ` : null}
          {q.repay > 0n && q.repay < repayRequested ? `${copy.reel.cappedByAsset(formatUnits(q.repay, 6, 2))} ` : null}
          {q.tensionAfterWad >= 10n * 10n ** 18n ? copy.reel.nothingLeft : null}
        </p>
      ) : null}
      {tooSmall ? <p className="err" role="alert">{copy.reel.errSeizeZero}</p> : null}
      <HelpBox icon="◐">{copy.reel.minSeize} {copy.reel.math}</HelpBox>

      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center", marginTop: 18 }}>
        {live ? (
          <>
            <button type="button" className="btn ghost" disabled={busy || tooSmall || over} onClick={() => void build()}>Build reel proof</button>
            <button type="button" className="btn" disabled={phase.k !== "ready" || sending.current} aria-busy={phase.k === "sending"} onClick={() => phase.k === "ready" && void send(phase.plan)}>Reel in<span className="ar" aria-hidden>→</span></button>
          </>
        ) : (
          <>
            <ProofButton label="Build reel proof" ghost />
            <DemoAction label="Reel in" arrow fn="ShieldedPool.reelIn" args={{ leaseId, seizeSlot: String(q.slot), repay: formatUnits(q.repay, 6, 2), minSeize: formatUnits(minSeizeOf(q.seize), i.decimals[q.slot] ?? 18, 4) }} result={`tension falls to ${pct(q.tensionAfterWad)}`} />
          </>
        )}
      </div>
      {live ? (
        <p className="muted" aria-live="polite" style={{ marginTop: 12, fontSize: 13 }}>
          {phase.k === "loading" ? `${copy.reel.load}...` : null}
          {phase.k === "proving" ? copy.reel.proving(secs(performance.now() - phase.t0)) : null}
          {phase.k === "ready" ? <>{copy.reel.proved(secs(phase.plan.provingMs))} You repay {formatUnits(phase.plan.repay, 6, 2)} USDG and receive at least {formatUnits(phase.plan.minSeize, i.decimals[phase.plan.slot] ?? 18, 4)} {tickers[phase.plan.slot]}.</> : null}
          {phase.k === "sending" ? <>{phase.msg}{phase.hash ? <> · {txLink(phase.hash)}</> : null}</> : null}
          {phase.k === "done" ? <>{copy.reel.confirmed} Block {phase.block.toString()} · {txLink(phase.hash)}</> : null}
          {phase.k === "failed" ? <span style={{ color: "var(--bad)" }} role="alert">{phase.msg}{phase.hash ? <> · {txLink(phase.hash)}</> : null}</span> : null}
        </p>
      ) : null}
    </>
  );
}

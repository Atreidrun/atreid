"use client";
import { useMemo, useState } from "react";
import { marketsCopy, simulateTrade, USDG_LIMIT_BPS, WAD } from "@atreid/shared";
import { NumField, Seg } from "@/components/addons/kit";
import { BandPill, Pill } from "@/components/ui/primitives";
import { formatUnits } from "@/lib/format";

const c = marketsCopy.terminal;

/** Decimal text to WAD, for inputs (no float math on amounts). */
function toWad(s: string): bigint {
  if (!/^\d*(\.\d*)?$/.test(s) || s === "" || s === ".") return 0n;
  const [i, f = ""] = s.split(".");
  return BigInt(i || "0") * WAD + BigInt((f + "0".repeat(18)).slice(0, 18));
}
const usd = (v: bigint) => `$${formatUnits(v < 0n ? 0n : v, 18, 2, true)}`;
const tension = (v: bigint) => (v > 100n * WAD ? "over 100x" : `${(Number(v / 10n ** 14n) / 100).toFixed(2)}%`);

export type SimProps = {
  ticker: string;
  listed: boolean;
  ltvBps: number;
  ltBps: number;
  maxExposureUsd: string; // WAD
  costs: { sizeUsd: string; costBps: string }[];
  priceWad: string;
  decimals: number;
  slot: number | null; // Atreid slot when listed on this deployment
};

export function Simulator(p: SimProps) {
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [cash, setCash] = useState("1000");
  const [debt, setDebt] = useState("400");
  const [held, setHeld] = useState("0");
  const [size, setSize] = useState("250");
  const [copied, setCopied] = useState(false);

  const r = useMemo(() => {
    const sizeWad = toWad(size);
    const row = p.costs.find((x) => BigInt(x.sizeUsd) >= sizeWad) ?? p.costs[p.costs.length - 1];
    const costBps = row ? BigInt(row.costBps) : 100n;
    return {
      costBps,
      sim: simulateTrade({
        positions: [
          { ticker: "USDG", valueUsd: toWad(cash), ltvBps: USDG_LIMIT_BPS, ltBps: USDG_LIMIT_BPS },
          { ticker: p.ticker, valueUsd: toWad(held), ltvBps: p.ltvBps, ltBps: p.ltBps },
        ],
        debtUsd: toWad(debt),
        trade: { ticker: p.ticker, side, usd: sizeWad, costBps, ltvBps: p.ltvBps, ltBps: p.ltBps },
        maxExposureUsd: BigInt(p.maxExposureUsd),
      }),
    };
  }, [cash, debt, held, size, side, p]);

  const s = r.sim;
  const instruction = useMemo(() => {
    if (!p.listed || p.slot === null) return null;
    const sizeWad = toWad(size);
    const price = BigInt(p.priceWad);
    const amountIn = side === "buy" ? sizeWad / 10n ** 12n : price === 0n ? 0n : (sizeWad * 10n ** BigInt(p.decimals)) / price;
    const args = { slotIn: side === "buy" ? 0 : p.slot, slotOut: side === "buy" ? p.slot : 0, amountIn: amountIn.toString() };
    const slippageBps = Number(r.costBps) + 20 > 50 ? Number(r.costBps) + 20 : 50;
    return JSON.stringify([{ tool: "veil_quote_trade", args }, { tool: "veil_trade", args: { ...args, slippageBps } }], null, 2);
  }, [p, side, size, r.costBps]);

  return (
    <div>
      <Seg label="Side" value={side} onChange={setSide} options={[["buy", c.simBuy], ["sell", c.simSell]]} />
      <div className="grid g2" style={{ gap: 12 }}>
        <NumField label={c.simCash} value={cash} onChange={setCash} unit="USDG" />
        <NumField label={c.simDebt} value={debt} onChange={setDebt} unit="USDG" />
        <NumField label={`${c.simHolding}, ${p.ticker}`} value={held} onChange={setHeld} unit="USD" />
        <NumField label={c.simSize} value={size} onChange={setSize} unit="USD" />
      </div>
      <div className="sim-out" aria-live="polite">
        <div className="sim-row"><span>Tension</span><b className="mono">{tension(s.before.tensionWad)} → {tension(s.after.tensionWad)}</b></div>
        <div className="sim-row"><span>Band</span><b><BandPill band={s.before.band} /> → <BandPill band={s.after.band} /></b></div>
        <div className="sim-row"><span>{c.simCost}</span><b className="mono">{usd(s.costUsd)} ({(Number(r.costBps) / 100).toFixed(2)}%)</b></div>
        <div className="sim-row"><span>Exposure after, cap {usd(BigInt(p.maxExposureUsd))}</span><b className="mono">{usd(s.after.exposureUsd)}</b></div>
        <div className="sim-row"><span>{c.simLiq}</span><b className="mono">{s.liquidationMoveBps === null ? c.simLiqNone : `${(Number(s.liquidationMoveBps) / 100).toFixed(1)}%`}</b></div>
        <div className="sim-row"><span>{c.simMax}</span><b className="mono">{s.maxBuyUsd > 10n ** 30n ? "no limit from tension" : usd(s.maxBuyUsd)}</b></div>
        <div className="sim-row"><span>Result</span><b><Pill tone={s.ok ? "ok" : "ba"}>{s.ok ? c.simAllowed : c.simBlocked}</Pill></b></div>
        {s.reasons.length ? <ul className="muted" style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: 13 }}>{s.reasons.map((x) => <li key={x}>{x}</li>)}</ul> : null}
      </div>
      {instruction ? (
        <div style={{ marginTop: 16 }}>
          <div className="row" style={{ alignItems: "center" }}>
            <b style={{ fontSize: 14 }}>{c.simInstruction}</b>
            <button type="button" className="btn sm ghost" onClick={() => navigator.clipboard?.writeText(instruction).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>{copied ? c.copied : c.copy}</button>
          </div>
          <p className="muted" style={{ fontSize: 12.5, margin: "4px 0 8px" }}>{c.simInstructionDesc}</p>
          <pre className="code pre" style={{ fontSize: 12, maxHeight: 260, overflow: "auto" }}>{instruction}</pre>
        </div>
      ) : (
        <p className="muted" style={{ fontSize: 13, marginTop: 14 }}>{c.notListed}</p>
      )}
    </div>
  );
}

"use client";
// The order ticket. Atreid agents trade inside Veil batches, so the ticket sizes a trade, quotes it live in the pool,
// checks it against the owner's Lease (simulateTrade, bigint math) and prints the MCP instruction for the agent.
// Nothing is signed or sent from here; the Lease numbers never leave the page.
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { marketsCopy, simulateTrade, USDG_LIMIT_BPS, WAD } from "@atreid/shared";
import { BandPill, Pill } from "@/components/ui/primitives";
import { formatUnits } from "@/lib/format";
import { fmtPrice } from "@/components/market/fmt";

const c = marketsCopy.terminal;

/** Decimal text to WAD, for inputs (no float math on amounts). */
export function toWad(s: string): bigint {
  if (!/^\d*(\.\d*)?$/.test(s) || s === "" || s === ".") return 0n;
  const [i, f = ""] = s.split(".");
  return BigInt(i || "0") * WAD + BigInt((f + "0".repeat(18)).slice(0, 18));
}
const usd = (v: bigint) => `$${formatUnits(v < 0n ? 0n : v, 18, 2, true)}`;
const tension = (v: bigint) => (v > 100n * WAD ? "over 100x" : `${(Number(v / 10n ** 14n) / 100).toFixed(2)}%`);
const bps = (v: bigint | number) => `${(Number(v) / 100).toFixed(2)}%`;
const digits = (s: string) => s.replace(/[^\d.]/g, "");

type Quote = { out: string; costBps: string; source: "quoter" | "estimate"; decimals: number };

export type TicketProps = {
  asset: string; // slug for the quote API
  symbol: string;
  decimals: number;
  priceWad: string;
  listed: boolean;
  slot: number | null;
  ltvBps: number | null;
  ltBps: number | null;
  maxExposureUsd: string | null;
  route: string | null; // venue and fee tier, for example "Uniswap v3 0.05%"
};

const PRESETS = ["100", "250", "500", "1000"];
const SLIPS: [string, number | null][] = [["Auto", null], ["0.5%", 50], ["1%", 100], ["2%", 200]];

export function OrderTicket(p: TicketProps) {
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [size, setSize] = useState("250");
  const [cash, setCash] = useState("1000");
  const [debt, setDebt] = useState("400");
  const [held, setHeld] = useState("0");
  const [slip, setSlip] = useState<number | null>(null);
  const [q, setQ] = useState<Quote | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const sizeWad = toWad(size);

  // Live quote, debounced.
  useEffect(() => {
    if (sizeWad <= 0n) {
      setQ(null);
      return;
    }
    const ctl = new AbortController();
    setLoading(true);
    const id = setTimeout(() => {
      fetch(`/api/market/${encodeURIComponent(p.asset)}/quote?side=${side}&usd=${encodeURIComponent(size)}`, { signal: ctl.signal })
        .then((r) => (r.ok ? r.json() : null))
        .then((j: Quote | null) => setQ(j))
        .catch(() => {})
        .finally(() => setLoading(false));
    }, 350);
    return () => {
      clearTimeout(id);
      ctl.abort();
    };
  }, [p.asset, side, size, sizeWad]);

  const costBps = q ? BigInt(q.costBps) : 0n;
  const slipBps = BigInt(slip ?? Math.max(50, Number(costBps) + 20));
  const out = q ? BigInt(q.out) : 0n;
  const minOut = (out * (10_000n - slipBps)) / 10_000n;
  const fmtOut = (v: bigint) => (side === "buy" ? `${formatUnits(v, p.decimals, 4, true)} ${p.symbol}` : usd(v));

  const sim = useMemo(() => {
    if (!p.listed || p.ltvBps === null || p.ltBps === null || p.maxExposureUsd === null) return null;
    return simulateTrade({
      positions: [
        { ticker: "USDG", valueUsd: toWad(cash), ltvBps: USDG_LIMIT_BPS, ltBps: USDG_LIMIT_BPS },
        { ticker: p.symbol, valueUsd: toWad(held), ltvBps: p.ltvBps, ltBps: p.ltBps },
      ],
      debtUsd: toWad(debt),
      trade: { ticker: p.symbol, side, usd: sizeWad, costBps, ltvBps: p.ltvBps, ltBps: p.ltBps },
      maxExposureUsd: BigInt(p.maxExposureUsd),
    });
  }, [p, cash, debt, held, side, sizeWad, costBps]);

  const instruction = useMemo(() => {
    if (!p.listed || p.slot === null || sizeWad <= 0n) return null;
    const price = BigInt(p.priceWad);
    const amountIn = side === "buy" ? sizeWad / 10n ** 12n : price === 0n ? 0n : (sizeWad * 10n ** BigInt(p.decimals)) / price;
    const args = { slotIn: side === "buy" ? 0 : p.slot, slotOut: side === "buy" ? p.slot : 0, amountIn: amountIn.toString() };
    return JSON.stringify([{ tool: "veil_quote_trade", args }, { tool: "veil_trade", args: { ...args, slippageBps: Number(slipBps) } }], null, 2);
  }, [p.listed, p.slot, p.priceWad, p.decimals, side, sizeWad, slipBps]);

  const blocked = sim ? !sim.ok : !p.listed;
  return (
    <div className={`ticket ticket-${side}`}>
      <div className="ticket-sides" role="group" aria-label="Side">
        <button type="button" aria-pressed={side === "buy"} className="ts-buy" onClick={() => setSide("buy")}>{c.simBuy}</button>
        <button type="button" aria-pressed={side === "sell"} className="ts-sell" onClick={() => setSide("sell")}>{c.simSell}</button>
      </div>

      <label className="tk-field">
        <span>{c.amount}</span>
        <span className="tk-input">
          <input inputMode="decimal" value={size} onChange={(e) => setSize(digits(e.target.value))} aria-label={`${c.amount} in USD`} />
          <b>USD</b>
        </span>
      </label>
      <div className="tk-presets">
        {PRESETS.map((x) => (
          <button key={x} type="button" aria-pressed={size === x} onClick={() => setSize(x)}>${Number(x).toLocaleString("en-US")}</button>
        ))}
        {sim && side === "buy" && sim.maxBuyUsd < 10n ** 30n ? (
          <button type="button" aria-pressed={false} onClick={() => setSize(formatUnits(sim.maxBuyUsd, 18, 2).replace(/,/g, ""))}>Max</button>
        ) : null}
      </div>

      <div className="tk-quote" aria-live="polite">
        <div className="tk-row"><span>{c.youGet}</span><b className="mono">{q ? fmtOut(out) : loading ? "..." : "n/a"}</b></div>
        <div className="tk-row"><span>{c.impact}</span><b className={`mono${costBps > 100n ? " dn" : ""}`}>{q ? bps(costBps) : "n/a"}</b></div>
        <div className="tk-row"><span>{c.minOut}</span><b className="mono">{q ? fmtOut(minOut) : "n/a"}</b></div>
        <div className="tk-row">
          <span>{c.slippage}</span>
          <span className="tk-slips" role="group" aria-label={c.slippage}>
            {SLIPS.map(([l, v]) => (
              <button key={l} type="button" aria-pressed={slip === v} onClick={() => setSlip(v)}>{v === null && slip === null ? `Auto ${bps(slipBps)}` : l}</button>
            ))}
          </span>
        </div>
        {p.route ? <div className="tk-row"><span>{c.route}</span><span className="mono">{side === "buy" ? `USDG to ${p.symbol}` : `${p.symbol} to USDG`}, {p.route}</span></div> : null}
        <div className="tk-src">{q?.source === "quoter" ? c.quoteLive : c.quoteEst}. {c.marketPrice} {fmtPrice(p.priceWad)}</div>
      </div>

      {sim ? (
        <details className="tk-lease" open>
          <summary>{c.lease}</summary>
          <p className="muted">{c.leaseHint}</p>
          <div className="tk-grid">
            <label><span>{c.simCash}</span><input inputMode="decimal" value={cash} onChange={(e) => setCash(digits(e.target.value))} /></label>
            <label><span>{c.simDebt}</span><input inputMode="decimal" value={debt} onChange={(e) => setDebt(digits(e.target.value))} /></label>
            <label className="span2"><span>{c.simHolding}, {p.symbol}</span><input inputMode="decimal" value={held} onChange={(e) => setHeld(digits(e.target.value))} /></label>
          </div>
          <div className="tk-row"><span>Tension</span><b className="mono">{tension(sim.before.tensionWad)} to {tension(sim.after.tensionWad)}</b></div>
          <div className="tk-row"><span>Band</span><b className="tk-bands"><BandPill band={sim.before.band} /> to <BandPill band={sim.after.band} /></b></div>
          <div className="tk-row"><span>Exposure after, cap {usd(BigInt(p.maxExposureUsd!))}</span><b className="mono">{usd(sim.after.exposureUsd)}</b></div>
          <div className="tk-row"><span>{c.simLiq}</span><b className="mono">{sim.liquidationMoveBps === null ? c.simLiqNone : `${(Number(sim.liquidationMoveBps) / 100).toFixed(1)}%`}</b></div>
          <div className="tk-row"><span>{c.simMax}</span><b className="mono">{sim.maxBuyUsd > 10n ** 30n ? "no limit from tension" : usd(sim.maxBuyUsd)}</b></div>
          <div className="tk-row"><span>Result</span><Pill tone={sim.ok ? "ok" : "ba"}>{sim.ok ? c.simAllowed : c.simBlocked}</Pill></div>
          {sim.reasons.length ? <ul className="tk-reasons">{sim.reasons.map((x) => <li key={x}>{x}</li>)}</ul> : null}
        </details>
      ) : null}

      {instruction ? (
        <>
          <button
            type="button"
            className={`tk-go ${side}`}
            disabled={blocked}
            onClick={() => navigator.clipboard?.writeText(instruction).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}
          >
            {copied ? c.copied : `${c.copyInstruction}: ${side === "buy" ? c.simBuy : c.simSell} ${p.symbol}`}
          </button>
          <details className="tk-json">
            <summary>{c.simInstruction}</summary>
            <p className="muted">{c.simInstructionDesc}</p>
            <pre className="code pre">{instruction}</pre>
          </details>
        </>
      ) : (
        <p className="tk-note">{c.notTradable} <Link className="alink" href="/dock">{marketsCopy.queue.eyebrow}</Link></p>
      )}
      <p className="tk-foot muted">{c.ticketDesc}</p>
    </div>
  );
}

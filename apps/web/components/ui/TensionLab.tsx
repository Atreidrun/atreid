"use client";
// Interactive explainer: how tension moves with price, debt and tide (docs/05 section 2). Illustration only, no data.
import { useState } from "react";
import { copy } from "@atreid/shared";

const WAD = 10n ** 18n;
const BPS = 10_000n;
// θ_proof = (1 - Δ) × 0.95 with Δ = 300 bps (docs/18 section 6.1).
const THETA = (WAD * (BPS - 300n) * 95n) / (BPS * 100n);
const STOCK_UNITS = 10n;
// 92.15%, printed with two decimals so the label matches the limit exactly.
const THETA_TEXT = `${(Number((THETA * 10_000n) / WAD) / 100).toFixed(2)}%`;
const CASH_USD = 500n;

function tensionWad(priceUsd: bigint, debtUsd: bigint, ltStockBps: bigint): bigint {
  const liq = (STOCK_UNITS * priceUsd * ltStockBps + CASH_USD * 9500n) * WAD / BPS;
  if (debtUsd === 0n) return 0n;
  if (liq === 0n) return 10n * WAD;
  return (debtUsd * WAD * WAD + liq - 1n) / liq;
}

function band(t: bigint): { name: string; cls: string } {
  if (t < (WAD * 60n) / 100n) return { name: copy.bands.slack, cls: "ok" };
  if (t < (WAD * 85n) / 100n) return { name: copy.bands.taut, cls: "ok" };
  if (t <= THETA) return { name: copy.bands.strained, cls: "wa" };
  // Between the proof limit and 100% the Lease is not lapsed yet: it has until its deadline to repay or add capital.
  if (t < WAD) return { name: "Over the proof limit", cls: "wa" };
  return { name: copy.bands.snapped, cls: "ba" };
}

export function TensionLab() {
  const [price, setPrice] = useState(180);
  const [debt, setDebt] = useState(900);
  const [low, setLow] = useState(false);
  const t = tensionWad(BigInt(price), BigInt(debt), low ? 5000n : 6500n);
  const b = band(t);
  // Display only: tension as a percentage of the proof limit.
  const shown = Number((t * 1000n) / WAD) / 10;
  const fill = Math.min(100, Number((t * 100n) / THETA));
  return (
    <div className="lab">
      <div className="lab-in">
        <label>Stock price <b className="mono">${price}</b>
          <input type="range" min={60} max={260} step={5} value={price} onChange={(e) => setPrice(Number(e.target.value))} aria-label="Stock price in USD" />
        </label>
        <label>Debt <b className="mono">${debt}</b>
          <input type="range" min={0} max={1500} step={50} value={debt} onChange={(e) => setDebt(Number(e.target.value))} aria-label="Debt in USD" />
        </label>
        <div className="seg" role="radiogroup" aria-label="Tide">
          <button type="button" role="radio" aria-checked={!low} className={!low ? "on" : ""} onClick={() => setLow(false)}>High tide</button>
          <button type="button" role="radio" aria-checked={low} className={low ? "on" : ""} onClick={() => setLow(true)}>Low tide</button>
        </div>
      </div>
      <div className="lab-out" aria-live="polite">
        <div className="lab-num"><span className="mono">{shown > 999 ? "999%+" : `${shown.toFixed(1)}%`}</span><span className={`pill p-${b.cls}`}>{b.name}</span></div>
        <div className="lab-bar" aria-hidden><i style={{ width: `${fill}%` }} className={b.cls} /></div>
        <p className="muted">A Lease holding 10 Stock Tokens and 500 USDG. Above {THETA_TEXT} the agent can't prove health and must repay or add capital before its deadline. At 100% the line snaps. Low tide counts the tokens for less.</p>
      </div>
    </div>
  );
}

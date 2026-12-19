"use client";
// Open, close and fund positions on Ebb, and provide liquidity (add-on). Dummy mode shows the calls (R10).
import { useCallback, useState } from "react";
import type { Address } from "viem";
import { tideHedgeAbi, moreAddonsCopy, type Hedge } from "@atreid/shared";
import { AmountInput, DemoAction } from "@/components/client";
import { sendTx, approveExact, type AddonCfg, type AddonSession } from "./wallet";
import { TxLine } from "./TxLine";
import { useAddon, Seg, Select, Note, fmtUsdg } from "./kit";

const c = moreAddonsCopy.hedge;
const W = 10n ** 18n;
const B = 10_000n;
const usd18 = (v: bigint) => `$${(v / W).toLocaleString("en-US")}.${((v % W) / 10n ** 16n).toString().padStart(2, "0")}`;
type Pos = { asset: string; ticker: string; long: boolean; size: bigint; margin: bigint; pnl: bigint; equity: bigint; under: boolean };

/** Rough numbers for an order before it is sent: notional, fee, leverage and the price where it could be reeled in. */
export function preview(h: Pick<Hedge, "feeBps" | "spreadBps" | "maintBps">, priceWad: bigint, long: boolean, margin: bigint, size: bigint) {
  const entryPx = long ? (priceWad * (B + BigInt(h.spreadBps))) / B : (priceWad * (B - BigInt(h.spreadBps))) / B;
  const notional = (size * entryPx) / W;
  const feeUsdg = (notional * BigInt(h.feeBps) + B * 10n ** 12n - 1n) / (B * 10n ** 12n);
  const net = margin > feeUsdg ? margin - feeUsdg : 0n;
  const lev100 = net > 0n ? (notional * 100n) / (net * 10n ** 12n) : 0n;
  const maint = (notional * BigInt(h.maintBps)) / B;
  let liq = 0n;
  if (size > 0n) {
    const exitNeeded = long ? notional - net * 10n ** 12n + maint : notional + net * 10n ** 12n - maint;
    const exitPx = exitNeeded > 0n ? (exitNeeded * W) / size : 0n;
    liq = long ? (exitPx * B) / (B - BigInt(h.spreadBps)) : (exitPx * B) / (B + BigInt(h.spreadBps));
  }
  return { notional, feeUsdg, lev100, liq };
}

export function HedgePanel({ h, live }: { h: Hedge; live: AddonCfg | null }) {
  const [mode, setMode] = useState<"trade" | "provide" | "mine">("trade");
  const [asset, setAsset] = useState(h.markets[0]?.asset ?? "");
  const [long, setLong] = useState<"long" | "short">("short");
  const [margin, setMargin] = useState<bigint | null>(null);
  const [size, setSize] = useState<bigint | null>(null);
  const [lpMode, setLpMode] = useState<"in" | "out">("in");
  const [amount, setAmount] = useState<bigint | null>(null);
  const [more, setMore] = useState<Record<string, bigint | null>>({});
  const [lp, setLp] = useState<{ shares: bigint; value: bigint } | null>(null);
  const [pos, setPos] = useState<Pos[]>([]);

  const refresh = useCallback(async (s: AddonSession) => {
    if (!h.address) return;
    const read = (fn: string, args: unknown[]) => s.pc.readContract({ address: h.address as Address, abi: tideHedgeAbi, functionName: fn as never, args: args as never });
    const [shares, value] = await Promise.all([read("lpSharesOf", [s.account]), read("lpBalanceOf", [s.account])]);
    setLp({ shares: shares as bigint, value: value as bigint });
    const rows = await Promise.all(h.markets.map(async (m) => {
      const [p, v] = await Promise.all([read("position", [s.account, m.asset]), read("positionValue", [s.account, m.asset])]);
      const q = p as { size: bigint; margin: bigint; long: boolean };
      const [pnl, , equity, , under] = v as readonly [bigint, bigint, bigint, bigint, boolean, boolean];
      return q.size > 0n ? { asset: m.asset, ticker: m.ticker, long: q.long, size: q.size, margin: q.margin, pnl, equity, under } : null;
    }));
    setPos(rows.filter((x): x is Pos => !!x));
  }, [h.address, h.markets]);

  const a = useAddon(live, h.address, refresh);
  const addr = a.address!;
  const m = h.markets.find((x) => x.asset === asset);
  const pv = m && margin && size ? preview(h, BigInt(m.priceWad), long === "long", margin, size) : null;
  const tooMuch = pv ? pv.lev100 > BigInt(h.maxLeverage) * 100n : false;

  const open = () => a.run(async (s, sent) => {
    if (!margin || !size || !m) throw new Error("Pick a stock, a margin and a size.");
    await approveExact(s, addr, margin, sent);
    a.setTx({ state: "wallet" });
    return sendTx(s, addr, tideHedgeAbi, "open", [m.asset, long === "long", margin, size], sent);
  }, "Position open. It stays open through low tide.");

  const provide = () => a.run(async (s, sent) => {
    if (!amount) throw new Error("Enter an amount.");
    if (lpMode === "in") {
      await approveExact(s, addr, amount, sent);
      a.setTx({ state: "wallet" });
      return sendTx(s, addr, tideHedgeAbi, "deposit", [amount], sent);
    }
    if (!lp || lp.value === 0n) throw new Error("Nothing to withdraw.");
    const shares = amount >= lp.value ? lp.shares : (amount * lp.shares + lp.value - 1n) / lp.value;
    return sendTx(s, addr, tideHedgeAbi, "withdraw", [shares, s.account], sent);
  }, lpMode === "in" ? "Added to the pool." : "Withdrawn to your wallet.");

  const addMargin = (p: Pos) => a.run(async (s, sent) => {
    const v = more[p.asset];
    if (!v) throw new Error("Enter an amount.");
    await approveExact(s, addr, v, sent);
    a.setTx({ state: "wallet" });
    return sendTx(s, addr, tideHedgeAbi, "addMargin", [p.asset, v], sent);
  }, "Margin added.");

  const disabled = !h.available || a.busy;
  return (
    <div>
      <Seg label="Action" value={mode} onChange={setMode} options={[["trade", c.open], ["provide", c.provide], ["mine", "Yours"]]} />
      {mode === "trade" ? (
        h.markets.length === 0 ? <p className="muted">{c.noMarket}</p> : (
          <>
            {!h.tradable ? <p className="muted" role="status">{c.closed}</p> : null}
            <Select label="Stock" value={asset} onChange={setAsset} options={h.markets.map((x) => [x.asset, `${x.ticker} at ${usd18(BigInt(x.priceWad))}${x.stale ? " (stale)" : ""}`])} />
            <Seg label="Side" value={long} onChange={setLong} options={[["short", c.short], ["long", c.long]]} />
            <AmountInput key={`m-${asset}`} decimals={6} label={c.margin} max={live && a.wallet !== null ? a.wallet : undefined} onChange={setMargin} />
            <AmountInput key={`s-${asset}`} decimals={18} label={`${c.size} (shares)`} token={m?.ticker ?? "Shares"} onChange={setSize} />
            {pv ? (
              <p className={tooMuch ? "err" : "muted"} style={{ fontSize: 13 }}>
                Notional <span className="mono">{usd18(pv.notional)}</span>, fee <span className="mono">{fmtUsdg(pv.feeUsdg)}</span>, leverage <span className="mono">{(Number(pv.lev100) / 100).toFixed(2)}x</span>{tooMuch ? ` is above the ${h.maxLeverage}x limit` : ""}. Can be reeled in near <span className="mono">{usd18(pv.liq)}</span>, before carry.
              </p>
            ) : null}
            <div style={{ marginTop: 8 }}>
              {live ? <button type="button" className="btn" disabled={!margin || !size || tooMuch || !h.tradable || disabled} onClick={open}>{a.s ? c.open : "Connect wallet"}</button>
                : <DemoAction label={c.open} fn="TideHedge.open" args={{ asset: m?.ticker ?? "", side: long, margin: margin ? fmtUsdg(margin) : "margin", size: size ? `${size} wei` : "size" }} result="position open at the oracle price plus the spread" />}
            </div>
          </>
        )
      ) : null}
      {mode === "provide" ? (
        <>
          <Seg label="Pool" value={lpMode} onChange={setLpMode} options={[["in", c.provide], ["out", c.withdraw]]} />
          {lp ? <p className="muted" style={{ fontSize: 13 }}>Your pool balance: <span className="mono">{fmtUsdg(lp.value)}</span></p> : null}
          <AmountInput key={lpMode} decimals={6} label={lpMode === "in" ? c.provide : c.withdraw} max={lpMode === "out" ? (lp?.value ?? undefined) : live && a.wallet !== null ? a.wallet : undefined} onChange={setAmount} />
          <div style={{ marginTop: 8 }}>
            {live ? <button type="button" className="btn" disabled={!amount || disabled} onClick={provide}>{a.s ? (lpMode === "in" ? c.provide : c.withdraw) : "Connect wallet"}</button>
              : <DemoAction label={lpMode === "in" ? c.provide : c.withdraw} fn={`TideHedge.${lpMode === "in" ? "deposit" : "withdraw"}`} args={{ amount: amount ? fmtUsdg(amount) : "amount" }} result={lpMode === "in" ? "pool shares at the deposit value" : "USDG out of the free part of the pool"} />}
          </div>
          <Note>With positions open, provider moves need fresh prices, so they wait for high tide. Money set aside for open gains can't be withdrawn.</Note>
        </>
      ) : null}
      {mode === "mine" ? (
        !live ? <p className="muted">In live mode this lists your positions with their value now.</p>
        : !a.s ? <button type="button" className="btn" onClick={a.connect}>Connect wallet</button>
        : pos.length === 0 ? <p className="muted">This wallet has no open position.</p>
        : pos.map((p) => (
          <div key={p.asset} style={{ padding: "10px 0", borderBottom: "1px solid var(--line)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <b>{p.ticker} {p.long ? c.long : c.short}</b>
              <span className={p.pnl < 0n ? "err" : "muted"}>Result <span className="mono">{fmtUsdg(p.pnl)}</span></span>
            </div>
            <div className="muted" style={{ fontSize: 13 }}>{c.margin} <span className="mono">{fmtUsdg(p.margin)}</span> · Equity <span className="mono">{fmtUsdg(p.equity)}</span>{p.under ? " · under maintenance" : ""}</div>
            <AmountInput key={`am-${p.asset}`} decimals={6} label={c.addMargin} onChange={(v) => setMore((x) => ({ ...x, [p.asset]: v }))} />
            <div style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap" }}>
              <button type="button" className="btn sm" disabled={!more[p.asset] || disabled} onClick={() => addMargin(p)}>{c.addMargin}</button>
              <button type="button" className="btn ghost sm" disabled={!h.tradable || disabled} onClick={() => a.run((s, sent) => sendTx(s, addr, tideHedgeAbi, "close", [p.asset], sent), "Closed. What was left is in your wallet.")}>{c.close}</button>
            </div>
          </div>
        ))
      ) : null}
      {live ? <TxLine tx={a.tx} explorer={live.explorer} /> : null}
      <Note>{c.gapNote}</Note>
    </div>
  );
}

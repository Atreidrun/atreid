"use client";
// Buy, issue and manage Bonds (add-on). Dummy mode shows the calls (R10).
import { useCallback, useState } from "react";
import { bondMarketAbi, moreAddonsCopy, type Bonds } from "@atreid/shared";
import { AmountInput, DemoAction } from "@/components/client";
import { sendTx, approveExact, type AddonCfg, type AddonSession } from "./wallet";
import { TxLine } from "./TxLine";
import { useAddon, Seg, Select, NumField, Note, fmtUsdg, toBps, daysToSec } from "./kit";

const c = moreAddonsCopy.bonds;
type Mine = { id: string; name: string; state: string; units: bigint; claimable: bigint; issuer: boolean; canDefault: boolean; due: bigint; saleEnded: boolean };

export function BondPanel({ b, leases, live }: { b: Bonds; leases: { leaseId: string; name: string }[]; live: AddonCfg | null }) {
  const onSale = b.bonds.filter((x) => x.state === "sale");
  const [mode, setMode] = useState<"buy" | "issue" | "mine">(onSale.length ? "buy" : "issue");
  const [bondId, setBondId] = useState(onSale[0]?.id ?? "");
  const [lease, setLease] = useState(leases[0]?.leaseId ?? "");
  const [amount, setAmount] = useState<bigint | null>(null);
  const [rate, setRate] = useState("10");
  const [term, setTerm] = useState("30");
  const [repay, setRepay] = useState<Record<string, bigint | null>>({});
  const [mine, setMine] = useState<Mine[]>([]);

  const refresh = useCallback(async (s: AddonSession) => {
    if (!b.address) return;
    const read = (fn: string, args: unknown[]) => s.pc.readContract({ address: b.address as `0x${string}`, abi: bondMarketAbi, functionName: fn as never, args: args as never });
    const rows = await Promise.all(b.bonds.map(async (x) => {
      const id = BigInt(x.id);
      const [units, claimable, canDefault, raw] = await Promise.all([read("unitsOf", [id, s.account]), read("claimable", [id, s.account]), read("canDefault", [id]), read("bond", [id])]);
      const bond = raw as { issuer: string; owed: bigint; repaid: bigint };
      return {
        id: x.id, name: x.name, state: x.state, units: units as bigint, claimable: claimable as bigint, issuer: bond.issuer.toLowerCase() === s.account.toLowerCase(),
        canDefault: canDefault as boolean, due: bond.owed - bond.repaid, saleEnded: Date.parse(x.saleEndsAt) <= Date.now(),
      };
    }));
    setMine(rows.filter((r) => r.units > 0n || r.issuer || r.canDefault));
  }, [b.address, b.bonds]);

  const a = useAddon(live, b.address, refresh);
  const addr = a.address!;
  const rateBps = toBps(rate);
  const termSec = daysToSec(term);
  const collateral = amount ? (amount * BigInt(b.collateralBps) + 9_999n) / 10_000n : 0n;
  const sel = onSale.find((x) => x.id === bondId);
  const room = sel ? BigInt(sel.face) - BigInt(sel.sold) : 0n;

  const buy = () => a.run(async (s, sent) => {
    if (!amount || !bondId) throw new Error("Pick a bond and an amount.");
    await approveExact(s, addr, amount, sent);
    a.setTx({ state: "wallet" });
    return sendTx(s, addr, bondMarketAbi, "buy", [BigInt(bondId), amount], sent);
  }, "Units bought. They pay out when the owner repays.");

  const issue = () => a.run(async (s, sent) => {
    if (!amount || rateBps === null || termSec === null) throw new Error("Fill in the size, rate and term.");
    await approveExact(s, addr, collateral, sent);
    a.setTx({ state: "wallet" });
    return sendTx(s, addr, bondMarketAbi, "issue", [BigInt(lease), amount, rateBps, BigInt(termSec)], sent);
  }, "Bond issued. It is on sale for 3 days.");

  const act = (fn: string, id: string, done: string, args?: unknown[]) => a.run((s, sent) => sendTx(s, addr, bondMarketAbi, fn, args ?? [BigInt(id)], sent), done);

  const doRepay = (id: string) => a.run(async (s, sent) => {
    const v = repay[id];
    if (!v) throw new Error("Enter an amount to repay.");
    await approveExact(s, addr, v, sent);
    a.setTx({ state: "wallet" });
    return sendTx(s, addr, bondMarketAbi, "repay", [BigInt(id), v], sent);
  }, "Repayment received. Holders can claim their share.");

  const disabled = !b.available || a.busy;
  return (
    <div>
      <Seg label="Action" value={mode} onChange={setMode} options={[["buy", c.buy], ["issue", c.issue], ["mine", "Yours"]]} />
      {mode === "buy" ? (
        onSale.length === 0 ? <p className="muted">No bond is on sale right now.</p> : (
          <>
            <Select label="Bond" value={bondId} onChange={setBondId} options={onSale.map((x) => [x.id, `${x.name}: ${(x.rateBps / 100).toFixed(2)}% for ${Math.round(x.termSeconds / 86400)} days`])} />
            {sel ? <p className="muted" style={{ fontSize: 13 }}>Room left: <span className="mono">{fmtUsdg(room)}</span></p> : null}
            <AmountInput key={`buy-${bondId}`} decimals={6} label={c.buy} max={live && a.wallet !== null ? (a.wallet < room ? a.wallet : room) : room} onChange={setAmount} />
            <div style={{ marginTop: 12 }}>
              {live ? <button type="button" className="btn" disabled={!amount || disabled} onClick={buy}>{a.s ? c.buy : "Connect wallet"}</button>
                : <DemoAction label={c.buy} fn="BondMarket.buy" args={{ id: bondId, amount: amount ? fmtUsdg(amount) : "amount" }} result="one unit per USDG, paid out on repayment" />}
            </div>
          </>
        )
      ) : null}
      {mode === "issue" ? (
        <>
          <Select label="Your Lease" value={lease} onChange={setLease} options={leases.map((l) => [l.leaseId, `${l.name} (Lease ${l.leaseId})`])} />
          <AmountInput key="issue" decimals={6} label={c.face} max={BigInt(b.maxFace)} onChange={setAmount} />
          <div className="grid g2" style={{ gap: 10 }}>
            <NumField label={c.rate} value={rate} onChange={setRate} unit="%" hint={`Max ${b.maxRateBps / 100}%`} />
            <NumField label={c.term} value={term} onChange={setTerm} unit="days" hint="7 to 180" />
          </div>
          <p className="muted" style={{ fontSize: 13 }}>{c.collateral} posted now: <span className="mono">{fmtUsdg(collateral)}</span> ({b.collateralBps / 100}% of the size). Unused collateral comes back when the bond starts.</p>
          <div style={{ marginTop: 8 }}>
            {live ? <button type="button" className="btn" disabled={!amount || rateBps === null || termSec === null || !lease || disabled} onClick={issue}>{a.s ? c.issue : "Connect wallet"}</button>
              : <DemoAction label={c.issue} fn="BondMarket.issue" args={{ leaseId: lease, face: amount ? fmtUsdg(amount) : "size", rateBps: String(rateBps ?? "rate"), term: `${term} days` }} result="bond on sale for 3 days, collateral held by the contract" />}
          </div>
        </>
      ) : null}
      {mode === "mine" ? (
        !live ? <p className="muted">In live mode this lists your units, what you can claim and the bonds you issued.</p>
        : !a.s ? <button type="button" className="btn" onClick={a.connect}>Connect wallet</button>
        : mine.length === 0 ? <p className="muted">This wallet holds no units and issued no bond.</p>
        : mine.map((m) => (
          <div key={m.id} style={{ padding: "10px 0", borderBottom: "1px solid var(--line)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <b>{m.name} <span className="muted" style={{ fontWeight: 400 }}>bond {m.id}</span></b>
              <span className="muted">{c.states[m.state as keyof typeof c.states]}</span>
            </div>
            {m.units > 0n ? <div className="muted" style={{ fontSize: 13 }}>Your units: <span className="mono">{fmtUsdg(m.units)}</span></div> : null}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
              {m.claimable > 0n ? <button type="button" className="btn sm" disabled={disabled} onClick={() => act("claim", m.id, "Claimed.")}>{c.claim} {fmtUsdg(m.claimable)}</button> : null}
              {m.state === "cancelled" && m.units > 0n ? <button type="button" className="btn sm" disabled={disabled} onClick={() => act("refund", m.id, "Refunded.")}>{c.refund}</button> : null}
              {m.state === "sale" && (m.issuer || m.saleEnded) ? <button type="button" className="btn sm" disabled={disabled} onClick={() => act("activate", m.id, m.issuer ? "Bond started. Proceeds are in your wallet." : "Bond started. Interest runs from now.")}>{c.activate}</button> : null}
              {m.issuer && m.state === "sale" ? <button type="button" className="btn ghost sm" disabled={disabled} onClick={() => act("cancel", m.id, "Bond cancelled. Collateral returned; buyers can refund.")}>Cancel</button> : null}
              {m.canDefault ? <button type="button" className="btn ghost sm" disabled={disabled} onClick={() => act("markDefault", m.id, "Marked in default. Holders can claim what is left.")}>{c.markDefault}</button> : null}
            </div>
            {m.issuer && m.state === "active" ? (
              <div style={{ marginTop: 8 }}>
                <AmountInput key={`repay-${m.id}`} decimals={6} label={`${c.repay} (due ${fmtUsdg(m.due)})`} max={m.due} onChange={(v) => setRepay((r) => ({ ...r, [m.id]: v }))} />
                <button type="button" className="btn sm" style={{ marginTop: 8 }} disabled={!repay[m.id] || disabled} onClick={() => doRepay(m.id)}>{c.repay}</button>
              </div>
            ) : null}
          </div>
        ))
      ) : null}
      {live ? <TxLine tx={a.tx} explorer={live.explorer} /> : null}
      <Note>Units can't be transferred. The contract refuses a buy from the issuer and any bond from a Lease that is not eligible.</Note>
    </div>
  );
}

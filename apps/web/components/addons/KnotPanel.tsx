"use client";
// Borrow from a Knot line, post a line, and manage lines and loans (add-on). Dummy mode shows the calls (R10).
import { useCallback, useState } from "react";
import { knotDeskAbi, moreAddonsCopy, simpleInterest, copy, type Knot } from "@atreid/shared";
import { AmountInput, DemoAction } from "@/components/client";
import { sendTx, approveExact, type AddonCfg, type AddonSession } from "./wallet";
import { TxLine } from "./TxLine";
import { useAddon, Seg, Select, NumField, Note, fmtUsdg, toBps, daysToSec } from "./kit";

const c = moreAddonsCopy.knot;
type MyLine = { id: string; available: bigint; lent: bigint; closed: boolean };
type MyLoan = { id: string; owed: bigint; principal: bigint; rateBps: number; mine: boolean; canDefault: boolean; name: string };

export function KnotPanel({ k, leases, live }: { k: Knot; leases: { leaseId: string; name: string; tier: number }[]; live: AddonCfg | null }) {
  const open = k.lines.filter((l) => !l.closed && BigInt(l.available) > 0n);
  const [mode, setMode] = useState<"borrow" | "lend" | "mine">(open.length ? "borrow" : "lend");
  const [lineId, setLineId] = useState(open[0]?.id ?? "");
  const [lease, setLease] = useState(leases[0]?.leaseId ?? "");
  const [amount, setAmount] = useState<bigint | null>(null);
  const [term, setTerm] = useState("7");
  const [rate, setRate] = useState("12");
  const [maxTerm, setMaxTerm] = useState("14");
  const [minTier, setMinTier] = useState("1");
  const [coll, setColl] = useState(String(k.minCollateralBps / 100));
  const [move, setMove] = useState<Record<string, bigint | null>>({});
  const [lines, setLines] = useState<MyLine[]>([]);
  const [loans, setLoans] = useState<MyLoan[]>([]);

  const refresh = useCallback(async (s: AddonSession) => {
    if (!k.address) return;
    const read = (fn: string, args: unknown[]) => s.pc.readContract({ address: k.address as `0x${string}`, abi: knotDeskAbi, functionName: fn as never, args: args as never });
    const me = s.account.toLowerCase();
    const ls = await Promise.all(k.lines.map(async (l) => {
      const x = (await read("line", [BigInt(l.id)])) as { lender: string; available: bigint; lent: bigint; closed: boolean };
      return x.lender.toLowerCase() === me ? { id: l.id, available: x.available, lent: x.lent, closed: x.closed } : null;
    }));
    const lo = await Promise.all(k.loans.filter((x) => x.state === "active").map(async (x) => {
      const [raw, owed, can] = await Promise.all([read("loan", [BigInt(x.id)]), read("owedNow", [BigInt(x.id)]), read("canDefault", [BigInt(x.id)])]);
      const loan = raw as { borrower: string; principal: bigint; rateBps: number };
      const mine = loan.borrower.toLowerCase() === me;
      return mine || (can as boolean) ? { id: x.id, owed: owed as bigint, principal: loan.principal, rateBps: Number(loan.rateBps), mine, canDefault: can as boolean, name: x.borrowerName } : null;
    }));
    setLines(ls.filter((x): x is MyLine => !!x));
    setLoans(lo.filter((x): x is MyLoan => !!x));
  }, [k.address, k.lines, k.loans]);

  const a = useAddon(live, k.address, refresh);
  const addr = a.address!;
  const sel = open.find((l) => l.id === lineId);
  const termSec = daysToSec(term);
  const need = amount && sel ? (amount * BigInt(sel.collateralBps) + 9_999n) / 10_000n : 0n;
  const interest = amount && sel && termSec ? simpleInterest(amount, sel.rateBps, termSec) : 0n;
  const rateBps = toBps(rate);
  const collBps = toBps(coll);
  const maxTermSec = daysToSec(maxTerm);

  const borrow = () => a.run(async (s, sent) => {
    if (!amount || !sel || termSec === null) throw new Error("Pick a line, an amount and a term.");
    await approveExact(s, addr, need, sent);
    a.setTx({ state: "wallet" });
    return sendTx(s, addr, knotDeskAbi, "borrow", [BigInt(sel.id), BigInt(lease), amount, BigInt(termSec)], sent);
  }, "Loan sent to your wallet. Repay before maturity to get the collateral back.");

  const post = () => a.run(async (s, sent) => {
    if (!amount || rateBps === null || collBps === null || maxTermSec === null) throw new Error("Fill in every field.");
    await approveExact(s, addr, amount, sent);
    a.setTx({ state: "wallet" });
    return sendTx(s, addr, knotDeskAbi, "postLine", [BigInt(lease), amount, rateBps, BigInt(maxTermSec), Number(minTier), collBps], sent);
  }, "Line posted. Borrowers can draw from it now.");

  const repay = (l: MyLoan) => a.run(async (s, sent) => {
    // Interest keeps running until the block; an hour of headroom covers the wait. The contract takes only what is owed.
    const cap = l.owed + simpleInterest(l.principal, l.rateBps, 3600);
    await approveExact(s, addr, cap, sent);
    a.setTx({ state: "wallet" });
    return sendTx(s, addr, knotDeskAbi, "repay", [BigInt(l.id)], sent);
  }, "Repaid. Your collateral is back in your wallet.");

  const lineAct = (fn: "fundLine" | "withdrawLine", id: string) => a.run(async (s, sent) => {
    const v = move[id];
    if (!v) throw new Error("Enter an amount.");
    if (fn === "fundLine") {
      await approveExact(s, addr, v, sent);
      a.setTx({ state: "wallet" });
    }
    return sendTx(s, addr, knotDeskAbi, fn, [BigInt(id), v], sent);
  }, fn === "fundLine" ? "Line topped up." : "Withdrawn to your wallet.");

  const disabled = !k.available || a.busy;
  return (
    <div>
      <Seg label="Action" value={mode} onChange={setMode} options={[["borrow", c.borrow], ["lend", c.postLine], ["mine", "Yours"]]} />
      {mode === "borrow" ? (
        open.length === 0 ? <p className="muted">{c.noLines}</p> : (
          <>
            <Select label="Line" value={lineId} onChange={setLineId} options={open.map((l) => [l.id, `${l.lenderName}: ${(l.rateBps / 100).toFixed(2)}%, up to ${Math.round(l.maxTermSeconds / 86400)} days`])} />
            <Select label="Borrowing Lease (yours)" value={lease} onChange={setLease} options={leases.map((l) => [l.leaseId, `${l.name} (Lease ${l.leaseId})`])} />
            <AmountInput key={`b-${lineId}`} decimals={6} label={c.borrow} max={sel ? BigInt(sel.available) : undefined} onChange={setAmount} />
            <NumField label="Term" value={term} onChange={setTerm} unit="days" hint={sel ? `1 to ${Math.round(sel.maxTermSeconds / 86400)}` : undefined} />
            {sel ? <p className="muted" style={{ fontSize: 13 }}>Collateral: <span className="mono">{fmtUsdg(need)}</span> ({sel.collateralBps / 100}%). Interest to maturity: <span className="mono">{fmtUsdg(interest)}</span>. Lowest tier: {copy.tiers[sel.minBorrowerTier]}.</p> : null}
            <div style={{ marginTop: 8 }}>
              {live ? <button type="button" className="btn" disabled={!amount || termSec === null || !lease || disabled} onClick={borrow}>{a.s ? c.borrow : "Connect wallet"}</button>
                : <DemoAction label={c.borrow} fn="KnotDesk.borrow" args={{ lineId, borrowerLeaseId: lease, amount: amount ? fmtUsdg(amount) : "amount", term: `${term} days` }} result="loan in the owner's wallet, collateral held until repayment" />}
            </div>
          </>
        )
      ) : null}
      {mode === "lend" ? (
        <>
          <Select label="Lending Lease (yours)" value={lease} onChange={setLease} options={leases.map((l) => [l.leaseId, `${l.name} (Lease ${l.leaseId})`])} />
          <AmountInput key="post" decimals={6} label="Line size" max={BigInt(k.maxLine)} onChange={setAmount} />
          <div className="grid g2" style={{ gap: 10 }}>
            <NumField label={c.rate} value={rate} onChange={setRate} unit="%" hint="Max 30%" />
            <NumField label={c.maxTerm} value={maxTerm} onChange={setMaxTerm} unit="days" hint="1 to 30" />
            <NumField label={c.collateral} value={coll} onChange={setColl} unit="%" hint={`At least ${k.minCollateralBps / 100}%`} />
            <Select label={c.minTier} value={minTier} onChange={setMinTier} options={[0, 1, 2, 3].map((t) => [String(t), copy.tiers[t]!])} />
          </div>
          <div style={{ marginTop: 8 }}>
            {live ? <button type="button" className="btn" disabled={!amount || rateBps === null || collBps === null || maxTermSec === null || disabled} onClick={post}>{a.s ? c.postLine : "Connect wallet"}</button>
              : <DemoAction label={c.postLine} fn="KnotDesk.postLine" args={{ lenderLeaseId: lease, amount: amount ? fmtUsdg(amount) : "amount", rateBps: String(rateBps ?? "rate"), maxTerm: `${maxTerm} days` }} result="a line other Leases can borrow from" />}
          </div>
        </>
      ) : null}
      {mode === "mine" ? (
        !live ? <p className="muted">In live mode this lists your lines and loans, and loans anyone can mark in default.</p>
        : !a.s ? <button type="button" className="btn" onClick={a.connect}>Connect wallet</button>
        : lines.length + loans.length === 0 ? <p className="muted">This wallet has no line or loan.</p>
        : (
          <>
            {lines.map((l) => (
              <div key={`l${l.id}`} style={{ padding: "10px 0", borderBottom: "1px solid var(--line)" }}>
                <b>Line {l.id}</b> <span className="muted">{l.closed ? "closed" : "open"}</span>
                <div className="muted" style={{ fontSize: 13 }}>{c.available}: <span className="mono">{fmtUsdg(l.available)}</span> · {c.lent}: <span className="mono">{fmtUsdg(l.lent)}</span></div>
                <AmountInput key={`m-${l.id}`} decimals={6} label="Amount" onChange={(v) => setMove((m) => ({ ...m, [l.id]: v }))} />
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
                  {!l.closed ? <button type="button" className="btn sm" disabled={!move[l.id] || disabled} onClick={() => lineAct("fundLine", l.id)}>{c.fund}</button> : null}
                  <button type="button" className="btn ghost sm" disabled={!move[l.id] || disabled} onClick={() => lineAct("withdrawLine", l.id)}>{c.withdraw}</button>
                  {!l.closed ? <button type="button" className="btn ghost sm" disabled={disabled} onClick={() => a.run((s, sent) => sendTx(s, addr, knotDeskAbi, "closeLine", [BigInt(l.id)], sent), "Line closed. Repayments still come in.")}>{c.close}</button> : null}
                </div>
              </div>
            ))}
            {loans.map((l) => (
              <div key={`n${l.id}`} style={{ padding: "10px 0", borderBottom: "1px solid var(--line)", display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <span><b>{l.name}</b> <span className="muted">loan {l.id}</span><br /><span className="muted" style={{ fontSize: 13 }}>{c.owedNow}: <span className="mono">{fmtUsdg(l.owed)}</span></span></span>
                <span style={{ display: "flex", gap: 8 }}>
                  {l.mine ? <button type="button" className="btn sm" disabled={disabled} onClick={() => repay(l)}>{c.repay}</button> : null}
                  {l.canDefault ? <button type="button" className="btn ghost sm" disabled={disabled} onClick={() => a.run((s, sent) => sendTx(s, addr, knotDeskAbi, "markDefault", [BigInt(l.id)], sent), "Marked in default. The collateral went to the line.")}>{c.markDefault}</button> : null}
                </span>
              </div>
            ))}
          </>
        )
      ) : null}
      {live ? <TxLine tx={a.tx} explorer={live.explorer} /> : null}
      <Note>{c.selfDealing} Every loan needs the borrowing Lease to be active, never lapsed and proven within a day.</Note>
    </div>
  );
}

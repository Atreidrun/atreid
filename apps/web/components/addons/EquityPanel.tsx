"use client";
// Buy certificates, open a round and pay holders (Crew, add-on). Dummy mode shows the calls (R10).
import { useCallback, useState } from "react";
import type { Address } from "viem";
import { agentEquityAbi, moreAddonsCopy, type Equity } from "@atreid/shared";
import { AmountInput, DemoAction } from "@/components/client";
import { sendTx, approveExact, type AddonCfg, type AddonSession } from "./wallet";
import { TxLine } from "./TxLine";
import { useAddon, Seg, Select, NumField, Note, fmtUsdg, toBps, daysToSec } from "./kit";

const c = moreAddonsCopy.equity;
type Mine = { id: string; name: string; state: string; units: bigint; pending: bigint; issuer: boolean; saleEnded: boolean };

export function EquityPanel({ e, leases, live }: { e: Equity; leases: { leaseId: string; name: string }[]; live: AddonCfg | null }) {
  const sale = e.rounds.filter((r) => r.state === "sale");
  const [mode, setMode] = useState<"buy" | "open" | "mine">(sale.length ? "buy" : "open");
  const [roundId, setRoundId] = useState(sale[0]?.id ?? "");
  const [lease, setLease] = useState(leases[0]?.leaseId ?? "");
  const [amount, setAmount] = useState<bigint | null>(null);
  const [pledge, setPledge] = useState("20");
  const [term, setTerm] = useState("90");
  const [pay, setPay] = useState<Record<string, bigint | null>>({});
  const [mine, setMine] = useState<Mine[]>([]);

  const refresh = useCallback(async (s: AddonSession) => {
    if (!e.address) return;
    const read = (fn: string, args: unknown[]) => s.pc.readContract({ address: e.address as Address, abi: agentEquityAbi, functionName: fn as never, args: args as never });
    const rows = await Promise.all(e.rounds.map(async (r) => {
      const id = BigInt(r.id);
      const [units, pending, raw] = await Promise.all([read("unitsOf", [id, s.account]), read("pending", [id, s.account]), read("round", [id])]);
      const issuer = (raw as { issuer: string }).issuer.toLowerCase() === s.account.toLowerCase();
      return { id: r.id, name: r.name, state: r.state, units: units as bigint, pending: pending as bigint, issuer, saleEnded: Date.parse(r.saleEndsAt) <= Date.now() };
    }));
    setMine(rows.filter((r) => r.units > 0n || r.issuer));
  }, [e.address, e.rounds]);

  const a = useAddon(live, e.address, refresh);
  const addr = a.address!;
  const sel = sale.find((r) => r.id === roundId);
  const room = sel ? BigInt(sel.cap) - BigInt(sel.raised) : 0n;
  const pledgeBps = toBps(pledge);
  const termSec = daysToSec(term);

  const buy = () => a.run(async (s, sent) => {
    if (!amount || !roundId) throw new Error("Pick a round and an amount.");
    await approveExact(s, addr, amount, sent);
    a.setTx({ state: "wallet" });
    return sendTx(s, addr, agentEquityAbi, "buy", [BigInt(roundId), amount], sent);
  }, "Certificates bought.");

  const open = () => a.run(async (s, sent) => {
    if (!amount || pledgeBps === null || termSec === null) throw new Error("Fill in every field.");
    return sendTx(s, addr, agentEquityAbi, "open", [BigInt(lease), amount, pledgeBps, BigInt(termSec)], sent);
  }, "Round open. It is on sale for 7 days.");

  const distribute = (id: string) => a.run(async (s, sent) => {
    const v = pay[id];
    if (!v) throw new Error("Enter an amount.");
    await approveExact(s, addr, v, sent);
    a.setTx({ state: "wallet" });
    return sendTx(s, addr, agentEquityAbi, "distribute", [BigInt(id), v], sent);
  }, "Paid in. Holders can claim their share.");

  const act = (fn: string, id: string, done: string) => a.run((s, sent) => sendTx(s, addr, agentEquityAbi, fn, [BigInt(id)], sent), done);
  const disabled = !e.available || a.busy;
  return (
    <div>
      <Seg label="Action" value={mode} onChange={setMode} options={[["buy", c.buy], ["open", c.open], ["mine", "Yours"]]} />
      {mode === "buy" ? (
        sale.length === 0 ? <p className="muted">No round is on sale right now.</p> : (
          <>
            <Select label="Round" value={roundId} onChange={setRoundId} options={sale.map((r) => [r.id, `${r.name}: ${(r.pledgeBps / 100).toFixed(1)}% of profits for ${Math.round(r.termSeconds / 86400)} days`])} />
            {sel ? <p className="muted" style={{ fontSize: 13 }}>Room left: <span className="mono">{fmtUsdg(room)}</span></p> : null}
            <AmountInput key={`b-${roundId}`} decimals={6} label={c.buy} max={live && a.wallet !== null && a.wallet < room ? a.wallet : room} onChange={setAmount} />
            <div style={{ marginTop: 8 }}>
              {live ? <button type="button" className="btn" disabled={!amount || disabled} onClick={buy}>{a.s ? c.buy : "Connect wallet"}</button>
                : <DemoAction label={c.buy} fn="AgentEquity.buy" args={{ id: roundId, amount: amount ? fmtUsdg(amount) : "amount" }} result="one certificate per USDG, not transferable" />}
            </div>
          </>
        )
      ) : null}
      {mode === "open" ? (
        <>
          <Select label="Your Lease" value={lease} onChange={setLease} options={leases.map((l) => [l.leaseId, `${l.name} (Lease ${l.leaseId})`])} />
          <AmountInput key="open" decimals={6} label={c.cap} max={BigInt(e.maxRaise)} onChange={setAmount} />
          <div className="grid g2" style={{ gap: 10 }}>
            <NumField label={c.pledge} value={pledge} onChange={setPledge} unit="%" hint={`Max ${e.maxPledgeBps / 100}%`} />
            <NumField label={c.period} value={term} onChange={setTerm} unit="days" hint="30 to 365" />
          </div>
          <div style={{ marginTop: 8 }}>
            {live ? <button type="button" className="btn" disabled={!amount || pledgeBps === null || termSec === null || disabled} onClick={open}>{a.s ? c.open : "Connect wallet"}</button>
              : <DemoAction label={c.open} fn="AgentEquity.open" args={{ leaseId: lease, cap: amount ? fmtUsdg(amount) : "cap", pledgeBps: String(pledgeBps ?? ""), term: `${term} days` }} result="round on sale for 7 days" />}
          </div>
        </>
      ) : null}
      {mode === "mine" ? (
        !live ? <p className="muted">In live mode this lists your certificates, what you can claim and the rounds you opened.</p>
        : !a.s ? <button type="button" className="btn" onClick={a.connect}>Connect wallet</button>
        : mine.length === 0 ? <p className="muted">This wallet holds no certificate and opened no round.</p>
        : mine.map((m) => (
          <div key={m.id} style={{ padding: "10px 0", borderBottom: "1px solid var(--line)" }}>
            <b>{m.name}</b> <span className="muted">round {m.id}, {c.states[m.state as keyof typeof c.states]}</span>
            {m.units > 0n ? <div className="muted" style={{ fontSize: 13 }}>Certificates: <span className="mono">{fmtUsdg(m.units)}</span></div> : null}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
              {m.state === "live" && m.pending > 0n ? <button type="button" className="btn sm" disabled={disabled} onClick={() => act("claim", m.id, "Claimed.")}>{c.claim} {fmtUsdg(m.pending)}</button> : null}
              {m.state === "cancelled" && m.units > 0n ? <button type="button" className="btn sm" disabled={disabled} onClick={() => act("refund", m.id, "Refunded.")}>{c.refund}</button> : null}
              {m.state === "sale" && (m.issuer || m.saleEnded) ? <button type="button" className="btn sm" disabled={disabled} onClick={() => act("goLive", m.id, m.issuer ? "Round live. Proceeds are in your wallet." : "Round live.")}>{c.start}</button> : null}
              {m.issuer && m.state === "sale" ? <button type="button" className="btn ghost sm" disabled={disabled} onClick={() => act("cancel", m.id, "Round cancelled. Buyers can refund.")}>Cancel</button> : null}
            </div>
            {m.issuer && m.state === "live" ? (
              <div style={{ marginTop: 8 }}>
                <AmountInput key={`p-${m.id}`} decimals={6} label={c.pay} onChange={(v) => setPay((p) => ({ ...p, [m.id]: v }))} />
                <button type="button" className="btn sm" style={{ marginTop: 8 }} disabled={!pay[m.id] || disabled} onClick={() => distribute(m.id)}>{c.pay}</button>
              </div>
            ) : null}
          </div>
        ))
      ) : null}
      {live ? <TxLine tx={a.tx} explorer={live.explorer} /> : null}
      <Note>{c.legal}</Note>
    </div>
  );
}

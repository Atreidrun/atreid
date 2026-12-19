"use client";
// Back an agent, pay a premium, and exit after the cooldown (Riggers, add-on). Dummy mode shows the calls (R10).
import { useEffect, useState } from "react";
import type { Address } from "viem";
import { addonsCopy, riggerPoolAbi, type Riggers } from "@atreid/shared";
import { AmountInput, DemoAction } from "@/components/client";
import { connectAddon, onWalletChange, sendTx, approveExact, usdgBalance, plainError, type AddonCfg, type AddonSession } from "./wallet";
import { TxLine, type Tx } from "./TxLine";

const c = addonsCopy.riggers;
const fmt = (v: bigint) => `${(v / 1_000_000n).toLocaleString("en-US")}.${(v % 1_000_000n).toString().padStart(6, "0").slice(0, 2)} USDG`;

type Mine = { leaseId: string; value: bigint; units: bigint; exitUnits: bigint; readyAt: number; open: boolean };

export function RiggerPanel({ r, candidates, live }: { r: Riggers; candidates: { leaseId: string; name: string }[]; live: AddonCfg | null }) {
  const [lease, setLease] = useState(candidates[0]?.leaseId ?? "");
  const [mode, setMode] = useState<"back" | "premium">("back");
  const [amount, setAmount] = useState<bigint | null>(null);
  const [s, setS] = useState<AddonSession | null>(null);
  const [wallet, setWallet] = useState<bigint | null>(null);
  const [mine, setMine] = useState<Mine[]>([]);
  const [tx, setTx] = useState<Tx>({ state: "idle" });
  const addr = r.address as Address | null;

  useEffect(() => onWalletChange(() => { setS(null); setMine([]); setWallet(null); }), []);

  const refresh = async (sess: AddonSession) => {
    if (!addr) return;
    setWallet(await usdgBalance(sess));
    const read = (fn: string, args: unknown[]) => sess.pc.readContract({ address: addr, abi: riggerPoolAbi, functionName: fn as never, args: args as never });
    const ids = [...new Set([...r.leases.map((x) => x.leaseId), lease].filter(Boolean))];
    const rows = await Promise.all(ids.map(async (id) => {
      const [value, units, req, open] = await Promise.all([read("valueOf", [BigInt(id), sess.account]), read("unitsOf", [BigInt(id), sess.account]), read("exitRequest", [BigInt(id), sess.account]), read("exitOpen", [BigInt(id)])]);
      const [exitUnits, readyAt] = req as readonly [bigint, bigint];
      return { leaseId: id, value: value as bigint, units: units as bigint, exitUnits, readyAt: Number(readyAt), open: open as boolean };
    }));
    setMine(rows.filter((x) => x.units > 0n));
  };

  const run = async (f: (sess: AddonSession, sent: (h: string) => void) => Promise<string>, done: string) => {
    if (!live || !addr) return;
    try {
      const sess = s ?? (await connectAddon(live));
      setS(sess);
      setTx({ state: "wallet" });
      const h = await f(sess, (hash) => setTx({ state: "sent", hash }));
      setTx({ state: "done", hash: h, msg: done });
      await refresh(sess);
    } catch (e) {
      setTx({ state: "failed", msg: plainError(e) });
    }
  };

  const submit = () => run(async (sess, sent) => {
    if (!amount || !lease) throw new Error("Pick an agent and an amount.");
    await approveExact(sess, addr!, amount, sent);
    setTx({ state: "wallet" });
    return sendTx(sess, addr!, riggerPoolAbi, mode === "back" ? "back" : "payPremium", [BigInt(lease), amount], sent);
  }, mode === "back" ? "Backing confirmed." : "Premium paid.");

  const now = Math.floor(Date.now() / 1000);
  const disabled = !r.available || tx.state === "wallet" || tx.state === "sent";
  return (
    <div>
      <div className="seg" role="group" aria-label="Action" style={{ marginBottom: 14 }}>
        {(["back", "premium"] as const).map((m) => (
          <button key={m} type="button" aria-pressed={mode === m} className={mode === m ? "on" : ""} onClick={() => setMode(m)}>{m === "back" ? c.back : c.premium}</button>
        ))}
      </div>
      <div className="field">
        <label htmlFor="rig-lease">Agent</label>
        <select id="rig-lease" value={lease} onChange={(e) => setLease(e.target.value)} style={{ width: "100%", padding: "10px 12px", borderRadius: 12, border: "1px solid var(--line2)", background: "var(--cardS)", color: "var(--ink)", font: "inherit" }}>
          {candidates.map((x) => <option key={x.leaseId} value={x.leaseId}>{x.name} (Lease {x.leaseId})</option>)}
        </select>
      </div>
      {mode === "premium" ? <p className="muted" style={{ fontSize: 13 }}>{c.premiumWho}</p> : null}
      <AmountInput key={mode} decimals={6} label={mode === "back" ? c.back : c.premium} max={live && wallet !== null ? wallet : undefined} onChange={setAmount} />
      <div style={{ marginTop: 12 }}>
        {live ? (
          <button type="button" className="btn" disabled={!amount || !lease || disabled} onClick={submit}>{s ? (mode === "back" ? c.back : c.premium) : "Connect wallet"}</button>
        ) : (
          <DemoAction label={mode === "back" ? c.back : c.premium} fn={`RiggerPool.${mode === "back" ? "back" : "payPremium"}`} args={{ leaseId: lease || "1000", assets: amount ? fmt(amount) : "amount" }} result={mode === "back" ? "units minted for this Lease" : "every rigger's stake for this Lease is worth more"} />
        )}
      </div>
      {live ? <TxLine tx={tx} explorer={live.explorer} /> : null}

      {mine.length ? (
        <div style={{ marginTop: 18 }}>
          <div className="muted" style={{ fontSize: 13 }}>{c.yourStake}</div>
          {mine.map((m) => {
            const name = candidates.find((x) => x.leaseId === m.leaseId)?.name ?? `Lease ${m.leaseId}`;
            const ready = m.exitUnits > 0n && m.readyAt <= now;
            return (
              <div key={m.leaseId} style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", padding: "8px 0", borderBottom: "1px solid var(--line)", flexWrap: "wrap" }}>
                <span><b>{name}</b> <span className="mono">{fmt(m.value)}</span></span>
                {m.exitUnits > 0n ? (
                  ready && !m.open ? <span className="muted" style={{ fontSize: 12.5 }}>{c.exitHeld}</span>
                  : ready ? <button type="button" className="btn sm" disabled={disabled} onClick={() => run((sess, sent) => sendTx(sess, addr!, riggerPoolAbi, "exit", [BigInt(m.leaseId)], sent), "Exit confirmed. Your aUSDG is in your wallet.")}>{c.finishExit}</button>
                    : <span className="muted" style={{ fontSize: 12.5 }}>Exit opens {new Date(m.readyAt * 1000).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}</span>
                ) : (
                  <button type="button" className="btn ghost sm" disabled={disabled} onClick={() => run((sess, sent) => sendTx(sess, addr!, riggerPoolAbi, "requestExit", [BigInt(m.leaseId), m.units], sent), "Exit requested. Your stake stays at risk until the wait ends.")}>{c.exit}</button>
                )}
              </div>
            );
          })}
        </div>
      ) : null}
      <p className="muted" style={{ fontSize: 12.5, marginTop: 14 }}>{addonsCopy.publicPositions} Exits pay out aUSDG, your vault shares, so they never wait for vault cash.</p>
    </div>
  );
}


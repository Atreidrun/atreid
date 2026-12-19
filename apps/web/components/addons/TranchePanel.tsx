"use client";
// Deposit into or withdraw from a tranche (add-on). Dummy mode shows the calls it would make (R10).
import { useEffect, useState } from "react";
import type { Address } from "viem";
import { addonsCopy, trancheVaultAbi, type Decks } from "@atreid/shared";
import { AmountInput, DemoAction } from "@/components/client";
import { pct } from "@/lib/format";
import { connectAddon, onWalletChange, sendTx, approveExact, usdgBalance, plainError, type AddonCfg, type AddonSession } from "./wallet";
import { TxLine, type Tx } from "./TxLine";

const c = addonsCopy.tranches;
const fmt = (v: bigint) => {
  const w = v / 1_000_000n;
  const f = (v % 1_000_000n).toString().padStart(6, "0").slice(0, 2);
  return `${w.toLocaleString("en-US")}.${f} USDG`;
};

export function TranchePanel({ t, live }: { t: Decks; live: AddonCfg | null }) {
  const [senior, setSenior] = useState(true);
  const [mode, setMode] = useState<"deposit" | "withdraw">("deposit");
  const [amount, setAmount] = useState<bigint | null>(null);
  const [s, setS] = useState<AddonSession | null>(null);
  const [pos, setPos] = useState<{ wallet: bigint; value: bigint; shares: bigint } | null>(null);
  const [tx, setTx] = useState<Tx>({ state: "idle" });
  const addr = t.address as Address | null;

  useEffect(() => onWalletChange(() => { setS(null); setPos(null); }), []);

  const refresh = async (sess: AddonSession) => {
    if (!addr) return;
    const read = (fn: string, args: unknown[]) => sess.pc.readContract({ address: addr, abi: trancheVaultAbi, functionName: fn as never, args: args as never }) as Promise<bigint>;
    const [wallet, value, shares] = await Promise.all([usdgBalance(sess), read("balanceOf", [senior, sess.account]), read("sharesOf", [senior, sess.account])]);
    setPos({ wallet, value, shares });
  };
  useEffect(() => { if (s) refresh(s).catch(() => {}); }, [s, senior]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = async () => {
    if (!live || !addr || !amount) return;
    try {
      const sess = s ?? (await connectAddon(live));
      setS(sess);
      setTx({ state: "wallet" });
      const sent = (h: string) => setTx({ state: "sent", hash: h });
      if (mode === "deposit") {
        await approveExact(sess, addr, amount, sent);
        setTx({ state: "wallet" });
        const h = await sendTx(sess, addr, trancheVaultAbi, "deposit", [senior, amount], sent);
        setTx({ state: "done", hash: h, msg: "Deposit confirmed." });
      } else {
        const p = pos ?? { value: 0n, shares: 0n, wallet: 0n };
        if (p.value === 0n) throw new Error("You have nothing in this class.");
        // Shares for the amount asked, rounded up, never more than you hold.
        const want = (amount * p.shares + p.value - 1n) / p.value;
        const shares = want > p.shares ? p.shares : want;
        const h = await sendTx(sess, addr, trancheVaultAbi, "withdraw", [senior, shares, sess.account], sent);
        setTx({ state: "done", hash: h, msg: "Withdrawal confirmed." });
      }
      await refresh(sess);
    } catch (e) {
      setTx({ state: "failed", msg: plainError(e) });
    }
  };

  const side = senior ? c.senior : c.junior;
  return (
    <div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
        <div className="seg" role="group" aria-label="Class">
          {[true, false].map((x) => (
            <button key={String(x)} type="button" aria-pressed={senior === x} className={senior === x ? "on" : ""} onClick={() => setSenior(x)}>{x ? c.senior : c.junior}</button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="Action">
          {(["deposit", "withdraw"] as const).map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} className={mode === m ? "on" : ""} onClick={() => setMode(m)}>{m === "deposit" ? c.deposit : c.withdraw}</button>
          ))}
        </div>
      </div>
      <p className="muted" style={{ marginTop: 0, fontSize: 13.5 }}>{senior ? c.seniorWhat(pct(t.seniorRateWad, 1)) : c.juniorWhat}</p>
      <AmountInput key={`${senior}-${mode}`} decimals={6} label={`${mode === "deposit" ? c.deposit : c.withdraw}, ${side}`} max={live && pos ? (mode === "deposit" ? pos.wallet : pos.value) : undefined} onChange={setAmount} />
      <div style={{ marginTop: 12 }}>
        {live ? (
          <button type="button" className="btn" disabled={!amount || !t.available || tx.state === "wallet" || tx.state === "sent"} onClick={go}>
            {s ? `${mode === "deposit" ? c.deposit : c.withdraw} ${side.toLowerCase()}` : "Connect wallet"}
          </button>
        ) : (
          <DemoAction label={`${mode === "deposit" ? c.deposit : c.withdraw} ${side.toLowerCase()}`} fn={`TrancheVault.${mode}`} args={mode === "deposit" ? { senior: String(senior), assets: amount ? fmt(amount) : "amount" } : { senior: String(senior), shares: "your shares", receiver: "your wallet" }} result={mode === "deposit" ? "class shares minted" : "USDG sent to your wallet"} />
        )}
      </div>
      {live ? <TxLine tx={tx} explorer={live.explorer} /> : null}
      {pos ? (
        <div style={{ marginTop: 14 }}>
          <div className="muted" style={{ fontSize: 13 }}>{c.yourPosition}, {side.toLowerCase()}</div>
          <b className="mono">{fmt(pos.value)}</b>
        </div>
      ) : null}
      <p className="muted" style={{ fontSize: 12.5, marginTop: 14 }}>{addonsCopy.publicPositions} {c.liquidity}</p>
    </div>
  );
}

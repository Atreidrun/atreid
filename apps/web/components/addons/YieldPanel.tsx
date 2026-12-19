"use client";
// Deposit, withdraw and rebalance the yield router (add-on). Dummy mode shows the calls (R10).
import { useCallback, useState } from "react";
import { yieldRouterAbi, moreAddonsCopy, type YieldRoute } from "@atreid/shared";
import { AmountInput, DemoAction } from "@/components/client";
import { sendTx, approveExact, type AddonCfg, type AddonSession } from "./wallet";
import { TxLine } from "./TxLine";
import { useAddon, Seg, Note, fmtUsdg } from "./kit";

const c = moreAddonsCopy.yieldRoute;

export function YieldPanel({ y, live }: { y: YieldRoute; live: AddonCfg | null }) {
  const [mode, setMode] = useState<"deposit" | "withdraw">("deposit");
  const [amount, setAmount] = useState<bigint | null>(null);
  const [mine, setMine] = useState<{ shares: bigint; value: bigint } | null>(null);

  const refresh = useCallback(async (s: AddonSession) => {
    if (!y.address) return;
    const read = (fn: string) => s.pc.readContract({ address: y.address as `0x${string}`, abi: yieldRouterAbi, functionName: fn as never, args: [s.account] as never });
    const [shares, value] = await Promise.all([read("sharesOf"), read("balanceOf")]);
    setMine({ shares: shares as bigint, value: value as bigint });
  }, [y.address]);

  const a = useAddon(live, y.address, refresh);
  const addr = a.address!;

  const deposit = () => a.run(async (s, sent) => {
    if (!amount) throw new Error("Enter an amount.");
    await approveExact(s, addr, amount, sent);
    a.setTx({ state: "wallet" });
    return sendTx(s, addr, yieldRouterAbi, "deposit", [amount], sent);
  }, "Deposited. The router put it in the Anchor Vault.");

  const withdraw = () => a.run(async (s, sent) => {
    if (!amount || !mine || mine.value === 0n) throw new Error("Nothing to withdraw.");
    // Shares for the amount, rounded up and capped at what you hold, so a full withdrawal leaves no dust behind.
    const shares = amount >= mine.value ? mine.shares : (amount * mine.shares + mine.value - 1n) / mine.value;
    return sendTx(s, addr, yieldRouterAbi, "withdraw", [shares, s.account], sent);
  }, "Withdrawn to your wallet.");

  const rebalance = () => a.run((s, sent) => sendTx(s, addr, yieldRouterAbi, "rebalance", [], sent), "Rebalanced.");

  const disabled = !y.available || a.busy;
  return (
    <div>
      <Seg label="Action" value={mode} onChange={setMode} options={[["deposit", c.deposit], ["withdraw", c.withdraw]]} />
      {mine ? <p className="muted" style={{ fontSize: 13 }}>Your balance: <span className="mono">{fmtUsdg(mine.value)}</span></p> : null}
      <AmountInput key={mode} decimals={6} label={mode === "deposit" ? c.deposit : c.withdraw} max={mode === "withdraw" ? (mine?.value ?? undefined) : live && a.wallet !== null ? a.wallet : undefined} onChange={setAmount} />
      <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
        {live ? (
          <>
            {!a.s ? <button type="button" className="btn" onClick={a.connect}>Connect wallet</button>
              : <button type="button" className="btn" disabled={!amount || disabled} onClick={mode === "deposit" ? deposit : withdraw}>{mode === "deposit" ? c.deposit : c.withdraw}</button>}
            <button type="button" className="btn ghost" disabled={disabled} onClick={rebalance}>{c.rebalance}</button>
          </>
        ) : (
          <>
            <DemoAction label={mode === "deposit" ? c.deposit : c.withdraw} fn={`YieldRouter.${mode}`} args={{ amount: amount ? fmtUsdg(amount) : "amount" }} result={mode === "deposit" ? "router shares minted; USDG sits in the Anchor Vault" : "USDG from the strategy first, then the vault"} />
            <DemoAction label={c.rebalance} fn="YieldRouter.rebalance" args={{}} result="moves money only when utilization is outside the band" />
          </>
        )}
      </div>
      {live ? <TxLine tx={a.tx} explorer={live.explorer} /> : null}
      <Note>{c.rebalanceWho} {moreAddonsCopy.yieldRoute.trust.split(". ")[0]}.</Note>
    </div>
  );
}

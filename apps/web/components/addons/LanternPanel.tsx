"use client";
// Stake behind a Lantern member, exit after the wait, and slash a missed share (add-on). Dummy mode shows the calls (R10).
import { useCallback, useState } from "react";
import type { Address } from "viem";
import { lanternStakeAbi, moreAddonsCopy, type LanternStakeView } from "@atreid/shared";
import { AmountInput, DemoAction } from "@/components/client";
import { sendTx, approveExact, type AddonCfg, type AddonSession } from "./wallet";
import { TxLine } from "./TxLine";
import { useAddon, Seg, Select, NumField, Note, fmtUsdg } from "./kit";

const c = moreAddonsCopy.lantern;
type Mine = { member: number; units: bigint; value: bigint; exitUnits: bigint; readyAt: number };

export function LanternPanel({ l, live }: { l: LanternStakeView; live: AddonCfg | null }) {
  const [mode, setMode] = useState<"stake" | "mine" | "slash">("stake");
  const [member, setMember] = useState("0");
  const [amount, setAmount] = useState<bigint | null>(null);
  const [leaseId, setLeaseId] = useState("");
  const [mine, setMine] = useState<Mine[]>([]);
  const [slashable, setSlashable] = useState<number[] | null>(null);

  const read = useCallback((s: AddonSession, fn: string, args: unknown[]) => s.pc.readContract({ address: l.address as Address, abi: lanternStakeAbi, functionName: fn as never, args: args as never }), [l.address]);

  const refresh = useCallback(async (s: AddonSession) => {
    if (!l.address) return;
    const rows = await Promise.all([0, 1, 2, 3, 4].map(async (i) => {
      const [units, value, req] = await Promise.all([read(s, "unitsOf", [i, s.account]), read(s, "valueOf", [i, s.account]), read(s, "exitRequest", [i, s.account])]);
      const [exitUnits, readyAt] = req as readonly [bigint, bigint];
      return { member: i, units: units as bigint, value: value as bigint, exitUnits, readyAt: Number(readyAt) };
    }));
    setMine(rows.filter((r) => r.units > 0n));
  }, [l.address, read]);

  const a = useAddon(live, l.address, refresh);
  const addr = a.address!;
  const room = (() => {
    const p = l.members.find((m) => String(m.index) === member);
    const left = p ? BigInt(l.maxStakePerMember) - BigInt(p.assets) : 0n;
    return left > 0n ? left : 0n;
  })();

  const stake = () => a.run(async (s, sent) => {
    if (!amount) throw new Error("Enter an amount.");
    await approveExact(s, addr, amount, sent);
    a.setTx({ state: "wallet" });
    return sendTx(s, addr, lanternStakeAbi, "stake", [Number(member), amount], sent);
  }, "Staked. Your units share this member's pool.");

  const check = async () => {
    if (!live || !/^\d+$/.test(leaseId)) return;
    try {
      const s = a.s ?? (await a.connect());
      if (!s) return;
      const res = await Promise.all([0, 1, 2, 3, 4].map((i) => read(s, "canSlash", [BigInt(leaseId), i])));
      setSlashable(res.map((x, i) => (x ? i : -1)).filter((i) => i >= 0));
    } catch {
      setSlashable([]);
    }
  };

  const now = Math.floor(Date.now() / 1000);
  const disabled = !l.available || a.busy;
  return (
    <div>
      <Seg label="Action" value={mode} onChange={setMode} options={[["stake", c.stake], ["mine", "Yours"], ["slash", c.slash]]} />
      {mode === "stake" ? (
        <>
          <Select label={c.member} value={member} onChange={setMember} options={l.members.map((m) => [String(m.index), `Member ${m.index + 1}: ${fmtUsdg(BigInt(m.assets), 0)} staked`])} />
          <AmountInput key={`s-${member}`} decimals={6} label={c.stake} max={live && a.wallet !== null && a.wallet < room ? a.wallet : room} onChange={setAmount} />
          <div style={{ marginTop: 8 }}>
            {live ? <button type="button" className="btn" disabled={!amount || disabled} onClick={stake}>{a.s ? c.stake : "Connect wallet"}</button>
              : <DemoAction label={c.stake} fn="LanternStake.stake" args={{ member, amount: amount ? fmtUsdg(amount) : "amount" }} result="units in this member's pool" />}
          </div>
        </>
      ) : null}
      {mode === "mine" ? (
        !live ? <p className="muted">In live mode this lists your stake in each pool and your exits.</p>
        : !a.s ? <button type="button" className="btn" onClick={a.connect}>Connect wallet</button>
        : mine.length === 0 ? <p className="muted">This wallet has no stake.</p>
        : mine.map((m) => {
          const ready = m.exitUnits > 0n && m.readyAt <= now;
          return (
            <div key={m.member} style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", padding: "8px 0", borderBottom: "1px solid var(--line)", flexWrap: "wrap" }}>
              <span><b>Member {m.member + 1}</b> <span className="mono">{fmtUsdg(m.value)}</span></span>
              {m.exitUnits > 0n ? (
                ready ? <button type="button" className="btn sm" disabled={disabled} onClick={() => a.run((s, sent) => sendTx(s, addr, lanternStakeAbi, "exit", [m.member], sent), "Exit done. USDG is in your wallet.")}>{c.exit}</button>
                  : <span className="muted" style={{ fontSize: 12.5 }}>Exit opens {new Date(m.readyAt * 1000).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}</span>
              ) : (
                <button type="button" className="btn ghost sm" disabled={disabled} onClick={() => a.run((s, sent) => sendTx(s, addr, lanternStakeAbi, "requestExit", [m.member, m.units], sent), "Exit requested. Your stake stays slashable until the wait ends.")}>{c.requestExit}</button>
              )}
            </div>
          );
        })
      ) : null}
      {mode === "slash" ? (
        <>
          <p className="muted" style={{ fontSize: 13 }}>When a Lease lapses, note the Lantern request to start the window. After it, any member that has not posted its share can be slashed. You get {l.bountyBps / 100}% of the slash.</p>
          <NumField label="Lapsed Lease ID" value={leaseId} onChange={(v) => { setLeaseId(v); setSlashable(null); }} />
          {live ? (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
              <button type="button" className="btn ghost sm" disabled={!/^\d+$/.test(leaseId) || disabled} onClick={() => a.run((s, sent) => sendTx(s, addr, lanternStakeAbi, "noteRequest", [BigInt(leaseId)], sent), "Request noted. The share window is running.")}>Note request</button>
              <button type="button" className="btn ghost sm" disabled={!/^\d+$/.test(leaseId) || disabled} onClick={check}>{a.s ? "Check members" : "Connect wallet"}</button>
            </div>
          ) : <DemoAction label="Note request" fn="LanternStake.noteRequest" args={{ leaseId: leaseId || "1370" }} result="1 day share window starts" />}
          {slashable ? (slashable.length === 0 ? <p className="muted" style={{ fontSize: 13 }}>No member can be slashed for this Lease right now.</p> : (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
              {slashable.map((i) => <button key={i} type="button" className="btn sm" disabled={disabled} onClick={() => a.run((s, sent) => sendTx(s, addr, lanternStakeAbi, "slashLate", [BigInt(leaseId), i], sent), "Slashed. Your bounty is in your wallet.")}>Slash member {i + 1}</button>)}
            </div>
          )) : null}
        </>
      ) : null}
      {live ? <TxLine tx={a.tx} explorer={live.explorer} /> : null}
      <Note>{c.notBuilt}</Note>
    </div>
  );
}

"use client";
// Harbor Pilot actions (docs/19 section 7): appoint a pilot for one of your agents with a policy and a fee budget, or
// register as a pilot with a bond. Approvals are exact. Demo data shows the call and sends nothing (R10).
import { useState } from "react";
import type { Address } from "viem";
import { agentLayerCopy, type AgentRow, type PilotView } from "@atreid/shared";
import { AmountInput, DemoAction } from "@/components/client";
import { sendTx, approveExact, type AddonCfg } from "@/components/addons/wallet";
import { TxLine } from "@/components/addons/TxLine";
import { useAddon, Seg, Select, Note, fmtUsdg } from "@/components/addons/kit";
import { pilotDeskAbi } from "./abi";
import { isAddr, slotsToMask, ALL_MASK } from "./lib";
import { TextField, AssetPicker } from "./ui";

const c = agentLayerCopy;
const k = c.pilot;
const short = (a: string) => `${a.slice(0, 6)}...${a.slice(-4)}`;

export function PilotPanel({ view, agents, assets, live }: { view: PilotView; agents: AgentRow[]; assets: { slot: number; ticker: string }[]; live: AddonCfg | null }) {
  const a = useAddon(live, view.address);
  const [mode, setMode] = useState<"appoint" | "register">("appoint");
  const minBond = BigInt(view.minBond);
  const maxBudget = BigInt(view.maxBudget);
  const maxFee = BigInt(view.maxFee);
  const pilots = view.pilots.filter((p) => p.active);
  const tops = agents.filter((x) => x.status === "active" && !x.parent);

  // Appoint
  const [agent, setAgent] = useState(live ? "" : (tops[0]?.address ?? ""));
  const [pilot, setPilot] = useState(pilots[0]?.address ?? "");
  const [above, setAbove] = useState<bigint | null>(null);
  const [preClose, setPreClose] = useState(true);
  const [closed, setClosed] = useState(true);
  const [maxOrder, setMaxOrder] = useState<bigint | null>(null);
  const [all, setAll] = useState(true);
  const [slots, setSlots] = useState<number[]>([]);
  const [slash, setSlash] = useState<bigint | null>(null);
  const [budget, setBudget] = useState<bigint | null>(null);
  // Register
  const [fee, setFee] = useState<bigint | null>(null);
  const [bond, setBond] = useState<bigint | null>(null);
  const [meta, setMeta] = useState("");

  const mask = all ? ALL_MASK : slotsToMask(slots);
  const appointProblems = [
    !isAddr(agent) ? "Enter your agent's 0x address." : null,
    !pilot ? "Pick a pilot." : null,
    above === null ? "Enter the order size that needs a co-sign." : null,
    !all && slots.length === 0 ? "Pick at least one asset, or allow all." : null,
    slash === null ? "Enter the slash per claim." : slash > minBond ? `The slash can be at most ${fmtUsdg(minBond, 0)}.` : null,
    !budget ? "Enter the fee budget." : budget > maxBudget ? `The budget can be at most ${fmtUsdg(maxBudget, 0)}.` : null,
  ].filter(Boolean) as string[];
  const registerProblems = [
    fee === null ? "Enter your fee per co-sign." : fee > maxFee ? `The fee can be at most ${fmtUsdg(maxFee, 0)}.` : null,
    !bond || bond < minBond ? `The bond must be at least ${fmtUsdg(minBond, 0)}.` : null,
    meta.trim().length === 0 ? "Write a short line about you." : null,
  ].filter(Boolean) as string[];

  const appoint = () => a.run(async (s, sent) => {
    if (appointProblems.length || !budget || above === null || slash === null) throw new Error(appointProblems[0] ?? "Fill in every field.");
    await approveExact(s, a.address!, budget, sent);
    a.setTx({ state: "wallet" });
    const p = { pilot: pilot as Address, pilotAboveUsdg: above, pilotInPreClose: preClose, pilotWhenClosed: closed, maxOrderUsdg: maxOrder ?? 0n, assetMask: mask, slashUsdg: slash };
    return sendTx(s, a.address!, pilotDeskAbi, "appoint", [agent as Address, p, budget], sent);
  }, k.appointDone);

  const register = () => a.run(async (s, sent) => {
    if (registerProblems.length || fee === null || !bond) throw new Error(registerProblems[0] ?? "Fill in every field.");
    await approveExact(s, a.address!, bond, sent);
    a.setTx({ state: "wallet" });
    return sendTx(s, a.address!, pilotDeskAbi, "registerPilot", [fee, bond, meta.trim()], sent);
  }, k.registerDone);

  return (
    <div>
      <Seg label="Action" value={mode} onChange={setMode} options={[["appoint", k.appoint], ["register", k.register]]} />
      {mode === "appoint" ? (
        <>
          {live ? <TextField label={k.agent} value={agent} onChange={setAgent} placeholder="0x" hint="One you own" />
            : <Select label={k.agent} value={agent} onChange={setAgent} options={tops.map((x) => [x.address, `${x.label ?? short(x.address)} (${short(x.address)})`])} />}
          {pilots.length ? <Select label={k.pilot} value={pilot} onChange={setPilot} options={pilots.map((p) => [p.address, `${short(p.address)}: ${fmtUsdg(BigInt(p.feeUsdg))} a co-sign`])} /> : <p className="muted">{k.noPilots}</p>}
          <AmountInput decimals={6} label={k.above} onChange={setAbove} />
          <label className="al-check"><input type="checkbox" checked={preClose} onChange={(e) => setPreClose(e.target.checked)} /> {k.preCloseLabel}</label>
          <label className="al-check"><input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} /> {k.closedLabel}</label>
          <AmountInput decimals={6} label={`${k.maxOrder} (0 for ${k.noLimit.toLowerCase()})`} onChange={setMaxOrder} />
          <label className="al-check"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> {k.allAssets}</label>
          {!all ? <AssetPicker label={k.assets} assets={assets} value={slots} onChange={setSlots} /> : null}
          <div className="grid g2" style={{ gap: 10 }}>
            <AmountInput decimals={6} label={k.slash} max={minBond} onChange={setSlash} />
            <AmountInput decimals={6} label={k.budget} max={maxBudget} onChange={setBudget} />
          </div>
          {live && budget ? <p className="muted" style={{ fontSize: 13 }}>Your wallet approves exactly {fmtUsdg(budget)} to PilotDesk, then appoints.</p> : null}
          <div style={{ marginTop: 8 }}>
            {live ? <button type="button" className="btn" disabled={appointProblems.length > 0 || a.busy} onClick={appoint}>{a.s ? k.appoint : c.connect}</button>
              : <DemoAction label={k.appoint} fn="PilotDesk.appoint" args={{ agent, pilot, pilotAboveUsdg: above !== null ? fmtUsdg(above) : "size", pilotInPreClose: String(preClose), pilotWhenClosed: String(closed), maxOrderUsdg: maxOrder ? fmtUsdg(maxOrder) : k.noLimit, assets: all ? k.allAssets : slots.map((s) => assets.find((x) => x.slot === s)?.ticker).join(", "), slashUsdg: slash !== null ? fmtUsdg(slash) : "slash", budget: budget ? fmtUsdg(budget) : "budget" }} result="the Helm asks this pilot to co-sign trades the policy names" />}
          </div>
          {live && appointProblems.length && (above !== null || budget) ? <p className="err">{appointProblems[0]}</p> : null}
        </>
      ) : (
        <>
          <div className="grid g2" style={{ gap: 10 }}>
            <AmountInput decimals={6} label={k.fee} max={maxFee} onChange={setFee} />
            <AmountInput decimals={6} label={k.bond} onChange={setBond} />
          </div>
          <TextField label={k.meta} value={meta} onChange={setMeta} hint={k.metaHint} mono={false} />
          <div style={{ marginTop: 8 }}>
            {live ? <button type="button" className="btn" disabled={registerProblems.length > 0 || a.busy} onClick={register}>{a.s ? k.register : c.connect}</button>
              : <DemoAction label={k.register} fn="PilotDesk.registerPilot" args={{ feeUsdg: fee !== null ? fmtUsdg(fee) : "fee", bond: bond ? fmtUsdg(bond) : "bond", meta: meta || "about you" }} result="you are listed as an active pilot" />}
          </div>
          {live && registerProblems.length && (fee !== null || bond) ? <p className="err">{registerProblems[0]}</p> : null}
        </>
      )}
      {live ? <TxLine tx={a.tx} explorer={live.explorer} /> : null}
      <Note>{k.limitsNote(fmtUsdg(minBond, 0), fmtUsdg(maxBudget, 0))}</Note>
    </div>
  );
}

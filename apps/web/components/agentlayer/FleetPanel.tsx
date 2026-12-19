"use client";
// Evolving Fleet actions (docs/21 section 2). Live mode sends with the wallet; demo data sends nothing (R10).
import { useState } from "react";
import { keccak256, toBytes, toHex } from "viem";
import { fleetAbi, fleetCopy as k } from "@atreid/shared";
import { AmountInput, DemoAction } from "@/components/client";
import { sendTx, type AddonCfg } from "@/components/addons/wallet";
import { TxLine } from "@/components/addons/TxLine";
import { Note, Seg, fmtUsdg, useAddon } from "@/components/addons/kit";
import { isAddr, parseUint, ZERO_ADDR } from "./lib";
import { SaveFile } from "./files";
import { TextField } from "./ui";

const badAddr = (v: string) => (v && !isAddr(v) ? "Enter a 0x address of 40 hex characters." : null);

export function FleetPanel({ address, live }: { address: string | null; live: AddonCfg | null }) {
  const [tab, setTab] = useState<"launch" | "add" | "keep">("launch");
  const a = useAddon(live, address);
  const send = (fn: string, args: unknown[], done: string) => a.run((s, sent) => sendTx(s, a.address!, fleetAbi, fn, args, sent), done);
  /** One button: the wallet in live mode, the shown call in demo data. */
  const act = (label: string, fn: string, args: unknown[], shown: Record<string, string>, done: string, ready: boolean, danger = false) =>
    live || !ready ? <button type="button" className={`btn ${danger ? "danger" : ""}`} disabled={!ready || a.busy} onClick={() => send(fn, args, done)}>{label}</button>
      : <DemoAction label={label} fn={`Fleet.${fn}`} args={shown} result={done} danger={danger} />;
  return (
    <div>
      <Seg label={k.actions} value={tab} onChange={setTab} options={[["launch", k.launch.tab], ["add", k.add.tab], ["keep", k.keep.tab]]} />
      {tab === "launch" ? <Launch act={act} /> : tab === "add" ? <Add act={act} /> : <Keep act={act} />}
      {live ? <TxLine tx={a.tx} explorer={live.explorer} /> : null}
    </div>
  );
}
type Act = (label: string, fn: string, args: unknown[], shown: Record<string, string>, done: string, ready: boolean, danger?: boolean) => React.ReactNode;

function Launch({ act }: { act: Act }) {
  const [seed, setSeed] = useState<bigint | null>(null);
  const [ceiling, setCeiling] = useState<bigint | null>(null);
  const low = !!seed && !!ceiling && ceiling < seed;
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>{k.launch.intro}</p>
      <AmountInput decimals={6} label={k.launch.seed} onChange={setSeed} />
      <AmountInput decimals={6} label={k.launch.ceiling} onChange={setCeiling} />
      {low ? <p className="err" role="status">{k.launch.low}</p> : null}
      {act(k.launch.send, "launch", [seed, ceiling], { seed: fmtUsdg(seed ?? 0n), ceiling: fmtUsdg(ceiling ?? 0n) }, k.launch.done, !!seed && !!ceiling && !low)}
    </>
  );
}

function Add({ act }: { act: Act }) {
  const [id, setId] = useState("");
  const [agent, setAgent] = useState("");
  const [parent, setParent] = useState("");
  const [strategy, setStrategy] = useState("");
  const [salt] = useState(() => (typeof window === "undefined" ? "" : toHex(window.crypto.getRandomValues(new Uint8Array(16)))));
  const [saved, setSaved] = useState("");
  // The same rule as genomeHash in the SDK.
  const genome = strategy.trim() && salt ? keccak256(toBytes(JSON.stringify(["atreid.genome.v1", strategy, salt]))) : null;
  const fleetId = parseUint(id);
  const ready = !!fleetId && isAddr(agent) && (!parent || isAddr(parent)) && !!genome;
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>{k.add.intro}</p>
      <TextField label={k.add.fleet} value={id} onChange={setId} placeholder="1" />
      <TextField label={k.add.agent} value={agent} onChange={setAgent} placeholder="0x" error={badAddr(agent)} />
      <TextField label={k.add.parent} hint={k.add.parentHint} value={parent} onChange={setParent} placeholder="0x" error={badAddr(parent)} />
      <TextField label={k.add.strategy} hint={k.add.strategyHint} value={strategy} onChange={setStrategy} multiline rows={3} mono={false} />
      {ready ? (
        <>
          <Note>{k.add.file}</Note>
          <p><SaveFile ghost name={`strain-${agent.slice(2, 8)}.json`} label={k.add.save} text={JSON.stringify({ strainStrategy: 1, agent, strategy, salt, genome })} onSaved={() => setSaved(genome!)} /></p>
        </>
      ) : null}
      {act(k.add.send, "addStrain", [fleetId, agent, parent || ZERO_ADDR, genome], { fleetId: id, agent, parent: parent || "none", genome: genome ?? "" }, k.add.done, ready && saved === genome)}
    </>
  );
}

function Keep({ act }: { act: Act }) {
  const [agent, setAgent] = useState("");
  const ok = isAddr(agent);
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>{k.keep.intro}</p>
      <TextField label={k.keep.agent} value={agent} onChange={setAgent} placeholder="0x" error={badAddr(agent)} />
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {act(k.keep.record, "record", [agent], { agent }, k.keep.recorded, ok)}
        {act(k.keep.retire, "retire", [agent], { agent }, k.keep.retired, ok, true)}
      </div>
      <Note>{k.keep.retireNote}</Note>
    </>
  );
}

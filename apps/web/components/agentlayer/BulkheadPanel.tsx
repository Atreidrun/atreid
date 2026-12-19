"use client";
// Add a compartment under one of your agents (docs/19 section 2, addCompartment). Every limit must sit inside the
// parent's; the contract checks it again. Demo data shows the call and sends nothing (R10).
import { useEffect, useState } from "react";
import type { Address, Hex } from "viem";
import { agentLayerCopy, type AgentRow } from "@atreid/shared";
import { AmountInput, DemoAction } from "@/components/client";
import { sendTx, plainError, type AddonCfg } from "@/components/addons/wallet";
import { TxLine } from "@/components/addons/TxLine";
import { Select, NumField, Note, fmtUsdg } from "@/components/addons/kit";
import { agentRegistryAbi } from "./abi";
import { acceptJson, acceptSigner, isAddr, maskSlots, slotsToMask, ALL_MASK, ZERO_ADDR, type AcceptArgs } from "./lib";
import { TextField, CopyBlock, AssetPicker, useReadClient, DEADLINES, deadlineFrom } from "./ui";
import { useMyAgents, DEMO_OWNER } from "./CutPanel";

const c = agentLayerCopy;
const k = c.bulkheads;
const short = (a: string) => `${a.slice(0, 6)}...${a.slice(-4)}`;
type Parent = { leaseId: bigint; mask: bigint; maxOrder: bigint; expiresAt: number };

export function BulkheadPanel({ agents, assets, registry, chainId, maxDepth, live }: {
  agents: AgentRow[]; assets: { slot: number; ticker: string }[]; registry: string | null; chainId: number; maxDepth: number; live: AddonCfg | null;
}) {
  const { a, mine } = useMyAgents(live, registry);
  const pc = useReadClient(live?.rpcUrl);
  const options: [string, string][] = live
    ? (mine ?? []).filter((m) => m.status === "active").map((m) => [m.address, short(m.address)])
    : agents.filter((x) => x.status === "active" && x.depth < maxDepth).map((x) => [x.address, `${x.label ?? short(x.address)} (${short(x.address)})`]);
  const [pick, setPick] = useState("");
  const parentAddr = pick || options[0]?.[0] || "";
  const [parent, setParent] = useState<Parent | null>(null);
  const [agent, setAgent] = useState("");
  const [slots, setSlots] = useState<number[]>([]);
  const [maxOrder, setMaxOrder] = useState<bigint | null>(null);
  const [days, setDays] = useState("7");
  const [mins, setMins] = useState("60");
  const [deadline, setDeadline] = useState<bigint | null>(null);
  const [sig, setSig] = useState("");
  const [signer, setSigner] = useState<Address | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setDeadline(deadlineFrom(mins)), [mins]);

  // The parent's limits: from the demo rows, or read from the registry.
  useEffect(() => {
    let off = false;
    setParent(null);
    setSlots([]);
    if (!parentAddr) return;
    if (!live || !pc || !registry) {
      const row = agents.find((x) => x.address === parentAddr);
      if (row) setParent({ leaseId: BigInt(row.leaseId), mask: BigInt(row.assetMask), maxOrder: BigInt(row.maxOrderUsdg), expiresAt: row.expiresAt ? Date.parse(row.expiresAt) / 1000 : 0 });
      return;
    }
    pc.readContract({ address: registry as Address, abi: agentRegistryAbi, functionName: "agent", args: [parentAddr as Address] })
      .then((raw) => {
        const x = raw as { leaseId: bigint; assetMask: bigint; maxOrderUsdg: bigint; expiresAt: bigint };
        if (!off) setParent({ leaseId: x.leaseId, mask: x.assetMask, maxOrder: x.maxOrderUsdg, expiresAt: Number(x.expiresAt) });
      })
      .catch((e) => !off && setErr(plainError(e)));
    return () => { off = true; };
  }, [parentAddr, live, pc, registry, agents]);

  const owner = live ? (a.s?.account ?? null) : DEMO_OWNER;
  const args: AcceptArgs | null = owner && parent && isAddr(agent) && deadline
    ? { chainId, registry: (registry ?? ZERO_ADDR) as Address, owner: owner as Address, agent: agent as Address, leaseId: parent.leaseId, deadline }
    : null;
  const argsKey = args ? `${args.owner}${args.agent}${args.leaseId}${args.deadline}` : "";
  useEffect(() => {
    let off = false;
    setSigner(null);
    if (args && sig) void acceptSigner(args, sig).then((x) => !off && setSigner(x));
    return () => { off = true; };
  }, [argsKey, sig]); // argsKey stands for args

  const allowed = parent && parent.mask !== ALL_MASK ? maskSlots(parent.mask) : null;
  const dayN = /^\d+$/.test(days) ? Number(days) : 0;
  const expiresAt = deadline ? Number(deadline) - Number(mins) * 60 + dayN * 86400 : 0;
  const problems = [
    agent && !isAddr(agent) ? "Enter the sub agent's 0x address." : null,
    slots.length === 0 ? "Pick at least one asset." : null,
    !maxOrder ? "Enter the largest order." : null,
    parent && parent.maxOrder !== 0n && maxOrder && maxOrder > parent.maxOrder ? `The largest order must be at most the parent's ${fmtUsdg(parent.maxOrder, 0)}.` : null,
    dayN <= 0 ? "Enter the days until it expires." : null,
    parent && parent.expiresAt && expiresAt > parent.expiresAt ? "It must expire no later than its parent." : null,
  ].filter(Boolean) as string[];
  const ready = !!args && !!sig && problems.length === 0;

  const add = () => a.run(async (s, sent) => {
    if (!args || !maxOrder) throw new Error("Fill in every field and paste the signature.");
    const comp = { parent: parentAddr as Address, agent: args.agent, assetMask: slotsToMask(slots), maxOrderUsdg: maxOrder, expiresAt: BigInt(expiresAt), deadline: args.deadline };
    return sendTx(s, registry as Address, agentRegistryAbi, "addCompartment", [comp, sig.trim() as Hex], sent);
  }, k.addDone);

  return (
    <div>
      <p className="muted" style={{ fontSize: 13.5, margin: "0 0 14px" }}>{k.addHint}</p>
      {live && !a.s ? <button type="button" className="btn ghost sm" onClick={a.connect}>{c.connect}</button>
        : options.length === 0 ? <p className="muted">{c.cut.noneYours}</p> : (
          <>
            <Select label={k.parent} value={parentAddr} onChange={setPick} options={options} />
            <TextField label={k.agent} value={agent} onChange={setAgent} placeholder="0x" />
            <AssetPicker label={k.pickAssets} assets={assets} value={slots} onChange={setSlots} allowed={allowed} />
            <AmountInput key={parentAddr} decimals={6} label={k.maxOrder} max={parent && parent.maxOrder !== 0n ? parent.maxOrder : undefined} onChange={setMaxOrder} />
            <div className="grid g2" style={{ gap: 10 }}>
              <NumField label={k.expiryDays} value={days} onChange={setDays} unit="days" />
              <Select label={c.cut.deadline} value={mins} onChange={setMins} options={DEADLINES} />
            </div>
            {args ? <CopyBlock label={c.cut.typedTitle} text={acceptJson(args)} /> : null}
            <TextField label={c.cut.signature} value={sig} onChange={setSig} placeholder="0x" multiline rows={3} />
            {sig && args ? <p className={signer && signer.toLowerCase() === args.agent.toLowerCase() ? "muted" : "err"} role="status" style={{ fontSize: 13 }}>{signer && signer.toLowerCase() === args.agent.toLowerCase() ? c.cut.sigMatches : c.cut.sigOther}</p> : null}
            {(agent || sig) && problems.length ? <ul className="err" style={{ fontSize: 12.5, margin: "6px 0" }}>{problems.map((p) => <li key={p}>{p}</li>)}</ul> : null}
            {err ? <p className="err">{err}</p> : null}
            <div style={{ marginTop: 8 }}>
              {live ? <button type="button" className="btn" disabled={!ready || a.busy} onClick={add}>{k.add}</button>
                : <DemoAction label={k.add} fn="AgentRegistry.addCompartment" args={{ parent: parentAddr, agent: agent || "sub agent address", assets: slots.map((s) => assets.find((x) => x.slot === s)?.ticker ?? s).join(", ") || "assets", maxOrderUsdg: maxOrder ? fmtUsdg(maxOrder) : "largest order", expiresIn: `${days} days` }} result="a compartment under the parent, cut together with it" />}
            </div>
          </>
        )}
      {live ? <TxLine tx={a.tx} explorer={live.explorer} /> : null}
      <Note>{c.limits.cutReach.body}</Note>
    </div>
  );
}

"use client";
// Universal Cut actions (docs/19 section 2): look up an agent's status, register an agent with its signed Accept, and
// cut an agent. Live mode sends with the wallet; demo data shows the call and sends nothing (R10).
import { useCallback, useEffect, useState } from "react";
import type { Address, Hex } from "viem";
import { agentLayerCopy, type AgentRow, type AgentStatus } from "@atreid/shared";
import { DemoAction } from "@/components/client";
import { sendTx, plainError, type AddonCfg, type AddonSession } from "@/components/addons/wallet";
import { TxLine } from "@/components/addons/TxLine";
import { useAddon, Seg, Select, Note } from "@/components/addons/kit";
import { agentRegistryAbi } from "./abi";
import { acceptJson, acceptSigner, isAddr, isHex32, parseUint, statusFrom, ZERO32, ZERO_ADDR, type AcceptArgs } from "./lib";
import { TextField, CopyBlock, useReadClient, DEADLINES, deadlineFrom } from "./ui";

const c = agentLayerCopy;
const k = c.cut;
const TONE: Record<AgentStatus, string> = { active: "p-ok", expired: "p-wa", cut: "p-ba", unknown: "p-mu" };
/** Demo data has no wallet, so the message shows the demo owner of Gap Warden. */
export const DEMO_OWNER: Address = "0xd01f509ea688ba38e6cd27802bc949884a279c5f";
const short = (a: string) => `${a.slice(0, 6)}...${a.slice(-4)}`;

export function StatusPill({ s }: { s: AgentStatus }) {
  return <span className={`pill ${TONE[s]}`}>{c.status[s]}</span>;
}

type Mine = { address: Address; status: AgentStatus };

/** Agents the connected wallet owns, with their status (AgentRegistry.agentsOf, statusOf). */
export function useMyAgents(live: AddonCfg | null, registry: string | null) {
  const [mine, setMine] = useState<Mine[] | null>(null);
  const refresh = useCallback(async (s: AddonSession) => {
    if (!registry) return;
    const list = (await s.pc.readContract({ address: registry as Address, abi: agentRegistryAbi, functionName: "agentsOf", args: [s.account] })) as Address[];
    const st = await Promise.all(list.map((a) => s.pc.readContract({ address: registry as Address, abi: agentRegistryAbi, functionName: "statusOf", args: [a] })));
    setMine(list.map((a, i) => ({ address: a, status: statusFrom(st[i] as number) })));
  }, [registry]);
  const a = useAddon(live, registry, refresh);
  return { a, mine };
}

export function CutPanel({ agents, registry, chainId, live }: { agents: AgentRow[]; registry: string | null; chainId: number; live: AddonCfg | null }) {
  const [mode, setMode] = useState<"lookup" | "register" | "cut">("lookup");
  const { a, mine } = useMyAgents(live, registry);
  return (
    <div>
      <Seg label="Action" value={mode} onChange={setMode} options={[["lookup", k.lookupTitle], ["register", k.registerTitle], ["cut", k.cutTitle]]} />
      {mode === "lookup" ? <Lookup agents={agents} registry={registry} rpcUrl={live?.rpcUrl ?? null} /> : null}
      {mode === "register" ? <Register registry={registry} chainId={chainId} live={live} a={a} /> : null}
      {mode === "cut" ? <CutForm agents={agents} live={live} a={a} mine={mine} /> : null}
      {live ? <TxLine tx={a.tx} explorer={live.explorer} /> : null}
    </div>
  );
}

function Lookup({ agents, registry, rpcUrl }: { agents: AgentRow[]; registry: string | null; rpcUrl: string | null }) {
  const [q, setQ] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<{ status: AgentStatus; owner?: string; lease?: string; parent?: string | null } | null>(null);
  const pc = useReadClient(rpcUrl);
  const check = async () => {
    setRes(null);
    if (!isAddr(q)) return setErr("Enter a 0x address of 40 hex characters.");
    setErr(null);
    if (!pc || !registry) {
      const row = agents.find((x) => x.address.toLowerCase() === q.toLowerCase());
      return setRes(row ? { status: row.status, owner: row.owner, lease: row.leaseId === "0" ? undefined : `${row.leaseName ?? "Lease"} (${row.leaseId})`, parent: row.parent } : { status: "unknown" });
    }
    try {
      const [st, raw] = await Promise.all([
        pc.readContract({ address: registry as Address, abi: agentRegistryAbi, functionName: "statusOf", args: [q as Address] }),
        pc.readContract({ address: registry as Address, abi: agentRegistryAbi, functionName: "agent", args: [q as Address] }),
      ]);
      const x = raw as { owner: Address; parent: Address; leaseId: bigint };
      const status = statusFrom(st as number);
      setRes(status === "unknown" ? { status } : { status, owner: x.owner, lease: x.leaseId === 0n ? undefined : `Lease ${x.leaseId}`, parent: x.parent === ZERO_ADDR ? null : x.parent });
    } catch (e) {
      setErr(plainError(e));
    }
  };
  return (
    <div>
      <TextField label={k.lookupLabel} value={q} onChange={setQ} placeholder="0x" error={err} />
      <button type="button" className="btn sm" onClick={check}>{k.lookup}</button>
      {res ? (
        <div role="status" aria-live="polite" className="al-result">
          <StatusPill s={res.status} />
          {res.status === "unknown" ? <p className="muted">{k.lookupUnknown}</p> : (
            <p className="muted">
              {k.ownerIs} <span className="mono" title={res.owner}>{short(res.owner!)}</span>
              {res.lease ? k.boundTo(res.lease) : k.notBound}
              {res.parent ? <>{k.compartmentOf} <span className="mono" title={res.parent}>{short(res.parent)}</span></> : null}.
            </p>
          )}
        </div>
      ) : null}
      <Note>{k.lookupHint}</Note>
    </div>
  );
}

function Register({ registry, chainId, live, a }: { registry: string | null; chainId: number; live: AddonCfg | null; a: ReturnType<typeof useAddon> }) {
  const [agent, setAgent] = useState("");
  const [lease, setLease] = useState("0");
  const [keyHash, setKeyHash] = useState("");
  const [erc, setErc] = useState("");
  const [policy, setPolicy] = useState("");
  const [card, setCard] = useState("");
  const [mins, setMins] = useState("60");
  const [deadline, setDeadline] = useState<bigint | null>(null);
  const [sig, setSig] = useState("");
  const [signer, setSigner] = useState<Address | null>(null);
  // Set after the first render, so server and browser render the same page.
  useEffect(() => setDeadline(deadlineFrom(mins)), [mins]);

  const owner = live ? (a.s?.account ?? null) : DEMO_OWNER;
  const leaseId = parseUint(lease || "0");
  const kh = keyHash ? parseUint(keyHash) : 0n;
  const ercId = erc ? parseUint(erc) : 0n;
  const errs = {
    agent: agent && !isAddr(agent) ? "Enter a 0x address of 40 hex characters." : null,
    lease: leaseId === null ? "Enter a whole number." : null,
    keyHash: kh === null ? "Enter a whole number or 0x hex." : null,
    erc: ercId === null ? "Enter a whole number." : null,
    policy: policy && !isHex32(policy) ? "A hash is 0x followed by 64 hex characters." : null,
  };
  const args: AcceptArgs | null = owner && isAddr(agent) && leaseId !== null && deadline
    ? { chainId, registry: (registry ?? ZERO_ADDR) as Address, owner: owner as Address, agent: agent as Address, leaseId, deadline }
    : null;
  const argsKey = args ? `${args.owner}${args.agent}${args.leaseId}${args.deadline}` : "";
  useEffect(() => {
    let off = false;
    setSigner(null);
    if (args && sig) void acceptSigner(args, sig).then((x) => !off && setSigner(x));
    return () => { off = true; };
  }, [argsKey, sig]); // argsKey stands for args

  const ready = !!args && !!sig && Object.values(errs).every((x) => !x) && kh !== null && ercId !== null;
  const reg = () => a.run(async (s, sent) => {
    if (!args || kh === null || ercId === null) throw new Error("Fill in the agent address and paste its signature.");
    if (args.owner.toLowerCase() !== s.account.toLowerCase()) throw new Error("The wallet changed. Ask the agent to sign again for this wallet.");
    const r = { agent: args.agent, leaseId: args.leaseId, handshakeKeyHash: kh, erc8004Id: ercId, policyHash: (policy || ZERO32) as Hex, card, deadline: args.deadline };
    return sendTx(s, registry as Address, agentRegistryAbi, "register", [r, sig.trim() as Hex], sent);
  }, k.registerDone);

  return (
    <div>
      <p className="muted" style={{ fontSize: 13.5, margin: "0 0 14px" }}>{k.registerHint}</p>
      {live && !a.s ? <p className="muted" style={{ fontSize: 13 }}>{k.ownerNeeded} <button type="button" className="btn ghost sm" onClick={a.connect}>{c.connect}</button></p> : null}
      <TextField label={k.agent} value={agent} onChange={setAgent} placeholder="0x" error={errs.agent} />
      <div className="grid g2" style={{ gap: 10 }}>
        <TextField label={k.leaseId} value={lease} onChange={setLease} hint={k.leaseHint} error={errs.lease} />
        <Select label={k.deadline} value={mins} onChange={setMins} options={DEADLINES} />
        <TextField label={k.keyHash} value={keyHash} onChange={setKeyHash} hint={k.keyHint} error={errs.keyHash} />
        <TextField label={k.erc8004} value={erc} onChange={setErc} hint={k.erc8004Hint} error={errs.erc} />
      </div>
      <TextField label={k.policyHash} value={policy} onChange={setPolicy} hint={k.policyHint} error={errs.policy} placeholder="0x" />
      <TextField label={k.card} value={card} onChange={setCard} hint={k.cardHint} placeholder="https://" mono={false} />
      {args ? <CopyBlock label={k.typedTitle} text={acceptJson(args)} /> : null}
      <TextField label={k.signature} value={sig} onChange={setSig} placeholder="0x" multiline rows={3} />
      {sig && args ? <p className={signer && signer.toLowerCase() === args.agent.toLowerCase() ? "muted" : "err"} role="status" style={{ fontSize: 13 }}>{signer && signer.toLowerCase() === args.agent.toLowerCase() ? k.sigMatches : k.sigOther}</p> : null}
      <div style={{ marginTop: 8 }}>
        {live ? <button type="button" className="btn" disabled={!ready || !a.s || a.busy} onClick={reg}>{k.register}</button>
          : <DemoAction label={k.register} fn="AgentRegistry.register" args={{ agent: agent || "agent address", leaseId: lease || "0", deadline: deadline?.toString() ?? "deadline", agentSig: sig ? `${sig.slice(0, 10)}...` : "agent signature" }} result="the agent shows as active, owned by your wallet" />}
      </div>
    </div>
  );
}

function CutForm({ agents, live, a, mine }: { agents: AgentRow[]; live: AddonCfg | null; a: ReturnType<typeof useAddon>; mine: Mine[] | null }) {
  const options: [string, string][] = live
    ? (mine ?? []).filter((m) => m.status !== "cut").map((m) => [m.address, `${short(m.address)} (${c.status[m.status]})`])
    : agents.filter((x) => x.status !== "cut").map((x) => [x.address, `${x.label ?? short(x.address)} (${short(x.address)})`]);
  const [pick, setPick] = useState("");
  const [confirm, setConfirm] = useState("");
  const target = pick || options[0]?.[0] || "";
  const cut = () => a.run((s, sent) => sendTx(s, a.address!, agentRegistryAbi, "cut", [target as Address], sent), k.cutDone);
  return (
    <div>
      <p className="muted" style={{ fontSize: 13.5, margin: "0 0 14px" }}>{k.cutHint}</p>
      {live && !a.s ? <button type="button" className="btn ghost sm" onClick={a.connect}>{c.connect}</button>
        : options.length === 0 ? <p className="muted">{k.noneYours}</p> : (
          <>
            <Select label={live ? k.yours : k.agent} value={target} onChange={setPick} options={options} />
            <TextField label={k.confirm} value={confirm} onChange={setConfirm} placeholder="CUT" mono={false} />
            {live ? <button type="button" className="btn danger" disabled={confirm !== "CUT" || a.busy} onClick={cut}>{k.cutAction}</button>
              : confirm === "CUT" ? <DemoAction danger label={k.cutAction} fn="AgentRegistry.cut" args={{ agent: target }} result="the agent and every compartment under it read as cut" />
              : <button type="button" className="btn danger" disabled>{k.cutAction}</button>}
          </>
        )}
    </div>
  );
}

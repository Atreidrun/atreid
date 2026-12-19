"use client";
// Machine Treaties actions (docs/21 section 3). Cards and key files are made in this browser; the salt and the agent
// behind a card are never sent. The SDK (Poseidon) loads on the first click. Demo data sends nothing (R10).
import { useState } from "react";
import type { Address } from "viem";
import { treatyCopy as k, treatyDeskAbi, type TreatyRow } from "@atreid/shared";
import { AmountInput, DemoAction } from "@/components/client";
import { approveExact, plainError, sendTx, type AddonCfg } from "@/components/addons/wallet";
import { TxLine } from "@/components/addons/TxLine";
import { NumField, Note, Seg, Select, fmtUsdg, useAddon } from "@/components/addons/kit";
import { agentRegistryAbi } from "./abi";
import { isAddr, parseUint } from "./lib";
import { SaveFile } from "./files";
import { CopyBlock, TextField, useReadClient } from "./ui";

const sdk = async () => (await import("@atreid/sdk")).agentLayer;
const whole = (t: string, max: number) => (/^[1-9]\d{0,3}$/.test(t) && Number(t) <= max ? Number(t) : null);
type A = ReturnType<typeof useAddon>;

export function TreatyPanel({ address, registry, maxBond, treaties, live }: { address: string | null; registry: string | null; maxBond: string; treaties: TreatyRow[]; live: AddonCfg | null }) {
  const [tab, setTab] = useState<"card" | "offer" | "sign" | "manage">("card");
  const a = useAddon(live, address);
  return (
    <div>
      <Seg label={k.actions} value={tab} onChange={setTab} options={[["card", k.card.tab], ["offer", k.offer.tab], ["sign", k.sign.tab], ["manage", k.manage.tab]]} />
      {tab === "card" ? <MakeCard registry={registry} live={live} /> : tab === "offer" ? <Offer a={a} live={live} max={BigInt(maxBond)} /> : tab === "sign" ? <Sign a={a} live={live} treaties={treaties} /> : <Manage a={a} live={live} />}
      {live ? <TxLine tx={a.tx} explorer={live.explorer} /> : null}
    </div>
  );
}

function MakeCard({ registry, live }: { registry: string | null; live: AddonCfg | null }) {
  const [agent, setAgent] = useState("");
  const [tier, setTier] = useState("0");
  const [hours, setHours] = useState("12");
  const [clean, setClean] = useState(true);
  const [out, setOut] = useState<{ card: string; key: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const pc = useReadClient(live?.rpcUrl);
  const set = <T,>(f: (v: T) => void) => (v: T) => { f(v); setOut(null); };
  const age = whole(hours, 720);
  const make = async () => {
    setErr(null);
    try {
      const L = await sdk();
      // Demo data has no registry to ask, so the address stands in for the key hash.
      const hash = pc && registry ? ((await pc.readContract({ address: registry as Address, abi: agentRegistryAbi, functionName: "agent", args: [agent as Address] })) as { handshakeKeyHash: bigint }).handshakeKeyHash : BigInt(agent);
      if (hash === 0n) return setErr(k.card.noKey);
      setOut(L.newTreatySide(agent as Address, hash, { minTier: Number(tier), maxAge: BigInt(age!) * 3600n, requireClean: clean }));
    } catch (e) {
      setErr(plainError(e));
    }
  };
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>{k.card.intro}</p>
      <TextField label={k.card.agent} value={agent} onChange={set(setAgent)} placeholder="0x" error={agent && !isAddr(agent) ? "Enter a 0x address of 40 hex characters." : null} />
      <Select label={k.card.tier} value={tier} onChange={set(setTier)} options={["0", "1", "2", "3"].map((t) => [t, `Tier ${t}`])} />
      <NumField label={k.card.age} value={hours} onChange={set(setHours)} unit={k.card.hours} />
      <label className="check" style={{ display: "flex", gap: 8, alignItems: "center", margin: "0 0 14px" }}><input type="checkbox" checked={clean} onChange={(e) => set(setClean)(e.target.checked)} /> {k.card.clean}</label>
      <button type="button" className={out ? "btn ghost" : "btn"} disabled={!isAddr(agent) || !age} onClick={make}>{k.card.make}</button>
      {err ? <p className="err" role="alert">{err}</p> : null}
      {out ? (
        <div data-testid="treaty-card" style={{ marginTop: 14 }}>
          <CopyBlock label={k.card.card} text={out.card} />
          <SaveFile name="treaty-key.json" label={k.card.key} text={out.key} />
          <Note>{k.card.keyNote}</Note>
        </div>
      ) : null}
    </>
  );
}

function Offer({ a, live, max }: { a: A; live: AddonCfg | null; max: bigint }) {
  const [mine, setMine] = useState("");
  const [theirs, setTheirs] = useState("");
  const [party, setParty] = useState("");
  const [bondA, setBondA] = useState<bigint | null>(null);
  const [bondB, setBondB] = useState<bigint | null>(null);
  const [days, setDays] = useState("1");
  const [periods, setPeriods] = useState("7");
  const [open, setOpen] = useState("3");
  const [err, setErr] = useState<string | null>(null);
  const d = whole(days, 30), n = whole(periods, 52);
  const ready = !!mine.trim() && !!theirs.trim() && isAddr(party) && !!bondA && !!bondB && bondA <= max && bondB <= max && !!d && !!n;
  const send = async () => {
    setErr(null);
    const L = await sdk();
    let x: bigint, y: bigint;
    try {
      [x, y] = [L.parseTreatyCard(mine).commitment, L.parseTreatyCard(theirs).commitment];
    } catch {
      return setErr(k.offer.bad);
    }
    if (x === y) return setErr(k.offer.same);
    await a.run(async (s, sent) => {
      await approveExact(s, a.address!, bondA!, sent);
      const offerUntil = BigInt(Math.floor(Date.now() / 1000) + Number(open) * 86_400);
      return sendTx(s, a.address!, treatyDeskAbi, "propose", [{ counterparty: party, commitmentA: x, commitmentB: y, bondA, bondB, period: d! * 86_400, periods: n, offerUntil }], sent);
    }, k.offer.done);
  };
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>{k.offer.intro}</p>
      <TextField label={k.offer.mine} value={mine} onChange={setMine} multiline rows={3} placeholder='{"treatyCard":1,...}' />
      <TextField label={k.offer.theirs} value={theirs} onChange={setTheirs} multiline rows={3} placeholder='{"treatyCard":1,...}' />
      <TextField label={k.offer.party} value={party} onChange={setParty} placeholder="0x" />
      <AmountInput decimals={6} label={k.offer.bondA} max={max} onChange={setBondA} />
      <AmountInput decimals={6} label={k.offer.bondB} max={max} onChange={setBondB} />
      <div className="grid g2" style={{ gap: 10 }}>
        <NumField label={k.offer.days} value={days} onChange={setDays} />
        <NumField label={k.offer.periods} value={periods} onChange={setPeriods} />
      </div>
      <Select label={k.offer.open} value={open} onChange={setOpen} options={[["1", "1 day"], ["3", "3 days"], ["7", "7 days"], ["29", "29 days"]]} />
      {live || !ready ? <button type="button" className="btn" disabled={!ready || a.busy} onClick={send}>{k.offer.send}</button>
        : <DemoAction label={k.offer.send} fn="TreatyDesk.propose" args={{ counterparty: party, bondA: fmtUsdg(bondA!), bondB: fmtUsdg(bondB!), period: `${d} days`, periods: String(n) }} result={k.offer.done} />}
      {err ? <p className="err" role="alert">{err}</p> : null}
      <Note>{k.offer.cap(fmtUsdg(max, 0))}</Note>
    </>
  );
}

type Terms = { tag: bigint; commitment: bigint; terms: { minTier: number; maxAge: bigint; requireClean: boolean } };
const termsText = (t: Terms["terms"]) => `tier ${t.minTier} or higher, a health proof at most ${t.maxAge / 3600n} hours old${t.requireClean ? ", no lapse on record" : ""}`;

function Sign({ a, live, treaties }: { a: A; live: AddonCfg | null; treaties: TreatyRow[] }) {
  const [id, setId] = useState("");
  const [mine, setMine] = useState("");
  const [theirs, setTheirs] = useState("");
  const [res, setRes] = useState<{ ok: boolean; msg: string; bond?: bigint; lines?: string[] } | null>(null);
  const pc = useReadClient(live?.rpcUrl);
  const n = parseUint(id);
  const set = (f: (v: string) => void) => (v: string) => { f(v); setRes(null); };
  const check = async () => {
    const L = await sdk();
    let x: Terms, y: Terms;
    try {
      [x, y] = [L.parseTreatyCard(theirs), L.parseTreatyCard(mine)]; // side A made the offer, I sign as B
    } catch {
      return setRes({ ok: false, msg: k.offer.bad });
    }
    try {
      type Raw = { state: number; period: number; periods: number; a: { commitment: bigint; bond: bigint }; b: { commitment: bigint; bond: bigint } };
      const row = treaties.find((t) => t.id === id);
      const t = pc && a.address ? ((await pc.readContract({ address: a.address, abi: treatyDeskAbi, functionName: "treaty", args: [n!] })) as unknown as Raw)
        : row ? { state: row.state === "offered" ? 1 : 2, period: row.periodSeconds, periods: row.periods, a: { commitment: BigInt(row.a.commitment), bond: BigInt(row.a.bondUsdg) }, b: { commitment: BigInt(row.b.commitment), bond: BigInt(row.b.bondUsdg) } } : null;
      if (!t || t.state !== 1) return setRes({ ok: false, msg: k.sign.notOpen });
      if (t.a.commitment !== x.commitment || t.b.commitment !== y.commitment) return setRes({ ok: false, msg: k.sign.noMatch });
      setRes({ ok: true, msg: k.sign.match, bond: t.b.bond, lines: [`They promise: ${termsText(x.terms)}.`, `You promise: ${termsText(y.terms)}.`, `${k.every(t.period / 86_400, t.periods)}. Their bond ${fmtUsdg(t.a.bond)}, yours ${fmtUsdg(t.b.bond)}.`] });
    } catch (e) {
      setRes({ ok: false, msg: plainError(e) });
    }
  };
  const sign = () => a.run(async (s, sent) => {
    await approveExact(s, a.address!, res!.bond!, sent);
    return sendTx(s, a.address!, treatyDeskAbi, "sign", [n], sent);
  }, k.sign.done);
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>{k.sign.intro}</p>
      <TextField label={k.sign.id} value={id} onChange={set(setId)} placeholder="0" />
      <TextField label={k.offer.mine} value={mine} onChange={set(setMine)} multiline rows={3} />
      <TextField label={k.offer.theirs} value={theirs} onChange={set(setTheirs)} multiline rows={3} />
      <button type="button" className={res?.ok ? "btn ghost" : "btn"} disabled={n === null || !mine.trim() || !theirs.trim()} onClick={check}>{k.sign.check}</button>
      {res ? (
        <div role="status" style={{ margin: "12px 0" }}>
          <p className={res.ok ? "" : "err"}>{res.msg}</p>
          {res.lines ? <ul className="checks">{res.lines.map((l) => <li key={l}>{l}</li>)}</ul> : null}
          {res.ok ? <button type="button" className="btn" disabled={a.busy || !live} onClick={sign}>{k.sign.send}</button> : null}
        </div>
      ) : null}
    </>
  );
}

function Manage({ a, live }: { a: A; live: AddonCfg | null }) {
  const [id, setId] = useState("");
  const n = parseUint(id);
  const btn = (label: string, fn: string, args: unknown[], done: string, ready = n !== null) =>
    live || !ready ? <button type="button" className="btn ghost sm" disabled={!ready || a.busy} onClick={() => a.run((s, sent) => sendTx(s, a.address!, treatyDeskAbi, fn, args, sent), done)}>{label}</button>
      : <DemoAction className="btn ghost sm" label={label} fn={`TreatyDesk.${fn}`} args={args.length ? { id } : {}} result={done} />;
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>{k.manage.intro}</p>
      <TextField label={k.sign.id} value={id} onChange={setId} placeholder="0" />
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {btn(k.manage.settle, "settle", [n], k.manage.settled)}
        {btn(k.manage.end, "agreeToEnd", [n], k.manage.ended)}
        {btn(k.manage.withdrawOffer, "withdrawOffer", [n], k.manage.withdrawn)}
        {btn(k.manage.withdraw, "withdraw", [], k.manage.paid, true)}
      </div>
    </>
  );
}

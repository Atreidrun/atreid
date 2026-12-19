"use client";
// Anchor deposit card (prototype amount calculator). Rates and limits come from the vault; the wallet balance is
// read from the USDG contract once a wallet is connected. Math stays bigint. Every send waits for its receipt.
import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { actionsCopy, copy, type Association } from "@atreid/shared";
import { usableSet, type LiveCfg, type LenderNote } from "./lenderView";
import type { Progress, Session } from "./lender";
import { formatUnits } from "@/lib/format";
import { DemoAction, parseAmount } from "./client";
import { useTx, TxStatus } from "./txs";
import { cached, useWallet } from "./wallet";
import { IconHelp } from "./ui/icons";
import { useToast } from "./ui/Toast";

// Wallet and Veil code loads on the first click, so the page stays light.
const lib = () => import("./lender");
type Lib = Awaited<ReturnType<typeof lib>>;
type Eth = { request(a: { method: string; params?: unknown[] }): Promise<unknown> };
type Tab = "deposit" | "shielded" | "withdraw";
type From = "public" | "shielded";
const WAD = 10n ** 18n;
const A = actionsCopy.anchor;
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const when = (t: string | number) => new Date(t).toISOString().slice(0, 16).replace("T", " ");

/** Wraps on narrow screens instead of scrolling sideways (same look as Segmented). */
function Tabs<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { v: T; l: string }[]; label: string }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label} style={{ width: "100%", display: "flex" }}>
      {options.map((o) => (
        <button key={o.v} type="button" role="radio" aria-checked={value === o.v} className={value === o.v ? "on" : ""} onClick={() => onChange(o.v)}
          style={{ flex: 1, textAlign: "center", whiteSpace: "normal", lineHeight: 1.25, padding: "7px 8px" }}>{o.l}</button>
      ))}
    </div>
  );
}

export function AnchorPanel({ usdgAddress, sharePriceWad, lenderRateWad, idle, live }: { usdgAddress: string | null; sharePriceWad: string; lenderRateWad: string; idle: string; live?: LiveCfg }) {
  const w = useWallet();
  const { tx, busy, run } = useTx(live?.chainId);
  const toast = useToast();
  const amtId = useId();
  const toId = useId();
  const [tab, setTab] = useState<Tab>("deposit");
  const [from, setFrom] = useState<From>("public");
  const [pos, setPos] = useState<{ wallet: bigint; maxWithdraw: bigint; shares: bigint; value: bigint } | null>(null);
  const [notes, setNotes] = useState<LenderNote[] | null>(null);
  const [assoc, setAssoc] = useState<Association | null>(null);
  const [text, setText] = useState("");
  const [to, setTo] = useState("");
  const [pctOn, setPctOn] = useState<number | null>(null);
  const [balance, setBalance] = useState<bigint | null>(null);

  // A new account or network drops everything read for the old one. A wallet already connected in this tab (with the
  // header button) shows its position at once, without another prompt.
  useEffect(() => {
    setPos(null);
    setNotes(null);
    setAssoc(null);
    setBalance(null);
    const s = live && w.account && w.chainId === live.chainId ? cached<Session>("session") : undefined;
    if (s) void lib().then((L) => refresh(L, s)).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [w.epoch, w.account, w.chainId]);
  useEffect(() => { setPctOn(null); }, [tab, from]);

  const refresh = async (L: Lib, s: Session) => {
    const p = await L.position(s);
    setPos(p);
    setBalance(p.wallet);
  };
  const loadNotes = async (L: Lib, s: Session) => {
    const k = cached<Awaited<ReturnType<Lib["veilKeys"]>>>("keys");
    if (!k) return;
    const a = await L.association();
    setAssoc(a);
    setNotes((await L.findNotes(s, k, a)).notes);
  };
  /** One action with the full lifecycle; the position and notes are read again after it, even when it failed. */
  const act = (key: string, label: string, fn: (L: Lib, s: Session, p: Progress) => Promise<unknown>, done: string) => {
    if (!live) return;
    const hadNotes = notes !== null;
    void run(key, label, async (c) => {
      const L = await lib();
      const s = await L.connect(live);
      try {
        await fn(L, s, c);
        setText("");
      } finally {
        await refresh(L, s).catch(() => undefined);
        if (hadNotes) await loadNotes(L, s).catch(() => undefined);
      }
    }, done);
  };
  const unlockNotes = () => act("notes", A.noteLabel, async (L, s, p) => {
    p.step(copy.veilKeyGate);
    await L.veilKeys(s);
    p.step(A.findingNotes);
    await loadNotes(L, s);
  }, A.done.notes);

  const readBalance = async () => {
    if (live) return void run("balance", A.readBalance, async () => {
      const L = await lib();
      await refresh(L, await L.connect(live));
    }, A.readBalance);
    const eth = (window as unknown as { ethereum?: Eth }).ethereum;
    if (!eth || !usdgAddress) return toast(actionsCopy.errors.noWallet, "error");
    try {
      const [acct] = (await eth.request({ method: "eth_requestAccounts" })) as string[];
      if (!acct) return;
      const dataHex = `0x70a08231${acct.slice(2).toLowerCase().padStart(64, "0")}`;
      const res = (await eth.request({ method: "eth_call", params: [{ to: usdgAddress, data: dataHex }, "latest"] })) as string;
      setBalance(BigInt(res));
    } catch {
      toast(actionsCopy.errors.network, "error");
    }
  };

  const shieldedOut = tab === "withdraw" && from === "shielded";
  const amount = parseAmount(text, 6);
  const max = tab === "withdraw" ? (live ? (pos ? pos.maxWithdraw : null) : balance !== null && balance < BigInt(idle) ? balance : BigInt(idle)) : balance;
  const shares = amount !== null && BigInt(sharePriceWad) > 0n ? (amount * WAD) / BigInt(sharePriceWad) : null;
  const yearly = amount !== null ? (amount * BigInt(lenderRateWad)) / WAD : null;
  const over = amount !== null && max !== null && amount > max;
  const setPct = (p: number) => {
    if (max === null) return void readBalance();
    setPctOn(p);
    setText(formatUnits((max * BigInt(p)) / 100n, 6, 6).replace(/,/g, ""));
  };
  const shown = amount ? formatUnits(amount, 6, 2) : "";
  const label = !amount ? A.enterAmount : tab === "withdraw" ? A.withdraw(shown) : tab === "shielded" ? A.depositShielded(shown) : A.deposit(shown);
  const fn = tab === "deposit" ? "AnchorVault.deposit" : tab === "shielded" ? "ShieldedPool.shieldDeposit" : "AnchorVault.withdraw";
  const args: Record<string, string> = tab === "deposit" ? { assets: text || "amount", receiver: "you" } : tab === "shielded" ? { amount: text || "amount", ownerKeyHash: "from your Veil key", salt: "random" } : { assets: text || "amount" };
  const toOk = ADDR.test(to.trim());
  const toSame = toOk && !!w.account && to.trim().toLowerCase() === w.account.toLowerCase();
  const shieldedTotal = notes?.reduce((t, n) => t + n.assets, 0n) ?? null;

  const main = () => {
    if (!amount) return void readBalance();
    if (tab === "deposit") act("main", A.tabDeposit, (L, s, p) => L.deposit(s, amount, p), A.done.deposit);
    else if (tab === "withdraw") {
      // Max on a position that idle cash fully covers: redeem every share instead of a fixed asset amount.
      const all = live && pos !== null && pos.maxWithdraw >= pos.value && amount === pos.maxWithdraw;
      act("main", A.tabWithdraw, (L, s, p) => (all ? L.withdrawAll(s, p) : L.withdraw(s, amount, p)), A.done.withdraw);
    }
    else act("main", A.tabShielded, async (L, s, p) => {
      p.step(copy.veilKeyGate);
      const k = await L.veilKeys(s);
      return L.shieldDeposit(s, k, amount, p);
    }, A.done.shielded);
  };

  return (
    <>
      <div style={{ marginBottom: 20 }}>
        <Tabs label={A.tabsLabel} value={tab} onChange={setTab} options={[{ v: "deposit", l: A.tabDeposit }, { v: "shielded", l: A.tabShielded }, { v: "withdraw", l: A.tabWithdraw }]} />
      </div>

      {tab === "withdraw" ? (
        <div className="field">
          <span className="muted" style={{ display: "block", fontSize: 12.5, fontWeight: 500, marginBottom: 7 }}>{A.withdrawFrom}</span>
          <Tabs label={A.withdrawFrom} value={from} onChange={setFrom} options={[{ v: "public", l: A.fromPublic }, { v: "shielded", l: A.fromShielded }]} />
        </div>
      ) : null}

      {shieldedOut ? (
        <>
          <IconHelp icon="alert" warn>{A.shieldedWarn}</IconHelp>
          <div className="field" style={{ marginTop: 14 }}>
            <label htmlFor={toId}>{A.recipient}</label>
            <input id={toId} className="inp mono" value={to} onChange={(e) => setTo(e.target.value)} placeholder="0x" autoComplete="off" spellCheck={false} aria-invalid={to !== "" && !toOk} style={{ width: "100%", minWidth: 0 }} />
            {to !== "" && !toOk ? <div className="err" role="alert">{A.recipientBad}</div> : toSame ? <div className="err" role="alert">{A.recipientSame}</div> : <p className="muted" style={{ fontSize: 12.5, marginTop: 6 }}>{A.recipientHint}</p>}
          </div>
        </>
      ) : (
        <>
          <div className="field">
            <label htmlFor={amtId}>{A.amount} <small>{balance !== null ? A.balance(formatUnits(balance, 6, 2)) : <button type="button" onClick={() => void readBalance()} style={{ border: 0, background: "none", color: "var(--mintT)", fontWeight: 600, fontSize: 12.5 }}>{A.readBalance}</button>}</small></label>
            <div className="big-inp">
              <input id={amtId} value={text} onChange={(e) => { setText(e.target.value); setPctOn(null); }} inputMode="decimal" placeholder="0" aria-invalid={text !== "" && amount === null} />
              <span className="tok"><i aria-hidden>$</i>USDG</span>
            </div>
            {text !== "" && amount === null ? <div className="err" role="alert">{A.badAmount}</div> : null}
            {over ? <div className="err" role="alert">{tab === "withdraw" ? A.overWithdraw : A.overBalance}</div> : null}
          </div>
          <div style={{ display: "flex", gap: 6, marginBottom: 18 }}>
            {[25, 50, 75, 100].map((p) => (
              <button key={p} type="button" className={`tag ${pctOn === p ? "on" : ""}`} data-pct={p} style={{ flex: 1, textAlign: "center" }} onClick={() => setPct(p)}>{p === 100 ? "Max" : `${p}%`}</button>
            ))}
          </div>
          {tab === "withdraw" ? (
            <div className="row"><span>{A.youReceive}</span><b className="mono">{amount !== null ? formatUnits(amount, 6, 2) : "0"} USDG</b></div>
          ) : (
            <>
              <div className="row"><span>{A.youReceive}</span><b className="mono">{shares !== null ? formatUnits(shares, 6, 2) : "0"} {tab === "shielded" ? A.sharesInNote : "aUSDG"}</b></div>
              <div className="row"><span>{A.perYear}</span><b className="mono" style={{ color: "var(--mintT)" }}>+{yearly !== null ? formatUnits(yearly, 6, 0) : "0"} USDG</b></div>
            </>
          )}
          {tab === "shielded" ? <p className="muted" style={{ marginTop: 10, fontSize: 13 }}>{A.shieldedNote} {live ? copy.veilKeyGate : null}</p> : null}
        </>
      )}

      <div className="row"><span>{A.vaultFree}</span><b className="mono">{formatUnits(idle, 6, 0)} USDG</b></div>

      {!shieldedOut ? (
        <div style={{ marginTop: 18 }}>
          <p className="muted" style={{ fontSize: 13, marginBottom: 8 }}><Link className="alink" href="/risk">{copy.riskNotice}</Link></p>
          {live ? (
            <button type="button" className="btn block" disabled={busy || over} onClick={main}>{amount ? label : pos ? A.enterAmount : A.connect}</button>
          ) : !amount ? (
            <button type="button" className="btn block" disabled>{A.enterAmount}</button>
          ) : (
            <DemoAction label={label} fn={fn} args={args} result={tab === "withdraw" ? "USDG back to your wallet" : tab === "shielded" ? "a LenderNote holding the new shares" : "aUSDG shares minted at the current share price"} className="btn block" />
          )}
          <TxStatus tx={tx} chainId={live?.chainId} k={["main", "balance"]} />
        </div>
      ) : null}

      {shieldedOut ? (
        <div style={{ marginTop: 14 }}>
          <div className="row" style={{ padding: "0 0 8px" }}><b style={{ fontSize: 14 }}>{A.notesTitle}</b>
            {live && notes === null ? <button type="button" className="btn ghost sm" disabled={busy} onClick={unlockNotes}>{A.findNotes}</button> : null}
          </div>
          {!live ? (
            <>
              <p className="muted" style={{ fontSize: 13, marginBottom: 10 }}>{A.notesHint}</p>
              {/* One example note, so the demo shows what a lender sees after "Find my notes". */}
              <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
                <span className="mono">{formatUnits(500_000_000n, 6, 2)} USDG</span>
                <DemoAction label={A.withdrawNote} fn="ShieldedPool.unshield" args={{ recipient: toOk ? to.trim() : "the address you enter", shares: "the whole note" }} result="USDG paid to the recipient, not linked to the deposit by the contract" className="btn ghost sm" />
              </div>
            </>
          ) : notes === null ? <p className="muted" style={{ fontSize: 13 }}>{A.notesHint}</p>
            : notes.length === 0 ? <p className="muted" style={{ fontSize: 13 }}>{A.noNotes}</p>
            : notes.map((n) => {
              const u = assoc ? usableSet(assoc, n.commitment) : null;
              return (
                <div key={n.commitment.toString()} className="row" style={{ flexWrap: "wrap", gap: 8 }}>
                  <span className="mono">{formatUnits(n.assets, 6, 2)} USDG</span>
                  {u?.set ? (
                    <button type="button" className="btn ghost sm" disabled={busy || !toOk} onClick={() => act("unshield", A.withdrawNote, async (L, s, p) => {
                      const k = await L.veilKeys(s);
                      return L.unshield(s, k, n, to.trim() as `0x${string}`, p);
                    }, A.done.unshield)}>{A.withdrawNote}</button>
                  ) : <small className="muted">{u?.waitUntil ? A.waitUntil(when(u.waitUntil)) : A.waitSet}</small>}
                </div>
              );
            })}
          <TxStatus tx={tx} chainId={live?.chainId} k={["notes", "unshield"]} />
        </div>
      ) : null}

      {live && (pos || notes) ? (
        <div style={{ marginTop: 16, paddingTop: 14, borderTop: "1px solid var(--line)" }}>
          <b style={{ fontSize: 14 }}>{A.myPosition}</b>
          {pos ? (
            <>
              <div className="row"><span>{A.shares}</span><b className="mono">{formatUnits(pos.shares, 12, 2)}</b></div>
              <div className="row"><span>{A.sharesValue}</span><b className="mono">{formatUnits(pos.value, 6, 2)} USDG</b></div>
            </>
          ) : null}
          <div className="row"><span>{A.shieldedTotal}</span>
            {shieldedTotal !== null ? <b className="mono">{formatUnits(shieldedTotal, 6, 2)} USDG</b>
              : <button type="button" className="btn ghost sm" disabled={busy} onClick={unlockNotes}>{A.findNotes}</button>}
          </div>
          {tab !== "withdraw" || from !== "shielded" ? <TxStatus tx={tx} chainId={live.chainId} k="notes" /> : null}
        </div>
      ) : null}

      <div style={{ marginTop: 14 }}><IconHelp icon="bulb">{A.rateHelp}</IconHelp></div>
    </>
  );
}

"use client";
// Live owner panel (docs/08 section 9): Veil key from one signature, proofs built in the browser, transactions sent
// from the owner's wallet and confirmed before the panel moves on. Keys and notes stay in this tab's memory and are
// dropped when the wallet changes account or network. The Veil code loads on the first click.
import { useEffect, useId, useState } from "react";
import { actionsCopy, copy } from "@atreid/shared";
import type { LiveCfg } from "./lenderView";
import type { OwnerSession } from "./ownerSession";
import { AmountInput } from "./client";
import { useTx, TxStatus, type TxControl } from "./txs";
import { assertEpoch, cached, useWallet } from "./wallet";
import { PrivatePanel, type OwnerView } from "./PrivatePanel";
import { explainError } from "./explain";
import { mcpConfig, keyHex, type McpBase } from "./mcpConfig";
import { Sec, Note, Buttons, Confirm, Secret, useCopy } from "./ownerUi";
import { Icon, IconHelp } from "./ui/icons";
import { Row } from "./ui/primitives";

const O = actionsCopy.owner;
const lib = () => import("./ownerSession");
type Lib = Awaited<ReturnType<typeof lib>>;
export type AssetLite = { slot: number; ticker: string; decimals: number };
type TierInfo = Awaited<ReturnType<Lib["tierOf"]>>;

export function LiveOwnerPanel({ leaseId, name, cfg, assets, mcp }: { leaseId: string; name: string; cfg: LiveCfg; assets: AssetLite[]; mcp: McpBase }) {
  const w = useWallet();
  const { tx, busy, run } = useTx(cfg.chainId);
  const copyIt = useCopy();
  const selId = useId();
  const [o, setO] = useState<OwnerSession | null>(null);
  const [view, setView] = useState<OwnerView | null>(null);
  const [viewErr, setViewErr] = useState<string | null>(null);
  const [tier, setTier] = useState<TierInfo | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [amount, setAmount] = useState<bigint | null>(null);
  const [wSlot, setWSlot] = useState(0);
  const [wAmount, setWAmount] = useState<bigint | null>(null);
  const [newOp, setNewOp] = useState<{ key: string; hash: bigint } | null>(null);
  const [opCopied, setOpCopied] = useState(false);

  const refresh = async (x: OwnerSession) => {
    const L = await lib();
    try {
      setView(await L.ownerViewOf(x));
      setViewErr(null);
    } catch (e) {
      setView(null);
      setViewErr(explainError(e, cfg.chainId).text);
    }
    setTier(await L.tierOf(x).catch(() => null));
    setNow(Date.now());
  };

  // A wallet change drops everything private. A Lease unlocked earlier in this tab comes back without a new signature.
  useEffect(() => {
    setView(null);
    setTier(null);
    setNewOp(null);
    setOpCopied(false);
    const hit = cached<OwnerSession>(`lease:${leaseId}`);
    setO(hit ?? null);
    if (hit) void refresh(hit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [w.epoch, leaseId]);

  const unlock = () => void run("unlock", O.panel, async (c) => {
    const L = await lib();
    const x = await L.unlockLease(cfg, leaseId, c.step);
    setO(x);
    await refresh(x);
  }, copy.onlyYou);

  /** Runs one owner action with the full lifecycle, then reads the private view again (after a rescan if it failed). */
  const act = (key: string, label: string, fn: (x: OwnerSession, c: TxControl, L: Lib) => Promise<unknown>, done: string, after?: () => void) => {
    const x = o;
    if (!x) return;
    void run(key, label, async (c) => {
      assertEpoch(x.s.epoch);
      const L = await lib();
      x.veil.onPhase = c.phase;
      try {
        return await fn(x, c, L);
      } finally {
        x.veil.onPhase = undefined;
      }
    }, done).then(async (r) => {
      if (r.ok) after?.();
      else await x.veil.sync().catch(() => undefined);
      if (cached(`lease:${leaseId}`) === x) await refresh(x);
    });
  };

  if (!o) {
    return (
      <div>
        <p className="muted">{copy.veilKeyGate}</p>
        <button type="button" className="btn" style={{ marginTop: 12 }} disabled={busy} onClick={unlock}><Icon name="lock" size={16} />{O.signToOpen}</button>
        <TxStatus tx={tx} chainId={cfg.chainId} k="unlock" />
      </div>
    );
  }

  const pending = view ? view.pending > 0 : o.veil.hasPending();
  const blocked = busy || pending || !view;
  const bal = (slot: number) => (view ? BigInt(view.balances[slot] ?? "0") : 0n);
  const withdrawable = assets.filter((a) => a.slot === 0 || bal(a.slot) > 0n);
  const wAsset = assets.find((a) => a.slot === wSlot) ?? { slot: 0, ticker: "USDG", decimals: 6 };
  const tierDue = tier && tier.pendingTier !== 0 && BigInt(Math.floor(now / 1000)) >= tier.effectiveAt;
  const amt = amount && amount > 0n ? amount : null;
  const wAmt = wAmount && wAmount > 0n && wAmount <= bal(wSlot) ? wAmount : null;

  return (
    <div>
      {view ? (
        <PrivatePanel v={view} assets={assets} now={now} head={<button type="button" className="btn ghost sm" disabled={busy} onClick={() => void refresh(o)}>{O.refresh}</button>} />
      ) : (
        <p className="muted" role="status">{viewErr ?? O.scanning}</p>
      )}
      <TxStatus tx={tx} chainId={cfg.chainId} k="unlock" />

      {pending ? (
        <Sec title={O.claim}>
          <IconHelp icon="info" warn>{O.pending}</IconHelp>
          <div style={{ marginTop: 10 }}>
            <button type="button" className="btn" disabled={busy} onClick={() => act("claim", O.claim, async (x, _c, L) => {
              const r = await x.veil.claimFills(x.s.wc);
              if (!r.length) throw new L.AtreidRuleError("NothingToClaim", O.claimNothing);
            }, O.done.claim)}>{O.claim}</button>
          </div>
          <TxStatus tx={tx} chainId={cfg.chainId} k="claim" />
        </Sec>
      ) : null}

      <div className="grid g2" style={{ gap: "0 28px" }}>
        <Sec title={O.moneyTitle}>
          <AmountInput label={O.amountUsdg} decimals={6} onChange={setAmount} />
          <Buttons>
            <button type="button" className="btn" disabled={blocked || !amt} onClick={() => amt && act("fund", O.fund, async (x, c, L) => {
              await L.approveExact(x.s, await x.veil.usdgAddress(), cfg.contracts.ShieldedPool, amt, c);
              return x.veil.fund(x.s.wc, amt);
            }, O.done.fund)}>{O.fund}</button>
            <button type="button" className="btn ghost" disabled={blocked || !amt} onClick={() => amt && act("borrow", O.borrow, (x) => x.veil.borrow(x.s.wc, amt), O.done.borrow)}>{O.borrow}</button>
            <button type="button" className="btn ghost" disabled={blocked || !amt} onClick={() => amt && act("repay", O.repay, (x) => x.veil.repay(x.s.wc, amt), O.done.repay)}>{O.repay}</button>
            {/* The whole debt plus a small interest buffer, capped by the note's USDG; the pool refunds any surplus to the owner. */}
            <button type="button" className="btn ghost" disabled={blocked} onClick={() => act("repay", O.repayAll, (x) => x.veil.repayAll(x.s.wc), O.done.repay)}>{O.repayAll}</button>
          </Buttons>
          <Note>{O.moneyNote}</Note>
          <TxStatus tx={tx} chainId={cfg.chainId} k={["fund", "borrow", "repay"]} />
        </Sec>

        <Sec title={O.withdrawTitle}>
          <div className="field">
            <label htmlFor={selId}>{O.asset}</label>
            <select id={selId} className="inp" value={wSlot} onChange={(e) => { setWSlot(Number(e.target.value)); setWAmount(null); }}>
              {withdrawable.map((a) => <option key={a.slot} value={a.slot}>{a.ticker}</option>)}
            </select>
          </div>
          <AmountInput key={wSlot} label={O.amount} decimals={wAsset.decimals} token={wAsset.ticker} max={bal(wSlot)} onChange={setWAmount} />
          <button type="button" className="btn ghost" disabled={blocked || !wAmt} onClick={() => wAmt && act("withdraw", O.withdraw(wAsset.ticker), (x) => x.veil.withdraw(x.s.wc, wSlot, wAmt), O.done.withdraw)}>{O.withdraw(wAsset.ticker)}</button>
          <Note>{O.withdrawNote}</Note>
          <TxStatus tx={tx} chainId={cfg.chainId} k="withdraw" />
        </Sec>

        <Sec title={O.proveNow}>
          <button type="button" className="btn" disabled={blocked} onClick={() => act("health", O.proveNow, (x) => x.veil.proveHealth(x.s.wc), O.done.health)}>{O.proveNow}</button>
          <Note>{O.proveNote}</Note>
          <TxStatus tx={tx} chainId={cfg.chainId} k="health" />
        </Sec>

        <Sec title={O.tierTitle}>
          {tier ? (
            <>
              <Row label={O.tierNow}><b>{copy.tiers[tier.tier]}</b></Row>
              {tier.pendingTier !== 0 ? (
                <>
                  <Note>{O.tierPending(copy.tiers[tier.pendingTier], new Date(Number(tier.effectiveAt) * 1000).toISOString().slice(0, 16).replace("T", " "))}</Note>
                  <button type="button" className="btn" style={{ marginTop: 8 }} disabled={busy || !tierDue} onClick={() => act("apply", O.applyTier, (x) => x.veil.applyTier(x.s.wc), O.done.apply)}>{O.applyTier}</button>
                </>
              ) : !tier.next || tier.tier >= tier.max ? (
                <Note>{O.tierTop}</Note>
              ) : (
                <>
                  <Note>{O.tierRules(tier.next.score, tier.next.activeDays)}</Note>
                  <button type="button" className="btn ghost" style={{ marginTop: 8 }} disabled={blocked} onClick={() => act("tier", O.proveTier(copy.tiers[tier.next!.tier]), (x) => x.veil.proveTier(x.s.wc, tier.next!.tier), O.done.tier)}>{O.proveTier(copy.tiers[tier.next.tier])}</button>
                </>
              )}
            </>
          ) : <Note>{O.scanning}</Note>}
          <TxStatus tx={tx} chainId={cfg.chainId} k={["tier", "apply"]} />
        </Sec>

        <Sec title={O.operatorTitle}>
          {newOp ? (
            <div>
              <IconHelp icon="alert" warn>{O.newKeyWarn}</IconHelp>
              <div className="field" style={{ marginTop: 10, marginBottom: 6 }}>
                <div className="muted" style={{ fontSize: 12.5, fontWeight: 500, marginBottom: 7 }}>{O.newKey}</div>
                <pre className="code" style={{ whiteSpace: "normal", wordBreak: "break-all" }}>{newOp.key}</pre>
              </div>
              <Buttons>
                <button type="button" className="btn ghost sm" onClick={() => void copyIt(newOp.key)}><Icon name="copy" size={15} />{O.copy}</button>
                <label style={{ display: "inline-flex", gap: 8, alignItems: "center", fontSize: 13.5 }}>
                  <input type="checkbox" checked={opCopied} onChange={(e) => setOpCopied(e.target.checked)} style={{ accentColor: "#2BB596" }} />{O.copied}
                </label>
              </Buttons>
              <div style={{ marginTop: 10 }}>
                <Buttons>
                  <button type="button" className="btn" disabled={blocked || !opCopied} onClick={() => act("operator", O.changeOperator, (x) => x.veil.setOperator(x.s.wc, newOp.hash), O.done.operator, () => { setNewOp(null); setOpCopied(false); })}>{O.changeOperator}</button>
                  <button type="button" className="btn ghost sm" disabled={busy} onClick={() => { setNewOp(null); setOpCopied(false); }}>{O.cancel}</button>
                </Buttons>
              </div>
            </div>
          ) : (
            <button type="button" className="btn ghost" disabled={blocked} onClick={async () => { const k = (await lib()).newOperatorKey(); setNewOp({ key: k.operatorKey.toString(), hash: k.operatorKeyHash }); setOpCopied(false); }}>{O.changeOperator}</button>
          )}
          <Confirm label={O.cutLabel} expect="CUT" button={O.cut} danger disabled={blocked} onConfirm={() => act("cut", O.cut, (x) => x.veil.setOperator(x.s.wc, 0n), O.done.cut)} />
          <Note>{O.cutNote}</Note>
          <TxStatus tx={tx} chainId={cfg.chainId} k={["operator", "cut"]} />
        </Sec>

        <Sec title={O.shareTitle}>
          <Secret warn={O.shareWarn} show={O.shareShow} value={keyHex(o.viewKey)} />
        </Sec>

        <Sec title={O.agentTitle}>
          <Secret warn={O.agentWarn} show={O.agentShow} value={JSON.stringify(mcpConfig({ ...mcp, apiUrl: window.location.origin }, { leaseSecret: o.leaseSecret, viewKey: o.viewKey }), null, 2)} pre />
        </Sec>

        <Sec title={O.retireTitle}>
          <Confirm label={O.retireLabel(name)} expect={name} button={O.retire} danger disabled={blocked} onConfirm={() => act("retire", O.retire, (x) => x.veil.retire(x.s.wc), O.done.retire)} />
          <Note>{O.retireNote}</Note>
          <TxStatus tx={tx} chainId={cfg.chainId} k="retire" />
        </Sec>
      </div>
    </div>
  );
}

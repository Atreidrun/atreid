"use client";
// Demo owner panel: the same controls as the live panel (R10), backed by fixtures. Buttons open the demo dialog that
// shows what would be sent, and proofs run the 3 second demo bar. Nothing is signed or sent.
import { useId, useState } from "react";
import { actionsCopy, copy } from "@atreid/shared";
import { AmountInput, DemoAction, ProofButton } from "./client";
import { PrivatePanel, type OwnerView } from "./PrivatePanel";
import { Sec, Note, Buttons, Confirm, Secret } from "./ownerUi";
import { IconHelp } from "./ui/icons";
import { Row } from "./ui/primitives";
import { formatUnits } from "@/lib/format";
import type { AssetLite } from "./LiveOwnerPanel";

const O = actionsCopy.owner;
const TIER_RULES = [{ score: 0, activeDays: 0 }, { score: 550, activeDays: 7 }, { score: 700, activeDays: 21 }, { score: 820, activeDays: 45 }];

export function DemoOwnerPanel({ leaseId, name, tier, view, assets, now }: { leaseId: string; name: string; tier: 0 | 1 | 2 | 3; view: OwnerView | null; assets: AssetLite[]; now: number }) {
  const selId = useId();
  const [wSlot, setWSlot] = useState(0);
  // The amount typed above Fund, Borrow and Repay, shown in their demo dialogs.
  const [amt, setAmt] = useState<bigint | null>(null);
  const shown = amt ? `${formatUnits(amt, 6, 2, true)} USDG` : "the amount you enter";
  const bal = (slot: number) => (view ? BigInt(view.balances[slot] ?? "0") : 0n);
  const withdrawable = assets.filter((a) => a.slot === 0 || bal(a.slot) > 0n);
  const wAsset = assets.find((a) => a.slot === wSlot) ?? { slot: 0, ticker: "USDG", decimals: 6 };
  const next = tier < 3 ? { tier: tier + 1, ...TIER_RULES[tier + 1] } : null;
  const id = { leaseId };
  return (
    <div>
      <IconHelp icon="info">{O.demoNote}</IconHelp>
      {view ? <div style={{ marginTop: 14 }}><PrivatePanel v={view} assets={assets} now={now} /></div> : null}

      <div className="grid g2" style={{ gap: "0 28px" }}>
        <Sec title={O.moneyTitle}>
          <AmountInput label={O.amountUsdg} decimals={6} onChange={setAmt} />
          <Buttons>
            <DemoAction label={O.fund} fn="ShieldedPool.fund" args={{ ...id, amount: `${shown}, after an exact approval` }} result="the note grows" />
            <DemoAction label={O.borrow} fn="ShieldedPool.borrow" args={{ ...id, amount: shown }} result="debt and note USDG go up" className="btn ghost" />
            <DemoAction label={O.repay} fn="ShieldedPool.repay" args={{ ...id, amount: shown }} result="debt goes down" className="btn ghost" />
          </Buttons>
          <Note>{O.moneyNote}</Note>
        </Sec>

        <Sec title={O.withdrawTitle}>
          <div className="field">
            <label htmlFor={selId}>{O.asset}</label>
            <select id={selId} className="inp" value={wSlot} onChange={(e) => setWSlot(Number(e.target.value))}>
              {withdrawable.map((a) => <option key={a.slot} value={a.slot}>{a.ticker}</option>)}
            </select>
          </div>
          <AmountInput key={wSlot} label={O.amount} decimals={wAsset.decimals} token={wAsset.ticker} max={view ? bal(wSlot) : undefined} />
          <DemoAction label={O.withdraw(wAsset.ticker)} fn="ShieldedPool.withdraw" args={{ ...id, asset: wAsset.ticker, to: "the owner address only" }} result="tokens go home" className="btn ghost" />
          <Note>{O.withdrawNote}</Note>
        </Sec>

        <Sec title={O.proveNow}>
          <ProofButton label={O.proveNow} />
          <Note>{O.proveNote}</Note>
        </Sec>

        <Sec title={O.tierTitle}>
          <Row label={O.tierNow}><b>{copy.tiers[tier]}</b></Row>
          {next ? (
            <>
              <Note>{O.tierRules(next.score, next.activeDays)}</Note>
              <div style={{ marginTop: 8 }}><ProofButton label={O.proveTier(copy.tiers[next.tier])} ghost /></div>
              <div style={{ marginTop: 8 }}><DemoAction label={O.applyTier} fn="CreditRegistry.applyTier" args={id} result="the proposed tier applies after its delay" className="btn ghost" /></div>
            </>
          ) : <Note>{O.tierTop}</Note>}
        </Sec>

        <Sec title={O.operatorTitle}>
          <DemoAction label={O.changeOperator} fn="ShieldedPool.setOperator" args={{ ...id, operatorKeyHash: "hash of a new key, shown once" }} result="a new operator key" className="btn ghost" />
          <Confirm label={O.cutLabel} expect="CUT" button={O.cut} render={(ready) => ready
            ? <DemoAction label={O.cut} fn="ShieldedPool.setOperator" args={{ ...id, operatorKeyHash: "0" }} result="the operator can no longer act" danger className="btn sm danger" />
            : <button type="button" className="btn sm danger" disabled>{O.cut}</button>} />
          <Note>{O.cutNote}</Note>
        </Sec>

        <Sec title={O.shareTitle}>
          <Secret warn={O.shareWarn} show={O.shareShow} value={null} />
        </Sec>

        <Sec title={O.agentTitle}>
          <Secret warn={O.agentWarn} show={O.agentShow} value={null} />
        </Sec>

        <Sec title={O.retireTitle}>
          <Confirm label={O.retireLabel(name)} expect={name} button={O.retire} render={(ready) => ready
            ? <DemoAction label={O.retire} fn="LeaseRegistry.retire" args={{ ...id, debt: "must be zero" }} result="the Lease closes" danger className="btn sm danger" />
            : <button type="button" className="btn sm danger" disabled>{O.retire}</button>} />
          <Note>{O.retireNote}</Note>
        </Sec>
      </div>
    </div>
  );
}

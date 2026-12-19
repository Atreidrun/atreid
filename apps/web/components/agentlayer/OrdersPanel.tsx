"use client";
// Cancel an armed standing order (docs/19 section 6). The wallet lists armed orders on Leases it owns
// (LeaseRegistry.ownerOf); the contract checks the writer again. Demo data shows the call and sends nothing (R10).
import { useCallback, useState } from "react";
import type { Address } from "viem";
import { agentLayerCopy, leaseRegistryAbi, type Slip } from "@atreid/shared";
import { DemoAction } from "@/components/client";
import { sendTx, type AddonCfg, type AddonSession } from "@/components/addons/wallet";
import { TxLine } from "@/components/addons/TxLine";
import { useAddon, Select, Note } from "@/components/addons/kit";
import { standingOrdersAbi } from "./abi";

const c = agentLayerCopy;
const k = c.orders;

export function OrdersPanel({ slips, address, leaseRegistry, live }: { slips: Slip[]; address: string | null; leaseRegistry: string | null; live: AddonCfg | null }) {
  const armed = slips.filter((s) => s.state === "armed");
  const [mine, setMine] = useState<Slip[] | null>(null);
  const refresh = useCallback(async (s: AddonSession) => {
    if (!leaseRegistry) return setMine([]);
    const leases = [...new Set(armed.map((x) => x.leaseId))];
    const owners = await Promise.all(leases.map((id) => s.pc.readContract({ address: leaseRegistry as Address, abi: leaseRegistryAbi, functionName: "ownerOf", args: [BigInt(id)] }).catch(() => null)));
    const own = new Set(leases.filter((_, i) => String(owners[i]).toLowerCase() === s.account.toLowerCase()));
    setMine(armed.filter((x) => own.has(x.leaseId)));
  }, [armed, leaseRegistry]);
  const a = useAddon(live, address, refresh);
  const [pick, setPick] = useState(armed[0]?.id ?? "");
  const label = (x: Slip) => `${k.slip} ${x.id}, ${x.leaseName} (Lease ${x.leaseId})`;

  return (
    <div>
      <p className="muted" style={{ fontSize: 13.5, margin: "0 0 14px" }}>{k.cancelHint}</p>
      {!live ? (
        armed.length === 0 ? <p className="muted">{k.noOrders}</p> : (
          <>
            <Select label={k.slip} value={pick} onChange={setPick} options={armed.map((x) => [x.id, label(x)])} />
            <DemoAction label={k.cancel} fn="StandingOrders.cancel" args={{ id: pick }} result="the order reads as cancelled; its contents stay sealed" />
          </>
        )
      ) : !a.s ? <button type="button" className="btn ghost sm" onClick={a.connect}>{c.connect}</button>
        : !mine || mine.length === 0 ? <p className="muted">{k.noneYours}</p> : (
          <ul className="checks">
            {mine.map((x) => (
              <li key={x.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <span>{label(x)}</span>
                <button type="button" className="btn ghost sm" disabled={a.busy} onClick={() => a.run((s, sent) => sendTx(s, a.address!, standingOrdersAbi, "cancel", [BigInt(x.id)], sent), k.cancelDone)}>{k.cancel}</button>
              </li>
            ))}
          </ul>
        )}
      {live ? <TxLine tx={a.tx} explorer={live.explorer} /> : null}
      <Note>{c.limits.ordersHelm.body}</Note>
    </div>
  );
}

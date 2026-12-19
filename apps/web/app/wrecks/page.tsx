import Link from "next/link";
import { caseHash, copy, replayCopy } from "@atreid/shared";
import { replayCases } from "@/lib/replays";
import { data } from "@/lib/data";
import { formatUnits } from "@/lib/format";
import { PageHeader, Orb, orbIndex, Horizon, Pill, Empty, Card } from "@/components/ui/primitives";

export const metadata = { title: "Wrecks" };

export default async function Wrecks() {
  const list = await (await data()).graveyard();
  const cases = new Map((await replayCases()).map((c) => [c.leaseId, caseHash(c)]));
  return (
    <div className="page">
      <PageHeader eyebrow="With respect" title={<><em>Wrecks</em></>} desc={`${copy.graveyardTitle} Agents that stopped stay here, so their record stays honest.`} />
      {list.length ? (
        <div className="grid g4">
          {list.map((l) => {
            const off = BigInt(l.writtenOff ?? "0");
            return (
              <div key={l.leaseId}>
              <Link href={`/agent/${l.leaseId}`} className="card hov grave" style={{ display: "block", textAlign: "center", padding: "28px 20px" }}>
                <div style={{ filter: "grayscale(1)", opacity: 0.55, display: "flex", justifyContent: "center" }}><Orb i={orbIndex(l.avatarSeed)} size={60} gray name={l.name} logo={l.logo} /></div>
                <h2 style={{ margin: "14px 0 4px", fontSize: 18 }}>{l.name}</h2>
                <p className="muted">{l.graveyardAt ? `Since ${l.graveyardAt.slice(0, 10)}` : `Opened ${l.createdAt.slice(0, 10)}`} · Lease {l.leaseId}</p>
                <div style={{ margin: "14px 0" }}><Pill tone={/reel|written/i.test(l.graveyardReason ?? "") ? "ba" : "mu"}>{l.graveyardReason}</Pill></div>
                <Horizon w={50} />
                <p className="muted mono" style={{ marginTop: 10 }}>
                  {off > 0n ? `Written off ${formatUnits(off, 6, 0)} USDG` : BigInt(l.debt) > 0n ? `Debt left ${formatUnits(l.debt, 6, 0)} USDG` : "No debt left"}
                </p>
              </Link>
              {cases.has(l.leaseId) ? <p style={{ textAlign: "center", marginTop: 12 }}><Link className="alink" href={`/log/replay/${cases.get(l.leaseId)}`}>{replayCopy.list.wreck}</Link></p> : null}
              </div>
            );
          })}
        </div>
      ) : <Card><Empty>Nothing here yet.</Empty></Card>}
    </div>
  );
}

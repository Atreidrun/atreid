import { data, DATA_MODE } from "@/lib/data";
import { liveClientConfig } from "@/lib/liveConfig";
import { GuardianPanel } from "@/components/GuardianPanel";
import { pageNow } from "@/lib/page";
import { ago } from "@/lib/view";
import { formatUnits } from "@/lib/format";
import { PageHeader, Card, CardHead, Pill, Live } from "@/components/ui/primitives";

export const metadata = { title: "Status" };
export const dynamic = "force-dynamic";

export default async function Status() {
  const d = await data();
  const [h, system] = await Promise.all([d.health(), d.system()]);
  const now = await pageNow();
  return (
    <div className="page">
      <PageHeader eyebrow="System health" title={<><em>Status</em></>} extra={
        <div className="card" style={{ marginLeft: "auto", padding: "14px 20px", display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <Live warn={!h.ok}><span data-testid="status-overall">{h.ok ? "All systems working" : "Something needs attention"}</span></Live>
          <span className="muted mono">indexer lag {h.indexerLagBlocks} blocks · block {formatUnits(system.lastIndexedBlock, 0)}</span>
        </div>
      } />
      <div className="grid g2">
        {h.services.map((s) => (
          <Card key={s.name} hover>
            <CardHead title={s.name}><Pill tone={s.ok ? "ok" : "ba"}>{s.ok ? "Working" : "Down"}</Pill></CardHead>
            <div style={{ height: 8, borderRadius: 8, background: s.ok ? "linear-gradient(90deg,rgba(111,230,203,.35),var(--mint))" : "linear-gradient(90deg,rgba(233,180,90,.35),#E9B45A)" }} aria-hidden />
            <div style={{ display: "flex", justifyContent: "space-between", marginTop: 10, gap: 12 }} className="muted">
              <span>{s.detail}</span>
              <span style={{ whiteSpace: "nowrap" }}>{s.lastRunAt ? `last run ${ago(s.lastRunAt, now)}` : "not run yet"}</span>
            </div>
          </Card>
        ))}
        {DATA_MODE === "live" ? (
          <Card>
            <CardHead title="Association sets" level={2} />
            <p className="muted" style={{ marginBottom: 10 }}>Shielded lenders withdraw against a published set of deposits. It leaves out only deposits from sanctioned addresses. It is not KYC.</p>
            <GuardianPanel cfg={liveClientConfig()} />
          </Card>
        ) : null}
      </div>
    </div>
  );
}

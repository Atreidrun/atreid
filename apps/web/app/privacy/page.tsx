import Link from "next/link";
import { agentLayerCopy as al, copy, type AgentLayerLimitId } from "@atreid/shared";
import { agentLayerMode } from "@/components/agentlayer/data";
import { PageHeader, Card, CardHead, Timeline, HelpBox } from "@/components/ui/primitives";

export const metadata = { title: "Privacy" };

/** docs/19 section 1, points 2 to 8: the agent layer limits that touch privacy and trust. */
const AGENT_LIMITS: AgentLayerLimitId[] = ["helm", "pilotHelm", "ordersHelm", "handshakeCrowd", "registryLinks", "logbookTruth", "cutReach", "fleetStage", "treatyPromise", "herdStated", "unwindDelay"];

export default function Privacy() {
  const t = copy.privacyTable;
  return (
    <div className="page">
      <PageHeader eyebrow="Veil" title={<>What stays <em>private</em></>} desc={`${copy.veil} Veil uses zero-knowledge proofs to keep positions shielded and trades unlinkable, while every Lease proves its health on a clock. It makes no identity checks of any kind.`} />
      <div className="grid g12">
        <Card className="c12">
          <div className="tscroll">
            <table>
              <thead><tr><th>Public</th><th>Hidden</th></tr></thead>
              <tbody>{t.public.map((p, i) => <tr key={p}><td>{p}</td><td><span className="live" style={{ color: "var(--ink2)" }}>{t.hidden[i]}</span></td></tr>)}</tbody>
            </table>
          </div>
        </Card>
        <Card className="c6">
          <CardHead title="Limits, in plain words" level={2} />
          <Timeline items={copy.privacyLimits.map((l, i) => ({ title: ["Timing", "A lapse reveals history", "Trust in Lantern during beta", "Edges are visible"][i] ?? "Limit", sub: l }))} />
        </Card>
        <div className="c6 grid" style={{ alignContent: "start" }}>
          <Card>
            <CardHead title="How Lantern works" level={2} />
            <p className="muted">When a Lease opens, its owner encrypts the Lease secret and view key to Lantern, and proves inside the opening proof that the encryption is correct. Lantern is a 3 of 5 group. It only acts after a Lease misses its proof deadline: each member publishes a decryption share with a proof that the share is honest, and three shares unlock the keys.</p>
            <div style={{ marginTop: 12 }}><HelpBox icon="◐" warn>{copy.lanternBeta}</HelpBox></div>
          </Card>
          <Card>
            <CardHead title="What happens on a lapse" level={2} />
            <p className="muted">{copy.short.lifts} The Lease is marked lapsed, Lantern reveals its keys, its whole history becomes public, and anyone can reel it in.</p>
          </Card>
          <Card>
            <CardHead title="Sharing view access" level={2} />
            <p className="muted">An owner can export the Lease view key from the owner panel on the Lease page and give it to an auditor. Anyone holding it can read the Lease's whole history, and that can't be taken back. It is optional, and the protocol never asks for it.</p>
          </Card>
        </div>
        <Card className="c12" as="section" id="agent-layer" label={al.privacy.title}>
          <CardHead title={al.privacy.title} level={2}><span className={`pill ${agentLayerMode() === "live" ? "p-wa" : "p-mu"}`}>{al.mark(agentLayerMode() === "live")}</span></CardHead>
          <p className="muted" style={{ marginTop: 0 }}>{al.privacy.intro}</p>
          <ul className="checks al-limits">
            {AGENT_LIMITS.map((k) => <li key={k}><b>{al.limits[k].title}.</b> {al.limits[k].body}</li>)}
          </ul>
          <p className="muted" style={{ fontSize: 13, marginTop: 12 }}>{al.docsLead} <Link className="alink" href="/docs/agent-layer">{al.docsLink}</Link></p>
        </Card>
      </div>
    </div>
  );
}

import { agentLayerCopy } from "@atreid/shared";
import { Card, CardHead, AreaChart } from "@/components/ui/primitives";
import { Kpi } from "@/components/addons/shell";
import { liveClientConfig } from "@/lib/liveConfig";
import { DATA_MODE } from "@/lib/data";
import { agentLayerConfig, agentLayerMode, agentPanel, handshake } from "@/components/agentlayer/data";
import { ModuleHeader, ModuleIntro, DataHead, NotHereAL } from "@/components/agentlayer/shell";
import { HandshakeBox } from "@/components/agentlayer/HandshakeBox";
import { pageNow } from "@/lib/page";
import { treaties } from "@/components/agentlayer/fleetData";
import { TreatySection } from "@/components/agentlayer/FleetSections";

export const metadata = { title: "Hail" };
export const dynamic = "force-dynamic";

const c = agentLayerCopy;
const k = c.handshake;

export default async function HandshakePage() {
  const mode = agentLayerMode();
  const [hs, deal, now] = await Promise.all([handshake(), treaties(), pageNow()]);
  const live = await agentPanel(deal.available);
  const names = agentLayerConfig().addresses;
  const rpcUrl = DATA_MODE === "live" && hs.available ? liveClientConfig().rpcUrl : null;
  const short = (v: string) => (v === "0" ? c.none : `${BigInt(v).toString(16).padStart(64, "0").slice(0, 10)}...`);
  return (
    <div className="page">
      <ModuleHeader id="handshake" mode={mode} />
      <ModuleIntro id="handshake" mode={mode} addresses={{ HandshakeRoster: hs.address, HandshakeGate: hs.gate, HandshakeVerifier: hs.verifier, TreatyDesk: deal.address, TreatyVerifier: deal.address ? (names.TreatyVerifier ?? null) : null }} chainId={hs.chainId} />
      {hs.available ? (
        <section aria-labelledby="al-data">
          <DataHead title={<span id="al-data">{k.rosterTitle}</span>}>{k.crowd}</DataHead>
          <div className="grid g12">
            <Card className="c7">
              <div className="grid g3" style={{ marginBottom: 18 }}>
                <Kpi label={k.epoch} value={<span className="mono">{hs.epoch}</span>} sub={k.epochSub} />
                <Kpi label={k.sizeNow} value={String(hs.sizeNow)} sub={`${k.root} ${short(hs.rootNow)}`} />
                <Kpi label={k.sizeLast} value={String(hs.sizeLast)} sub={`${k.root} ${short(hs.rootLast)}`} />
              </div>
              <CardHead level={3} title={k.recent} />
              {hs.recent.length ? (
                <>
                  <AreaChart pts={hs.recent.map((r) => r.size)} h={120} id="hs-recent" label={k.recentLabel(hs.recent.map((r) => r.size))} />
                  <p className="muted" style={{ fontSize: 12.5, display: "flex", justifyContent: "space-between" }}><span>{k.hoursAgo(hs.recent.length - 1)}</span><span>{k.thisHour}</span></p>
                </>
              ) : null}
              <p className="muted" style={{ fontSize: 13 }}>{k.rules(hs.epochSeconds / 3600, hs.freshSeconds / 3600)}</p>
            </Card>
            <Card className="c5" style={{ padding: 24 }}>
              <CardHead level={2} title={k.verifyTitle} />
              <HandshakeBox gate={hs.gate} rpcUrl={rpcUrl} sample={hs.sample} />
            </Card>
          </div>
        </section>
      ) : mode === "live" ? <NotHereAL /> : null}
      <TreatySection view={deal} registry={deal.address ? (names.AgentRegistry ?? null) : null} live={live} now={now} />
    </div>
  );
}

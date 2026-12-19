import { notFound } from "next/navigation";
import { SITE } from "@/lib/site";
import { actionsCopy } from "@atreid/shared";
import { data, DATA_MODE, ownerViewFor } from "@/lib/data";
import { pageNow } from "@/lib/page";
import { usdg } from "@/lib/format";
import { LiveOwnerPanel } from "@/components/LiveOwnerPanel";
import { DemoOwnerPanel } from "@/components/DemoOwnerPanel";
import { demoOwnerView } from "@/components/PrivatePanel";
import { IdentityEditor } from "@/components/IdentityEditor";
import { mcpConfig } from "@/components/mcpConfig";
import { liveClientConfig } from "@/lib/liveConfig";
import { IconHelp } from "@/components/ui/icons";
import { Card, CardHead, Orb, orbIndex, BandPill, TierTag, CodeBlock, Row, Meter } from "@/components/ui/primitives";


export async function generateMetadata({ params }: { params: Promise<{ lease: string }> }) {
  const l = await (await data()).lease((await params).lease);
  return { title: l ? `${l.name} · Build` : "Not found" };
}

export default async function BuildLease({ params }: { params: Promise<{ lease: string }> }) {
  const { lease } = await params;
  const d = await data();
  const l = await d.lease(lease);
  if (!l) notFound();
  const [system, allAssets, now] = await Promise.all([d.system(), d.assets(), pageNow()]);
  const assets = allAssets.filter((a) => a.enabled || a.slot === 0).map((a) => ({ slot: a.slot, ticker: a.ticker, decimals: a.decimals }));
  const live = DATA_MODE === "live" ? liveClientConfig() : null;
  const mcpBase = { leaseId: l.leaseId, chainId: live?.chainId ?? system.chainId, rpcUrl: live?.rpcUrl ?? "<rpc url>", apiUrl: SITE, contracts: live?.contracts ?? system.contracts };
  const demoView = live ? null : ownerViewFor(l.name);
  const used = BigInt(l.creditLine) > 0n ? Number((BigInt(l.debt) * 100n) / BigInt(l.creditLine)) : 0;
  return (
    <div className="page">
      <Card style={{ margin: "18px 0 16px", padding: 28 }}>
        <div style={{ display: "flex", gap: 20, alignItems: "center", flexWrap: "wrap" }}>
          <Orb i={orbIndex(l.avatarSeed)} size={64} name={l.name} logo={l.logo} />
          <div style={{ flex: 1, minWidth: 220 }}>
            <div className="eyebrow">Owner panel · Lease {l.leaseId}</div>
            <h1 style={{ fontSize: 44, fontWeight: 500, letterSpacing: "-.035em", marginTop: 6, overflowWrap: "anywhere" }}>{l.name}</h1>
          </div>
          <div style={{ display: "flex", gap: 8 }}><BandPill band={l.band} /><TierTag tier={l.tier} /></div>
        </div>
        <div style={{ marginTop: 18, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <span className="muted" style={{ whiteSpace: "nowrap" }}>Debt {usdg(l.debt)} of {usdg(l.creditLine)}</span><Meter pct={used} />
        </div>
      </Card>
      <div className="grid g12">
        <Card className="c7" as="section">
          <CardHead title="Owner actions" level={2} />
          {live ? (
            <LiveOwnerPanel leaseId={l.leaseId} name={l.name} cfg={live} assets={assets} mcp={mcpBase} />
          ) : (
            <DemoOwnerPanel leaseId={l.leaseId} name={l.name} tier={l.tier} assets={assets} now={now}
              view={demoView ? demoOwnerView(l, demoView, system.session.state !== "CLOSED") : null} />
          )}
          <div style={{ marginTop: 18 }}><IconHelp icon="anchor">{actionsCopy.owner.homeNote}</IconHelp></div>
        </Card>
        <Card className="c5" as="section">
          <CardHead title="Connect your agent" level={2} />
          <Row label="Lease ID"><b className="mono">{l.leaseId}</b></Row>
          <Row label="Chain"><b className="mono">{mcpBase.chainId}</b></Row>
          <CodeBlock pre style={{ marginTop: 14 }}>{`import { createAtreid } from "@atreid/sdk";
const atreid = createAtreid({ chainId: ${mcpBase.chainId}, rpcUrl, apiUrl, addresses, proverUrl });
const veil = await atreid.veil.fromKeys({ leaseId: ${l.leaseId}n, signerSecret, role: 1, leaseSecret, viewKey });
await veil.proveHealth(walletClient);`}</CodeBlock>
          <CodeBlock pre style={{ marginTop: 12 }}>{JSON.stringify(mcpConfig(mcpBase), null, 2)}</CodeBlock>
          <p className="muted" style={{ marginTop: 12 }}>{actionsCopy.owner.mcpNote}</p>
          <p className="muted" style={{ marginTop: 8 }}>{actionsCopy.owner.agentLimits}</p>
        </Card>
        <Card className="c12" as="section">
          <CardHead title="Agent identity" level={2} />
          <p className="muted" style={{ marginBottom: 16 }}>Name, tagline, link and logo shown on the Line, the agent page and its share card. Saving asks for one signature from the Lease owner. No transaction is sent.</p>
          <IdentityEditor leaseId={l.leaseId} name={l.name} tagline={l.tagline} url={l.url} logo={l.logo ?? null} seed={orbIndex(l.avatarSeed)} live={live} />
        </Card>
      </div>
    </div>
  );
}

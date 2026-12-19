import { agentLayerCopy, caseRow, replayCopy } from "@atreid/shared";
import { replayCases } from "@/lib/replays";
import { ButtonLink, Card, CardHead } from "@/components/ui/primitives";
import { agentLayerMode, logbook, agentPanel } from "@/components/agentlayer/data";
import { ModuleHeader, ModuleIntro, DataHead, NotHereAL } from "@/components/agentlayer/shell";
import { LogbookReader, LogbookOwner } from "@/components/agentlayer/LogbookPanel";

export const metadata = { title: "Log" };
export const dynamic = "force-dynamic";

const c = agentLayerCopy;
const k = c.logbook;

export default async function LogbookPage() {
  const mode = agentLayerMode();
  const view = await logbook();
  const live = await agentPanel(view.available);
  const cases = (await replayCases()).map(caseRow);
  return (
    <div className="page">
      <ModuleHeader id="logbook" mode={mode} />
      <ModuleIntro id="logbook" mode={mode} addresses={{ Logbook: view.address }} chainId={view.chainId} />
      {cases.length ? (
        <Card as="section" id="replays" label={replayCopy.list.title} style={{ marginTop: 16 }}>
          <CardHead level={2} title={replayCopy.list.title} />
          <p className="muted" style={{ margin: "0 0 14px" }}>{replayCopy.list.line}</p>
          <ul className="rp-cases">
            {cases.map((r, i) => (
              <li key={r.hash}>
                <b>{replayCopy.list.name(i + 1)}</b>
                <span className="muted">{replayCopy.list.row(r)}</span>
                <span className="pill p-mu">{replayCopy.source[r.source]}</span>
                <ButtonLink href={`/log/replay/${r.hash}`} sm>{replayCopy.list.play}</ButtonLink>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {view.available ? (
        <section aria-labelledby="al-data">
          <DataHead title={<span id="al-data">{k.books}</span>}>{k.browserOnly}</DataHead>
          <div className="grid g12">
            <Card className="c8">
              <LogbookReader books={view.books} />
            </Card>
            <Card className="c4" style={{ padding: 24 }}>
              <CardHead level={2} title={k.commitTitle} />
              <LogbookOwner books={view.books} address={view.address} live={live} />
            </Card>
          </div>
        </section>
      ) : mode === "live" ? <NotHereAL /> : null}
    </div>
  );
}

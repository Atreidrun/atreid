import Link from "next/link";
import { addonsCopy, agentLayerCopy as al } from "@atreid/shared";
import { PageHeader, Card } from "@/components/ui/primitives";
import { addonsAvailable } from "@/components/frame";
import { DATA_MODE } from "@/lib/data";
import { agentLayerMode } from "@/components/agentlayer/data";

export const metadata = { title: "Roadmap" };

const c = addonsCopy.roadmap;

// Only work that is not live yet (decision 2026-12-15). Live add-ons are in the menu and on the home page.
export default function Roadmap() {
  const addons = addonsAvailable(DATA_MODE);
  const live = agentLayerMode() === "live";
  return (
    <div className="page">
      <PageHeader eyebrow={c.eyebrow} title={<><em>{c.title}</em></>} desc={c.desc} />
      <p className="muted" style={{ margin: "0 0 18px" }}>
        {c.liveNote} {addons ? <Link className="alink" href="/#addons">{c.liveLink}</Link> : null}
      </p>
      {/* The agent layer first, under "Soon" (docs/19 section 10): not on mainnet yet. Then "Next". */}
      <section className="al-soon" aria-labelledby="soon-h" data-testid="roadmap-soon">
        <div className="sec-h al-data-h" style={{ marginTop: 8 }}>
          <div>
            <div className="eyebrow">{al.roadmap.eyebrow}</div>
            <h2 id="soon-h">{al.roadmap.title}</h2>
          </div>
          <p className="muted" style={{ maxWidth: 460 }}>{al.roadmap.desc}</p>
        </div>
        <div className="grid g12">
          {al.order.map((id) => {
            const m = al.modules[id];
            return (
              <Card key={id} className="c4" as="article" label={m.name}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <h3>{m.name}</h3>
                  <span className={`pill ${live ? "p-wa" : "p-mu"}`}>{al.mark(live)}</span>
                </div>
                <p className="muted" style={{ margin: 0 }}>{m.line}</p>
                <Link className="alink" href={m.href}>{al.roadmap.open} {m.name}</Link>
              </Card>
            );
          })}
        </div>
      </section>
      <div className="sec-h al-data-h">
        <h2 id="next-h">{c.later}</h2>
      </div>
      <div className="grid g12">
        {c.next.map((it) => (
          <Card key={it.title} className="c4">
            <div className="eyebrow">{c.later}</div>
            <h2 style={{ fontSize: 22, letterSpacing: "-.02em", margin: "8px 0 6px", fontWeight: 600 }}>{it.title}</h2>
            <p className="muted" style={{ margin: 0 }}>{it.body}</p>
            {"href" in it ? <Link className="alink" href={it.href} style={{ display: "inline-block", marginTop: 8, fontSize: 13.5 }}>{it.link}</Link> : null}
          </Card>
        ))}
      </div>
    </div>
  );
}

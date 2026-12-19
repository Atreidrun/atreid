import Link from "next/link";
import { marketsCopy, slugOf, type MarketToken } from "@atreid/shared";
import { universe, marketLive } from "@/components/market/data";
import { ClassTag, fmtUsd, TokenName } from "@/components/market/ui";
import { Card, CardHead, Live, PageHeader, Pill, Tag } from "@/components/ui/primitives";

export const metadata = { title: "Dock" };
const q = marketsCopy.queue;

function QueueTable({ tokens, label }: { tokens: MarketToken[]; label: string }) {
  return (
    <div className="tscroll stack-wrap">
      <table className="stack" aria-label={label}>
        <thead><tr><th scope="col">{q.cols.token}</th><th scope="col">{q.cols.cls}</th><th scope="col">{q.cols.depth}</th><th scope="col">{q.cols.usdg}</th><th scope="col">{q.cols.missing}</th></tr></thead>
        <tbody>{tokens.map((t) => (
          <tr key={t.address}>
            <th scope="row" className="rowh s-main"><Link className="mkt-link" href={`/tension/${encodeURIComponent(slugOf(t))}`}><TokenName t={t} /></Link></th>
            <td data-label={q.cols.cls}><ClassTag cls={t.class} /></td>
            <td className="n" data-label={q.cols.depth}>{fmtUsd(t.depthUsd)}</td>
            <td className="n" data-label={q.cols.usdg}>{t.usdgDepthUsd === "0" ? "none" : fmtUsd(t.usdgDepthUsd)}</td>
            <td data-label={q.cols.missing}>{t.missing.length ? <span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>{t.missing.map((m) => <Pill key={m} tone="ba">{m}</Pill>)}</span> : <Pill tone="ok">none</Pill>}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

export default async function Queue() {
  const u = await universe();
  const unlisted = u.tokens.filter((t) => !t.listed && t.class !== "stable");
  const ready = unlisted.filter((t) => t.listable);
  const sourced = unlisted.filter((t) => !t.listable && t.class !== "meme");
  const memes = unlisted.filter((t) => t.class === "meme").slice(0, 40);
  return (
    <div className="page">
      <nav aria-label="Breadcrumb" className="muted" style={{ fontSize: 13, marginBottom: 10 }}><Link className="alink" href="/tension">Tension</Link> / {q.eyebrow}</nav>
      <PageHeader eyebrow={q.eyebrow} title={<>{q.title.split(" ").slice(0, -2).join(" ")} <em>{q.title.split(" ").slice(-2).join(" ")}</em></>} desc={q.desc} extra={marketLive() ? <Live>Mainnet live</Live> : <Tag>Snapshot, block {u.block.toLocaleString("en-US")}</Tag>} />
      <div className="grid g12">
        <Card className="c12" id="rules">
          <CardHead title="The rules" level={2} />
          <ol style={{ margin: 0, paddingLeft: 20, display: "grid", gap: 6 }}>{q.rules.map((r) => <li key={r}>{r}</li>)}</ol>
        </Card>
        <Card className="c12" id="ready">
          <CardHead title="Ready to list" level={2}><Tag>{ready.length}</Tag></CardHead>
          <p className="muted" style={{ marginBottom: 10 }}>{q.ready}</p>
          {ready.length ? <QueueTable tokens={ready} label="Ready to list" /> : <p className="muted">None today.</p>}
        </Card>
        <Card className="c12" id="sourced">
          <CardHead title="Stocks, ETFs and crypto that miss a check" level={2}><Tag>{sourced.length}</Tag></CardHead>
          <QueueTable tokens={sourced} label="Sourced tokens that miss a check" />
        </Card>
        <Card className="c12" id="memes">
          <CardHead title="Memecoins and long tail" level={2}><Tag>{memes.length}</Tag></CardHead>
          <p className="muted" style={{ marginBottom: 10 }}>{q.memes} {marketsCopy.classes.meme}</p>
          <QueueTable tokens={memes} label="Memecoins and long tail tokens" />
        </Card>
      </div>
    </div>
  );
}

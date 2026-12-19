import Link from "next/link";
import { copy, type Batch, type Asset } from "@atreid/shared";
import { data } from "@/lib/data";
import { pageNow } from "@/lib/page";
import { formatUnits, short } from "@/lib/format";
import { compactText, ago } from "@/lib/view";
import { EXPLORERS } from "@/components/lenderView";
import { PageHeader, Card, CardHead, Ring, Pill, Empty } from "@/components/ui/primitives";

export const metadata = { title: "Batches" };

const TONE = { settled: "ok", open: "wa", failed: "ba" } as const;

/** USD price per token from a clearing price (BatchSettler: buys in asset raw per USDG raw, sells in USDG raw per asset raw, WAD). */
function clearingUsd(f: Batch["flows"][number], dec: number): string | null {
  const shift = 10n ** BigInt(Math.max(0, dec - 6));
  const buy = BigInt(f.buyClearingWad);
  const sell = BigInt(f.sellClearingWad);
  const wad = buy > 0n ? (10n ** 36n * shift) / buy : sell > 0n ? sell * shift : 0n;
  return wad === 0n ? null : `$${formatUnits(wad, 18, 2, true)}`;
}

function Trades({ b, decimals }: { b: Batch; decimals: (t: string) => number }) {
  const t = b.trades ?? [];
  if (!t.length) return <span className="n">{b.tradeCount}</span>;
  return (
    <details>
      <summary className="n" style={{ cursor: "pointer" }}>{b.tradeCount}</summary>
      <ul style={{ marginTop: 6, minWidth: 220 }}>
        {t.map((x, i) => (
          <li key={i} className="mono muted" style={{ fontSize: 12, whiteSpace: "nowrap" }}>
            {formatUnits(x.amountIn, decimals(x.assetIn), x.assetIn === "USDG" ? 2 : 4)} {x.assetIn} for at least {formatUnits(x.minOut, decimals(x.assetOut), x.assetOut === "USDG" ? 2 : 4)} {x.assetOut}
          </li>
        ))}
      </ul>
    </details>
  );
}

export default async function Batches({ searchParams }: { searchParams: Promise<{ cursor?: string }> }) {
  const { cursor } = await searchParams;
  const d = await data();
  const [list, system, assets] = await Promise.all([d.batches(cursor), d.system(), d.assets()]);
  const now = await pageNow();
  const latest = list[0];
  const closed = list.filter((b) => b.status !== "open");
  const seconds = system.limits?.batchSeconds ?? 60;
  const dec = new Map(assets.map((a: Asset) => [a.ticker, a.decimals]));
  const decimals = (t: string) => dec.get(t) ?? (t === "USDG" ? 6 : 18);
  const explorer = system.dataMode === "live" ? EXPLORERS[system.chainId] : undefined;
  return (
    <div className="page">
      <PageHeader eyebrow="Batch settlement" title={<><em>Batches</em></>}
        desc={`${copy.batchesHeading} Trades are pooled into ${seconds} second batches and settled together, so a trade isn't tied to the agent that made it. When few agents trade, timing can still give a trade away.`} />
      {latest ? (
        <Card variant="ink" style={{ marginBottom: 16, display: "flex", alignItems: "center", gap: 22, flexWrap: "wrap", padding: 26 }}>
          <div style={{ position: "relative", width: 64, height: 64 }}><Ring p={latest.status === "open" ? 60 : 100} s={64} c="#6FE6CB" bg="rgba(255,255,255,.1)" /></div>
          <div>
            <div className="eyebrow" style={{ color: "#8FA5AE" }}>{latest.status === "open" ? "Batch open now" : "Latest batch"}</div>
            <div style={{ fontSize: 28, fontWeight: 500, letterSpacing: "-.03em", marginTop: 4 }}>
              #{latest.batchId} <span className="serif" style={{ fontStyle: "italic", color: "#6FE6CB" }}>{latest.status === "open" ? "collecting trades" : `${latest.status} ${ago(latest.closedAt, now)}`}</span>
            </div>
          </div>
          <span style={{ flex: 1 }} />
          <span className="mono" style={{ color: "#8FA5AE" }}>{latest.tradeCount} trades · {compactText(latest.notionalUsd, 18)} · no names</span>
        </Card>
      ) : null}
      <Card>
        <CardHead title="Closed batches" />
        {closed.length ? (
          <div className="tscroll stack-wrap"><table className="stack">
            <thead><tr><th>Batch</th><th>Closed</th><th>Trades</th><th>Notional</th><th>Net flow</th><th>Clearing price</th><th>Status</th><th>Settle tx</th></tr></thead>
            <tbody>{closed.map((b) => (
              <tr key={b.batchId} id={`batch-${b.batchId}`}>
                <td className="n s-main">#{b.batchId}</td>
                <td className="muted" data-label="Closed">{ago(b.closedAt, now)}</td>
                <td data-label="Trades"><Trades b={b} decimals={decimals} /></td>
                <td className="n" data-label="Notional">{compactText(b.notionalUsd, 18)}</td>
                <td className="n" data-label="Net flow" style={{ color: "var(--mintT)" }}>
                  {b.flows.map((f) => [BigInt(f.usdgIn) > 0n ? `${f.ticker} +${formatUnits(f.usdgIn, 6, 0)} USDG` : "", BigInt(f.assetIn) > 0n ? `${f.ticker} ${formatUnits(f.assetIn, decimals(f.ticker), 3)} sold` : ""].filter(Boolean).join(", ")).filter(Boolean).join(" · ") || "none"}
                </td>
                <td className="n" data-label="Clearing price">{b.flows.map((f) => { const c = clearingUsd(f, decimals(f.ticker)); return c ? `${f.ticker} ${c}` : null; }).filter(Boolean).join(" · ") || "none"}</td>
                <td data-label="Status"><Pill tone={TONE[b.status]}>{b.status[0].toUpperCase() + b.status.slice(1)}</Pill></td>
                <td data-label="Settle tx">{b.tx ? explorer ? <a className="alink mono" href={`${explorer}/tx/${b.tx}`} target="_blank" rel="noopener noreferrer">{short(b.tx)}</a> : <span className="mono muted">{short(b.tx)}</span> : <span className="muted">none</span>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <Empty>No batches yet.</Empty>}
        <p className="muted" style={{ marginTop: 12 }}>Open a trade count to see every trade in the batch: asset in, asset out and size, with no owner.</p>
        {list.length ? <div style={{ marginTop: 16 }}><Link className="btn ghost sm" href={`?cursor=${list.at(-1)!.batchId}`}>Older batches →</Link></div> : null}
      </Card>
    </div>
  );
}

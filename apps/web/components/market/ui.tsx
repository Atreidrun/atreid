import Link from "next/link";
import { CLASS_LABEL, displaySymbol, marketsCopy, slugOf, type MarketToken } from "@atreid/shared";
import { Pill } from "@/components/ui/primitives";
import { fmtPrice, fmtUsd } from "./fmt";
import { logoFor } from "./logos";

export { fmtUsd, fmtPrice, pctBps } from "./fmt";

const c = marketsCopy;

export function StatusPill({ t }: { t: MarketToken }) {
  if (t.listed) return <Pill tone="ok">{c.status.listed}</Pill>;
  if (t.class === "stable") return <Pill tone="mu">{c.status.stable}</Pill>;
  if (t.listable) return <Pill tone="wa">{c.status.ready}</Pill>;
  return <Pill tone="mu">{c.status.queue}</Pill>;
}

export function ClassTag({ cls }: { cls: MarketToken["class"] }) {
  return <span className={`mkt-cls mkt-${cls}`}>{CLASS_LABEL[cls]}</span>;
}

/** A token's logo by contract address (never by ticker, so a copied name gets no famous logo), or a monogram. */
export function TokenLogo({ t, size = 22 }: { t: MarketToken; size?: number }) {
  const src = logoFor(t.address);
  const sym = displaySymbol(t);
  return (
    <span className="tok-tk">
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" aria-hidden width={size} height={size} className="tok-ic logo" loading="lazy" decoding="async" />
      ) : (
        <span aria-hidden className="tok-ic mono tl-mono" style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}>{sym.replace(/[^A-Za-z0-9$]/g, "").slice(0, 1) || "?"}</span>
      )}
      <b>{sym}</b>
    </span>
  );
}

/** Display name: sourced tokens by symbol; anything else with its short address, since names can be copied. */
export function TokenName({ t }: { t: MarketToken }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
      <TokenLogo t={t} />
      {!t.officialSource ? <span className="mono muted" style={{ fontSize: 11.5 }}>{t.address.slice(0, 6)}…{t.address.slice(-4)}</span> : null}
    </span>
  );
}

export function MarketTable({ tokens, label }: { tokens: MarketToken[]; label: string }) {
  return (
    <div className="tscroll stack-wrap">
      <table className="stack mkt-table" aria-label={label}>
        <thead><tr><th scope="col">Token</th><th scope="col">Class</th><th scope="col">Price</th><th scope="col">Depth</th><th scope="col">USDG pool</th><th scope="col">Status</th></tr></thead>
        <tbody>
          {tokens.map((t) => (
            <tr key={t.address}>
              <th scope="row" className="rowh s-main"><Link className="mkt-link" href={`/tension/${encodeURIComponent(slugOf(t))}`}><TokenName t={t} /></Link></th>
              <td data-label="Class"><ClassTag cls={t.class} /></td>
              <td className="n" data-label="Price">{fmtPrice(t.priceUsd)}</td>
              <td className="n" data-label="Depth">{fmtUsd(t.depthUsd)}</td>
              <td className="n" data-label="USDG pool">{t.usdgDepthUsd === "0" ? "none" : fmtUsd(t.usdgDepthUsd)}</td>
              <td data-label="Status"><StatusPill t={t} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

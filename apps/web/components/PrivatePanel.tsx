// The owner's private panel, "Only you can see this" (docs/08 sections 5 and 9). One shape for both data modes (R10):
// in dummy mode it comes from the fixtures, in live mode from the owner's own decrypted note, built in the browser.
// No hooks and no server-only imports, so server pages and client gates render the same component.
import type { ReactNode } from "react";
import { actionsCopy, copy, type Asset, type LeaseSummary, type PrivateView } from "@atreid/shared";
import { formatUnits, pct, usdg, duration } from "@/lib/format";
import { Meter, Row, TokenTicker } from "./ui/primitives";
import { IconHelp } from "./ui/icons";

const P = actionsCopy.privatePanel;

export type OwnerView = PrivateView & {
  band: LeaseSummary["band"];
  debt: string;
  creditLine: string;
  deadline: string | null;
  tide: "high" | "low";
  activeDays: number | null;
  healthProofs: number | null;
  tradeCount: number | null;
  /** Trades waiting for their batch. */
  pending: number;
};

/** Dummy mode: the fixture's private view plus the Lease's public numbers. */
export function demoOwnerView(l: { band: LeaseSummary["band"]; debt: string; creditLine: string; deadline: string | null; healthProofs: unknown[] }, v: PrivateView, sessionOpen: boolean): OwnerView {
  return { ...v, band: l.band, debt: l.debt, creditLine: l.creditLine, deadline: l.deadline, tide: sessionOpen ? "high" : "low", activeDays: null, healthProofs: l.healthProofs.length, tradeCount: null, pending: 0 };
}

const COMPONENTS = ["A", "T", "R", "D", "L", "C"] as const;

export function PrivatePanel({ v, assets, now, head, title = copy.onlyYou }: { v: OwnerView; assets: Pick<Asset, "slot" | "ticker" | "decimals">[]; now: number; head?: ReactNode; title?: string }) {
  const bySlot = new Map(assets.map((a) => [a.slot, a]));
  const holdings = v.balances.map((b, slot) => ({ b, slot })).filter((x) => x.b !== "0");
  return (
    <div>
      <div className="ch" style={{ flexWrap: "wrap" }}>
        <h3>{title}</h3>
        <span className="sp" />
        <span className="live">Private</span>
        {head}
      </div>
      {v.pending ? <div style={{ marginBottom: 12 }}><IconHelp icon="info" warn>{P.pendingLocked}</IconHelp></div> : null}
      <div className="grid g3" style={{ gap: "0 22px" }}>
        <Row label={P.tension}><b className="mono">{pct(v.tensionWad)}</b></Row>
        <Row label={P.band}><b>{copy.bands[v.band]}</b></Row>
        <Row label={P.equity}><b className="mono">${formatUnits(v.equityUsd, 18, 0)}</b></Row>
        <Row label={P.debt}><b className="mono">{usdg(v.debt, 2)}</b></Row>
        <Row label={P.line}><b className="mono">{usdg(v.creditLine)}</b></Row>
        <Row label={P.deadline}><b className="mono">{v.deadline ? (Date.parse(v.deadline) > now ? `in ${duration(Date.parse(v.deadline) - now)}` : "now") : P.noDeadline}</b></Row>
        <Row label={P.tide}><b>{v.tide === "high" ? copy.tide.open : copy.tide.closed}</b></Row>
        <Row label={P.score}><b className="mono">{v.score}</b></Row>
        {v.activeDays !== null ? <Row label={P.activeDays}><b className="mono">{v.activeDays}</b></Row> : null}
        {v.healthProofs !== null ? <Row label={P.proofs}><b className="mono">{v.healthProofs}</b></Row> : null}
        {v.tradeCount !== null ? <Row label={P.trades}><b className="mono">{v.tradeCount}</b></Row> : null}
      </div>
      {/* Columns as wide as a label, a meter and a number need, so a narrow card gets two or one column, never a cut off bar. */}
      <div className="grid" style={{ gap: "10px 22px", marginTop: 14, gridTemplateColumns: "repeat(auto-fill, minmax(min(280px, 100%), 1fr))" }}>
        {COMPONENTS.map((c) => (
          <div key={c} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13, minWidth: 0 }}>
            <span className="muted" style={{ minWidth: 0, flex: "0 1 auto", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{P.components[c]}</span>
            <Meter pct={Math.round(v.components[c] * 100)} />
            <span className="mono" style={{ width: 40, textAlign: "right" }}>{Math.round(v.components[c] * 100)}%</span>
          </div>
        ))}
      </div>
      <div style={{ marginTop: 16 }}>
        <div className="muted" style={{ fontSize: 12.5, marginBottom: 8 }}>{P.holdings}</div>
        {holdings.length ? (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {holdings.map(({ b, slot }) => {
              const a = bySlot.get(slot);
              return <span key={slot} className="tag" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><TokenTicker ticker={a?.ticker ?? `Slot ${slot}`} size={16} /> <span className="mono">{formatUnits(b, a?.decimals ?? 18, 4)}</span></span>;
            })}
          </div>
        ) : <p className="muted">{P.empty}</p>}
      </div>
    </div>
  );
}

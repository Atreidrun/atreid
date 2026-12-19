// Ribbons, nav, Tide pill and footer (docs/08 section 1) in the Still Water style.
import Link from "next/link";
import { agentLayerCopy, copy, type System, type LeaseSummary } from "@atreid/shared";
import { duration, short } from "@/lib/format";
import { ConnectButton } from "./client";
import { liveClientConfig } from "@/lib/liveConfig";
import { NavBar } from "./ui/NavBar";
import { EXPLORERS } from "./lenderView";
import { Logo } from "./ui/primitives";
import { addonAddresses, ADDON_NAMES } from "./addons/data";
import { agentLayerMode } from "./agentlayer/data";

/** The add-ons exist in demo data and wherever ADDONS_JSON names their deployed contracts (mainnet and testnet). */
export function addonsAvailable(dataMode: string): boolean {
  if (dataMode === "dummy") return true;
  // Only the eight add-ons count: ADDONS_JSON also names the agent layer contracts on testnet (docs/19).
  const a = addonAddresses();
  return ADDON_NAMES.some((n) => Boolean(a[n]));
}

export function tideState(system: System, now: number): { cls: string; text: string; open: boolean } {
  const s = system.session;
  if (s.calendarStale || s.emergencyClosed) return { cls: "unk", text: copy.tide.unknown, open: false };
  if (s.state === "OPEN") return { cls: "", text: `${copy.tide.open} · ${copy.tide.openSub(duration(Date.parse(s.windowClose!) - now))}`, open: true };
  if (s.state === "PRE_CLOSE") return { cls: "pre", text: copy.tide.preClose(duration(Date.parse(s.windowClose!) - now)), open: true };
  return { cls: "low", text: `${copy.tide.closed}${s.nextOpen ? ` · ${copy.tide.closedSub(duration(Date.parse(s.nextOpen) - now))}` : ""}`, open: false };
}

export function TidePill({ system, now }: { system: System; now: number }) {
  const t = tideState(system, now);
  return <Link href="/tension#tide" className={`tide ${t.cls}`} title={t.text}><i aria-hidden />{t.text}</Link>;
}

export function Header({ system, now, dataMode, line }: { system: System; now: number; dataMode: string; line: LeaseSummary[] }) {
  return (
    <>
      <NavBar
        // No note in the nav (decision 2026-12-16): risks sit on /risk and next to every action that moves money.
        badge={null}
        agents={line.map((l) => ({ id: l.leaseId, name: l.name, tier: copy.tiers[l.tier] }))}
        tide={<TidePill system={system} now={now} />}
        addons={addonsAvailable(dataMode)}
        agentLive={agentLayerMode() === "live"}
        wallet={<ConnectButton live={dataMode === "live" ? liveClientConfig() : null} />}
      />
    </>
  );
}

const FOOT: [string, string][] = [
  ["/lend", "Lend"], ["/tension#markets", "Markets"], ["/dock", "Dock"], ["/privacy", "Privacy"], ["/batches", "Batches"], ["/wrecks", "Wrecks"], ["/roadmap", "Roadmap"],
  ["/docs", "Docs"], ["/risk", "Risk"], ["/terms", "Terms"], ["/status", "Status"],
];
// The agent layer pages always show: in soon mode they explain what is coming (docs/19 section 10).
const FOOT_AGENTS: [string, string][] = agentLayerCopy.order.map((id) => [agentLayerCopy.modules[id].href, agentLayerCopy.modules[id].name]);
const FOOT_ADDONS: [string, string][] = [
  ["/decks", "Decks"], ["/riggers", "Riggers"], ["/bonds", "Bonds"], ["/knot", "Knot"], ["/currents", "Currents"],
  ["/ebb", "Ebb"], ["/lantern", "Lantern"], ["/crew", "Crew"],
];

export function Footer({ system }: { system: System }) {
  const demo = system.dataMode === "dummy";
  const links: [string, string][] = [...FOOT, ...(addonsAvailable(system.dataMode) ? FOOT_ADDONS : []), ...FOOT_AGENTS];
  const explorer = EXPLORERS[system.chainId];
  return (
    <footer className="foot">
      <div className="top">
        <span className="footmark"><Logo size={28} /><span className="wm">atreid</span></span>
        <span>© Atreid · {copy.tagline}</span>
        <span style={{ flex: 1 }} />
        <nav aria-label="Footer">{links.map(([h, l]) => <Link key={h} href={h}>{l}</Link>)}</nav>
      </div>
      <ul className="addr" aria-label="Contracts">
        {Object.entries(system.contracts).map(([n, a]) => (
          <li key={n}>{n}: {demo || !explorer ? <span className="mono" title={a}>{short(a)}</span> : <a className="mono" href={`${explorer}/address/${a}`} target="_blank" rel="noopener noreferrer" title={a}>{short(a)}</a>}</li>
        ))}
      </ul>
      {/* Demo numbers are not checked anywhere, so the onchain line only shows with live data. */}
      {demo ? null : <p>{copy.footerProof}</p>}
      <p>{copy.footerUs}</p>
    </footer>
  );
}

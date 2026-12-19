"use client";
// Glass capsule nav, the grouped More menu (docs/19 section 10), command palette, Dusk toggle and wallet.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { cloneElement, isValidElement, useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { agentLayerCopy, menuCopy } from "@atreid/shared";
import { Logo } from "./primitives";

export const MAIN: [string, string][] = [["/line", "The Line"], ["/anchor", "Anchor"], ["/build", "Build"], ["/tension", "Tension"]];

const isOn = (path: string, href: string) => path === href || path.startsWith(`${href}/`);
/** Add-ons. They show in demo data and wherever ADDONS_JSON names their deployed contracts. */
export const ADDON_PAGES = ["/decks", "/riggers", "/bonds", "/knot", "/currents", "/ebb", "/lantern", "/crew"];
export type MenuGroup = { id: string; title: string; items: [string, string][] };
/** The "More" menu, grouped (docs/19 section 10). Add-on pages drop out where add-ons don't run; the agent layer pages
 * always show, since in soon mode they explain what is coming. Empty groups are left out. */
export const moreGroups = (addons: boolean): MenuGroup[] =>
  menuCopy.groups
    .map((g) => ({ id: g.id, title: g.title, items: addons ? g.items : g.items.filter(([h]) => !ADDON_PAGES.includes(h)) }))
    .filter((g) => g.items.length > 0);
export const morePages = (addons: boolean): [string, string][] => moreGroups(addons).flatMap((g) => g.items);
export const MORE: [string, string][] = morePages(true);
/** Pages that carry the agent layer mark ("Soon", or "Live" when the agent layer runs). */
const AGENT_PAGES = new Set(agentLayerCopy.order.map((id) => agentLayerCopy.modules[id].href));

export type PalAgent = { id: string; name: string; tier: string };

/** Dusk: stored choice first, else the system color scheme. Storage can throw (privacy modes), so it is guarded. */
export function readDusk(): boolean {
  try {
    const v = localStorage.getItem("atreid-dusk");
    if (v !== null) return v === "1";
  } catch {}
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}
function setDusk(on: boolean) {
  document.body.classList.toggle("dusk", on);
  try {
    localStorage.setItem("atreid-dusk", on ? "1" : "0");
  } catch {}
}

export function NavBar({ agents, tide, wallet, badge, addons = true, agentLive = false }: { agents: PalAgent[]; tide: ReactNode; wallet: ReactNode; badge?: ReactNode; addons?: boolean; agentLive?: boolean }) {
  const groups = useMemo(() => moreGroups(addons), [addons]);
  const more = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const mark = agentLayerCopy.mark(agentLive);
  const path = usePathname() ?? "/";
  const router = useRouter();
  const [moreOpen, setMoreOpen] = useState(false);
  const [palOpen, setPalOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const moreBtn = useRef<HTMLButtonElement>(null);
  // The shortcut hint names the key people actually press: Command on Apple devices, Ctrl elsewhere.
  const [mac, setMac] = useState(true);
  useEffect(() => setMac(/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalOpen(true);
      }
      if (e.key === "Escape") {
        // Focus goes back to the More button when the menu held it, so keyboard users keep their place.
        if (moreRef.current?.contains(document.activeElement)) moreBtn.current?.focus();
        setMoreOpen(false);
        setSheetOpen(false);
      }
    };
    const onDoc = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false);
    };
    addEventListener("keydown", onKey);
    document.addEventListener("click", onDoc);
    return () => {
      removeEventListener("keydown", onKey);
      document.removeEventListener("click", onDoc);
    };
  }, []);
  useEffect(() => { setMoreOpen(false); setSheetOpen(false); }, [path]);
  useEffect(() => {
    document.body.style.overflow = sheetOpen ? "hidden" : "";
    return () => { document.body.style.overflow = ""; };
  }, [sheetOpen]);

  const moreOn = more.some(([h]) => isOn(path, h)) || path.startsWith("/agent/");
  const toggleDusk = useCallback(() => setDusk(!document.body.classList.contains("dusk")), []);

  return (
    <>
      <div className="navwrap">
        <nav className="nav" aria-label="Main">
          <Link href="/" className="brand" aria-label="Atreid, back to the landing page"><span className="lg"><Logo size={26} /></span><span className="wm">atreid</span></Link>
          {badge}
          <div className="links">
            {MAIN.map(([h, l]) => (
              <Link key={h} href={h} className={`lk ${isOn(path, h) ? "on" : ""}`} aria-current={isOn(path, h) ? "page" : undefined}>{l}</Link>
            ))}
          </div>
          {/* Closes on Escape, on a click outside and when Tab moves focus out of it. */}
          <div className={`more ${moreOpen ? "open" : ""}`} ref={moreRef}
            onBlur={(e) => { const to = e.relatedTarget as Node | null; if (moreOpen && to && !e.currentTarget.contains(to)) setMoreOpen(false); }}>
            <button ref={moreBtn} type="button" className={`lk ${moreOn ? "on" : ""}`} aria-expanded={moreOpen} aria-controls="moremenu" onClick={() => setMoreOpen((o) => !o)}>{menuCopy.more} <span aria-hidden="true">▾</span></button>
            <div className="menu" id="moremenu">
              {groups.map((g) => (
                <div key={g.id} className="mgroup" role="group" aria-labelledby={`mg-${g.id}`}>
                  <div className="mg-h" id={`mg-${g.id}`}>{g.title}</div>
                  {g.items.map(([h, l]) => (
                    <Link key={h} href={h} className={isOn(path, h) ? "on" : ""} aria-current={isOn(path, h) ? "page" : undefined} onClick={() => setMoreOpen(false)}>
                      <span>{l}</span>{AGENT_PAGES.has(h) ? <small className={`mk ${agentLive ? "live" : ""}`}>{mark}</small> : null}
                    </Link>
                  ))}
                </div>
              ))}
            </div>
          </div>
          {tide}
          <button type="button" className="search" onClick={() => setPalOpen(true)}><span aria-hidden="true">⌕</span> <span className="lbl" aria-hidden="true">Search</span><span className="sr-only">Search pages, agents and actions</span> <span className="kbd" aria-hidden="true">{mac ? "⌘K" : "Ctrl K"}</span></button>
          <button type="button" className="ic" onClick={toggleDusk} aria-label="Switch light or Dusk mode" title="Switch mode">◐</button>
          {wallet}
          <button type="button" className="ic burger" onClick={() => setSheetOpen(true)} aria-label="Open menu" aria-expanded={sheetOpen}>☰</button>
        </nav>
      </div>
      <div className={`sheet-bg ${sheetOpen ? "open" : ""}`} onClick={(e) => e.target === e.currentTarget && setSheetOpen(false)} aria-hidden={!sheetOpen}>
        {sheetOpen ? (
        <nav id="navsheet" className="sheet" aria-label="Menu">
          <div className="sheet-h">
            <Link href="/" className="brand" ><span className="lg"><Logo size={26} /></span><span className="wm">atreid</span></Link>
            {/* The sheet covers the nav, so it repeats the nav note. The copy drops the test id to keep it unique. */}
            {isValidElement(badge) ? cloneElement(badge as ReactElement<Record<string, unknown>>, { "data-testid": undefined }) : badge}
            <span style={{ display: "flex", gap: 8, marginLeft: "auto" }}>
              <button type="button" className="ic" onClick={toggleDusk} aria-label="Switch light or Dusk mode" >◐</button>
              <button type="button" className="ic" onClick={() => setSheetOpen(false)} aria-label="Close menu" >✕</button>
            </span>
          </div>
          <div className="sheet-main">
            {MAIN.map(([h, l]) => (
              <Link key={h} href={h} className={isOn(path, h) ? "on" : ""} aria-current={isOn(path, h) ? "page" : undefined} >{l}<span aria-hidden>→</span></Link>
            ))}
          </div>
          <div className="sheet-more">
            {groups.map((g) => (
              <section key={g.id} className="sm-group" aria-labelledby={`sg-${g.id}`}>
                {/* Phones have two narrow columns, so the agent layer mark sits once on the group heading. */}
                <h2 className="sm-h" id={`sg-${g.id}`}>{g.title}{g.items.some(([h]) => AGENT_PAGES.has(h)) ? <small className={`mk ${agentLive ? "live" : ""}`}>{mark}</small> : null}</h2>
                <div className="sm-links">
                  {g.items.map(([h, l]) => (
                    <Link key={h} href={h} className={isOn(path, h) ? "on" : ""} aria-current={isOn(path, h) ? "page" : undefined} >{l}</Link>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </nav>
        ) : null}
      </div>
      <CommandPalette open={palOpen} onClose={() => setPalOpen(false)} agents={agents} go={(h) => router.push(h)} toggleDusk={toggleDusk} groups={groups} />
    </>
  );
}

type Item = { t: string; s: string; a: () => void };

export function CommandPalette({ open, onClose, agents, go, toggleDusk, groups = moreGroups(true) }: { open: boolean; onClose: () => void; agents: PalAgent[]; go: (href: string) => void; toggleDusk: () => void; groups?: MenuGroup[] }) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const items = useMemo<Item[]>(() => [
    { t: "Landing page", s: "Page", a: () => go("/") },
    // Every page: the main links, then each menu group with its name.
    ...MAIN.map(([h, l]) => ({ t: l, s: "Page", a: () => go(h) })),
    ...groups.flatMap((g) => g.items.map(([h, l]) => ({ t: l, s: `Page · ${g.title}`, a: () => go(h) }))),
    ...agents.map((a) => ({ t: a.name, s: `Agent · ${a.tier}`, a: () => go(`/agent/${a.id}`) })),
    { t: "Deposit USDG", s: "Action", a: () => go("/anchor") },
    { t: "Tether an agent", s: "Action", a: () => go("/build") },
    { t: "Switch light or Dusk mode", s: "Action", a: toggleDusk },
  ], [agents, go, toggleDusk, groups]);
  const list = items.filter((p) => p.t.toLowerCase().includes(q.toLowerCase()));
  const cur = Math.min(sel, Math.max(0, list.length - 1));

  useEffect(() => {
    if (!open) return;
    setQ("");
    setSel(0);
    const t = setTimeout(() => input.current?.focus(), 30);
    return () => clearTimeout(t);
  }, [open]);

  const pick = (it: Item | undefined) => {
    if (!it) return;
    onClose();
    it.a();
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setSel(Math.min(cur + 1, list.length - 1)); }
    if (e.key === "ArrowUp") { e.preventDefault(); setSel(Math.max(cur - 1, 0)); }
    if (e.key === "Enter") pick(list[cur]);
    if (e.key === "Escape") onClose();
  };

  return (
    <div className={`pal-bg ${open ? "open" : ""}`} onClick={(e) => e.target === e.currentTarget && onClose()} aria-hidden={!open}>
      <div className="pal" role="dialog" aria-modal="true" aria-label="Command palette">
        <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); setSel(0); }} onKeyDown={onKey} placeholder="Search pages, agents or actions…"
          role="combobox" aria-expanded={open} aria-controls="pallist" aria-activedescendant={list.length ? `pal-${cur}` : undefined} tabIndex={open ? 0 : -1} />
        <div id="pallist" role="listbox" style={{ maxHeight: 340, overflow: "auto", padding: 6 }}>
          {list.length ? list.map((p, i) => (
            <div key={`${p.s}-${p.t}`} id={`pal-${i}`} role="option" aria-selected={i === cur} className={`it ${i === cur ? "sel" : ""}`} onClick={() => pick(p)} onMouseEnter={() => setSel(i)}>
              {p.t}<small>{p.s}</small>
            </div>
          )) : <div className="empty">Nothing found</div>}
        </div>
      </div>
    </div>
  );
}

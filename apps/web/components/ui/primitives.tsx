// Still Water primitives (docs/design/still-water.html). Server-renderable, no state.
import Link from "next/link";
import type { ReactNode, CSSProperties } from "react";
import { copy, type LeaseSummary } from "@atreid/shared";

type Band = LeaseSummary["band"];

export const ORB: [string, string][] = [["#6FE6CB", "#BFE3F2"], ["#C9C6F2", "#F6C9A8"], ["#F6C9A8", "#FBE6A6"], ["#BFE3F2", "#C9C6F2"], ["#A8E6CF", "#6FE6CB"], ["#F2B8C6", "#C9C6F2"]];

/** Stable palette index from a Lease avatar seed (hex) or any string. */
export function orbIndex(seed: string): number {
  const n = parseInt(seed.replace(/^0x/, "").slice(-8), 16);
  if (!Number.isNaN(n)) return n % ORB.length;
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % ORB.length;
}

/** Initials for an agent monogram: first letters of the first two words, "Tide Keeper" gives "TK". */
export function initials(name: string): string {
  const w = name.replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/).filter(Boolean);
  return (w.length > 1 ? w[0][0] + w[1][0] : (w[0] ?? "?").slice(0, 2)).toUpperCase();
}

/** Agent avatar: the owner's logo when there is one, otherwise a monogram on the agent's orb colours. */
export function Orb({ i, size, gray, name, logo }: { i: number; size?: number; gray?: boolean; name?: string; logo?: string | null }) {
  const [a, b] = ORB[i % ORB.length];
  const px = size ?? 36;
  if (logo) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={logo} alt="" aria-hidden width={px} height={px} className="orb logo" loading="lazy" decoding="async" style={{ width: px, height: px }} />;
  }
  const style: CSSProperties = {
    background: gray ? "radial-gradient(circle at 30% 30%,#E6ECEA,#9AAAB0)" : `radial-gradient(circle at 30% 30%,${b},${a})`,
    ...(size ? { width: size, height: size } : {}),
    ...(name ? { fontSize: Math.round(px * 0.36) } : {}),
  };
  return <span aria-hidden className={`orb${name ? " mono" : ""}`} style={style}>{name ? <b>{initials(name)}</b> : null}</span>;
}

export function AgentCell({ name, sub, seed, href, logo }: { name: string; sub: string; seed: string; href?: string; logo?: string | null }) {
  const body = (
    <>
      <Orb i={orbIndex(seed)} name={name} logo={logo} />
      <div style={{ minWidth: 0 }}>
        <b>{name}</b>
        <span>{sub}</span>
      </div>
    </>
  );
  return href ? <Link href={href} className="who">{body}</Link> : <div className="who">{body}</div>;
}

export function Logo({ size = 20 }: { size?: number }) {
  // The Atreid sun on its reflection, no background tile. A mint to deep mint gradient reads on light and Dusk.
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden>
      <defs>
        <linearGradient id="atreid-mark" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#8BF0D8" /><stop offset=".55" stopColor="#4FD8B6" /><stop offset="1" stopColor="#1FA585" />
        </linearGradient>
      </defs>
      <g fill="url(#atreid-mark)">
        <path d="M14 52a36 36 0 0 1 72 0z" />
        <rect x="16" y="60" width="68" height="8" rx="4" />
        <rect x="25" y="73" width="50" height="8" rx="4" />
        <rect x="37" y="86" width="26" height="7" rx="3.5" />
      </g>
    </svg>
  );
}

/**
 * Logos in public/tokens (sources in public/tokens/SOURCES.md), keyed by ticker, so only for Atreid's own assets
 * (USDG and the listed tokens). Market pages use logos by address. Tickers without one show a monogram chip.
 */
const LOGO_TICKERS = [
  "USDG", "NVDA", "TSLA", "AAPL", "MSFT", "SPY", "QQQ", "SPCX", "TSM", "INTC", "META", "SNDK", "AMZN", "GOOGL", "BABA", "PLTR", "MU", "AMD", "USO", "COIN", "GME", "MSTR", "SLV", "ASML",
  "AMC", "ANT", "AVGO", "BE", "BMNR", "CMG", "COST", "DELL", "DJT", "F", "GLD", "IBM", "KO", "LLY", "MCD", "MRNA", "NFLX", "NU", "QUBT", "RBLX", "RDDT", "SGOV", "SKHY", "TTEQ", "TTWO", "USAR",
];
export const TOKEN_LOGOS: Record<string, string> = {
  ...Object.fromEntries(LOGO_TICKERS.map((t) => [t, `/tokens/${t.toLowerCase()}.png`])),
  CRCL: "/tokens/crcl.svg",
  // The token's own image, by its mainnet address (content/market/logos.json).
  WETH: "/tokens/0x0bd7d308f8e1639fab988df18a8011f41eacad73.webp",
  cbBTC: "/tokens/0xcec185eb182c47d1ba1efc84e6959e18cd620be4.webp",
};
const TOKEN_TINT: Record<string, string> = { USDG: "#2BB596", NVDA: "#76B900", TSLA: "#E31937", AAPL: "#6E7B85", MSFT: "#2F7FD6", SPY: "#8A6FD6", QQQ: "#1E8FB8" };

/** A Stock Token or USDG with its logo, for tables and lists. */
export function TokenTicker({ ticker, size = 22 }: { ticker: string; size?: number }) {
  const src = TOKEN_LOGOS[ticker];
  return (
    <span className="tok-tk">
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" aria-hidden width={size} height={size} className="tok-ic logo" loading="lazy" decoding="async" />
      ) : (
        <span aria-hidden className="tok-ic mono" style={{ width: size, height: size, background: TOKEN_TINT[ticker] ?? "#4A5E6A", fontSize: Math.round(size * 0.42) }}>{ticker === "USDG" ? "$" : ticker.slice(0, 1)}</span>
      )}
      <b>{ticker}</b>
    </span>
  );
}

export function PageHeader({ eyebrow, title, desc, extra }: { eyebrow: string; title: ReactNode; desc?: ReactNode; extra?: ReactNode }) {
  return (
    <div className="ph">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h1>{title}</h1>
      </div>
      {desc ? <p>{desc}</p> : null}
      {extra}
    </div>
  );
}

export function Card({ children, variant, hover, className = "", style, id, as = "div", label }: {
  children: ReactNode; variant?: "flat" | "ink"; hover?: boolean; className?: string; style?: CSSProperties; id?: string; as?: "div" | "section" | "article"; label?: string;
}) {
  const Tag = as;
  return <Tag id={id} aria-label={label} className={`card ${variant ?? ""} ${hover ? "hov" : ""} ${className}`} style={style}>{children}</Tag>;
}

export function CardHead({ title, children, level = 3 }: { title: ReactNode; children?: ReactNode; level?: 2 | 3 }) {
  const H = level === 2 ? "h2" : "h3";
  return (
    <div className="ch" style={{ flexWrap: "wrap" }}>
      <H>{title}</H>
      <span className="sp" />
      {children}
    </div>
  );
}

export function Stat({ label, value, unit, delta, children }: { label: ReactNode; value: ReactNode; unit?: string; delta?: ReactNode; children?: ReactNode }) {
  return (
    <div className="card stat hov">
      <div className="l">{label}</div>
      <div className="v">{value}{unit ? <small>{unit}</small> : null}</div>
      {delta ? <div className="d">{delta}</div> : null}
      {children}
    </div>
  );
}

type BtnVariant = "primary" | "dark" | "ghost" | "mint" | "danger";
export function ButtonLink({ href, children, variant = "primary", sm, arrow, style }: { href: string; children: ReactNode; variant?: BtnVariant; sm?: boolean; arrow?: boolean; style?: CSSProperties }) {
  return (
    <Link href={href} className={`btn ${variant === "primary" ? "" : variant} ${sm ? "sm" : ""}`} style={style}>
      {children}
      {arrow ? <span className="ar" aria-hidden>→</span> : null}
    </Link>
  );
}

export function Pill({ tone, children }: { tone: "ok" | "wa" | "ba" | "mu"; children: ReactNode }) {
  return <span className={`pill p-${tone}`}>{children}</span>;
}

const BAND_TONE: Record<Band, "ok" | "wa" | "ba"> = { slack: "ok", taut: "ok", strained: "wa", snapped: "ba" };
/** Health band as a labeled pill, never color alone. */
export function BandPill({ band }: { band: Band }) {
  return <span className={`pill p-${BAND_TONE[band]}`} title={copy.bandRanges[band]}>{copy.bands[band]}</span>;
}

export const TierTag = ({ tier }: { tier: number }) => <span className="tag" title={`Tier ${tier}`}>{copy.tiers[tier]}</span>;
export const Tag = ({ children }: { children: ReactNode }) => <span className="tag">{children}</span>;

export function Meter({ pct, width }: { pct: number; width?: number }) {
  return <div className="meter" style={width ? { width, minWidth: width } : { flex: 1 }} aria-hidden><i style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} /></div>;
}

/** Public score is a range per tier; the meter shows where that range sits on the 0 to 1000 scale. */
export function scorePct(range: string): number {
  if (range.startsWith("under")) return 30;
  const n = parseInt(range, 10);
  return Number.isNaN(n) ? 0 : Math.round((n / 1000) * 100) + 8;
}

export function ScoreMeter({ range }: { range: string }) {
  return (
    <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
      <Meter pct={scorePct(range)} />
      <span className="mono" style={{ fontSize: 13, whiteSpace: "nowrap" }}>{range}</span>
    </div>
  );
}

export function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return <div className="row"><span>{label}</span>{children}</div>;
}

export function Horizon({ w = 60 }: { w?: number }) {
  return <div className="horizon" aria-hidden><i style={{ width: w }} /><i style={{ width: w * 0.72 }} /><i style={{ width: w * 0.4 }} /></div>;
}

export function Veil({ label, lines, minHeight }: { label: string; lines: string[]; minHeight?: number }) {
  return (
    <div className="veil" style={minHeight ? { minHeight } : undefined}>
      <div className="blur" aria-hidden>{lines.map((l, i) => <div key={i}>{l}</div>)}</div>
      <div className="lab"><span>◐ {label}</span></div>
    </div>
  );
}

export function CodeBlock({ children, pre, style }: { children: ReactNode; pre?: boolean; style?: CSSProperties }) {
  return <pre className={`code ${pre ? "pre" : ""}`} style={style}>{children}</pre>;
}

export function Timeline({ items }: { items: { title: ReactNode; sub?: ReactNode; off?: boolean }[] }) {
  return (
    <ol className="tl">
      {items.map((it, i) => <li key={i} className={it.off ? "off" : ""}><b>{it.title}</b>{it.sub ? <p>{it.sub}</p> : null}</li>)}
    </ol>
  );
}

export function Ring({ p, s = 220, c = "#2BB596", bg = "var(--line)" }: { p: number; s?: number; c?: string; bg?: string }) {
  const r = s / 2 - 10;
  const C = 2 * Math.PI * r;
  const sw = s > 100 ? 10 : 6;
  return (
    <svg width={s} height={s} style={{ transform: "rotate(-90deg)" }} aria-hidden>
      <circle cx={s / 2} cy={s / 2} r={r} fill="none" stroke={bg} strokeWidth={sw} />
      <circle cx={s / 2} cy={s / 2} r={r} fill="none" stroke={c} strokeWidth={sw} strokeLinecap="round" strokeDasharray={`${(C * Math.max(0, Math.min(100, p))) / 100} ${C}`} style={{ transition: "stroke-dasharray .4s" }} />
    </svg>
  );
}

/** Bezier area chart. Points are display numbers (already formatted from bigint). */
export function AreaChart({ pts, h = 140, id, label }: { pts: number[]; h?: number; id: string; label: string }) {
  const w = 600;
  if (pts.length < 2) return <div className="empty" style={{ height: h, display: "grid", placeItems: "center" }}>Not enough history yet.</div>;
  const mx = Math.max(...pts);
  const mn = Math.min(...pts);
  const P = pts.map((v, i) => [(i * w) / (pts.length - 1), h - 8 - ((v - mn) / (mx - mn || 1)) * (h - 28)] as const);
  let d = `M${P[0][0]},${P[0][1]}`;
  for (let i = 1; i < P.length; i++) {
    const [x0, y0] = P[i - 1];
    const [x1, y1] = P[i];
    const cx = (x0 + x1) / 2;
    d += ` C${cx} ${y0},${cx} ${y1},${x1} ${y1}`;
  }
  const L = P[P.length - 1];
  return (
    <svg className="chart" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" style={{ height: h }} role="img" aria-label={label}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#6FE6CB" stopOpacity=".45" />
          <stop offset="1" stopColor="#6FE6CB" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${d} L${w} ${h} L0 ${h}Z`} fill={`url(#${id})`} />
      <path d={d} fill="none" stroke="#2BB596" strokeWidth="2.2" vectorEffect="non-scaling-stroke" />
      <circle cx={L[0]} cy={L[1]} r="5" fill="#2BB596" stroke="#fff" strokeWidth="2" />
    </svg>
  );
}

/** Seven day bars: tall mint for market days (high tide), short amber for closed days (low tide). */
export function TideBars({ days }: { days: { label: string; open: boolean; today?: boolean }[] }) {
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "flex-end", height: 110 }} role="img" aria-label={`Next 7 days: ${days.map((d) => `${d.label} ${d.open ? "high tide" : "low tide"}`).join(", ")}`}>
      {days.map((d, i) => (
        <div key={i} style={{ flex: 1, textAlign: "center" }}>
          <div style={{ height: (d.open ? 0.9 : 0.35) * 90, borderRadius: 10, background: d.open ? "linear-gradient(#6FE6CB,rgba(111,230,203,.25))" : "rgba(233,180,90,.55)", outline: d.today ? "2px solid rgba(111,230,203,.6)" : undefined, outlineOffset: 2 }} />
          <div style={{ fontSize: 11, marginTop: 6, opacity: 0.6 }}>{d.label}</div>
        </div>
      ))}
    </div>
  );
}

/** Weekdays are market days; the session state decides today. Holidays show on the Tension page. */
export function weekTide(now: number, todayOpen: boolean) {
  const D = ["S", "M", "T", "W", "T", "F", "S"];
  return Array.from({ length: 7 }, (_, i) => {
    const day = new Date(now + i * 86_400_000).getUTCDay();
    return { label: D[day], open: i === 0 ? todayOpen : day !== 0 && day !== 6, today: i === 0 };
  });
}

export function HealthBandScale({ counts }: { counts: Record<Band, number> }) {
  const order: Band[] = ["slack", "taut", "strained", "snapped"];
  return (
    <div>
      <div style={{ position: "relative", margin: "30px 0 10px" }}>
        <div style={{ display: "flex", height: 14, borderRadius: 99, overflow: "hidden" }} aria-hidden>
          <span style={{ flex: 5, background: "#6FE6CB" }} /><span style={{ flex: 2, background: "#A8E6CF" }} /><span style={{ flex: 2, background: "#F2CF8E" }} /><span style={{ flex: 1, background: "#E89A92" }} />
        </div>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "5fr 2fr 2fr 1fr", fontSize: 12.5, color: "var(--mute)", marginTop: 10, gap: 6 }}>
        {order.map((b) => <span key={b}>{copy.bands[b]}</span>)}
      </div>
      <div className="grid g4" style={{ marginTop: 24 }}>
        {order.map((b) => (
          <div key={b} className="card flat" style={{ padding: 14 }}>
            <div className="muted">{copy.bands[b]}, {copy.bandRanges[b]}</div>
            <b style={{ fontSize: 24 }}>{counts[b]}</b> <span className="muted">{counts[b] === 1 ? "Lease" : "Leases"}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function HelpBox({ icon, children, warn }: { icon: string; children: ReactNode; warn?: boolean }) {
  return <div className={`help ${warn ? "warn" : ""}`}><span aria-hidden>{icon}</span><span>{children}</span></div>;
}

/** Glossary term: dotted underline, tooltip on hover and on keyboard focus. */
export function Tip({ tip, children }: { tip: string; children: ReactNode }) {
  return <span data-tip={tip} tabIndex={0} aria-label={`${typeof children === "string" ? children : ""}: ${tip}`}>{children}</span>;
}

export function Live({ children, warn }: { children: ReactNode; warn?: boolean }) {
  return <span className={`live ${warn ? "warn" : ""}`}>{children}</span>;
}

export function KnotVisual({ k }: { k: 0 | 1 | 2 }) {
  const m = "#2BB596";
  if (k === 0)
    return (
      <svg viewBox="0 0 300 120" style={{ width: "100%", height: "100%" }} aria-hidden>
        <rect x="70" y="30" width="160" height="60" rx="30" fill="#DDF7EF" />
        <rect x="70" y="30" width="60" height="60" rx="30" fill={m} />
        <text x="100" y="65" textAnchor="middle" fontSize="11" fill="#fff" fontFamily="var(--sans)" fontWeight="700">OWNER</text>
        <text x="185" y="65" textAnchor="middle" fontSize="11" fill="#0E7A62" fontFamily="var(--sans)" fontWeight="600">BORROWED</text>
      </svg>
    );
  if (k === 1)
    return (
      <svg viewBox="0 0 300 120" style={{ width: "100%", height: "100%" }} aria-hidden>
        <path d="M110 92a40 40 0 0 1 80 0z" fill={m} />
        <rect x="110" y="98" width="80" height="5" rx="2.5" fill={m} opacity=".6" />
        {([[50, 40], [250, 36], [70, 90], [235, 88]] as const).map(([x, y]) => (
          <g key={`${x}-${y}`}>
            <path d={`M150 70 Q${(x + 150) / 2} ${y - 30} ${x} ${y}`} stroke={m} strokeWidth="1.5" fill="none" strokeDasharray="3 4" />
            <circle cx={x} cy={y} r="9" fill="#C9C6F2" />
          </g>
        ))}
      </svg>
    );
  return (
    <svg viewBox="0 0 300 120" style={{ width: "100%", height: "100%" }} aria-hidden>
      <circle cx="210" cy="60" r="16" fill="#F6C9A8" />
      <path d="M80 60 Q140 20 194 58" stroke={m} strokeWidth="2" fill="none" />
      <circle cx="80" cy="60" r="10" fill={m} />
      <path d="M60 60h-30" stroke={m} strokeWidth="2" strokeDasharray="2 4" />
    </svg>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

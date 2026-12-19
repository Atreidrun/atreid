// Small inline SVG icons (no emoji in the product UI, docs/17 section 6). Decorative: always aria-hidden.
import type { CSSProperties, ReactNode } from "react";

export type IconName = "check" | "alert" | "info" | "anchor" | "lock" | "bulb" | "upload" | "stone" | "veil" | "spin" | "copy" | "eye" | "dot";

const PATHS: Record<Exclude<IconName, "spin" | "dot">, ReactNode> = {
  check: <path d="M4 12.5l5 5L20 6.5" />,
  alert: <><path d="M12 3.5L2.5 20h19z" /><path d="M12 10v4.5" /><path d="M12 17.2v.3" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6" /><path d="M12 7.6v.3" /></>,
  anchor: <><circle cx="12" cy="5" r="2.2" /><path d="M12 7.2V21" /><path d="M8 11h8" /><path d="M4.5 13.5a7.5 7.5 0 0 0 15 0" /></>,
  lock: <><rect x="5" y="10.5" width="14" height="10" rx="2.2" /><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" /></>,
  bulb: <><path d="M9 18h6" /><path d="M10 21h4" /><path d="M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.3 1.1 2.2h5c0-.9.4-1.6 1.1-2.2A6 6 0 0 0 12 3z" /></>,
  upload: <><path d="M12 16V4" /><path d="M7 9l5-5 5 5" /><path d="M4 20h16" /></>,
  stone: <><path d="M6 21V10a6 6 0 0 1 12 0v11" /><path d="M4 21h16" /><path d="M12 9v6" /><path d="M9.5 11.5h5" /></>,
  veil: <><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" /></>,
  copy: <><rect x="8.5" y="8.5" width="11" height="11" rx="2" /><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" /></>,
  eye: <><path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="2.8" /></>,
};

export function Icon({ name, size = 16, style }: { name: IconName; size?: number; style?: CSSProperties }) {
  const common = { width: size, height: size, viewBox: "0 0 24 24", "aria-hidden": true, focusable: false, style: { flex: "none", ...style } } as const;
  if (name === "dot") return <svg {...common}><circle cx="12" cy="12" r="4.5" fill="currentColor" /></svg>;
  if (name === "spin") {
    return (
      <svg {...common} fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round">
        <path d="M12 3a9 9 0 1 1-9 9" opacity=".9">
          <animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.9s" repeatCount="indefinite" />
        </path>
      </svg>
    );
  }
  return <svg {...common} fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">{PATHS[name]}</svg>;
}

/** The HelpBox from primitives with an SVG icon instead of a text glyph. Same classes, same look. */
export function IconHelp({ icon, children, warn }: { icon: IconName; children: ReactNode; warn?: boolean }) {
  return (
    <div className={`help ${warn ? "warn" : ""}`}>
      <span aria-hidden style={{ display: "inline-flex", paddingTop: 2, color: warn ? "var(--warn)" : "var(--mintT)" }}><Icon name={icon} size={17} /></span>
      <span>{children}</span>
    </div>
  );
}

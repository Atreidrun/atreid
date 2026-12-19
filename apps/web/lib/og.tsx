// Shared frame for share images: navy field, the Atreid sun on the right with its reflection bars.
import type { ReactNode } from "react";

export const OG_SIZE = { width: 1200, height: 630 };

export function OgFrame({ eyebrow, children }: { eyebrow: string; children: ReactNode }) {
  const bars = Array.from({ length: 9 }, (_, i) => i);
  return (
    <div style={{ width: "100%", height: "100%", display: "flex", position: "relative", background: "linear-gradient(180deg,#0B151D 0%,#123039 62%,#0E222B 100%)", color: "#EAF4F1", fontFamily: "sans-serif" }}>
      <div style={{ position: "absolute", right: -120, top: 60, width: 700, height: 700, borderRadius: 700, background: "radial-gradient(circle, rgba(111,230,203,.32), rgba(111,230,203,0) 62%)", display: "flex" }} />
      <div style={{ position: "absolute", right: 110, top: 190, width: 320, height: 160, borderRadius: "160px 160px 0 0", background: "linear-gradient(180deg,#8BF0D8,#4FD8B6)", display: "flex" }} />
      <div style={{ position: "absolute", right: 0, left: 700, top: 350, height: 1, background: "rgba(111,230,203,.4)", display: "flex" }} />
      {bars.map((i) => {
        const w = 320 * (1 - i * 0.09);
        return <div key={i} style={{ position: "absolute", top: 364 + i * 24, right: 110 + (320 - w) / 2, width: w, height: Math.max(4, 12 - i), borderRadius: 8, background: `rgba(79,216,182,${0.85 - i * 0.08})`, display: "flex" }} />;
      })}
      <div style={{ display: "flex", flexDirection: "column", padding: "56px 64px", width: "100%", position: "relative" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <div style={{ width: 44, height: 44, borderRadius: 14, background: "#0B1A24", border: "1px solid rgba(255,255,255,.12)", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <div style={{ width: 24, height: 12, borderRadius: "12px 12px 0 0", background: "#6FE6CB", display: "flex" }} />
          </div>
          <div style={{ fontSize: 24, letterSpacing: 6, fontWeight: 700 }}>ATREID</div>
          <div style={{ fontSize: 20, color: "#8FA6AE", marginLeft: 18 }}>{eyebrow}</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", marginTop: 56, flex: 1 }}>{children}</div>
      </div>
    </div>
  );
}

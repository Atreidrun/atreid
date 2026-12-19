"use client";
// Last resort when the root layout itself fails (its nav reads live system data). Plain HTML, no app styles needed.
import { copy } from "@atreid/shared";

export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = copy.loadError;
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", background: "#F3F6F2", color: "#1E2F3A", padding: "64px 24px" }}>
        <main style={{ maxWidth: 560, margin: "0 auto" }}>
          <p style={{ fontSize: 13, letterSpacing: ".08em", textTransform: "uppercase", color: "#647780" }}>Atreid</p>
          <h1 style={{ fontSize: 32, margin: "8px 0 12px" }}>{t.title}</h1>
          <p style={{ lineHeight: 1.6 }}>{t.body}</p>
          <p style={{ marginTop: 24, display: "flex", gap: 16 }}>
            <button type="button" onClick={() => reset()} style={{ padding: "10px 18px", borderRadius: 99, border: 0, background: "#1E2F3A", color: "#fff", cursor: "pointer" }}>{t.retry}</button>
            <a href="/status" style={{ alignSelf: "center", color: "#0E7A62" }}>{t.status}</a>
          </p>
        </main>
      </body>
    </html>
  );
}

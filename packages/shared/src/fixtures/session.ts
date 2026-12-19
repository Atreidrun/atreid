import { readFileSync } from "node:fs";
const iso = (ms: number) => new Date(ms).toISOString();
// Session state from ops/calendar/nyse-sessions.json (docs/11 section 3.1).
const cal = JSON.parse(readFileSync(new URL("../../../../ops/calendar/nyse-sessions.json", import.meta.url), "utf8")) as {
  sessions: { openUtc: string; closeUtc: string }[];
};
export function sessionAt(t: number) {
  const ws = cal.sessions.map((s) => ({ o: Date.parse(s.openUtc), c: Date.parse(s.closeUtc) }));
  const cur = ws.find((w) => t >= w.o && t < w.c);
  const prev = [...ws].reverse().find((w) => w.c <= t);
  const next = ws.find((w) => w.o > t);
  if (cur) return { state: cur.c - t <= 7200_000 ? "PRE_CLOSE" : "OPEN", windowClose: iso(cur.c), nextOpen: next ? iso(next.o) : null, closedSince: null } as const;
  return { state: "CLOSED", windowClose: null, nextOpen: next ? iso(next.o) : null, closedSince: prev ? iso(prev.c) : null } as const;
}


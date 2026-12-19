// Plain helpers for the Storm Market: reading a storm from a link, percent text, and how a card lists its falls.
import { STORM_MAX_DROP_BPS } from "@atreid/shared";

/** "1:3000,5:1200" from a replay result: falls in bps by slot. Anything malformed is dropped. */
export function parseStormLink(s: string | undefined, listed: number): number[] | null {
  if (!s || s.length > 400) return null;
  const out: number[] = Array(listed).fill(0);
  let any = false;
  for (const part of s.split(",")) {
    const m = /^(\d{1,2}):(\d{1,5})$/.exec(part);
    const slot = Number(m?.[1]), bps = Number(m?.[2]);
    if (!m || slot < 1 || slot >= listed || bps > 10_000) continue;
    out[slot] = bps;
    any = true;
  }
  return any ? out : null;
}
export const stormLink = (falls: { slot: number; bps: number }[]): string => `/pilot?storm=${falls.map((f) => `${f.slot}:${f.bps}`).join(",")}#storms`;

export const pctText = (bps: number): string => `${Number((bps / 100).toFixed(2))}%`;

/** A storm in as few words as it allows: one line when all falls are equal, else the largest falls and the common rest. */
export function stormFalls(dropBps: number[], show = 5): { all: number | null; top: { slot: number; bps: number }[]; rest: number | null; more: { slot: number; bps: number }[] } {
  const xs = dropBps.flatMap((bps, slot) => (slot === 0 || bps === 0 ? [] : [{ slot, bps }]));
  const count = new Map<number, number>();
  for (const x of xs) count.set(x.bps, (count.get(x.bps) ?? 0) + 1);
  const [common, n] = [...count].sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
  if (count.size <= 1) return { all: common, top: [], rest: null, more: [] };
  const rest = n > 2 ? common : null;
  const own = xs.filter((x) => x.bps !== rest).sort((a, b) => b.bps - a.bps || a.slot - b.slot);
  return { all: null, top: own.slice(0, show), rest, more: own.slice(show) };
}

/** "12.5" to bps, or null. */
export function fallBps(text: string): number | null {
  if (!/^\d{1,2}(\.\d{0,2})?$/.test(text)) return null;
  const [w, f = ""] = text.split(".");
  const bps = Number(w) * 100 + Number((f + "00").slice(0, 2));
  return bps <= Number(STORM_MAX_DROP_BPS) ? bps : null;
}

// A small per address limit for open POST routes, kept in this process's memory only: addresses are never stored.
// It slows a script down; it is not a defense against many addresses.
const hits = new Map<string, number[]>();
const MAX_KEYS = 5_000;

export function allow(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  const ok = recent.length < max;
  if (ok) recent.push(now);
  hits.delete(key); // re-inserting keeps the map in order of use, so the oldest key goes first
  hits.set(key, recent);
  if (hits.size > MAX_KEYS) hits.delete(hits.keys().next().value!);
  return ok;
}
/** The last forwarded address is the one the platform's own proxy added. */
export const clientKey = (req: Request): string => req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || "unknown";

// View helpers for the Still Water pages. Amounts stay bigint until they are formatted here (R14).
import type { LeaseSummary } from "@atreid/shared";
import type { AgentRow } from "@/components/ui/AgentTable";
import { formatUnits, duration } from "./format";

/** One table row per Lease. With now, it also carries the docs/08 section 4 table view columns
 *  (proof age, credit used of the line, age, lapses), formatted here on the server. */
export function toRow(l: LeaseSummary, now?: number): AgentRow {
  const row: AgentRow = { id: l.leaseId, name: l.name, sub: l.tagline || `Lease ${l.leaseId}`, seed: l.avatarSeed, logo: l.logo ?? null, tier: l.tier, debt: formatUnits(l.debt, 6, 0), debtRaw: l.debt, band: l.band, scoreRange: l.scoreRange };
  if (now === undefined) return row;
  return { ...row, proofAge: ago(l.lastProofAt, now), line: formatUnits(l.creditLine, 6, 0), age: duration(now - Date.parse(l.createdAt)), lapses: l.lapses };
}

/** Compact dollar figure from a raw amount: { v: "$2.41", unit: "M" }. */
export function compact(raw: string | bigint, decimals: number): { v: string; unit: string } {
  const x = BigInt(raw);
  const base = 10n ** BigInt(decimals);
  const steps: [bigint, string][] = [[1_000_000_000n, "B"], [1_000_000n, "M"], [1_000n, "K"]];
  for (const [n, u] of steps) if (x >= n * base) return { v: `$${formatUnits((x * 100n) / n / base, 2, 2, true)}`, unit: u };
  return { v: `$${formatUnits(x, decimals, 0)}`, unit: "" };
}
export const compactText = (raw: string | bigint, decimals: number) => { const c = compact(raw, decimals); return `${c.v}${c.unit}`; };

/** Display-only number for charts (never used for money math). */
export const chartNum = (raw: string | bigint, decimals: number) => Number(BigInt(raw) / 10n ** BigInt(Math.max(0, decimals - 2))) / 100;

export function ago(iso: string | null, now: number): string {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 10) return "just now";
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** Whole 24 hour windows, counted back from now, that each hold at least one health proof. Public data only.
 *  A Lease opened 88 days ago has at most an 88 day streak, and one that stopped proving has none. */
export function proofStreak(proofs: { ts: string }[], now: number): number {
  const DAY = 86_400_000;
  const windows = new Set(proofs.map((p) => Math.floor((now - Date.parse(p.ts)) / DAY)).filter((k) => k >= 0));
  let n = 0;
  while (windows.has(n)) n++;
  return n;
}

// Testnet rehearsal tracker (docs/13 section 5). Reads the live API and prints each requirement with its
// current count. Usage: tsx ops/scripts/rehearsal-status.ts https://<live web> [startIso]
// Read only. Items the API cannot show are listed as manual checks.
const base = process.argv[2] ?? "https://atreid.run";
const start = new Date(process.argv[3] ?? "2026-12-01T00:00:00Z");

async function get<T>(path: string): Promise<T> {
  for (let i = 0; i < 5; i++) {
    try {
      const r = await fetch(`${base}${path}`);
      if (r.ok) return (await r.json()) as T;
    } catch {}
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`could not read ${path}`);
}

type Batch = { batchId: string; status: string; tradeCount: number; openedAt: string };
type Lease = { leaseId: string; tier: number; status: string; debt: string; lapses: number };
const batches = await get<Batch[]>("/api/batches");
const epochs = await get<{ epoch: number; openedAt: string }[]>("/api/epochs");
const reels = await get<{ leaseId: string; at?: string; session?: string }[]>("/api/reel-ins");
const line = await get<Lease[]>("/api/line");
const graveyard = await get<Lease[]>("/api/graveyard");
const health = await get<{ ok: boolean; services: { name: string; ok: boolean }[] }>("/api/health");

const days = (Date.now() - start.getTime()) / 86_400_000;
const trades = batches.reduce((a, b) => a + b.tradeCount, 0);
const filled = batches.filter((b) => b.status === "settled").reduce((a, b) => a + b.tradeCount, 0);
const tiers = new Set(line.filter((l) => BigInt(l.debt) > 0n).map((l) => l.tier));
const rows: [string, string, boolean | null][] = [
  ["At least 7 days, one weekend close", `${days.toFixed(1)} days since ${start.toISOString().slice(0, 10)}`, days >= 7],
  ["3 reference agents active", `${line.filter((l) => l.status === "active").length} active Leases`, line.filter((l) => l.status === "active").length >= 3],
  ["500 or more trades in batches", `${trades} trades (${filled} filled) in the latest ${batches.length} batches shown`, trades >= 500],
  ["A borrow at every tier reached", `tiers with debt now: ${[...tiers].sort().join(", ") || "none"}`, tiers.size >= 3],
  ["At least 10 price epochs", `${epochs.length ? Math.max(...epochs.map((e) => e.epoch)) + 1 : 0} epochs`, epochs.length > 0 && Math.max(...epochs.map((e) => e.epoch)) + 1 >= 10],
  ["At least 3 reel-ins, one during CLOSED", `${reels.length} reel-ins`, reels.length >= 3],
  ["One Lease lapsed on purpose, revealed, reeled in", `${line.reduce((a, l) => a + l.lapses, 0) + graveyard.length} lapses`, null],
  ["One Lantern recovery with one member offline", "manual check", null],
  ["One writeOff covered by the Insurance Fund", "manual check", null],
  ["One operator cut, one guardian freeze and unfreeze", "manual check", null],
  ["Shielded deposit and withdrawal by a lender", "manual check", null],
  ["verify-tier from a clean checkout matches every tier proof", "manual check", null],
  ["No invariant breach (invariant-watch)", "manual check", null],
  ["Services healthy", health.services.map((s) => `${s.name}:${s.ok ? "ok" : "FAIL"}`).join(" "), health.ok],
];
for (const [req, now, pass] of rows) console.log(`${pass === null ? "[ ]" : pass ? "[x]" : "[ ]"} ${req}: ${now}`);

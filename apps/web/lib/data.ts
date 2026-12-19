// One data layer for pages and /api routes (R10): same shapes in dummy and live mode.
import "server-only";
import { fixtures, type System, type Price, type Asset, type Vault, type VaultPoint, type LeaseSummary, type LeaseDetail, type Batch, type Epoch, type ReelIn, type Candidates, type Health } from "@atreid/shared";

export const DATA_MODE: "dummy" | "live" = process.env.DATA_MODE === "live" ? "live" : "dummy";

/** Line filters. owner (a wallet address) lists only that wallet's Leases, Wrecks included. */
export type LineQuery = { sort?: string; tier?: number; q?: string; graveyard?: boolean; owner?: string };

export type DataSource = {
  system(): Promise<System>;
  prices(): Promise<Price[]>;
  assets(): Promise<Asset[]>;
  vault(): Promise<Vault>;
  vaultHistory(range: "7d" | "30d" | "90d"): Promise<VaultPoint[]>;
  line(q?: LineQuery): Promise<LeaseSummary[]>;
  lease(id: string): Promise<LeaseDetail | null>;
  batches(cursor?: string): Promise<Batch[]>;
  batch(id: string): Promise<Batch | null>;
  epochs(): Promise<Epoch[]>;
  reelIns(): Promise<ReelIn[]>;
  candidates(): Promise<Candidates>;
  graveyard(): Promise<LeaseSummary[]>;
  health(): Promise<Health>;
};

const SORTS: Record<string, (a: LeaseSummary, b: LeaseSummary) => number> = {
  score: (a, b) => b.tier - a.tier || b.scoreRange.localeCompare(a.scoreRange),
  band: (a, b) => ["slack", "taut", "strained", "snapped"].indexOf(a.band) - ["slack", "taut", "strained", "snapped"].indexOf(b.band),
  credit: (a, b) => Number(BigInt(b.debt) - BigInt(a.debt)),
  age: (a, b) => a.createdAt.localeCompare(b.createdAt),
  newest: (a, b) => b.createdAt.localeCompare(a.createdAt),
};

export function filterLine(all: LeaseSummary[], q: LineQuery = {}) {
  let r = all.filter((l) => q.graveyard || q.owner || !l.graveyardReason);
  if (q.tier !== undefined && !Number.isNaN(q.tier)) r = r.filter((l) => l.tier === q.tier);
  if (q.q) r = r.filter((l) => l.name.toLowerCase().includes(q.q!.toLowerCase()));
  return [...r].sort(SORTS[q.sort ?? "score"] ?? SORTS.score);
}

const dummy: DataSource = {
  system: async () => fixtures.system,
  prices: async () => fixtures.prices,
  assets: async () => fixtures.assets,
  vault: async () => fixtures.vault,
  vaultHistory: async (range) => fixtures.vaultHistory.slice(-({ "7d": 7, "30d": 30, "90d": 90 } as const)[range]),
  // Demo data has no wallets, so no Lease belongs to a connected address.
  line: async (q) => (q?.owner ? [] : filterLine(fixtures.line, q)),
  lease: async (id) => fixtures.leases[id] ?? null,
  batches: async (cursor) => {
    const all = [...fixtures.batches].reverse();
    const start = cursor ? all.findIndex((b) => b.batchId === cursor) + 1 : 0;
    return all.slice(start, start + 50);
  },
  batch: async (id) => fixtures.batches.find((b) => b.batchId === id) ?? null,
  epochs: async () => fixtures.epochs,
  reelIns: async () => fixtures.reelIns,
  candidates: async () => fixtures.candidates,
  graveyard: async () => fixtures.line.filter((l) => l.graveyardReason),
  health: async () => fixtures.health,
};

let liveSource: DataSource | undefined;
export async function data(): Promise<DataSource> {
  if (DATA_MODE === "dummy") return dummy;
  liveSource ??= (await import("./live")).createLiveSource();
  return liveSource;
}

export function ownerViewFor(name: string | undefined) {
  if (DATA_MODE !== "dummy" || !name) return null;
  return fixtures.privateViews[name] ?? null;
}

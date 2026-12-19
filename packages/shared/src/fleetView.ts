// Views for Evolving Fleet, Machine Treaties, Herd Immunity and Silent Unwind (docs/21): the same shape in dummy and
// live mode (R10), and the small rules the pages, the SDK and the tests share.
import { keccak256, toBytes } from "viem";
import { z } from "zod";
import { agentLayerFixtures } from "./agentLayer.js";
import { DEMO_NOW } from "./fixtures/index.js";
import type { Batch } from "./schemas.js";
import { stormWeek } from "./storm.js";

const BigStr = z.string().regex(/^\d+$/);
const Addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const Base = { available: z.boolean(), chainId: z.number(), address: Addr.nullable() };

// ---------- Evolving Fleet ----------

export const StrainSchema = z.object({
  agent: Addr, label: z.string().nullable(), leaseId: BigStr, leaseName: z.string(), parent: Addr.nullable(), generation: z.number(),
  stage: z.number(), passes: z.number(), budgetUsdg: BigStr,
  level: z.number().nullable(), // this week's storm level, null without a rating
  state: z.enum(["alive", "retired", "dead"]), // dead: cut, expired or lapsed, and nobody retired it yet
});
export type Strain = z.infer<typeof StrainSchema>;
export const FleetRowSchema = z.object({ id: BigStr, owner: Addr, seedUsdg: BigStr, ceilingUsdg: BigStr, strains: z.array(StrainSchema) });
export type FleetRow = z.infer<typeof FleetRowSchema>;
export const FleetViewSchema = z.object({ ...Base, week: z.number(), total: z.number(), fleets: z.array(FleetRowSchema) });
export type FleetView = z.infer<typeof FleetViewSchema>;

export const FLEET_STAGES = 5;
export const FLEET_PASSES = 2;

/** Strains in family order, each child under its parent. A strain whose parent is not shown comes first level. */
export function fleetTree(strains: Strain[]): { strain: Strain; depth: number }[] {
  const ids = new Set(strains.map((s) => s.agent.toLowerCase()));
  const under = (p: string | null, depth: number): { strain: Strain; depth: number }[] =>
    strains
      .filter((s) => (p === null ? !s.parent || !ids.has(s.parent.toLowerCase()) : s.parent?.toLowerCase() === p))
      .flatMap((s) => [{ strain: s, depth }, ...under(s.agent.toLowerCase(), depth + 1)]);
  return under(null, 0);
}
export const fleetBudgetSum = (f: FleetRow): bigint => f.strains.reduce((a, s) => a + BigInt(s.budgetUsdg), 0n);

// ---------- Machine Treaties ----------

export const TREATY_STATES = ["none", "offered", "signed", "withdrawn", "kept", "broken", "void", "ended"] as const;
const TreatySideSchema = z.object({ party: Addr, commitment: BigStr, bondUsdg: BigStr, kept: BigStr, wantsEnd: z.boolean() });
export const TreatyRowSchema = z.object({
  id: BigStr, state: z.enum(TREATY_STATES), periodSeconds: z.number(), periods: z.number(), offerUntil: z.string(), start: z.string().nullable(),
  brokenBy: z.number(), a: TreatySideSchema, b: TreatySideSchema,
});
export type TreatyRow = z.infer<typeof TreatyRowSchema>;
export const TreatyViewSchema = z.object({ ...Base, maxBondUsdg: BigStr, total: z.number(), treaties: z.array(TreatyRowSchema) });
export type TreatyView = z.infer<typeof TreatyViewSchema>;

export const TREATY_GRACE = 3600;
export type Mark = "kept" | "missed" | "open" | "ahead";
/** Each period of one side as the contract sees it at `now` (milliseconds). */
export function treatyMarks(t: TreatyRow, side: "a" | "b", now: number): Mark[] {
  const kept = BigInt(t[side].kept);
  const start = t.start ? Date.parse(t.start) : null;
  return Array.from({ length: t.periods }, (_, k) => {
    if ((kept >> BigInt(k)) & 1n) return "kept";
    if (start === null || now < start + k * t.periodSeconds * 1000) return "ahead";
    return now > start + ((k + 1) * t.periodSeconds + TREATY_GRACE) * 1000 ? "missed" : "open";
  });
}
/** True when `settle` would go through: a period was missed, or both kept every one. */
export function treatyDue(t: TreatyRow, now: number): boolean {
  if (t.state !== "signed") return false;
  const m = [...treatyMarks(t, "a", now), ...treatyMarks(t, "b", now)];
  return m.includes("missed") || m.every((x) => x === "kept");
}

// ---------- Herd Immunity ----------

const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
export const COMPONENT_KINDS = ["model", "prompt", "tool", "data"] as const;
export type Component = { kind: (typeof COMPONENT_KINDS)[number]; name: string };
/** The same component must give every owner the same fingerprint, so the name is trimmed and lowercased. */
export const fingerprint = (c: Component): bigint => {
  const name = c.name.trim().toLowerCase();
  if (!name) throw new Error("a component needs a name");
  return BigInt(keccak256(toBytes(`${c.kind}:${name}`))) % FIELD;
};

export const ThreatSchema = z.object({ fingerprint: BigStr, reports: z.number(), listed: z.boolean() });
export const HerdAgentSchema = z.object({ agent: Addr, label: z.string().nullable(), sealedAt: z.string(), provenAt: z.string().nullable(), immune: z.boolean() });
export const HerdViewSchema = z.object({
  ...Base, season: z.number(), endsAt: z.string(), maxThreats: z.number(), confirm: z.number(),
  threats: z.array(ThreatSchema), // listed first
  agents: z.array(HerdAgentSchema),
});
export type Threat = z.infer<typeof ThreatSchema>;
export type HerdView = z.infer<typeof HerdViewSchema>;
export const HERD_SEASON_SECONDS = 90 * 86_400;

// ---------- Silent Unwind ----------

/** The batch in which every order set off by a price epoch trades: floor(openedAt / 60) + 3. Same rule as the Helm. */
export const unwindBatch = (openedAt: number): number => Math.floor(openedAt / 60) + 3;

/**
 * How much of one asset's flow met inside the batch, in USDG units, from the settled clearing prices. Sellers and buyers
 * that met count on both sides. `pool` is what BatchSettler had to trade in the Uniswap pool.
 */
export function batchMeet(f: Batch["flows"][number]): { traded: bigint; pool: bigint } {
  const usdgIn = BigInt(f.usdgIn);
  const sold = (BigInt(f.assetIn) * BigInt(f.sellClearingWad)) / 10n ** 18n; // USDG the sellers got
  // Net buy: sellers were paid out of the buyers' USDG. Net sell: buyers' USDG plus what the pool paid.
  return sold <= usdgIn ? { traded: usdgIn + sold, pool: usdgIn - sold } : { traded: usdgIn + sold, pool: sold - usdgIn };
}
export const batchMeetAll = (b: Batch): { traded: bigint; pool: bigint } =>
  b.flows.map(batchMeet).reduce((a, x) => ({ traded: a.traded + x.traded, pool: a.pool + x.pool }), { traded: 0n, pool: 0n });

// ---------- Demo data ----------

const NOW = Date.parse(DEMO_NOW);
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW + days * DAY).toISOString();
const usd = (n: number) => String(BigInt(n) * 1_000_000n);
const demoAddr = (label: string) => `0x${keccak256(toBytes(`ATREID-DEMO-2026:${label}`)).slice(2, 42)}`;
const week = stormWeek(Math.floor(NOW / 1000));
const demoAgent = (name: string) => agentLayerFixtures.registry.agents.find((a) => a.label === name)!;

const strain = (name: string, leaseId: string, stage: number, seed: number, o: Partial<Strain> = {}): Strain => ({
  agent: demoAddr(`strain-${name}`), label: name, leaseId, leaseName: name, parent: null, generation: 1, stage, passes: 0, budgetUsdg: usd(seed * 2 ** stage), level: null, state: "alive", ...o,
});
const s1 = strain("Slack Tide", "1402", 3, 25, { level: 4, passes: 1 });
const s2 = strain("Slack Tide II", "1437", 2, 25, { parent: s1.agent, generation: 2, level: 3, passes: 1 });
const s3 = strain("Slack Tide III", "1466", 0, 25, { parent: s2.agent, generation: 3, level: 1, passes: 1 });
const s4 = strain("Slack Tide II-b", "1451", 0, 25, { parent: s1.agent, generation: 2, budgetUsdg: "0", state: "retired" });
const t1 = strain("Kelp", "1480", 1, 50, { level: 1 });

export const fleetFixture: FleetView = {
  available: true, chainId: 46630, address: null, week, total: 2,
  fleets: [
    { id: "2", owner: demoAddr("fleet-owner-2"), seedUsdg: usd(50), ceilingUsdg: usd(400), strains: [t1] },
    { id: "1", owner: demoAddr("fleet-owner-1"), seedUsdg: usd(25), ceilingUsdg: usd(500), strains: [s1, s2, s3, s4] },
  ],
};

const commitment = (label: string) => String(BigInt(keccak256(toBytes(label))) % FIELD);
const treatySide = (name: string, bond: number, kept: number): TreatyRow["a"] => ({ party: demoAddr(`treaty-${name}`), commitment: commitment(`terms-${name}`), bondUsdg: usd(bond), kept: String(kept), wantsEnd: false });
export const treatyFixture: TreatyView = {
  available: true, chainId: 46630, address: null, maxBondUsdg: usd(100), total: 4,
  treaties: [
    { id: "3", state: "offered", periodSeconds: 86_400, periods: 14, offerUntil: at(2), start: null, brokenBy: 0, a: treatySide("d1", 20, 0), b: treatySide("d2", 20, 0) },
    { id: "2", state: "signed", periodSeconds: 86_400, periods: 10, offerUntil: at(-3), start: at(-4.4), brokenBy: 0, a: treatySide("c1", 50, 0b11111), b: treatySide("c2", 80, 0b01111) },
    { id: "1", state: "broken", periodSeconds: 2 * 86_400, periods: 7, offerUntil: at(-12), start: at(-13), brokenBy: 2, a: treatySide("b1", 25, 0b111), b: treatySide("b2", 25, 0b011) },
    { id: "0", state: "kept", periodSeconds: 86_400, periods: 5, offerUntil: at(-20), start: at(-21), brokenBy: 0, a: treatySide("a1", 10, 0b11111), b: treatySide("a2", 10, 0b11111) },
  ],
};

const fp = (kind: Component["kind"], name: string) => fingerprint({ kind, name }).toString();
const season = Math.floor(NOW / 1000 / HERD_SEASON_SECONDS);
const herdAgent = (name: string, sealed: number, proven: number | null) => ({ agent: demoAgent(name).address, label: name, sealedAt: at(sealed), provenAt: proven === null ? null : at(proven), immune: proven !== null && proven > -3 });
export const herdFixture: HerdView = {
  available: true, chainId: 46630, address: null, season, endsAt: new Date((season + 1) * HERD_SEASON_SECONDS * 1000).toISOString(), maxThreats: 64, confirm: 2,
  threats: [
    { fingerprint: fp("tool", "demo-price-scraper 0.3"), reports: 3, listed: true },
    { fingerprint: fp("prompt", "demo-momentum-pack v2"), reports: 2, listed: true },
    { fingerprint: fp("data", "demo-rumor-feed"), reports: 1, listed: false },
  ],
  agents: [herdAgent("Gap Warden", -15, -1), herdAgent("Tide Keeper", -18, -2), herdAgent("Index Weaver", -12, -9), herdAgent("Mean Reverter", -6, null)],
};
/** Named in the demo so a visitor can try the check. */
export const HERD_DEMO_LISTED: Component = { kind: "tool", name: "demo-price-scraper 0.3" };

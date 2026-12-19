// Data for Evolving Fleet, Machine Treaties and Herd Immunity (docs/21). Same shapes in dummy and live mode (R10); live
// mode reads only contracts that ADDONS_JSON names. Silent Unwind needs no loader: it reads the settled batches.
import "server-only";
import type { Address } from "viem";
import {
  HERD_SEASON_SECONDS, TREATY_STATES, fleetAbi, fleetFixture, herdFixture, herdGuardAbi, stormDeskAbi, stormWeek, treatyDeskAbi, treatyFixture,
  type FleetRow, type FleetView, type HerdView, type Strain, type TreatyRow, type TreatyView,
} from "@atreid/shared";
import { DATA_MODE } from "@/lib/data";
import { CHAIN_ID } from "@/components/addons/data";
import { agentRegistryAbi } from "./abi";
import { MAX_ROWS, inChunks, iso, lineMap, liveAddr, newestIds, reader, scan } from "./data";
import { ZERO_ADDR } from "./lib";

const S = (v: unknown) => (v as bigint).toString();
const epoch0 = new Date(0).toISOString();

export async function fleets(): Promise<FleetView> {
  if (DATA_MODE === "dummy") return fleetFixture;
  const addr = liveAddr("Fleet");
  const week = stormWeek(Math.floor(Date.now() / 1000));
  const base: FleetView = { available: false, chainId: CHAIN_ID, address: null, week, total: 0, fleets: [] };
  if (!addr) return base;
  const r = reader(addr, fleetAbi);
  const [total, reg, desk, lines] = await Promise.all([r("fleetCount") as Promise<bigint>, r("registry") as Promise<Address>, r("storms") as Promise<Address>, lineMap()]);
  const registry = reader(reg, agentRegistryAbi), storms = reader(desk, stormDeskAbi);
  const one = async (agent: Address): Promise<Strain> => {
    const [s, stage, budget, a] = (await Promise.all([r("strain", [agent]), r("stageOf", [agent]), r("budgetOf", [agent]), registry("agent", [agent])])) as [
      { parent: Address; generation: number; passes: number; retired: boolean }, number, bigint, { leaseId: bigint },
    ];
    const rating = (await storms("rating", [a.leaseId])) as { level: number; week: bigint };
    const leaseId = a.leaseId.toString();
    return {
      agent, label: null, leaseId, leaseName: lines.get(leaseId)?.name ?? `Lease ${leaseId}`, parent: s.parent === ZERO_ADDR ? null : s.parent, generation: Number(s.generation),
      stage: Number(stage), passes: Number(s.passes), budgetUsdg: S(budget), level: Number(rating.week) === week ? Number(rating.level) : null,
      state: s.retired ? "retired" : budget === 0n ? "dead" : "alive",
    };
  };
  const ids = newestIds(total, 12).map((i) => i + 1n); // fleets count from 1
  const rows = await inChunks(ids, async (id): Promise<FleetRow> => {
    const [f, members] = (await Promise.all([r("fleet", [id]), r("membersOf", [id])])) as [{ owner: Address; seed: bigint; ceiling: bigint }, Address[]];
    return { id: id.toString(), owner: f.owner, seedUsdg: S(f.seed), ceilingUsdg: S(f.ceiling), strains: await inChunks([...members], one, 8) };
  }, 3);
  return { ...base, available: true, address: addr, total: Number(total), fleets: rows };
}

type RawSide = { party: Address; commitment: bigint; bond: bigint; kept: bigint; wantsEnd: boolean };
type RawTreaty = { state: number; period: number; periods: number; offerUntil: bigint; start: bigint; brokenBy: number; a: RawSide; b: RawSide };
const side = (x: RawSide): TreatyRow["a"] => ({ party: x.party, commitment: S(x.commitment), bondUsdg: S(x.bond), kept: S(x.kept), wantsEnd: x.wantsEnd });

export async function treaties(): Promise<TreatyView> {
  if (DATA_MODE === "dummy") return treatyFixture;
  const addr = liveAddr("TreatyDesk");
  const base: TreatyView = { available: false, chainId: CHAIN_ID, address: null, maxBondUsdg: "0", total: 0, treaties: [] };
  if (!addr) return base;
  const r = reader(addr, treatyDeskAbi);
  const [total, max] = (await Promise.all([r("treatyCount"), r("maxBond")])) as [bigint, bigint];
  const rows = await inChunks(newestIds(total), async (id): Promise<TreatyRow> => {
    const t = (await r("treaty", [id])) as RawTreaty;
    return {
      id: id.toString(), state: TREATY_STATES[t.state] ?? "none", periodSeconds: Number(t.period), periods: Number(t.periods), offerUntil: iso(t.offerUntil) ?? epoch0,
      start: iso(t.start), brokenBy: Number(t.brokenBy), a: side(t.a), b: side(t.b),
    };
  });
  return { ...base, available: true, address: addr, maxBondUsdg: S(max), total: Number(total), treaties: rows };
}

export async function herd(): Promise<HerdView> {
  if (DATA_MODE === "dummy") return herdFixture;
  const addr = liveAddr("HerdGuard");
  const base: HerdView = { ...herdFixture, available: false, chainId: CHAIN_ID, address: null, threats: [], agents: [] };
  if (!addr) return base;
  const r = reader(addr, herdGuardAbi);
  const season = (await r("seasonNow")) as bigint;
  const [listed, reported, sealed] = await Promise.all([r("threats", [season]) as Promise<readonly bigint[]>, scan(addr, herdGuardAbi, "Reported", { season }), scan(addr, herdGuardAbi, "Sealed")]);
  const count = new Map<string, number>(listed.map((f) => [f.toString(), 0]));
  for (const l of reported) count.set(S(l.args.fingerprint), Number(l.args.reports)); // events are in order, the last one counts
  const on = new Set(listed.map(String));
  const threats = [...count].map(([fingerprint, reports]) => ({ fingerprint, reports, listed: on.has(fingerprint) })).sort((a, b) => Number(b.listed) - Number(a.listed) || b.reports - a.reports).slice(0, 100);
  const agents = [...new Set(sealed.map((l) => l.args.agent as Address).reverse())].slice(0, MAX_ROWS);
  return {
    ...base, available: true, address: addr, season: Number(season), endsAt: new Date((Number(season) + 1) * HERD_SEASON_SECONDS * 1000).toISOString(), threats,
    agents: await inChunks(agents, async (agent) => {
      const [m, immune] = (await Promise.all([r("manifest", [agent]), r("isImmune", [agent])])) as [{ sealedAt: bigint; provenAt: bigint }, boolean];
      return { agent, label: null, sealedAt: iso(m.sealedAt) ?? epoch0, provenAt: iso(m.provenAt), immune };
    }),
  };
}

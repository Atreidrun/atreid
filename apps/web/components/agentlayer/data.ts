// Data for the agent layer pages (docs/19). Same shapes in dummy and live mode (R10). Dummy mode returns the demo
// fixtures. Live mode reads the contracts only when AGENT_LAYER=live and ADDONS_JSON names them
// ({"AgentRegistry":"0x...","PilotDesk":"0x...",...,"AgentLayerFromBlock":123}); event scans start at that block.
// Anywhere else the pages show the explanation only, with the "Soon" mark.
import "server-only";
import type { Address, Hex } from "viem";
import {
  agentLayerFixtures as F,
  type AgentRow, type RegistryView, type PilotView, type PilotRow, type Appointment, type OrdersView, type Slip, type OrderLease,
  type HandshakeView, type LogbookView, type BookRow, type LogEntry, type LeaseSummary,
  stormDeskAbi, stormFixture, stormCurrent, STORM_WEEK_SECONDS, type StormView, type StormRating,
} from "@atreid/shared";
import { data, DATA_MODE } from "@/lib/data";
import { rpc, CHAIN_ID } from "@/components/addons/data";
import { panelConfig } from "@/components/addons/shell";
import type { AddonCfg } from "@/components/addons/wallet";
import { agentRegistryAbi, pilotDeskAbi, standingOrdersAbi, handshakeRosterAbi, logbookAbi } from "./abi";
import { statusFrom, orderLeases, ZERO32, ZERO_ADDR } from "./lib";
import { agentLayerConfig, agentLayerMode, type AgentLayerName } from "./mode";

export { agentLayerConfig, agentLayerMode, AGENT_LAYER_NAMES, type AgentLayerMode, type AgentLayerName } from "./mode";

/** A module's contract for live reads: live data mode, the agent layer live, and the contract named. */
export function liveAddr(name: AgentLayerName): Address | null {
  if (DATA_MODE !== "live" || agentLayerMode() !== "live") return null;
  return agentLayerConfig().addresses[name] ?? null;
}

/** Wallet settings for the owner actions, or null (demo data, soon mode, or the module is not here). */
export async function agentPanel(available: boolean): Promise<AddonCfg | null> {
  return DATA_MODE === "live" && agentLayerMode() === "live" ? panelConfig(available) : null;
}

// ---------- reading ----------

/** At most this many agents, pilots, orders or books are read, newest first, so a busy contract can't stall a page. */
export const MAX_ROWS = 40;
const MAX_TREE = 120;
const MAX_SLIPS = 120;
const MAX_ENTRIES = 500;
const SPAN = 9_000_000n; // the RPC refuses getLogs over 10M blocks
export const iso = (t: unknown) => (Number(t) ? new Date(Number(t) * 1000).toISOString() : null);
const S = (v: unknown) => (v as bigint).toString();

type Read = (functionName: string, args?: unknown[]) => Promise<unknown>;
export const reader = (address: Address, abi: unknown): Read => (functionName, args = []) =>
  rpc().readContract({ address, abi: abi as never, functionName: functionName as never, args: args as never });

export const newestIds = (count: bigint, max = MAX_ROWS) => {
  const n = Number(count);
  return Array.from({ length: Math.min(n, max) }, (_, i) => BigInt(n - 1 - i));
};

export async function inChunks<T, R>(xs: T[], f: (x: T) => Promise<R>, size = 20): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < xs.length; i += size) out.push(...(await Promise.all(xs.slice(i, i + size).map(f))));
  return out;
}

type RawLog = { args: Record<string, unknown>; blockNumber: bigint | null; logIndex: number | null; transactionHash: Hex | null };

/** Every log of one event from AgentLayerFromBlock to the head, in windows the RPC accepts. */
export async function scan(address: Address, abi: readonly unknown[], eventName: string, args?: Record<string, unknown>): Promise<RawLog[]> {
  const event = abi.find((x) => (x as { type: string; name?: string }).type === "event" && (x as { name?: string }).name === eventName);
  if (!event) throw new Error(`No event ${eventName}`);
  const c = rpc();
  const head = await c.getBlockNumber();
  const out: RawLog[] = [];
  for (let from = agentLayerConfig().fromBlock; from <= head; from += SPAN) {
    const to = from + SPAN - 1n < head ? from + SPAN - 1n : head;
    const logs = await c.getLogs({ address, event: event as never, args: args as never, fromBlock: from, toBlock: to });
    out.push(...(logs as unknown as RawLog[]));
  }
  return out.sort((a, b) => Number((a.blockNumber ?? 0n) - (b.blockNumber ?? 0n)) || (a.logIndex ?? 0) - (b.logIndex ?? 0));
}

export async function lineMap(): Promise<Map<string, LeaseSummary>> {
  const d = await data();
  return new Map((await d.line({ graveyard: true })).map((l) => [l.leaseId, l]));
}

// ---------- AgentRegistry ----------

type RawAgent = {
  owner: Address; parent: Address; leaseId: bigint; handshakeKeyHash: bigint; erc8004Id: bigint; assetMask: bigint; maxOrderUsdg: bigint;
  expiresAt: bigint; registeredAt: bigint; cutAt: bigint; policyHash: Hex; card: string;
};

export async function registry(): Promise<RegistryView> {
  if (DATA_MODE === "dummy") return F.registry;
  const addr = liveAddr("AgentRegistry");
  const base: RegistryView = { ...F.registry, available: false, chainId: CHAIN_ID, address: null, enforcer: null, registered: 0, cut: 0, agents: [] };
  if (!addr) return base;
  const r = reader(addr, agentRegistryAbi);
  const lines = await lineMap();
  const count = (await r("agentCount")) as bigint;
  const rows = new Map<string, AgentRow>();
  const load = async (a: Address): Promise<AgentRow | null> => {
    const k = a.toLowerCase();
    if (rows.has(k) || rows.size >= MAX_TREE) return null;
    const [raw, st] = await Promise.all([r("agent", [a]), r("statusOf", [a])]);
    const x = raw as RawAgent;
    const leaseId = x.leaseId.toString();
    const row: AgentRow = {
      address: a, owner: x.owner, parent: x.parent === ZERO_ADDR ? null : x.parent, depth: 1, label: null,
      leaseId, leaseName: leaseId === "0" ? null : (lines.get(leaseId)?.name ?? `Lease ${leaseId}`),
      status: statusFrom(st as number), handshakeKey: x.handshakeKeyHash !== 0n, erc8004Id: S(x.erc8004Id), assetMask: S(x.assetMask),
      maxOrderUsdg: S(x.maxOrderUsdg), expiresAt: iso(x.expiresAt), registeredAt: iso(x.registeredAt) ?? new Date(0).toISOString(), cutAt: iso(x.cutAt),
      policyHash: x.policyHash === ZERO32 ? null : x.policyHash, card: x.card,
    };
    rows.set(k, row);
    return row;
  };
  let frontier = (await inChunks(await Promise.all(newestIds(count).map((i) => r("agentAt", [i]) as Promise<Address>)), load)).filter((x): x is AgentRow => !!x);
  // Parents of the compartments shown (two levels at most), then every compartment under the agents shown, so each tree is whole.
  for (let i = 0; i < 2; i++) {
    const parents = [...rows.values()].map((x) => x.parent).filter((p): p is string => !!p && !rows.has(p.toLowerCase()));
    await inChunks([...new Set(parents)] as Address[], load);
  }
  frontier = [...rows.values()];
  for (let depth = 0; depth < 3 && frontier.length; depth++) {
    const kids = (await inChunks(frontier, (a) => r("childrenOf", [a.address]) as Promise<Address[]>)).flat();
    frontier = (await inChunks(kids, load)).filter((x): x is AgentRow => !!x);
  }
  const depthOf = (a: AgentRow, n = 0): number => (a.parent && n < 3 ? 1 + depthOf(rows.get(a.parent.toLowerCase()) ?? { ...a, parent: null }, n + 1) : 1);
  const agents = [...rows.values()].map((a) => ({ ...a, depth: depthOf(a) })).sort((a, b) => b.registeredAt.localeCompare(a.registeredAt));
  let cut = agents.filter((a) => a.cutAt).length;
  try {
    cut = new Set((await scan(addr, agentRegistryAbi, "AgentCut")).map((l) => String(l.args.agent).toLowerCase())).size;
  } catch {
    // The count falls back to the cut agents read above.
  }
  return { ...base, available: true, address: addr, enforcer: agentLayerConfig().addresses.CutEnforcer ?? null, registered: Number(count), cut, agents };
}

// ---------- PilotDesk ----------

type RawPilot = { bond: bigint; feeUsdg: bigint; exitAt: bigint; active: boolean; cosigns: bigint; claimsLost: bigint; earned: bigint; meta: string };
type RawPolicy = { pilot: Address; pilotAboveUsdg: bigint; pilotInPreClose: boolean; pilotWhenClosed: boolean; maxOrderUsdg: bigint; assetMask: bigint; slashUsdg: bigint; budget: bigint; settledNonce: bigint };

export async function pilots(): Promise<PilotView> {
  if (DATA_MODE === "dummy") return F.pilots;
  const addr = liveAddr("PilotDesk");
  // minBond and maxBudget are the testnet constructor values in docs/19 section 7; the contract enforces them either way.
  const base: PilotView = { ...F.pilots, available: false, chainId: CHAIN_ID, address: null, pilots: [], appointments: [] };
  if (!addr) return base;
  const r = reader(addr, pilotDeskAbi);
  const count = (await r("pilotCount")) as bigint;
  const list = await inChunks(newestIds(count), (i) => r("pilotAt", [i]) as Promise<Address>);
  const rows: PilotRow[] = await inChunks(list, async (a) => {
    const p = (await r("pilot", [a])) as RawPilot;
    return { address: a, meta: p.meta, bond: S(p.bond), feeUsdg: S(p.feeUsdg), active: p.active, exitAt: iso(p.exitAt), cosigns: Number(p.cosigns), claimsLost: Number(p.claimsLost), earned: S(p.earned) };
  });
  // Appointed minus Dismissed, newest first; the policy read confirms each one.
  const current = new Map<string, Address>();
  try {
    const logs = [...(await scan(addr, pilotDeskAbi, "Appointed")).map((l) => ({ ...l, kind: "a" })), ...(await scan(addr, pilotDeskAbi, "Dismissed")).map((l) => ({ ...l, kind: "d" }))]
      .sort((a, b) => Number((a.blockNumber ?? 0n) - (b.blockNumber ?? 0n)) || (a.logIndex ?? 0) - (b.logIndex ?? 0));
    for (const l of logs) {
      const agent = String(l.args.agent) as Address;
      if (l.kind === "a") current.set(agent.toLowerCase(), agent);
      else current.delete(agent.toLowerCase());
    }
  } catch {
    // Without logs no appointment is listed; pilots still show.
  }
  const reg = agentLayerConfig().addresses.AgentRegistry;
  const lines = await lineMap();
  const appointments = (await inChunks([...current.values()].slice(-MAX_ROWS).reverse(), async (agent): Promise<Appointment | null> => {
    const p = (await r("policy", [agent])) as RawPolicy;
    if (p.pilot === ZERO_ADDR) return null;
    const leaseId = reg ? ((await rpc().readContract({ address: reg, abi: agentRegistryAbi, functionName: "agent", args: [agent] })) as RawAgent).leaseId.toString() : "0";
    return {
      agent, agentLabel: null, leaseId, leaseName: leaseId === "0" ? null : (lines.get(leaseId)?.name ?? `Lease ${leaseId}`), pilot: p.pilot,
      pilotAboveUsdg: S(p.pilotAboveUsdg), pilotInPreClose: p.pilotInPreClose, pilotWhenClosed: p.pilotWhenClosed, maxOrderUsdg: S(p.maxOrderUsdg),
      assetMask: S(p.assetMask), slashUsdg: S(p.slashUsdg), budget: S(p.budget), settledNonce: Number(p.settledNonce),
    };
  })).filter((x): x is Appointment => !!x);
  return { ...base, available: true, address: addr, pilots: rows, appointments };
}

// ---------- StandingOrders ----------

type RawSlip = { leaseId: bigint; orderHash: Hex; armedAt: bigint; expiresAt: bigint; state: number; firedAt: bigint; epoch: bigint; revealed: boolean };
type RawOrder = { leaseId: bigint; slot: number; kind: number; triggerWad: bigint; tideState: number; actionBps: number; reduce: boolean; expiresAt: bigint; salt: bigint };
const KINDS = ["price_below", "price_above", "tide"] as const;

export async function orders(): Promise<OrdersView> {
  if (DATA_MODE === "dummy") return F.orders;
  const addr = liveAddr("StandingOrders");
  const base: OrdersView = { ...F.orders, available: false, chainId: CHAIN_ID, address: null, leases: [], slips: [] };
  if (!addr) return base;
  const r = reader(addr, standingOrdersAbi);
  const lines = await lineMap();
  const now = Date.now();
  const revealed = new Map<string, RawOrder>();
  try {
    for (const l of await scan(addr, standingOrdersAbi, "Revealed")) revealed.set(S(l.args.id), l.args.order as RawOrder);
  } catch {
    // Revealed orders stay unlisted; the fires still show.
  }
  const count = (await r("slipCount")) as bigint;
  // Slip ids run from 0 to slipCount - 1; StandingOrders reverts (UnknownSlip) on any id past that.
  const raw = await inChunks(newestIds(count, MAX_SLIPS), async (id) => ({ id, s: (await r("slip", [id])) as RawSlip }));
  const slips: Slip[] = raw
    .filter(({ s }) => s.state !== 0)
    .map(({ id, s }) => {
      const leaseId = s.leaseId.toString();
      const o = s.revealed ? revealed.get(id.toString()) : undefined;
      const state = s.state === 1 ? (Number(s.expiresAt) * 1000 < now ? "expired" : "armed") : s.state === 2 ? "fired" : "cancelled";
      return {
        id: id.toString(), leaseId, leaseName: lines.get(leaseId)?.name ?? `Lease ${leaseId}`, orderHash: s.orderHash, state,
        armedAt: iso(s.armedAt) ?? new Date(0).toISOString(), expiresAt: iso(s.expiresAt) ?? new Date(0).toISOString(), firedAt: iso(s.firedAt),
        epoch: s.state === 2 ? Number(s.epoch) : null, revealed: s.revealed,
        order: o ? { slot: Number(o.slot), kind: KINDS[Number(o.kind)] ?? "price_below", triggerWad: S(o.triggerWad), tideState: Number(o.tideState), actionBps: Number(o.actionBps), reduce: o.reduce, expiresAt: iso(o.expiresAt) ?? new Date(0).toISOString() } : null,
      } satisfies Slip;
    });
  return { ...base, available: true, address: addr, leases: orderLeases(slips), slips };
}

// ---------- Proof Handshake ----------

export async function handshake(): Promise<HandshakeView> {
  if (DATA_MODE === "dummy") return F.handshake;
  const addr = liveAddr("HandshakeRoster");
  const cfg = agentLayerConfig().addresses;
  const base: HandshakeView = { ...F.handshake, available: false, chainId: CHAIN_ID, address: null, gate: null, verifier: null, epoch: 0, sizeNow: 0, sizeLast: 0, rootNow: "0", rootLast: "0", recent: [], sample: null };
  if (!addr) return base;
  const r = reader(addr, handshakeRosterAbi);
  const e = (await r("epochNow")) as bigint;
  const epochs = Array.from({ length: 24 }, (_, i) => e - 23n + BigInt(i)).filter((x) => x >= 0n);
  const [sizes, rootNow, rootLast] = await Promise.all([inChunks(epochs, (x) => r("sizeOf", [x]) as Promise<bigint>), r("rootOf", [e]), e > 0n ? r("rootOf", [e - 1n]) : 0n]);
  const recent = epochs.map((x, i) => ({ epoch: Number(x), size: Number(sizes[i]) }));
  return {
    ...base, available: true, address: addr, gate: cfg.HandshakeGate ?? null, verifier: cfg.HandshakeVerifier ?? null, epoch: Number(e),
    sizeNow: recent.at(-1)?.size ?? 0, sizeLast: recent.at(-2)?.size ?? 0, rootNow: S(rootNow), rootLast: S(rootLast), recent,
  };
}

// ---------- Logbook ----------

type RawBook = { keyCommit: Hex; head: Hex; count: bigint; firstPostAt: bigint; lastPostAt: bigint; openedAt: bigint; keyMismatch: boolean; logKey: Hex };

export async function logbook(): Promise<LogbookView> {
  if (DATA_MODE === "dummy") return F.logbook;
  const addr = liveAddr("Logbook");
  const base: LogbookView = { ...F.logbook, available: false, chainId: CHAIN_ID, address: null, fromBlock: agentLayerConfig().fromBlock.toString(), books: [] };
  if (!addr) return base;
  const r = reader(addr, logbookAbi);
  const lines = await lineMap();
  const count = (await r("bookCount")) as bigint;
  const leases = await inChunks(newestIds(count, 60), (i) => r("bookAt", [i]) as Promise<bigint>);
  const books: BookRow[] = await inChunks(leases, async (id) => {
    const b = (await r("book", [id])) as RawBook;
    const leaseId = id.toString();
    const l = lines.get(leaseId);
    return {
      leaseId, leaseName: l?.name ?? `Lease ${leaseId}`, leaseStatus: l?.status ?? "unknown",
      keyCommit: b.keyCommit === ZERO32 ? null : b.keyCommit, head: b.head, count: Number(b.count),
      firstPostAt: iso(b.firstPostAt), lastPostAt: iso(b.lastPostAt), openedAt: iso(b.openedAt),
      // The book does not record who opened it; the page shows the opening time only.
      openedBy: null, keyMismatch: b.keyMismatch, logKey: b.logKey === ZERO32 ? null : b.logKey,
    };
  });
  books.sort((a, b) => (b.lastPostAt ?? "").localeCompare(a.lastPostAt ?? ""));
  return { ...base, available: true, address: addr, books };
}

/** A book's entries, oldest first (the newest 500 at most). Ciphertext only: decryption happens in the browser. */
export async function logEntries(leaseId: bigint): Promise<LogEntry[]> {
  if (DATA_MODE === "dummy") return F.entries[leaseId.toString()] ?? [];
  const addr = liveAddr("Logbook");
  if (!addr) return [];
  const logs = await scan(addr, logbookAbi, "Entry", { leaseId });
  return logs.slice(-MAX_ENTRIES).map((l) => ({
    leaseId: leaseId.toString(), index: Number(l.args.index), writer: String(l.args.writer), at: iso(l.args.at) ?? new Date(0).toISOString(),
    entry: String(l.args.entry), tx: l.transactionHash,
  }));
}

/** Every entry of one book from index 0, for building a replay case. Live mode only. */
export async function logbookScan(leaseId: bigint): Promise<{ index: bigint; at: bigint; entry: Hex }[]> {
  const addr = liveAddr("Logbook");
  if (!addr) return [];
  return (await scan(addr, logbookAbi, "Entry", { leaseId })).map((l) => ({ index: BigInt(String(l.args.index)), at: BigInt(String(l.args.at)), entry: l.args.entry as Hex }));
}

// ---------- StormDesk ----------

type RawRating = { level: number; week: bigint; epoch: bigint; provenAt: bigint; commitment: bigint };

export async function storms(): Promise<StormView> {
  if (DATA_MODE === "dummy") return stormFixture;
  const addr = liveAddr("StormDesk");
  const base: StormView = { ...stormFixture, available: false, chainId: CHAIN_ID, address: null, finalized: false, submitted: 0, storms: [], ratings: [] };
  if (!addr) return base;
  const r = reader(addr, stormDeskAbi);
  const week = (await r("weekNow")) as bigint;
  const [fee, hash, cat, next, listed] = await Promise.all([r("fee"), r("catalogueHash", [week]), r("catalogue", [week]), r("submissions", [week + 1n]), assetSlots()]);
  const [drops, authors, scores] = cat as readonly [readonly (readonly number[])[], readonly Address[], readonly bigint[]];
  const finalized = (hash as bigint) !== 0n;
  const list = finalized ? await Promise.all(drops.map(async (d, index) => {
    const pilot = authors[index]! === ZERO_ADDR ? null : authors[index]!;
    return { index, pilot, dropBps: d.map(Number), scoreBps: Number(scores[index]), pilotScoreBps: pilot ? Number(await r("pilotScore", [pilot])) : 0 };
  })) : [];
  return {
    ...base, available: true, address: addr, week: Number(week), endsAt: new Date((Number(week) + 1) * STORM_WEEK_SECONDS * 1000).toISOString(), finalized,
    feeUsdg: S(fee), submitted: (next as unknown[]).length, listed: listed.length, storms: list, ratings: await ratings(addr),
  };
}

/** The last rating of every rated Lease, newest first. The contract keeps one per Lease. */
async function ratings(addr: Address): Promise<StormRating[]> {
  const ids = [...new Set((await scan(addr, stormDeskAbi, "Rated")).map((l) => S(l.args.leaseId)).reverse())].slice(0, MAX_ROWS);
  if (!ids.length) return [];
  const lines = await lineMap();
  return inChunks(ids, async (leaseId) => {
    const x = (await reader(addr, stormDeskAbi)("rating", [BigInt(leaseId)])) as RawRating;
    const l = lines.get(leaseId);
    return { leaseId, leaseName: l?.name ?? `Lease ${leaseId}`, level: Number(x.level), week: Number(x.week), provenAt: iso(x.provenAt) ?? new Date(0).toISOString(), lapsed: !!l && (l.status === "lapsed" || l.status === "revealed") };
  });
}

/** Ratings that count right now, by Lease ID, for The Line and the agent page. Never breaks those pages. */
export async function currentStormRatings(now: number): Promise<Record<string, StormRating>> {
  const addr = liveAddr("StormDesk");
  const all = DATA_MODE === "dummy" ? stormFixture.ratings : addr ? await ratings(addr).catch(() => []) : [];
  return Object.fromEntries(all.filter((x) => stormCurrent(x, now)).map((x) => [x.leaseId, x]));
}

/** Listed assets for masks and pickers (slot 0 is USDG). */
export async function assetSlots(): Promise<{ slot: number; ticker: string }[]> {
  const d = await data();
  return (await d.assets()).map((a) => ({ slot: a.slot, ticker: a.ticker })).sort((a, b) => a.slot - b.slot);
}

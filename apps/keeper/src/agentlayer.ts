// Agent layer housekeeping (docs/19 section 9), testnet only. Open calls that anyone may make, simulated first:
//   HandshakeRoster: enroll every eligible agent once per hour, so presentations have a crowd to hide in.
//   Logbook: open the logbook of a Lease whose veil was lifted by a lapse (or flag a key mismatch).
//   StormDesk: fix this week's storms once, so Leases can be rated, and score last week's Pilot storms against the
//   prices that came (docs/20 section 2).
//   Fleet: count this week's storm rating of every strain, and retire strains whose agent or Lease is gone (docs/21).
//   TreatyDesk: settle treaties that were kept to the end or where a side missed a period (docs/21).
import { STORM_WEEK_SECONDS, stormScoreBps } from "@atreid/shared";
import { parseAbi, type Address, type Hex, type PublicClient } from "viem";

type Send = (address: Address, abi: unknown, functionName: string, args?: unknown[]) => Promise<Hex>;
export type AgentLayerAddrs = Partial<Record<"AgentRegistry" | "HandshakeRoster" | "Logbook" | "StormDesk" | "Fleet" | "TreatyDesk", Address>>;
export type AgentLayerCtx = { pub: PublicClient; send: Send; A: Record<string, Address>; addrs: AgentLayerAddrs; account: Address; log: (o: object) => void };

const registryAbi = parseAbi([
  "function agentCount() view returns (uint256)",
  "function agentAt(uint256 i) view returns (address)",
  "function statusOf(address agent) view returns (uint8)",
  "function agent(address a) view returns ((address owner, address parent, uint256 leaseId, uint256 handshakeKeyHash, uint256 erc8004Id, uint256 assetMask, uint128 maxOrderUsdg, uint64 expiresAt, uint64 registeredAt, uint64 cutAt, bytes32 policyHash, string card))",
]);
const rosterAbi = parseAbi([
  "function epochNow() view returns (uint64)",
  "function enrolled(uint64 epoch, address agent) view returns (bool)",
  "function enroll(address agent) returns (uint256 index, uint256 root)",
]);
const logbookAbi = parseAbi([
  "function bookCount() view returns (uint256)",
  "function bookAt(uint256 i) view returns (uint256)",
  "function book(uint256 leaseId) view returns ((bytes32 keyCommit, bytes32 head, uint64 count, uint64 firstPostAt, uint64 lastPostAt, uint64 openedAt, bool keyMismatch, bytes32 logKey))",
  "function openFromVeil(uint256 leaseId)",
]);
const leasesAbi = parseAbi(["function lease(uint256 id) view returns ((uint8 status, address owner, uint256 ownerKeyHash, uint256 leaseKeyHash, uint256 viewKeyHash, bytes32 escapeHash, uint64 lastProof, uint64 lastProofEpoch, bool revealed, uint256 leaseSecret, uint256 viewKey))"]);

const stormAbi = parseAbi([
  "function weekNow() view returns (uint64)",
  "function catalogueHash(uint64 week) view returns (uint256)",
  "function finalize(uint64 week)",
  "function catalogue(uint64 week) view returns (uint16[32][4] storms, address[4] authors, uint256[4] scores)",
  "function scoreStorm(uint64 week, uint8 index, uint64 firstEpoch, uint64 laterEpoch)",
]);

const epochsAbi = parseAbi([
  "function count() view returns (uint256)",
  "function epoch(uint256 id) view returns ((uint64 openedAt, uint8 sessionState, bool closedAfterGrace, uint128[32] prices))",
]);
const fleetAbi = parseAbi([
  "function fleetCount() view returns (uint256)",
  "function membersOf(uint256 fleetId) view returns (address[])",
  "function strain(address agent) view returns ((uint256 fleetId, address parent, uint8 generation, uint8 stage, uint8 passes, uint64 lastWeek, bool retired, bytes32 genome))",
  "function record(address agent)",
  "function retire(address agent)",
]);
const treatyAbi = parseAbi(["function treatyCount() view returns (uint256)", "function settle(uint256 id)"]);
const MAX_TREATIES = 500n;
/** Treaties in a final state: withdrawn, kept, broken, void or ended. */
const closedTreaties = new Set<string>();
const treatyStateAbi = parseAbi([
  "struct Side { address party; uint256 commitment; uint128 bond; uint64 kept; bool wantsEnd; }",
  "struct Treaty { uint8 state; uint32 period; uint8 periods; uint64 offerUntil; uint64 start; uint8 brokenBy; Side a; Side b; }",
  "function treaty(uint256 id) view returns (Treaty)",
]);

/** Weeks with nothing left to score. A finished week never changes, so a week stays here; a failed send keeps it out. */
const scoredWeeks = new Set<bigint>();

export const AGENT_LAYER_CHAINS = new Set([46630]);
const MAX_AGENTS = 500n;
const ACTIVE = 1;

async function trySend(c: AgentLayerCtx, address: Address, abi: unknown, fn: string, args: unknown[]): Promise<Hex | null> {
  try {
    await c.pub.simulateContract({ address, abi: abi as never, functionName: fn as never, args: args as never, account: c.account });
  } catch {
    return null;
  }
  const tx = await c.send(address, abi, fn, args);
  await c.pub.waitForTransactionReceipt({ hash: tx });
  return tx;
}

type Read = <T>(address: Address, abi: unknown, functionName: string, args?: unknown[]) => Promise<T>;
type WeekEpoch = { id: bigint; prices: readonly bigint[] };

/** Every price epoch opened in a week, oldest first. */
async function weekEpochs(read: Read, at: Address, week: bigint): Promise<WeekEpoch[]> {
  const start = week * BigInt(STORM_WEEK_SECONDS), end = start + BigInt(STORM_WEEK_SECONDS);
  const out: WeekEpoch[] = [];
  for (let id = (await read<bigint>(at, epochsAbi, "count")) - 1n; id >= 0n; id--) {
    const e = await read<{ openedAt: bigint; prices: readonly bigint[] }>(at, epochsAbi, "epoch", [id]);
    if (e.openedAt < start) break;
    if (e.openedAt < end) out.unshift({ id, prices: e.prices });
  }
  return out;
}

/** Sends the epoch of a finished week that scores each Pilot storm best. The contract keeps the best score only. */
async function scoreWeek(c: AgentLayerCtx, read: Read, desk: Address, week: bigint): Promise<{ done: string[]; ok: boolean }> {
  const [storms, authors, scores] = await read<readonly [readonly (readonly number[])[], readonly Address[], readonly bigint[]]>(desk, stormAbi, "catalogue", [week]);
  const places = [2, 3].filter((i) => !/^0x0+$/.test(authors[i]!));
  const epochs = places.length ? await weekEpochs(read, c.A.PriceEpochs!, week) : [];
  const done: string[] = [];
  let ok = true;
  for (const i of places) {
    const drops = storms[i]!.map(BigInt);
    let best = scores[i]!, at: bigint | null = null;
    for (const e of epochs.slice(1)) {
      const s = stormScoreBps(drops, epochs[0]!.prices, e.prices);
      if (s !== null && s > best) [best, at] = [s, e.id];
    }
    if (at === null) continue;
    if (await trySend(c, desk, stormAbi, "scoreStorm", [week, i, epochs[0]!.id, at])) done.push(`storm ${i} of week ${week} scored ${best}`);
    else ok = false;
  }
  return { done, ok };
}

export async function agentLayerJob(c: AgentLayerCtx): Promise<string> {
  if (!AGENT_LAYER_CHAINS.has(await c.pub.getChainId())) return "refused: not testnet";
  const done: string[] = [];
  const read = <T>(address: Address, abi: unknown, functionName: string, args: unknown[] = []) =>
    c.pub.readContract({ address, abi: abi as never, functionName: functionName as never, args: args as never }) as Promise<T>;

  const reg = c.addrs.AgentRegistry;
  const roster = c.addrs.HandshakeRoster;
  if (reg && roster) {
    const n = await read<bigint>(reg, registryAbi, "agentCount");
    const epoch = await read<bigint>(roster, rosterAbi, "epochNow");
    let enrolled = 0;
    for (let i = 0n; i < n && i < MAX_AGENTS; i++) {
      const agent = await read<Address>(reg, registryAbi, "agentAt", [i]);
      if (Number(await read<number>(reg, registryAbi, "statusOf", [agent])) !== ACTIVE) continue;
      const rec = await read<{ parent: Address; leaseId: bigint; handshakeKeyHash: bigint }>(reg, registryAbi, "agent", [agent]);
      if (rec.leaseId === 0n || rec.handshakeKeyHash === 0n || rec.parent !== "0x0000000000000000000000000000000000000000") continue;
      if (await read<boolean>(roster, rosterAbi, "enrolled", [epoch, agent])) continue;
      if (await trySend(c, roster, rosterAbi, "enroll", [agent])) enrolled++;
    }
    done.push(`roster ${epoch}: +${enrolled}`);
  }

  const lb = c.addrs.Logbook;
  if (lb && c.A.LeaseRegistry) {
    const n = await read<bigint>(lb, logbookAbi, "bookCount");
    for (let i = 0n; i < n && i < MAX_AGENTS; i++) {
      const leaseId = await read<bigint>(lb, logbookAbi, "bookAt", [i]);
      const b = await read<{ openedAt: bigint; keyMismatch: boolean }>(lb, logbookAbi, "book", [leaseId]);
      if (b.openedAt !== 0n || b.keyMismatch) continue;
      const l = await read<{ revealed: boolean }>(c.A.LeaseRegistry, leasesAbi, "lease", [leaseId]);
      if (!l.revealed) continue;
      if (await trySend(c, lb, logbookAbi, "openFromVeil", [leaseId])) done.push(`logbook ${leaseId} opened`);
    }
  }
  const desk = c.addrs.StormDesk;
  if (desk) {
    const week = await read<bigint>(desk, stormAbi, "weekNow");
    if ((await read<bigint>(desk, stormAbi, "catalogueHash", [week])) === 0n && (await trySend(c, desk, stormAbi, "finalize", [week]))) done.push(`storms of week ${week} fixed`);
    const last = week - 1n;
    if (c.A.PriceEpochs && !scoredWeeks.has(last)) {
      const scored = await scoreWeek(c, read, desk, last);
      done.push(...scored.done);
      if (scored.ok) scoredWeeks.add(last);
    }
  }
  const fleet = c.addrs.Fleet;
  if (fleet) {
    // Both calls are simulated first, so a strain without a rating this week, or one that is fine, costs nothing.
    let recorded = 0, retired = 0;
    const n = await read<bigint>(fleet, fleetAbi, "fleetCount");
    for (let i = 1n; i <= n && i <= MAX_AGENTS; i++) {
      for (const agent of await read<readonly Address[]>(fleet, fleetAbi, "membersOf", [i])) {
        if ((await read<{ retired: boolean }>(fleet, fleetAbi, "strain", [agent])).retired) continue;
        if (await trySend(c, fleet, fleetAbi, "record", [agent])) recorded++;
        else if (await trySend(c, fleet, fleetAbi, "retire", [agent])) retired++;
      }
    }
    if (recorded || retired) done.push(`fleet: ${recorded} recorded, ${retired} retired`);
  }

  const treaties = c.addrs.TreatyDesk;
  if (treaties) {
    const n = await read<bigint>(treaties, treatyAbi, "treatyCount");
    for (let i = n > MAX_TREATIES ? n - MAX_TREATIES : 0n; i < n; i++) {
      const key = `${treaties}:${i}`;
      if (closedTreaties.has(key)) continue;
      const { state } = await read<{ state: number }>(treaties, treatyStateAbi, "treaty", [i]);
      if (state > 2) closedTreaties.add(key);
      else if (state === 2 && (await trySend(c, treaties, treatyAbi, "settle", [i]))) done.push(`treaty ${i} settled`);
    }
  }
  return done.join("; ") || "nothing to do";
}

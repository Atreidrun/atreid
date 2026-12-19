// The A2A agent card status extension (docs/19 section 1 table: "A2A card status route"). Registered agents link to
// GET /api/agents/<address> as their card URL, and any service can ask it whether the agent is active or cut.
// Pure shaping, so the route handler stays thin and the shapes are unit tested. Every number is a string.
import type { AgentRow } from "@atreid/shared";
import { statusFrom, ZERO_ADDR } from "./lib";

export type CardMode = "live" | "dummy" | "soon";
export type CardStatusName = "UNKNOWN" | "ACTIVE" | "EXPIRED" | "CUT";
export type CardStatus = {
  agent: string;
  status: CardStatusName;
  owner: string | null;
  leaseId: string | null;
  parent: string | null;
  cutAt: string | null; // unix seconds
  expiresAt: string | null; // unix seconds
  registry: string | null;
  chainId: number;
  mode: CardMode;
};
/** AgentRegistry.agent(address), the fields this route needs. */
export type RawCardAgent = { owner: string; parent: string; leaseId: bigint; expiresAt: bigint; cutAt: bigint };

const NAMES: Record<string, CardStatusName> = { unknown: "UNKNOWN", active: "ACTIVE", expired: "EXPIRED", cut: "CUT" };
const secs = (v: bigint) => (v === 0n ? null : v.toString());
const isoSecs = (iso: string | null) => (iso ? String(Math.floor(Date.parse(iso) / 1000)) : null);

const unknown = (agent: string, registry: string | null, chainId: number, mode: CardMode): CardStatus => ({
  agent, status: "UNKNOWN", owner: null, leaseId: null, parent: null, cutAt: null, expiresAt: null, registry, chainId, mode,
});

/** Live mode: statusOf (UNKNOWN 0, ACTIVE 1, EXPIRED 2, CUT 3) and agent() as read from the registry. */
export function cardFromChain(agent: string, statusCode: number | bigint, raw: RawCardAgent | null, registry: string, chainId: number): CardStatus {
  const status = NAMES[statusFrom(statusCode)] ?? "UNKNOWN";
  if (status === "UNKNOWN" || !raw) return unknown(agent, registry, chainId, "live");
  return {
    agent, status, owner: raw.owner, leaseId: raw.leaseId.toString(), parent: raw.parent === ZERO_ADDR ? null : raw.parent,
    cutAt: secs(raw.cutAt), expiresAt: secs(raw.expiresAt), registry, chainId, mode: "live",
  };
}

/** Dummy mode: the demo registry rows. An address not in them is UNKNOWN. */
export function cardFromRows(agent: string, rows: AgentRow[], chainId: number): CardStatus {
  const r = rows.find((x) => x.address.toLowerCase() === agent.toLowerCase());
  if (!r) return unknown(agent, null, chainId, "dummy");
  return {
    agent, status: NAMES[r.status] ?? "UNKNOWN", owner: r.owner, leaseId: r.leaseId, parent: r.parent,
    cutAt: isoSecs(r.cutAt), expiresAt: isoSecs(r.expiresAt), registry: null, chainId, mode: "dummy",
  };
}

/** Soon mode (no registry here): every address is UNKNOWN. */
export const cardSoon = (agent: string, chainId: number): CardStatus => unknown(agent, null, chainId, "soon");

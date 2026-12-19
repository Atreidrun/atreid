// Agent layer mode and addresses from the environment (docs/19 section 10). No server imports, so tests and the
// route handlers can use it directly.
import type { Address } from "viem";
import { isAddr, parseUint } from "./lib";

export type AgentLayerName = "AgentRegistry" | "CutEnforcer" | "PilotDesk" | "StandingOrders" | "HandshakeRoster" | "HandshakeGate" | "HandshakeVerifier" | "Logbook" | "StormDesk" | "Fleet" | "TreatyDesk" | "TreatyVerifier" | "HerdGuard" | "HerdVerifier";
export const AGENT_LAYER_NAMES: AgentLayerName[] = ["AgentRegistry", "CutEnforcer", "PilotDesk", "StandingOrders", "HandshakeRoster", "HandshakeGate", "HandshakeVerifier", "Logbook", "StormDesk", "Fleet", "TreatyDesk", "TreatyVerifier", "HerdGuard", "HerdVerifier"];
export type AgentLayerMode = "soon" | "live";
export type Env = Record<string, string | undefined>;

/** Agent layer addresses and the first block to scan, from ADDONS_JSON. Anything malformed is left out. */
export function agentLayerConfig(env: Env = process.env): { addresses: Partial<Record<AgentLayerName, Address>>; fromBlock: bigint } {
  let raw: unknown = {};
  try {
    raw = JSON.parse(env.ADDONS_JSON ?? "{}");
  } catch {
    raw = {};
  }
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const addresses: Partial<Record<AgentLayerName, Address>> = {};
  for (const n of AGENT_LAYER_NAMES) {
    const v = o[n];
    if (typeof v === "string" && isAddr(v)) addresses[n] = v as Address;
  }
  const fb = o.AgentLayerFromBlock;
  const fromBlock = typeof fb === "number" || typeof fb === "string" ? (parseUint(fb) ?? 0n) : 0n;
  return { addresses, fromBlock };
}

/** "soon" unless AGENT_LAYER=live and ADDONS_JSON names AgentRegistry. */
export function agentLayerMode(env: Env = process.env): AgentLayerMode {
  return env.AGENT_LAYER === "live" && agentLayerConfig(env).addresses.AgentRegistry ? "live" : "soon";
}


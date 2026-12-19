// Universal Cut and Bulkheads (docs/19 sections 2 and 3): the agent registry, the signatures it accepts, and the
// check any service can run before it serves or pays an agent.
import { type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { agentRegistryAbi } from "@atreid/shared";

export const AgentStatus = { UNKNOWN: 0, ACTIVE: 1, EXPIRED: 2, CUT: 3 } as const;
export type AgentStatusName = keyof typeof AgentStatus;
export const statusName = (s: number): AgentStatusName => (["UNKNOWN", "ACTIVE", "EXPIRED", "CUT"] as const)[s] ?? "UNKNOWN";

export const registryDomain = (chainId: number, registry: Address) => ({ name: "Atreid AgentRegistry", version: "1", chainId, verifyingContract: registry }) as const;

export const ACCEPT_TYPES = {
  Accept: [
    { name: "owner", type: "address" },
    { name: "agent", type: "address" },
    { name: "leaseId", type: "uint256" },
    { name: "deadline", type: "uint64" },
  ],
} as const;

export const CUT_TYPES = {
  Cut: [
    { name: "agent", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint64" },
  ],
} as const;

export type Accept = { owner: Address; agent: Address; leaseId: bigint; deadline: bigint };

/** The agent signs that it accepts `owner` (and the Lease, if any). The owner then sends `register`. */
export async function signAccept(wallet: WalletClient, chainId: number, registry: Address, a: Accept): Promise<Hex> {
  if (!wallet.account) throw new Error("the agent wallet has no account");
  return wallet.signTypedData({ account: wallet.account, domain: registryDomain(chainId, registry), types: ACCEPT_TYPES, primaryType: "Accept", message: a });
}

/** The owner signs a Cut that anyone can relay with `cutBySig`, for example from a phone without gas. */
export async function signCut(wallet: WalletClient, chainId: number, registry: Address, agent: Address, nonce: bigint, deadline: bigint): Promise<Hex> {
  if (!wallet.account) throw new Error("the owner wallet has no account");
  return wallet.signTypedData({ account: wallet.account, domain: registryDomain(chainId, registry), types: CUT_TYPES, primaryType: "Cut", message: { agent, nonce, deadline } });
}

export type AgentRecord = {
  owner: Address; parent: Address; leaseId: bigint; handshakeKeyHash: bigint; erc8004Id: bigint; assetMask: bigint;
  maxOrderUsdg: bigint; expiresAt: bigint; registeredAt: bigint; cutAt: bigint; policyHash: Hex; card: string;
};

export async function readAgent(client: PublicClient, registry: Address, agent: Address): Promise<AgentRecord & { status: AgentStatusName }> {
  const [rec, st] = await Promise.all([
    client.readContract({ address: registry, abi: agentRegistryAbi, functionName: "agent", args: [agent] }) as Promise<AgentRecord>,
    client.readContract({ address: registry, abi: agentRegistryAbi, functionName: "statusOf", args: [agent] }) as Promise<number>,
  ]);
  return { ...rec, status: statusName(Number(st)) };
}

export class AgentCutError extends Error {
  constructor(public agent: Address, public status: AgentStatusName) {
    super(`agent ${agent} is ${status.toLowerCase()} in the Atreid agent registry`);
  }
}

/**
 * The check for x402 facilitators, A2A servers and any service: refuse a payer or caller whose agent was cut.
 * Unknown agents pass unless `requireRegistered`; expired compartments fail when `requireActive`.
 */
export async function assertNotCut(
  client: PublicClient, registry: Address, agent: Address, o: { requireRegistered?: boolean; requireActive?: boolean } = {},
): Promise<void> {
  const st = statusName(Number(await client.readContract({ address: registry, abi: agentRegistryAbi, functionName: "statusOf", args: [agent] })));
  if (st === "CUT") throw new AgentCutError(agent, st);
  if (o.requireRegistered && st === "UNKNOWN") throw new AgentCutError(agent, st);
  if (o.requireActive && st !== "ACTIVE") throw new AgentCutError(agent, st);
}

/** The A2A agent card extension Atreid serves at /api/agents/<address>: status straight from the registry. */
export type CardStatus = { agent: Address; status: AgentStatusName; owner: Address | null; leaseId: string | null; cutAt: number | null; registry: Address; chainId: number };

/** Bits of an asset mask, as slot numbers. */
export const maskSlots = (mask: bigint): number[] => {
  const out: number[] = [];
  for (let i = 0; i < 256; i++) if ((mask >> BigInt(i)) & 1n) out.push(i);
  return out;
};
export const slotsMask = (slots: number[]): bigint => slots.reduce((m, s) => m | (1n << BigInt(s)), 0n);
export const ALL_ASSETS = (1n << 256n) - 1n;

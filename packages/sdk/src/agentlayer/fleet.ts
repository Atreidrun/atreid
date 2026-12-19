// Evolving Fleet (docs/21 section 2): strains of agents, each with its own Lease, whose daily budget grows only
// when the Lease passes the weekly storms. The chain keeps the family tree and the budget; the Helm enforces it.
import { keccak256, toBytes, type Address, type Hex, type PublicClient } from "viem";
import { fleetAbi } from "@atreid/shared";

export const FLEET_MAX_STAGE = 4;

/** Daily budget at a stage, USDG units: the seed doubled once per stage. */
export const stageBudget = (seed: bigint, stage: number): bigint => {
  if (!Number.isInteger(stage) || stage < 0 || stage > FLEET_MAX_STAGE) throw new Error("a stage is 0 to 4");
  return seed << BigInt(stage);
};

/** The sealed strategy of a strain. Include a random salt, or anyone can guess a short description. */
export const genomeHash = (strategy: string, salt: string): Hex => {
  if (salt.length < 16) throw new Error("the salt needs at least 16 characters");
  return keccak256(toBytes(JSON.stringify(["atreid.genome.v1", strategy, salt])));
};

/** Null when the agent is in no fleet: then no budget applies. 0 for a retired or dead strain. */
export async function fleetBudget(client: PublicClient, fleet: Address, agent: Address): Promise<bigint | null> {
  const s = (await client.readContract({ address: fleet, abi: fleetAbi, functionName: "strain", args: [agent] })) as { fleetId: bigint };
  if (s.fleetId === 0n) return null;
  return (await client.readContract({ address: fleet, abi: fleetAbi, functionName: "budgetOf", args: [agent] })) as bigint;
}

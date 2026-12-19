// GET /api/agents/<address>: the A2A agent card status extension (docs/19). Registered agents link here as their card
// URL; any service can check whether an agent is active, expired or cut. Same shape in every mode (R10).
import { NextResponse } from "next/server";
import type { Address } from "viem";
import { agentLayerFixtures } from "@atreid/shared";
import { DATA_MODE } from "@/lib/data";
import { rpc, CHAIN_ID } from "@/components/addons/data";
import { agentLayerConfig, agentLayerMode } from "@/components/agentlayer/data";
import { agentRegistryAbi } from "@/components/agentlayer/abi";
import { isAddr } from "@/components/agentlayer/lib";
import { cardFromChain, cardFromRows, cardSoon, type CardStatus, type RawCardAgent } from "@/components/agentlayer/cardStatus";

export const dynamic = "force-dynamic";

const send = (body: CardStatus) => NextResponse.json(body, { headers: { "cache-control": "public, max-age=15" } });

export async function GET(_req: Request, ctx: { params: Promise<{ address: string }> }) {
  const { address } = await ctx.params;
  if (!isAddr(address)) return NextResponse.json({ error: "address must be 0x followed by 40 hex characters" }, { status: 400 });
  if (DATA_MODE === "dummy") return send(cardFromRows(address, agentLayerFixtures.registry.agents, agentLayerFixtures.registry.chainId));
  const registry = agentLayerConfig().addresses.AgentRegistry;
  if (agentLayerMode() !== "live" || !registry) return send(cardSoon(address, CHAIN_ID));
  try {
    const [st, raw] = await Promise.all([
      rpc().readContract({ address: registry, abi: agentRegistryAbi, functionName: "statusOf", args: [address as Address] }),
      rpc().readContract({ address: registry, abi: agentRegistryAbi, functionName: "agent", args: [address as Address] }),
    ]);
    return send(cardFromChain(address, st as number, raw as RawCardAgent, registry, CHAIN_ID));
  } catch {
    return NextResponse.json({ error: "The registry could not be read. Try again in a moment." }, { status: 502 });
  }
}

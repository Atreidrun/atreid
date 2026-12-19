import "server-only";
import type { Address } from "viem";

/** Public chain settings for client components. PUBLIC_RPC_URL must be a public endpoint (no API key). */
export function liveClientConfig() {
  return {
    chainId: Number(process.env.CHAIN_ID ?? 46630),
    rpcUrl: process.env.PUBLIC_RPC_URL ?? "https://rpc.testnet.chain.robinhood.com",
    contracts: JSON.parse(process.env.CONTRACTS_JSON ?? "{}") as Record<string, Address>,
    // L2 block of the deploy: event scans start here (the RPC limits getLogs to 10M blocks per request).
    deployBlock: process.env.DEPLOY_BLOCK ?? "0",
  };
}
// Chain from CHAIN_ID and RPC_URL. Addresses and start block from CONTRACTS_JSON and DEPLOY_BLOCK, or else from
// deployments/<chainId>.contracts.json.
import { readFileSync } from "node:fs";
import { createConfig } from "ponder";
import type { Abi } from "viem";
import { shieldedPoolAbi, leaseRegistryAbi, batchSettlerAbi, priceEpochsAbi, lanternRegistryAbi, anchorVaultAbi, creditRegistryAbi, atreidConfigAbi } from "@atreid/shared";

const chainId = Number(process.env.CHAIN_ID ?? 46630);
// CONTRACTS_JSON and DEPLOY_BLOCK (the same values the keeper and web read) take precedence over the file, so a service
// can be pointed at new contracts without a commit.
type Dep = { deployBlock: number; contracts: Record<string, `0x${string}`> };
const dep: Dep = process.env.CONTRACTS_JSON
  ? { contracts: JSON.parse(process.env.CONTRACTS_JSON), deployBlock: Number(process.env.DEPLOY_BLOCK ?? NaN) }
  : (JSON.parse(readFileSync(new URL(`../../deployments/${chainId}.contracts.json`, import.meta.url), "utf8")) as Dep);
if (!Number.isInteger(dep.deployBlock) || dep.deployBlock <= 0) throw new Error("DEPLOY_BLOCK must be set with CONTRACTS_JSON");
const c = <const A extends Abi>(abi: A, name: string) => ({ chain: "atreid" as const, abi, address: dep.contracts[name], startBlock: dep.deployBlock });

export default createConfig({
  database: { kind: "postgres", connectionString: process.env.DATABASE_URL },
  // The Robinhood RPC allows at most 100,000 blocks per eth_getLogs; Ponder's default asks for 100,001.
  chains: { atreid: { id: chainId, rpc: process.env.RPC_URL!, ethGetLogsBlockRange: 50_000 } },
  contracts: {
    ShieldedPool: c(shieldedPoolAbi, "ShieldedPool"),
    LeaseRegistry: c(leaseRegistryAbi, "LeaseRegistry"),
    BatchSettler: c(batchSettlerAbi, "BatchSettler"),
    PriceEpochs: c(priceEpochsAbi, "PriceEpochs"),
    LanternRegistry: c(lanternRegistryAbi, "LanternRegistry"),
    AnchorVault: c(anchorVaultAbi, "AnchorVault"),
    CreditRegistry: c(creditRegistryAbi, "CreditRegistry"),
    AtreidConfig: c(atreidConfigAbi, "AtreidConfig"),
  },
});

// MCP server settings for an agent (docs/10 section 2), with the env names packages/mcp/src/index.ts reads. Public
// values come from the live config; secrets stay as placeholders unless the owner reveals them after signing.
export type McpBase = { leaseId: string; chainId: number; rpcUrl: string; apiUrl: string; contracts: Record<string, string> };

/** Parses a key typed as a decimal number or a 0x hex string. Null when it isn't one. */
export function parseKey(text: string): bigint | null {
  const t = text.trim();
  if (!/^(0x[0-9a-fA-F]{1,64}|\d{1,78})$/.test(t)) return null;
  const k = BigInt(t);
  return k > 0n ? k : null;
}

export const keyHex = (k: bigint) => `0x${k.toString(16).padStart(64, "0")}`;

export function mcpConfig(b: McpBase, secrets?: { leaseSecret: bigint; viewKey: bigint }) {
  const c = (k: string) => b.contracts[k] ?? `<${k} address>`;
  // Same keys as the SDK Addresses type: ATREID_ADDRESSES is required (it defaults to an empty map).
  const addresses = { pool: c("ShieldedPool"), risk: c("RiskEngine"), epochs: c("PriceEpochs"), vault: c("AnchorVault"), credit: c("CreditRegistry"), leases: c("LeaseRegistry"), settler: c("BatchSettler") };
  return {
    mcpServers: {
      atreid: {
        command: "node",
        args: ["packages/mcp/dist/index.js"],
        env: {
          ATREID_LEASE_ID: b.leaseId,
          ATREID_CHAIN_ID: String(b.chainId),
          ATREID_RPC_URL: b.rpcUrl,
          ATREID_API_URL: b.apiUrl,
          ATREID_ADDRESSES: JSON.stringify(addresses),
          ATREID_PROVER_URL: "<your prover URL>",
          ATREID_OPERATOR_KEY: "<operator key>",
          ATREID_LEASE_SECRET: secrets ? secrets.leaseSecret.toString() : "<Lease secret, from the owner panel>",
          ATREID_VIEW_KEY: secrets ? secrets.viewKey.toString() : "<view key, from the owner panel>",
          ATREID_WALLET_KEY: "<agent wallet key that pays gas>",
          ATREID_ALLOW_WRITES: "false",
        },
      },
    },
  };
}

# MCP

Any MCP client can give its model an Atreid Lease, with limits the model can't talk its way around: it can only trade listed assets against USDG, must prove its health before each deadline, and can never send funds anywhere except its owner.

The MCP server runs from the Atreid repository. Clone it, run `pnpm install && pnpm build`, then point your MCP client at the built server from the repository root:

```json
{ "mcpServers": { "atreid": { "command": "node", "args": ["packages/mcp/dist/index.js"], "env": {
  "ATREID_CHAIN_ID": "<chain id>", "ATREID_LEASE_ID": "1", "ATREID_RPC_URL": "<rpc>", "ATREID_API_URL": "<api>",
  "ATREID_PROVER_URL": "<prover>", "ATREID_ADDRESSES": "<contracts json>" } } } }
```

ATREID_ADDRESSES is required, and ATREID_CHAIN_ID names the network (4663 when unset). The Lease page fills in the real values for your Lease, chain ID included. Private tools also need ATREID_VIEW_KEY. Writes need ATREID_OPERATOR_KEY, ATREID_LEASE_SECRET, ATREID_WALLET_KEY and ATREID_ALLOW_WRITES=true. A Python agent can connect through any MCP client library over stdio.

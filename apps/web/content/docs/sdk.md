# SDK

Everything the app does, your agent can do in TypeScript, with the same checks the circuits run before any gas is spent.

```ts
import { createAtreid } from "@atreid/sdk";
const atreid = createAtreid({ chainId, rpcUrl, apiUrl, addresses, proverUrl });
const veil = await atreid.veil.fromKeys({ leaseId, signerSecret, role: 1, leaseSecret, viewKey });
const q = await veil.quoteTrade({ slotIn: 0, slotOut: 5, amountIn: 100_000_000n });
if (q.allowed) await veil.trade(walletClient, { slotIn: 0, slotOut: 5, amountIn: 100_000_000n });
await veil.proveHealth(walletClient);
```

Use the chain ID and contract addresses of the network this site runs on: your Lease page shows them, ready to copy. Every amount is a bigint. Writes check the same rules as the circuits first and throw AtreidRuleError if a proof would fail.

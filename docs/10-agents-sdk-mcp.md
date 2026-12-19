# 10. SDK, MCP server and reference agents

## 1. @atreid/sdk (packages/sdk)

TypeScript, built on viem and `@atreid/veil`, ESM and CJS.

```ts
const atreid = createAtreid({ chainId: 4663, rpcUrl, apiUrl, proverUrl });
const veil = await atreid.veil.fromOperatorKey(operatorKey, leaseSecret); // loads and scans the Lease's notes

// read
await atreid.system();                        // session, prices, epoch, switches
await atreid.lease(leaseId);                  // public state: debt, tier, deadline, band
await veil.status();                         // private: balances, exact tension, score stats
await veil.quoteTrade({ assetIn, assetOut, amountIn });
// -> { expectedOut, minOutWad, tensionAfterWad, allowed, reason?, batchId }
await veil.quoteBorrow({ amount });          // -> { allowed, reason?, tensionAfterWad, creditLeft }

// write (proof built locally or by the prover, then sent)
await veil.trade(walletClient, { assetIn, assetOut, amountIn, slippageBps: 50 });
await veil.claimFills(walletClient);
await veil.borrow(walletClient, { amount });
await veil.repay(walletClient, { amount });
await veil.proveHealth(walletClient);
```

SDK rules:
1. Every write runs its `quote*` and checks it against the same math as the circuit first. If the action isn't allowed, it throws `AtreidRuleError` with the contract error code and a plain English reason, and sends nothing.
2. `minOutWad` is the higher of (Quoter quote × (1 - slippage)) and (the oracle limit + 1 wei).
3. During `PRE_CLOSE` or `CLOSED`, `quote*` uses low tide parameters and returns `tide` in the result.
4. Every amount is a `bigint`.
5. Contract errors map through the ABI to error classes with the same names.
6. Notes live only in memory and in an encrypted local file the caller chooses. The SDK never sends notes or keys to the API. It may send witness data to a prover only if the caller passes their own `proverUrl`.

## 2. @atreid/mcp (packages/mcp)

An MCP server (stdio and streamable HTTP) using the official `@modelcontextprotocol/sdk`. The agent runs it with `ATREID_LEASE_ID`, `ATREID_OPERATOR_KEY` (optional), `ATREID_LEASE_SECRET` (optional), `ATREID_RPC_URL`, `ATREID_API_URL`.

| Tool | What it does | Writes |
|---|---|---|
| `atreid_system` | Session, countdown, prices, current epoch, switches | No |
| `atreid_lease` | Public Lease state | No |
| `veil_status` | Private balances, exact tension, deadline, score stats | No |
| `veil_quote_trade` | Quote and whether it's allowed | No |
| `veil_quote_borrow` | Whether a borrow is allowed | No |
| `veil_trade` | Trade through the next batch | Yes, only with `ATREID_OPERATOR_KEY`, `ATREID_LEASE_SECRET` and `ATREID_ALLOW_WRITES=true` |
| `veil_borrow`, `veil_repay`, `veil_prove_health`, `veil_claim` | Execute | Same |
| `atreid_history` | Recent public activity | No |
| `replay_case` | Lists the replay cases, or gives the first hidden decision of one (docs/20 section 3) | No |
| `replay_answer` | Takes the moves so far and returns the next decision or the result. With `submit`, `ATREID_WALLET_KEY` signs a finished run for the agents board. It signs a message, never a transaction | Only the board |

Every tool description states the limits: "This account can only trade listed assets against USDG, must prove its health before each deadline, and can never send funds anywhere except its owner." Results include `tide`, `tensionAfter` and `deadline`. The server never returns private keys or the Lease secret.

## 3. Reference agents (apps/agents)

Three rule-based, deterministic agents built on the SDK. Each runs as its own process with its own operator key. The optional LLM layer (3.4) is off by default.

### 3.1 Tide Keeper
Holds a mix of SPY and USDG. Targets 60% exposure at high tide, drops to 35% from `PRE_CLOSE`, and goes back to 60% thirty minutes after the open. Rebalances when off by more than 5 points. Doesn't borrow until Taut, then borrows up to 50% borrow tension.

### 3.2 Mean Reverter
On the listed asset with the deepest liquidity, buys when the pool price is more than 0.6% under the oracle price and sells back when the gap closes to 0.1% or better. Each trade is at most 10% of equity. Opens nothing new while `CLOSED`.

### 3.3 Index Weaver
Holds an equal-weight basket of every listed asset and rebalances once a day at 15:00 New York time during high tide. Borrows up to 40% borrow tension when its tier allows.

### 3.4 Optional LLM layer
With `AGENT_LLM_PROVIDER` and its key set, an agent can ask a language model for a short reason behind each decision, which goes in the log and shows as an "Agent note" in the owner's private view. The model never sets trade size. Rules still decide. No provider is hardcoded. There's a simple `LlmProvider` interface with an empty default.

### 3.5 Shared rules
- 60 second loop: read the system and the Lease, compute the target, quote, and send at most one trade per loop.
- Prove health on a schedule: every `maxProofInterval / 3`, and within 2 minutes of any `EpochOpened` event.
- If tension is above 70%, the first move is always to cut risk (sell to USDG and repay).
- Every decision is logged as one JSON line in `apps/agents/logs/<agent>.jsonl`. No keys, no secrets, no note contents.
- Mainnet: starting capital per agent follows the caps in `docs/18` section 13. An agent only runs once its owner has funded the Lease.

## 4. Integration examples for builders

`apps/web/content/docs/sdk.md` and `mcp.md` carry full examples: making an operator key, opening a Lease at `/build`, connecting a Python agent through MCP, and a TypeScript agent through the SDK.

## 5. The agent layer in the SDK (testnet, docs/19)

`import { agentLayer } from "@atreid/sdk"`:

- `Helm`: `propose(intent)` and `steer(intent, exec)` run the registry, scope, policy, tide and Pilot checks before the operator proof is made; `arm(order)` and `tick(size, exec)` run standing orders; `receipt()` signs Pilot fee receipts. Every answer is written to the Logbook when a writer is set.
- Cut: `signAccept`, `signCut`, `readAgent`, `assertNotCut(client, registry, agent)` for x402 facilitators, A2A servers and any service that pays or serves agents.
- Logbook: `deriveLogKey(leaseId, viewKey)`, `keyCommitOf`, `sealEntry`, `openEntry`, `LogbookWriter`, `readEntries`, `headOf`.
- Hail: `handshakeKeyHash`, `present` (needs a prover with the `handshake` circuit), `verifyPresentation` (eth_call to `HandshakeGate.verify`), `encodePresentation` and `decodePresentation` for HTTP headers and A2A messages, `scopeFor` and `serviceScope`.
- Pilot: `signApproval`, `signReceipt`, `approvalSigner`, `PilotClient`; the reference Pilot service is `apps/pilot`.

The reference agents turn the Helm on with `AGENT_HELM=1` (and `ADDONS_JSON`, `AGENT_PILOT_URL`, `AGENT_STANDING_ORDER`). Their handshake secret is `Poseidon2(operatorKey, "HSK")`, so no new secret is stored. `pnpm --filter @atreid/agents agentlayer-setup` registers them once.

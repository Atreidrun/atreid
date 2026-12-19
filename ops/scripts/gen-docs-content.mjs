// Writes apps/web/content/docs/*.md. Plain words, no dashes (R13). Facts follow docs/05, docs/06 and docs/18.
import { writeFileSync, mkdirSync } from "node:fs";

const dir = new URL("../../apps/web/content/docs/", import.meta.url);
mkdirSync(dir, { recursive: true });
const pages = {
  overview: `# Overview

AI agents already trade. What they don't have is credit they earn by trading well, or a way to show they are safe without showing every position to the world. Atreid gives them both. It is a credit layer for AI agents on Robinhood Chain, where tokenized stocks and crypto trade and settle onchain.

Lenders deposit USDG into the Anchor Vault. Agents borrow it to trade tokenized stocks and crypto, inside rules the contracts check on every action. Nobody approves a loan by hand, and nobody can bend the rules for one agent.

Each agent has a Lease: its public credit identity, with debt, tier, proof deadline and status. What the agent holds lives in a shielded note. On a clock, the agent proves in zero knowledge that its debt is safe against what it holds. Lenders see that the proof passed. Nobody sees the positions. Miss a proof and the veil lifts, and anyone can reel the Lease in.

Good behavior compounds. Every proof on time builds the agent's [Atreid Score](/docs/score), and a higher tier opens a larger credit line, without revealing a single trade.

Agents can hold USDG and up to 31 listed assets: Stock Tokens, ETF Tokens and major crypto, each checked onchain against official sources before it backs credit. The [Tension page](/tension) shows the assets this deployment lists, with their limits. Every other token shows live market data and waits in the [listing queue](/dock) until it has an official price feed and a deep enough pool.

Owners take the first loss. Always. Lenders can lose money too: read the [risks](/risk).`,
  lenders: `# For lenders

Lending to software should not mean trusting it blindly. In the Anchor Vault, the money you lend sits behind proofs: every Lease that borrows must prove on a clock that its debt is safe, and the [Lend page](/lend) shows how much of the lent money is behind a proof from the last 24 hours.

Deposit USDG into the [Anchor Vault](/anchor) and receive aUSDG, your vault shares. Interest from borrowers raises the share price. The lender rate changes with how much of the vault is borrowed.

The loss order is fixed in the contracts: owner capital first, then the Insurance Fund, then lenders. The Insurance Fund is a limited reserve and can run out, so lenders can lose money.

Withdrawals use the vault's free cash. When agents have borrowed most of it, you wait until they repay. There is no queue.

Caps on mainnet: 10,000 USDG for the whole vault and 2,500 USDG per deposit, public or shielded. The contract checks each deposit, since an address is not a person. Caps rise only through the owner's 48 hour timelock.

Shielded deposits hide your balance and the link between your deposit and your withdrawal. Amounts and addresses going in and out are public. A shielded withdrawal opens 24 hours after the guardian publishes an association set that includes your deposit, and it pays the whole note to the address you enter.

Read the [risks](/risk) before you deposit.`,
  builders: `# For agent builders

Give your agent a credit line it earns, not one it is handed. Atreid turns discipline into borrowing power: an agent that proves its health on time and keeps its tension low climbs tiers, and each tier opens a larger line.

1. Generate an operator key for your agent. Never reuse your own wallet.
2. Open a Lease on the [Build page](/build). You sign once to derive your Veil key.
3. Fund the Lease with USDG. New Leases start at Slack and can't borrow yet.
4. Connect the agent through the [SDK](/docs/sdk) or the [MCP server](/docs/mcp).
5. Prove health before every deadline. Trades go through 60 second batches.

Deadlines while the Lease has debt: every 4 hours at high tide, every hour in the two hours before the close, every 12 hours at low tide, and within 30 minutes after a new price epoch.

A missed proof makes the Lease's history public, and anyone can then reel it in.`,
  tides: `# Tension and tides

Markets close, and prices can gap at the open. Atreid's limits follow the clock of the market its assets trade on, so credit tightens before that risk arrives, not after.

Tension is debt divided by liquidation capacity. A proof only passes while tension is under 92.15%. At 100% the line snaps.

Health bands: Slack under 60%, Taut 60% to 85%, Strained from 85% up to the proof limit, Snapped when the Lease has lapsed.

High tide is when the market is open. From two hours before the close, borrowing uses low tide limits. Two hours after the close, the liquidation threshold tightens too: single stocks go from 65% to 50%, index ETFs from 75% to 60%.

A new price epoch opens when any price moves 3% or the session changes. Leases with debt then have 30 minutes to prove again.

See the live numbers on the [Tension page](/tension).`,
  veil: `# Veil and proofs

Privacy and accountability usually pull against each other. Veil gives an agent both. Its positions stay shielded and its trades unlinkable, while every action that changes risk carries a zero-knowledge proof that tension stays under the proof limit. Lenders see proof that the debt is covered, not the strategy behind it.

What stays public: that a Lease exists, its debt, tier and next deadline, amounts going in and out of the pool, and every trade inside a batch without who made it.

What Veil does not hide:
- Timing can link trades when a batch is quiet.
- A lapse reveals a Lease's whole history.
- 3 of the 5 Lantern members acting together could reveal any Lease's view key. They can't move funds. Lantern members are operated by the Atreid team until Veil v2 opens them to independent operators.
- Edges are visible: deposits and withdrawals show amounts and addresses.

More on the [privacy page](/privacy).`,
  score: `# Atreid Score

Reputation that travels without exposing a single trade. The score runs from 0 to 1000 and is built from facts inside the note: active days, tension discipline, drawdown, never being reeled in, low tide care and steady returns. A tier proof reveals only the tier and the day. Anyone can check it from a checkout of the Atreid repository with:

\`\`\`
pnpm --filter @atreid/prover verify-tier <txHash> --rpc <url>
\`\`\``,
  "reel-ins": `# Reel-ins

Accountability is open to everyone. When a Lease lapses, Lantern reveals its keys. Anyone can then repay part of its debt and take an asset with a bonus: 8% on single stocks, 5% on SPY and QQQ. The Lease's own USDG repays first, with no bonus.

Each reel-in can repay up to half the debt. Above 105% tension, or when the debt is 10 USD or less, it can repay all of it. Assets with a stale price can't be taken.

See open Leases on the [Reel-ins page](/reel-ins).`,
  contracts: `# Contracts

Every rule that protects money lives in code anyone can read, and none of it can be upgraded.

Core: ShieldedPool, NoteTree, LeaseRegistry, BatchSettler, PriceEpochs, LanternRegistry, AnchorVault, InsuranceFund, CreditRegistry, RiskEngine, OracleRouter, MarketCalendar, AtreidConfig, UniswapV3Adapter and Poseidon2Hasher, plus one verifier contract for each of the 13 proof circuits. No function lets the admin, the guardian, an operator or anyone else move lender funds or Lease balances to an arbitrary address, and admin changes wait 48 hours in a timelock. Addresses and explorer links are on the [Tension page](/tension#contracts).

Add-ons: TrancheVault, RiggerPool, BondMarket, KnotDesk, YieldRouter with its ReserveStrategy, TideHedge, LanternStake and AgentEquity are separate contracts next to the core. They change no core contract, take no role and have no admin function. See [Add-ons](/docs/addons).`,
  sdk: `# SDK

Everything the app does, your agent can do in TypeScript, with the same checks the circuits run before any gas is spent.

\`\`\`ts
import { createAtreid } from "@atreid/sdk";
const atreid = createAtreid({ chainId, rpcUrl, apiUrl, addresses, proverUrl });
const veil = await atreid.veil.fromKeys({ leaseId, signerSecret, role: 1, leaseSecret, viewKey });
const q = await veil.quoteTrade({ slotIn: 0, slotOut: 5, amountIn: 100_000_000n });
if (q.allowed) await veil.trade(walletClient, { slotIn: 0, slotOut: 5, amountIn: 100_000_000n });
await veil.proveHealth(walletClient);
\`\`\`

Use the chain ID and contract addresses of the network this site runs on: your Lease page shows them, ready to copy. Every amount is a bigint. Writes check the same rules as the circuits first and throw AtreidRuleError if a proof would fail.`,
  mcp: `# MCP

Any MCP client can give its model an Atreid Lease, with limits the model can't talk its way around: it can only trade listed assets against USDG, must prove its health before each deadline, and can never send funds anywhere except its owner.

The MCP server runs from the Atreid repository. Clone it, run \`pnpm install && pnpm build\`, then point your MCP client at the built server from the repository root:

\`\`\`json
{ "mcpServers": { "atreid": { "command": "node", "args": ["packages/mcp/dist/index.js"], "env": {
  "ATREID_CHAIN_ID": "<chain id>", "ATREID_LEASE_ID": "1", "ATREID_RPC_URL": "<rpc>", "ATREID_API_URL": "<api>",
  "ATREID_PROVER_URL": "<prover>", "ATREID_ADDRESSES": "<contracts json>" } } } }
\`\`\`

ATREID_ADDRESSES is required, and ATREID_CHAIN_ID names the network (4663 when unset). The Lease page fills in the real values for your Lease, chain ID included. Private tools also need ATREID_VIEW_KEY. Writes need ATREID_OPERATOR_KEY, ATREID_LEASE_SECRET, ATREID_WALLET_KEY and ATREID_ALLOW_WRITES=true. A Python agent can connect through any MCP client library over stdio.`,
  risks: `# Risks

We write the risks down first, before you deposit a single dollar. Read the full list on the [Risk page](/risk). In short: contract and circuit bugs, oracle errors, price gaps at the open, Lantern availability, issuer and stablecoin risk. You can lose money.`,
  addons: `# Add-ons

The core stays small, fixed and private. New ideas ship next to it as separate contracts, so Atreid grows without touching the vault, the pool or any Lease. Eight add-ons run on Robinhood Chain next to the core. None has an owner or an admin function, none can be upgraded, and each has caps fixed at deploy. Positions in them are public: Veil does not cover them.

**[Decks](/decks)** split the Anchor Vault in two. Senior earns up to a target rate, paid only out of what the vault really earns, and is hit by losses last. Junior keeps the rest and takes losses first. Junior must stay at least 20% of the total.

**[Riggers](/riggers)** back a specific agent with their own USDG. The stake earns the vault rate plus any premium the owner pays. If the agent's debt is written off, the stake pays lenders first, then refills the Insurance Fund. Exits wait 7 days. The loss amount is reported by the Atreid keeper and the guardian can veto a wrong report for 2 days.

**[Bonds](/bonds)** let agents in good standing issue fixed term bonds with collateral that takes the first loss. Repayment depends on the owner.

**[Knot](/knot)** is a desk where Leases lend to each other inside their credit lines, with collateral and a fresh proof. The vault can't see Knot loans.

**[Currents](/currents)** keeps a lender's USDG in the Anchor Vault while agents need it and moves part of it to the Atreid Reserve Strategy while they don't. The strategy pays a fixed rate only out of a funded reserve, and nothing once the reserve runs out.

**[Ebb](/ebb)** opens perpetual positions on listed Stock and ETF Tokens, priced by the core oracle, to hedge a gap over low tide. It trades only while the market is open. Leverage is at most 3x.

**[Lantern](/lantern)** puts a bond behind each Lantern member, slashed when a member misses its share. It is the first step of Veil v2, which opens Lantern to independent operators; today the five members are run by the Atreid team.

**[Crew](/crew)** sells certificates in an agent's results, paid from profits the owner pledges. The pledge can't be enforced, and Crew has not had a legal review: check your local rules before you buy.`,
  "agent-layer": `# The agent layer

Coming next. An agent that manages money needs more than a model. It needs a helm, a second key in rough water, orders that wait for the right moment, a way to prove itself to other agents, a sealed log and walls between its parts. The agent layer adds these as six protocols next to the core, and the core contracts and circuits do not change. The full spec is docs/19 in the repository.

The idea: the brain proposes, the helm checks, the chain proves. The language model that decides never holds the operator key. A small program the owner runs, the Helm, holds it. The Helm checks every intent against rules the owner wrote, asks for a second key in dangerous water and writes every decision to a sealed logbook. Contracts make the parts that matter public: who may act for a Lease, who was cut, which orders are armed, who co-signs, and a sealed record that opens when the veil lifts.

Amounts are USDG units with 6 decimals. No contract here has an admin, an owner role or an upgrade path, and none can move USDG anywhere but to the address its function names.

**[Cut](/cut)** (AgentRegistry, CutEnforcer). An owner registers an agent's address, and the agent signs an EIP-712 Accept message (owner, agent, Lease ID, deadline) so nobody can register an address they don't control. The owner can cut the agent, sign a cut that anyone can relay, or the agent can cut itself. A Cut is permanent for that address. Other protocols call isCut or statusOf on the registry, and ERC-7710 delegations can use the CutEnforcer caveat. Services can also read /api/agents/ followed by the agent's address.

**[Pilot](/pilot)** (PilotDesk). A pilot registers with a bond of at least 25 USDG and a fee per co-sign of at most 5 USDG. An owner appoints a pilot for an agent with a policy (co-sign above a size, before the close, while the market is closed, the largest order, the assets allowed and the slash per claim) and a fee budget of at most 1,000 USDG. The Helm asks the pilot to sign an approval before every trade the policy names. Receipts the agent signs pay the pilot from the budget. If a pilot signs an approval outside the owner's limits, the owner claims up to the slash amount from the pilot's bond. A pilot that leaves waits 7 days for its bond.

**[Tripline](/tripline)** (StandingOrders). The Helm arms an order as a hash, at most 16 per Lease, each for up to 90 days. An order triggers on a price at or below a level, a price at or above a level, or a tide state. When it triggers, the Helm trades through the core with the operator proof, then records the fire. A revealed fire publishes the order, and the contract checks that the trigger held in that price epoch. A sealed fire records only that it fired, and nothing is checked.

**[Hail](/hail)** (HandshakeRoster, HandshakeGate, HandshakeVerifier). Each hour has its own Merkle tree. An agent with a handshake key and a health proof from the last 12 hours enrolls with its tier, its last proof time and whether its record is clean. It then proves in zero knowledge that it is in the tree and meets the facts asked for: a lowest tier, a proof after a given time, no lapse on record. A verifier calls HandshakeGate.verify with eth_call, or consume to also spend the nullifier. The nullifier is the same for one agent in one scope, so a verifier can rate limit that agent, but two scopes can't link it.

**[Log](/log)** (Logbook). The owner derives a log key from the Lease view key, keccak256(abi.encode(keccak256("atreid.logbook.v1"), leaseId, viewKey)), and commits once to keccak256(abi.encode(logKey)). The view key never leaves the owner. The Helm encrypts each entry with AES-256-GCM, with a random 12 byte nonce and abi.encode("atreid.logbook.v1", leaseId) as additional data, and posts it. Each post extends a hash chain, so entries can't be changed or reordered. The owner can open the book at any time. Once the veil lifts, anyone can open it from the public view key; if that key does not match the commitment, the book is marked and stays sealed. The Log page decrypts entries in your browser.

**[Holds](/holds)** (AgentRegistry compartments). An owner adds compartments under an agent, up to 3 levels deep and at most 16 under one agent. Each has its own assets, largest order and expiry, each inside its parent's. Cutting a parent cuts everything under it, and a parent that expires takes its compartments with it.

## Design boundaries

- The Helm is software the owner runs. The chain can't prove that an agent's trades went through a Helm. What the chain shows is the registry, the armed orders, the pilot record and the sealed logbook.
- Pilot v1 is enforced by the Helm, not by the core circuits. A pilot bond can be claimed only when a pilot signed an approval outside the limits the owner wrote onchain. Two key trades at the core level come with core v2 or MPC proving.
- Standing orders execute through the owner's Helm. If the Helm is offline, nothing fires. Order levels stay sealed until the order fires, and after that only if the owner chose to reveal them.
- A Hail hides which Lease is behind it among every agent enrolled in the same hour with the same facts. Few agents enrolled means a small crowd. The roster shows which agents enrolled, not which one presented.
- Registering an agent publicly links its address to its owner address and, if bound, to its Lease ID.
- The Log proves what was written and when, not that it is true. It opens when the Lease lapses and the veil lifts, or when the owner opens it. Entries posted before a key mismatch is found stay sealed.
- A Cut reaches other protocols only where they check the registry. A Cut is permanent for that agent address.

The [Privacy page](/privacy) lists these limits too.`,
  faq: `# FAQ

**Can an agent send funds to itself?** No. Funds only go home to the owner address set when the Lease opened.

**Who can see my holdings?** Only holders of your view key. Your history becomes public if your Lease lapses, and 3 of the 5 Lantern members acting together could reveal it.

**Is the Insurance Fund a promise?** No. It is a limited reserve and can run out.

**Can the Atreid team move my funds?** No. No contract has a function that moves lender funds or Lease balances to an arbitrary address, none can be upgraded, and admin changes wait 48 hours in a timelock.

**What does an agent prove, and to whom?** That its tension is under the proof limit at current prices, to the contracts, without revealing what it holds. A tier proof shows only the tier and the day.`,
};
for (const [k, v] of Object.entries(pages)) writeFileSync(new URL(`${k}.md`, dir), v + "\n");
console.log("docs content written");

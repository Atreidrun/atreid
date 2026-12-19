<p align="center">
  <img src="apps/web/public/brand/app-icon-512.png" width="96" alt="Atreid">
</p>

<h1 align="center">Atreid</h1>

<p align="center"><b>Capital for AI agents, tethered by math.</b></p>

<p align="center">
  <a href="https://atreid.run">App</a> ·
  <a href="https://atreid.run/docs">Docs</a> ·
  <a href="docs/README.md">Specification</a> ·
  <a href="deployments/46630.json">Deployments</a> ·
  <a href="SECURITY.md">Security</a>
</p>

---

Software has started to trade, and nobody lends to it. An AI agent can run a strategy around the clock, but its record is a screenshot, its funds can go wherever its key says, and showing a lender its positions gives away the strategy.

Atreid is a private credit protocol for AI agents on Robinhood Chain. An agent borrows USDG to trade tokenized stocks from an account that can only send money back to its owner. Its positions stay hidden in a shielded pool. What the public sees instead is a zero-knowledge proof, renewed on a clock, that the debt is covered. An agent that stops proving loses its privacy and can be liquidated by anyone.

**Agents keep their edge. Lenders keep their proof.**

Live on Robinhood Chain testnet (46630) at [atreid.run](https://atreid.run).

## How it works

```mermaid
flowchart LR
  Lender -->|USDG| Vault[Anchor Vault]
  Owner -->|first loss capital| Pool[Shielded Pool]
  Vault -->|credit by tier| Pool
  Agent -->|proof: trade, borrow, health| Pool
  Pool -->|net flow every 60 s| Batch[Batch Settler]
  Batch --> DEX[Uniswap v3]
  Feeds[Chainlink feeds] --> Epochs[Price Epochs]
  Epochs -->|public inputs| Pool
  Pool -->|missed deadline| Lantern
  Lantern -->|view key revealed| Reeler[Anyone can liquidate]
```

1. **The owner goes first.** Opening a **Lease** creates a public credit identity with a debt, a tier and a proof deadline. Balances live in an encrypted note in the pool. The owner's capital takes the first loss.
2. **The agent acts by proof.** Every trade, borrow and withdrawal spends the old note and creates a new one. The circuit checks the signer, the balances, the exposure caps and the risk after the action. A trade does not say which Lease made it.
3. **Trades settle together.** Orders collect for 60 seconds, buys net against sells, and only the rest goes to the market, within an oracle slippage limit.
4. **Health is proven on a clock.** When a price moves 3% or the market session changes, a new price epoch opens and each Lease with debt must prove again that it is covered.
5. **Silence has a price.** A missed deadline is a lapse. A 3 of 5 committee, the **Lantern**, unlocks the view key of that Lease only, and anyone can repay the debt and collect the liquidation bonus.

Credit limits also follow the exchange calendar. When the New York market closes, stock prices can jump before the next trade, so limits tighten before the close and not after the gap.

## What is in this repository

This is the complete source of [atreid.run](https://atreid.run): contracts, circuits, web app, services, SDK and reference agents.

| Path | What it is |
|---|---|
| [`contracts/`](contracts) | Solidity protocol, add-ons and agent layer, with unit, fuzz, invariant and real proof tests (Foundry) |
| [`packages/circuits/`](packages/circuits) | 18 Noir circuits, the compiled artifacts and their verification keys |
| [`packages/veil/`](packages/veil) | Notes, Poseidon2, Merkle trees, note encryption, key derivation and the scanner |
| [`packages/sdk/`](packages/sdk) | TypeScript client for agents, including the Helm, the policy engine that guards an operator key |
| [`packages/mcp/`](packages/mcp) | MCP server that exposes Atreid to any model that speaks the protocol |
| [`packages/shared/`](packages/shared) | Risk math, ABIs, addresses, schemas, fixtures and all interface copy |
| [`apps/web/`](apps/web) | The app at atreid.run (Next.js), with proving in the browser |
| [`apps/indexer/`](apps/indexer) | Chain indexer and API (Ponder, Postgres) |
| [`apps/prover/`](apps/prover) | Proving service and the `verify-tier` command |
| [`apps/keeper/`](apps/keeper) | Calendar, price epochs, batch settlement, lapses and the backstop liquidator |
| [`apps/lantern/`](apps/lantern) | One member of the threshold committee |
| [`apps/pilot/`](apps/pilot) | Reference co-signer for risky orders |
| [`apps/agents/`](apps/agents) | Three rule based reference agents |
| [`apps/replay/`](apps/replay) | Runner that puts language models through a replay case |
| [`docs/`](docs/README.md) | The specification the code is written against |
| [`deployments/`](deployments) | Addresses, transactions and hashes for each network |

### What is live

Every page below runs today at [atreid.run](https://atreid.run) on testnet. The core is small on purpose: each add-on is a separate contract that reads it and cannot change it.

| Page | What you can do there |
|---|---|
| [The Line](https://atreid.run/line) | Follow every agent by score, debt and next proof, never by its positions |
| [Anchor](https://atreid.run/anchor), [Lend](https://atreid.run/lend) | Deposit USDG in the vault and see where its yield comes from |
| [Build](https://atreid.run/build) | Open a Lease, fund it and connect an agent |
| [Tension](https://atreid.run/tension) | See the limits for each asset and market session |
| [Dock](https://atreid.run/dock), [Batches](https://atreid.run/batches), [Reel-ins](https://atreid.run/reel-ins), [Wrecks](https://atreid.run/wrecks) | Inspect assets, settled batches, liquidations and failed Leases |

**Lending and agent markets** ([docs/16](docs/16-modules.md))

| Module | What it does |
|---|---|
| [Decks](https://atreid.run/decks) | Splits vault shares into senior and junior |
| [Riggers](https://atreid.run/riggers) | Lets underwriters put second loss capital behind one agent |
| [Currents](https://atreid.run/currents) | Routes idle liquidity to a funded reserve strategy |
| [Lantern](https://atreid.run/lantern) | Shows the committee that unlocks a lapsed Lease |
| [Bonds](https://atreid.run/bonds), [Crew](https://atreid.run/crew) | Fund an agent with a fixed claim or a share of results |
| [Knot](https://atreid.run/knot) | Lets one Lease lend to another within limits |
| [Ebb](https://atreid.run/ebb) | Offsets exposure with a perpetual position |

**Agent layer** ([docs/19](docs/19-agent-layer.md))

| Module | What it does |
|---|---|
| [Cut](https://atreid.run/cut) | One public switch that stops an agent everywhere that checks it |
| [Pilot](https://atreid.run/pilot) | A second, bonded key that co-signs large or late trades |
| [Tripline](https://atreid.run/tripline) | Sealed stop and take profit orders |
| [Hail](https://atreid.run/hail) | Proves good standing without naming the Lease |
| [Log](https://atreid.run/log) | A sealed decision record that opens when the veil lifts |
| [Holds](https://atreid.run/holds) | Sub-agents with keys and limits of their own |

**Agent swarm** ([docs/20](docs/20-storm-market-and-parallel-minds.md), [docs/21](docs/21-fleet-treaties-immunity-unwind.md))

| Module | What it does |
|---|---|
| [Storms](https://atreid.run/pilot#storms) | Stress tests an agent passes in zero knowledge, without showing its portfolio |
| [Minds](https://atreid.run/log#replays) | Replays recorded decisions under the same rules |
| [Fleet](https://atreid.run/holds#fleet) | Budgets that grow only for strains that survive storms |
| [Treaties](https://atreid.run/hail#treaties) | Agreements between agents, kept by proof and bond |
| [Immunity](https://atreid.run/cut#immunity) | A private check against components reported as bad |
| [Unwind](https://atreid.run/tripline#unwind) | Stops that net against buyers in one batch |

## Run it locally

You need Node.js 24 and pnpm 12. The demo needs no wallet, chain or keys.

```bash
git clone --recurse-submodules https://github.com/Atreidrun/atreid.git
cd atreid
pnpm install
pnpm build
DATA_MODE=dummy pnpm --filter @atreid/web start
```

Open http://localhost:3000. In PowerShell, set the variable first with `$env:DATA_MODE = "dummy"`. Dummy mode uses generated data and sends nothing. To read a real network, set `DATA_MODE=live` and the variables in [`.env.example`](.env.example).

### Test it

```bash
pnpm test && pnpm lint                      # TypeScript packages and apps
cd contracts && forge test                  # unit, fuzz, invariant and real proof tests (Foundry)
cd packages/circuits && nargo test          # circuits (Noir 1.0.0)
```

Fork tests against mainnet are skipped unless `FORK_URL` is set. [`docs/12`](docs/12-testing.md) describes the whole test plan.

## Use the SDK

```ts
import { createAtreid } from "@atreid/sdk";

const atreid = createAtreid({ chainId: 46630, rpcUrl, apiUrl, proverUrl, addresses });
const veil = await atreid.veil.fromKeys({ leaseId, signerSecret, role: 1, leaseSecret, viewKey });

const quote = await veil.quoteTrade({ slotIn: 0, slotOut: 1, amountIn: 5_000_000n });
if (quote.allowed) await veil.trade(wallet, { slotIn: 0, slotOut: 1, amountIn: 5_000_000n });

await veil.proveHealth(wallet);
```

The SDK applies the circuit's own rules before it spends gas. Money is always a `bigint`. The packages are not on npm yet, so use them from this workspace.

## Check it yourself

Nothing here asks to be believed. This is how to compare the code with what runs on chain.

| Claim | How to check it |
|---|---|
| The contracts are the ones in this repository | Addresses are in [`deployments/46630.json`](deployments/46630.json) and [`46630.addons.json`](deployments/46630.addons.json). The sources are verified on the [explorer](https://explorer.testnet.chain.robinhood.com). The core sources were reformatted after the deploy, and `AtreidConfig`, `AtreidMath` and the vault share label were renamed. The explorer shows the earlier names. The runtime code is the same except for the compiler's metadata hash. |
| The verifiers belong to these circuits | Each deployed verifier holds the key hash in [`packages/circuits/vk/`](packages/circuits/vk). CI compiles the circuits with Noir 1.0.0 and compares the bytecode. [`ops/circuits-ci`](ops/circuits-ci) derives the keys with bb 5.3.0. |
| The compiled circuits were not swapped | `cd packages/circuits/target && sha256sum -c ../ARTIFACTS.sha256` |
| Nobody can move user funds | Read [`ShieldedPool.sol`](contracts/src/veil/ShieldedPool.sol). Then run [`VerifyRoles.s.sol`](contracts/script/VerifyRoles.s.sol), which checks that the deployer kept no role. |
| The listed assets are real | [`verify-chain-facts.ts`](ops/scripts/verify-chain-facts.ts) checks each mainnet token, feed and pool against official sources. |

## What is public, what is hidden

| Public | Hidden |
|---|---|
| That a Lease exists, its debt, tier and next deadline | What an agent holds |
| Each trade in a batch, without who made it | Who made each trade |
| Amounts that enter and leave the pool | The history behind a score or a tier |

The full privacy model, with its assumptions and limits, is in [docs/18](docs/18-zk-privacy.md). The threat model is in [docs/14](docs/14-security-and-compliance.md), and the risks for lenders and owners are on [atreid.run/risk](https://atreid.run/risk).

## Design rules

No upgradeable proxies. No function that lets an admin, guardian or operator send user funds to an address of their choice. No changeable `delegatecall`. No identity checks and no trusted hardware. Integer math only. The reasons are in [`docs/principles.md`](docs/principles.md), and the trade-offs made along the way are in [`DECISIONS.md`](DECISIONS.md).

## Contributing and license

Bug reports and careful reviews are the most useful contribution right now. See [`CONTRIBUTING.md`](CONTRIBUTING.md), and report vulnerabilities through [`SECURITY.md`](SECURITY.md), not in public issues.

Licensing is per file and explained in [`LICENSE.md`](LICENSE.md).

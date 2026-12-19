# 12. Testing and quality gates

Where tests run:
- **GitHub Actions** runs every automated test: Foundry, Noir, Slither, Vitest, and Anvil where a test needs a throwaway chain. A change only counts as done when CI is green.
- **Robinhood Chain testnet** is where contracts get tested live after deploy.
- **Vercel staging** is where the web app, API and indexer get tested end to end after deploy. Playwright and Lighthouse run from GitHub Actions against the staging URL.

## 1. Contracts: unit tests (`contracts/test/unit`)

Every function in `docs/04` and `docs/18` gets tests for: the success path, every error it can throw, every role check, and every event with exact arguments. Mocks: `MockERC20` (configurable decimals, including 6 and 18), `MockAggregator` (price, `updatedAt`, decimals, failure mode), `MockSwapRouter` (configurable fixed rate, short-change mode), `MockMultiplierToken`.

Also required:
- `MarketCalendar`: binary search with 0, 1, 2 and 500 windows; exact edges at `openTs`, `closeTs - preCloseSeconds` and `closeTs`; `calendarStale`; emergency close.
- `OracleRouter`: different heartbeats for open and closed sessions; feed decimals 8 and 18; multiplier; a feed that reverts.
- `RiskEngine`: `paramsHash` changes whenever any circuit parameter changes, and never otherwise.
- `AnchorVault`: share inflation on an empty vault doesn't pay off; interest after 1 second, 1 day and 365 days matches the formula within 1 wei per operation; moving tiers keeps the debt the same; writeOff with a full, partial and empty fund.

## 2. Fuzz (`contracts/test/fuzz`)

At least 10,000 runs per property: the math library against a high precision reference; every reel-in lowers tension (I5); ERC-4626 conversions never favor the depositor over the vault.

## 3. Invariants (`contracts/test/invariant`)

A handler that calls, at random: vault deposit and withdraw, shield and unshield, open Lease, fund, trade, settle, claim, borrow, repay, prove health, change mock prices, move time across session edges, poke, mark lapsed, Lantern reveal, reel-in, writeOff, cut, freeze, tier changes. The handler holds every note opening so it can check balances. All invariants I1 to I11 from `docs/04` section 11. At least 256 runs at depth 200. `fail_on_revert = false` for the handler, but the handler records every revert and checks it was an expected error.

## 4. Fork (`contracts/test/fork`)

Runs in CI against a fork of Robinhood Chain mainnet (`FORK_URL` from GitHub Secrets), using addresses from `packages/shared/src/addresses/4663.ts`:
- Full deploy and configuration.
- For every listed asset: a batch that swaps USDG to the asset and back through the real adapter, within oracle slippage.
- Real feed prices read and not stale.
- The multiplier matches the decision in `DECISIONS.md`.
- One full scenario: lender deposits, owner opens a Lease and funds it, tier raised by a test proof, borrow, trade, price drops (mocked on the fork), the agent stops proving, lapse, Lantern reveal, reel-in, writeOff.

## 5. Static analysis

- `slither` with no open High or Medium findings. Any accepted finding goes in `DECISIONS.md` with the reason.
- `forge coverage`: at least 95% of lines and 90% of branches in `src/`, excluding `interfaces/` and `verifiers/`.
- `forge fmt --check` passes.

## 6. Offchain

| Package | Tests |
|---|---|
| `shared` | `math.json` vectors pass identically in Solidity, Noir and TypeScript. Every fixture matches its schema. |
| `veil` | Poseidon2, commitments, nullifiers, Merkle roots and note encryption match the Noir and Solidity outputs. The scanner finds exactly the notes that belong to a key. |
| `sdk` | Unit tests with a mocked viem client. Integration tests in CI against Anvil with contracts deployed. |
| `mcp` | Every tool: valid input, invalid input, read-only mode refuses writes. |
| `prover` | Proofs for every circuit verify against the deployed verifiers. `verify-tier` gives the same answer twice. |
| `indexer` | Runs in CI against Anvil with a scripted scenario and checks every table. Checks that `batch_trade` never holds a Lease ID. |
| `keeper` | Never executes a reel-in when simulation fails or loses money. Settles and pokes on time. |
| `lantern` | Answers only valid `DecryptRequested` events. DLEQ proofs check out. Refuses anything else. |
| `web` | Vitest for components and formatting. Playwright on Vercel staging in dummy mode for every route. Playwright on Vercel staging in live mode against testnet for: deposit, shielded deposit, open Lease, fund, borrow, prove health, cut, reel-in. |
| `ops` | `check-copy` (no em or en dashes, no banned words), `check-addresses` (every address in `addresses/*.ts` has a verification entry). |

## 7. ZK circuits and Veil (`packages/circuits`, `contracts/test/veil`)

- **Noir tests** (`nargo test`) for every circuit: the valid path, and every constraint broken one at a time (negative balance, disabled asset, tension above θ_proof, wrong key, nonce not increased, tampered ScoreStats, wrong escape encryption). Each broken case must fail to prove.
- **Cross vectors:** Poseidon2, note commitments, nullifiers, Merkle roots and tension math must match across Noir, Solidity and TypeScript. At least 200 vectors.
- **End-to-end verifiers:** every circuit proven with `bb` and checked by its generated Solidity verifier in Foundry. Flipping one bit of any public input must be rejected.
- **Proof swapping:** a fuzz test that pairs valid proofs with other public inputs. Always rejected.
- **Double spend:** a reused nullifier is rejected. A root outside the last 100 is rejected.
- **Lapse and Lantern:** the full path from a missed deadline to `markLapsed`, 3 of 5 decryption shares with DLEQ proofs, `revealEscape`, scanning, and `reelIn`. A fake share is rejected. Two shares aren't enough.
- **Batches:** two-way netting, a failed swap leading to refunds, `maxBatchNotionalUsd`, claims before settlement rejected.
- **Epochs:** `poke` opens an epoch at exactly Δ and not at Δ minus 1 bps. Deadlines match `docs/18` section 6.2.
- **Leaks:** events and calldata from `trade`, `claimFill` and `fund` never contain `leaseId` or anything that leads to it.
- **Measurement:** verifier gas and proving time recorded as `docs/18` section 3 requires.
- **Circuit review:** an underconstrained checklist per circuit (every witness constrained, u128 range checks, no unconstrained division) in `packages/circuits/UNDERCONSTRAINED.md`.

## 8. Final quality gate

Required before mainnet:
1. `pnpm build`, `pnpm lint`, `pnpm typecheck` and `pnpm test` green in CI from a clean checkout.
2. `forge build`, `forge test` (including invariant and fork), and `forge coverage` meeting the thresholds, green in CI.
3. `slither` as in section 5.
4. Section 7 in full, including the measurement targets or adjustments recorded in `DECISIONS.md`.
5. Playwright in dummy and live mode green against Vercel staging.
6. Lighthouse per `docs/08` section 17, measured on Vercel staging.
7. The testnet rehearsal in `docs/13` section 5 passed.
8. `VerifyRoles` and `VerifyConfig` passed on testnet.

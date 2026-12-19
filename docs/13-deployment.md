# 13. Deployment

Atreid is live on testnet (46630). This is how a network is deployed, checked and handed over.

## 1. Keys

| Variable | Purpose |
|---|---|
| `DEPLOYER_PK` | Deploys and configures, then hands over every role |
| `KEEPER_PK` | Calendar, price epochs, settlement, lapses and the backstop liquidator |
| `REFERENCE_OWNER_PK`, `*_OPERATOR_PK` | The reference agents |
| `LANTERN_1_KEY` to `LANTERN_5_KEY` | One per Lantern member, each in its own service |
| `PILOT_PK` | The reference Pilot |

Each key lives only in the service that uses it (R2). The admin and guardian keys are never given to a script.

## 2. Services

`ops/railway/Dockerfile` builds one image for every Node service. `APP` picks the package: `indexer`, `prover`, `keeper`, `lantern`, `pilot`, `agents` or `replay`. The indexer needs Postgres. The web app runs on any Next.js host. `.env.example` lists every variable.

## 3. Testnet (chain 46630)

1. Run `ops/scripts/verify-chain-facts.ts --chain 46630`. What has no official testnet version gets a stand-in marked `MOCK_` (`SeedTestnet.s.sol`).
2. Build the circuits and verifiers with the pinned Noir and `bb`, and record their hashes.
3. Lantern genesis: create the five shares, register the combined key with `LanternGenesis.s.sol` and destroy the dealer polynomial.
4. `Deploy.s.sol`, verified on the explorer.
5. `Configure.s.sol` with the parameters in `docs/05` section 6 and the caps in `docs/18` section 13.
6. `HandOver.s.sol`: admin roles go to the timelock (300 seconds on testnet), guardian to its own address, and the deployer renounces everything.
7. `VerifyRoles.s.sol` and `VerifyConfig.s.sol` must pass.
8. Start the indexer, prover, keeper and Lantern, then the web app with `DATA_MODE=live`.

The add-ons, the agent layer, the Storm desk and the fleet layer each have their own script in `contracts/script/` and job in `ops/deploy-ci/`. None of them changes a core contract. The agent layer, the Storm desk and the fleet layer run on testnet only.

## 4. Checks after a deploy

Playwright runs against the deployed app: `e2e/dummy.spec.ts` with `DATA_MODE=dummy` and `e2e/live.spec.ts` with `DATA_MODE=live`. Lighthouse runs against the same address.

## 5. Testnet rehearsal

What a full rehearsal covers:
- Three reference agents active, with 500 or more trades in batches, over at least one weekend.
- A borrow at every reachable tier, and at least 10 price epochs with every Lease proving in time.
- Reel-ins in open and closed sessions, one lapse revealed by the Lantern, and one recovery with a member offline.
- One write-off covered by the Insurance Fund, one operator cut, one freeze and unfreeze.
- A shielded deposit and withdrawal by a lender.
- No breach reported by `ops/scripts/invariant-watch.ts`.

`ops/deploy-ci/rehearse-mainnet.sh` runs the whole deploy on a mainnet fork.

## 6. Mainnet caps

`Configure.s.sol` sets them and `VerifyConfig.s.sol` checks them. The values are in `docs/18` section 13. Only the timelock can raise them.

## 7. Mainnet gate

1. `docs/12` section 8 passes.
2. The rehearsal in section 5 is settled.
3. `verify-chain-facts.ts --chain 4663` passes for every listed asset.
4. The deployer holds twice the estimated gas.
5. The admin and guardian addresses are confirmed.
6. `/risk`, `/terms` and `/privacy` are live.
7. The protocol admin approves in writing.

## 8. Mainnet (chain 4663)

The steps of section 3 without mocks and with a 48 hour timelock. `deployments/4663.json` already holds the verified outside addresses. It has no Atreid contracts until the deploy.

## 9. After a deploy

Watch the invariants, feed ages, the calendar (loaded 30 days ahead), keeper gas, Lantern members, the prover queue and settlement delay. `/status` shows the public part. In an incident the guardian freezes or pauses, the cause is found, and the guardian lifts the freeze.

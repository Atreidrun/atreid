# Principles

These rules bind every change. Code comments refer to them by number.

Where documents differ, this file wins, then [docs/18](18-zk-privacy.md) (Veil), then [docs/04](04-contracts.md) and [docs/05](05-risk-math.md) for contracts, then [docs/08](08-web-app.md) for the interface.

| Code | Rule |
|---|---|
| R1 | **Never make up chain facts.** Every outside address (USDG, Stock Tokens, Chainlink feeds, Uniswap) comes from an official source and passes the onchain checks in [docs/03](03-chain-facts.md). An asset that can't be verified isn't listed. |
| R2 | **Keys stay where they are used.** Service keys live only in the service that needs them. They are never logged, shared or committed. |
| R3 | **The deployer keeps nothing.** After setup, admin rights belong to a timelock and the guardian role to a separate address. `VerifyRoles` must pass. |
| R4 | **No back doors.** No function lets an admin, guardian, operator or anyone else move lender funds or Lease balances to an arbitrary address. No changeable `delegatecall`, no generic `execute`, no upgradeable proxies. |
| R5 | **Honest privacy.** Zero knowledge proves the state of an account and the record of an agent, never who owns it. No identity checks and no trusted hardware. Claims stay within the table in [docs/18 section 1.1](18-zk-privacy.md), and its limits are shown on `/privacy`. |
| R6 | **No promised returns.** The Insurance Fund is a limited reserve and is always described as one. |
| R7 | **Caps.** Mainnet starts with the caps in [docs/18 section 13](18-zk-privacy.md). Only the timelock can raise them. |
| R8 | **Order of work.** A phase is done when its criteria are met and shown by a test run. |
| R9 | **Mainnet gate.** Nothing is deployed to mainnet before the gate in [docs/13](13-deployment.md) is settled. |
| R10 | **Two data modes.** The app runs fully with `DATA_MODE=dummy` and no chain, and with `DATA_MODE=live` from the indexer. Both use the same components, types and data shapes. |
| R11 | **Versions.** Dependencies are stable releases and locked. |
| R12 | **Language.** Code, comments, interface and documents are in English. |
| R13 | **Voice.** Plain and specific, as in [docs/17](17-lexicon.md). A limit is stated next to the feature it limits. |
| R14 | **Numbers.** Contracts and circuits use integers at the scales in [docs/05](05-risk-math.md). TypeScript uses `bigint`. Floating point is for display only. |
| R15 | **When unsure.** Pick the option that is safest for user funds and record it in [DECISIONS.md](../DECISIONS.md). |
| R16 | **Tests.** Automated tests run in CI. End-to-end tests run against a deployed app. |

# Slither triage

Run: 2026-11-27, Slither 0.11.6, forge 1.10.1, on Railway (service `slither-ci`, image in `ops/slither-ci/`).
Command: `slither . --filter-paths 'lib/|test/|script/|verifiers/' --exclude-informational --exclude-optimization`.
52 contracts, 136 results. The bb generated verifiers in `src/verifiers/` are left out: Slither 0.11.6 crashes on
their file level constant expressions (constant folding assertion), and they are generated code from Aztec's bb,
checked here by real proofs (`test/veil/RealProofsAll.t.sol`).

| Impact | Check | Count | Verdict |
|---|---|---|---|
| High | arbitrary-send-erc20 | 1 | False positive. `AnchorVault.repay` pulls from `shieldedPool`, an immutable address, and only that pool can call `repay`. |
| Medium | divide-before-multiply | 1 | Fixed. `OracleRouter.getPrice` now rounds once with `mulDiv` when a share multiplier applies. |
| Medium | reentrancy-no-eth | 2 | Accepted. `BatchSettler.settle` is `nonReentrant`, `record` is pool only, the pool and adapter addresses are immutable, and the only state written after the swap is the result flag of the asset being settled. |
| Medium | uninitialized-local | 12 | False positive. Locals that start at zero on purpose (sums, optional swap amounts). |
| Medium | incorrect-equality | 12 | False positive. Strict equality on enums, tier numbers, timestamps (`dt == 0`) and prices, never on token balances. |
| Medium | unused-return | 14 | False positive. Partial destructuring of `risk.params`, `risk.g` and `oracle.getPrice`, where the other fields are not needed. `setFeed` calls `latestRoundData` only to prove the feed answers. |
| Low | calls-loop | 49 | Accepted. Loops run over at most 7 listed assets or 4 tiers and call fixed protocol contracts. |
| Low | timestamp | 30 | Accepted. Deadlines, batches, heartbeats and interest are time based by design (docs/04, docs/05). |
| Low | missing-zero-check | 9 | Accepted. Constructor addresses are set once by `Deploy.s.sol`, which checks every predicted address, and `VerifyConfig` checks them after deploy. |
| Low | reentrancy-benign / reentrancy-events | 5 | Accepted. Same calls as above, all behind `nonReentrant`. |
| Low | shadowing-local | 1 | Accepted. No behavior impact. |



## Rerun 2026-11-28 (after Retire, SwapRouter02, cached paramsHash, split hasher, O(1) root check)
53 contracts, 135 results. `src/veil/Poseidon2Split.sol` is left out like the verifiers: generated from the pinned
poseidon2-evm Yul (rounds copied verbatim) and checked by the cross vectors. No new High or Medium. The divide-before-multiply
finding is gone. New Low only, all accepted:
- reentrancy-benign in `ShieldedPool.retireLease`: the external call is `vault.syncTier` on the immutable vault, behind `nonReentrant`.
- missing-zero-check on `NoteTree` constructor `pool_`: set by `Deploy.s.sol`, which checks every predicted address.
- shadowing-local: `MerkleTree.insert` return name `root` shadows the `root` function; no behavior impact.

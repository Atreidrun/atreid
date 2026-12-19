# Underconstrained checklist (docs/12 section 7)

Status (2026-11-27): rows filled by reading the code, now backed by real runs on nargo 1.0.0 and bb 5.3.0 (Railway job in `ops/circuits-ci/`):
- `nargo check` and `nargo compile --workspace` pass for all 13 circuits. `nargo test`: 29 of 29 library tests pass, including the Poseidon2 and Merkle cross vectors shared with Solidity and TypeScript, and the negative tests (wrong key, wrong secret, tampered stats, borrow beyond LTV, tension above theta).
- `lease_open`: a witness built with the SDK's own helpers (`ops/scripts/gen-proof-inputs.ts`) solves, bb proves it (233 ms server side, 8 threads) and verifies, and the generated Solidity verifier accepts it onchain and rejects a tampered public input and a tampered proof (`contracts/test/veil/RealProof.t.sol`).
- All 14 circuits (2026-11-28, retire added): a witness per circuit from `ops/scripts/gen-proof-inputs.ts` solves, bb proves (243 to 753 ms server side) and verifies, and the generated verifier accepts it onchain with the public input count ShieldedPool builds (`contracts/test/veil/RealProofsAll.t.sol`). Changed inputs and changed proofs are rejected, and a proof for one circuit fails on another circuit's verifier.
- Through ShieldedPool: `contracts/test/veil/PoolScenario.t.sol` runs 22 real proofs for every pool circuit in one deterministic scenario (open, fund, 8 health proofs, tier 1 from the note stats, borrow, trade, settle, claim, repay, withdraw, operator change, lapse and reveal, reel-in, retire, lender shielded withdrawal) against the bb verifiers.
- One negative witness per circuit (`Prover_bad.toml`) fails `nargo execute` with "Failed constraint": lease_open wrong owner key, fund note that does not add up, borrow past the limit, repay for another Lease, health with the wrong band, withdraw signed by the operator, tier 3 without 45 active days, operator cut that keeps the key, trade by a stranger, claim of a refund on a filled trade, reel seizing 1 unit too much, lender deposit of 0 shares, lender withdraw by another key, retire signed by the operator.
- Still open: one negative case per row is a sample, not proof that every witness is constrained. More negative cases per circuit (the open items below) and a review by a circuit auditor remain.

Circuit sizes (UltraHonk `circuit_size`): borrow 21,681; claim 11,957; fund 14,283; health 20,530; lease_open 5,960; lender_deposit 2,918; lender_withdraw 13,228; operator 10,080; reel 21,694; repay 11,590; tier 12,568; trade 27,333; withdraw 22,006.

Shared rules for every circuit:
- All amounts and balances are `u128`, all counters `u32`/`u64`. Noir range-checks typed integers, so no wrap.
- Wide products use `risk::mul_div_down`, which bounds the product to 250 bits and constrains the witnessed quotient (`q*d + r == a*b`, `r < d`). This is the only unconstrained helper.
- Every new note is tied to the old one by `assert_successor`: same lease, lease key, owner key, operator key, `nonce + 1`, salt from the chain `H(salt, nonce + 1)`.
- `spend` ties the old note to a public root (Merkle path), the nullifier to `leaseSecret` and `nonce`, and `leaseSecret` to the note through `leaseKeyHash`.
- `params.assert_hash` ties every parameter used to the public `paramsHash`.

| Circuit | Every witness constrained | u128 range checks | No unconstrained division | Notes |
|---|---|---|---|---|
| lease_open | yes: leaseSecret by leaseKeyHash, viewKey by viewKeyHash, r by the ephemeral key, salt by the commitment | balances fixed to 0 | yes | Owner key checked so nobody can open a Lease in someone else's name |
| fund | yes | `balance + amount` typed | yes | Operator or owner |
| trade | yes | `balance - amountIn` asserted non-negative first | yes | Risk checked after the trade at `minOut`; exposure cap per asset; only pairs with USDG |
| claim | yes: inner note, amountIn and minOut bound through the pending commitment | yes | uses mul_div_down | Refund path returns the original asset |
| borrow | yes | yes | yes | Debt after = public debt before + amount; ceiling refreshed |
| repay | yes | `balance >= amount` asserted | n/a | |
| health | yes | yes | yes | Band computed in circuit and must equal the public band; stats recomputed in circuit |
| withdraw | yes | `balance >= amount` asserted | yes | Owner key only; risk checked when debt > 0 |
| tier | yes | n/a | yes | Score recomputed from stats inside the note |
| operator | yes | n/a | n/a | Owner key only; cut forces operator key hash to 0 |
| reel | yes | `b[0] -= u` with `u <= b[0]` | yes | USDG first, then close factor and bonus; repay and seize must equal the computed values |
| lender_deposit | yes | yes | n/a | |
| lender_withdraw | yes | yes | n/a | Recipient is a public input, so it cannot be swapped |
| retire | yes: old note by the Merkle path and nullifier | every balance asserted 0 | n/a | Owner key only; no new note, so a retired Lease holds nothing. Debt zero is checked onchain |
| storm | yes: the note opens the public commitment, which the same transaction's health proof just wrote | no money moves | yes: worst tension of the four storms, low tide limits, against `debt_ceiling` (debt plus 1%) | Owner or operator key. The catalogue hash binds the week and all four storms, so a milder storm is refused. Prices and the epoch move are public and set by StormDesk |
| treaty | yes: the secret opens the commitment and the roster leaf at once, through one `key_hash` | no money moves | `last_proof + max_age >= epoch * 3600` on `u64`, overflow fails the proof | Nobody but the holder of the handshake secret. The root and hour are public and checked against the roster; TreatyDesk derives the period from the hour. The terms are inside the commitment, so softer terms are refused |
| herd | yes: the 8 fingerprints and blinds open the commitment, the threats open `acc` with `count` | no money moves | n/a | Anyone who has the manifest. The agent address is public and inside the commitment, so a copied manifest is refused. Threats past `count` must be 0, and an empty manifest is refused |

Open items to confirm when the tests run:
1. `assert_same_balances_except` in `reel` is redundant with `new.balances == b`; harmless.
2. `trade` with `debt_ceiling == 0` skips the risk check. Correct only if every path that creates debt refreshes the ceiling (borrow does). Confirm in the invariant test.
3. `health` uses `debt` from the vault as a public input. The contract must pass `vault.debtOf(leaseId)` at the same block.

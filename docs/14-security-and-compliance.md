# 14. Security and compliance

## 1. Threat model

| Threat | Mitigation |
|---|---|
| Operator steals funds | Funds can only leave the pool to the Lease owner, and only with a valid proof. No arbitrary calls. Trades only go through the batch settler for listed USDG pairs. |
| Operator burns value with bad trades | Oracle slippage limit on every batch, exposure cap per asset, post-trade health checked in the proof |
| Pool price manipulation | Risk uses Chainlink prices, not pool prices. Pools are only for execution. |
| Stale feeds while the market is closed | Tighter `CLOSED` parameters, stale haircut, separate heartbeats |
| Monday morning gap | Lower `CLOSED` and `PRE_CLOSE` LTVs, short epoch grace, Insurance Fund and reserves |
| Score gaming | Stats updated only by circuits, forced health proofs, step-by-step tier upgrades with a wait and a guardian veto |
| Leaked admin key | 48 hour timelock. No admin path that moves user funds. |
| Vault share inflation | `decimalsOffset` 6 and dead shares at deploy |
| Reentrancy | `ReentrancyGuard` on every external function that moves tokens. Checks, effects, interactions. |
| Corporate actions on Stock Tokens | Multiplier handled per the decision in `docs/03` |

### 1a. Veil threats

| Threat | Mitigation |
|---|---|
| Underconstrained circuit, for example minting a fake balance | Tests in `docs/12` section 7, the aggregate invariant, a dedicated circuit audit before caps go up |
| Bug in a generated verifier | Verifiers never hand edited, pinned `bb` version, cross verification |
| Agent stops proving while losing | Deadlines, lapse, Lantern, reel-in. Owner capital takes the first loss. |
| Lantern goes down | Alerts, 3 of 5 so two members can be offline, Insurance Fund |
| Lantern colludes | Can only lift privacy, can't move funds. Disclosed on `/privacy`. |
| Timing analysis | 60 second batches, disclosed in the honesty table |
| Price gap bigger than Δ | Short epoch grace, low `CLOSED` LTV, small caps |

## 2. Code rules

- No upgradeable proxies, no `delegatecall`.
- `SafeERC20` for every transfer.
- No `tx.origin`, no `selfdestruct`.
- Every parameter setter enforces a safe range (for example LTV at most LT minus 500 bps).
- Verifiers can only be replaced through the timelock, and a replacement pauses the affected function for `minDelay` so users can leave first.

## 3. Audits

Caps go up only after an external audit of the contracts, one of the circuits, and an audit contest.

## 4. Compliance

- Stock Tokens are tokenized debt securities that aren't offered to US persons. The web app says so and blocks addresses the sequencer screens.
- No KYC, no ZK-KYC, no TEEs. Compliance relies on the sequencer's sanctions screening, the association set on lender withdrawals, and front-end geoblocking.
- Front-end geoblocking for jurisdictions the issuer excludes, listed in `packages/shared/src/compliance.ts`, changeable without redeploying contracts.
- No promised returns. The banned words in `docs/principles.md` R6 are checked by `check-copy`.
- No governance token in the MVP.
- Privacy protocols carry more legal and regulatory risk than transparent ones. A legal review of Veil is required before caps go up, and strongly advised before mainnet.
- `/terms` and `/risk` are drafts and must be reviewed by a lawyer before caps go up.
- Voluntary view keys let users prove their history to an auditor or regulator.

## 5. Vulnerability disclosure

Private reports through GitHub, with a 72 hour response promise (`SECURITY.md`).

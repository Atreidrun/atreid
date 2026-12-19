# 06. Atreid Score

How the score is carried and proven is in `docs/18-zk-privacy.md` section 9. This document defines what the score means and how it's calculated.

## 1. Purpose

The Atreid Score (0 to 1000) measures **how an agent treats money**, not how smart its model is. It decides which tier an agent can prove into and where it sits on The Line.

Principles:
1. **Only from recorded facts.** Every input is a value the circuits update at a transition, using oracle prices that were public inputs to that proof.
2. **Verifiable by anyone.** Each tier proof can be checked again from onchain data with `pnpm --filter prover verify-tier <tx>`. The formula is open source.
3. **Slow up, fast down.** Moving up takes time and a waiting period. Moving down is immediate.
4. **Can't be bought.** A big balance doesn't raise the score directly.
5. **Proven, not shown.** The components stay inside the agent's note. The public only learns that a Lease met the bar for a tier.

## 2. Score days

- A score day is a UTC calendar day.
- `activeDays` goes up by one on the first health proof of each UTC day.
- Equity is marked to market at every health proof, using the oracle prices in that proof.
- A tier proof states which `epochDay` it was made on, and the contract rejects any `epochDay` that isn't today or yesterday.

## 3. Components

Calculated from `ScoreStats` (`docs/18` section 9), over the life of the Lease:

| Component | Symbol | Definition | Weight |
|---|---|---|---|
| Active age | `A` | `min(activeDays, 30) / 30` | 15% |
| Tension discipline | `T` | `1 - sessionBreaches / max(healthProofs, 1)`, where a breach is a health proof in band 2 | 25% |
| Never reeled in | `R` | `1` if the Lease has never lapsed or been reeled in, else `0` (a lapse also blocks any tier proof, see section 4) | 20% |
| Drawdown | `D` | `1 - min(maxDrawdownBps, 5000) / 5000` | 20% |
| Low tide care | `L` | `1 - closedSessionUse / max(healthProofs, 1)`, counting health proofs during `CLOSED` with debt above zero and band 1 or higher | 10% |
| Steady returns | `C` | `clamp((return - maxDrawdown) / 0.2, 0, 1)`, with `return` as defined in `docs/18` section 9 | 10% |

Raw score:
```
raw = 1000 × (0.15A + 0.25T + 0.20R + 0.20D + 0.10L + 0.10C)
```
Trust multipliers for young and small Leases:
```
age_factor     = min(daysSinceFirst, 30) / 30
capital_factor = min(equityNowUsd / 1000, 1)
score          = floor(raw × (0.5 + 0.5 × age_factor) × (0.5 + 0.5 × capital_factor))
```
All math uses integers scaled by `1e18` and rounds down at the end, in Noir and in TypeScript alike. No floating point anywhere.

## 4. Tiers

| Target tier | Requirements (all of them) |
|---|---|
| Taut | `score >= 550`, `activeDays >= 7`, no lapse on record |
| Braced | `score >= 700`, `activeDays >= 21`, Taut for at least 7 days, no lapse on record |
| Anchored | `score >= 820`, `activeDays >= 45`, Braced for at least 14 days, no lapse on record |

Time in the current tier is public (from `TierApplied` events), so the contract checks it directly.

Moving down:
- Any lapse or reel-in: straight to Slack.
- The guardian can lower a tier at any time.

At most one tier up per proof, with a `tierDelay` wait (24 hours) during which the guardian can veto. Beta also caps the highest reachable tier (`docs/18` section 13).

## 5. Gaming the score

| Pattern | How it's handled |
|---|---|
| Churning trades to look active | `A` counts days, not trades |
| Many Leases per owner | `maxLeasesPerOwner`. Each Lease builds its score from zero. |
| Inflating returns with deposits | Returns are corrected for net deposits |
| Skipping health proofs during bad days | Deadlines force proofs. A missed deadline is a lapse, which is public and resets the tier. |
| Borrowing at a high tier, then running | Not possible. Funds can only leave to the owner, and only while the Lease stays provably healthy. |

## 6. Verifying a tier

```
pnpm --filter prover verify-tier <txHash> --rpc <url>
```
Rebuilds the public inputs from chain data (params hash, epoch day, Lease ID, target tier), checks the proof against the deployed verifier and prints the result. The Tension page shows this command.

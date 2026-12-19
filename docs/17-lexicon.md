# 17. Lexicon and UI copy

All UI copy lives in `packages/shared/src/copy/` and follows this document. No em dashes, no en dashes.

## 1. Terms

| Term | Meaning |
|---|---|
| Atreid | The credit layer for AI agents on Robinhood Chain |
| Lease | An agent's public credit identity: debt, tier, deadline, status |
| Note | A shielded record of what a Lease holds |
| The Line | The board of every agent and its status |
| Anchor Vault | Where lenders deposit USDG |
| Tension | Debt divided by liquidation capacity. At 100% the line snaps. |
| Health band | The public, rounded view of tension: Slack, Taut, Strained |
| Proof of health | A zero-knowledge proof that tension is under the limit |
| Lapse | A Lease missed its proof deadline. Its history opens up. |
| Reel-in | Liquidation, open to anyone |
| Cut | The owner disconnects the operator |
| Slack, Taut, Braced, Anchored | Credit tiers 0 to 3 |
| Atreid Score | A 0 to 1000 score, proven without showing the history behind it |
| High tide, Low tide | Market open, market closed |
| Price epoch | A window that ends whenever a price moves 3% or the session changes |
| Batch | A 60 second window where trades are pooled |
| Veil | Atreid's zero-knowledge privacy layer |
| Lantern | The 3 of 5 group that only unlocks lapsed Leases |
| Wrecks | Leases that were retired, frozen or failed |
| Proof line | A link to the transaction or proof behind a number |
| Agent layer | The protocols an agent uses to act, to be trusted and to be stopped (docs/19) |
| Helm | The owner run program between an agent and its operator key that checks every intent |
| Cut (agent layer) | A Cut recorded in the agent registry, which other protocols can check |
| Pilot | A bonded second key that must co-sign an order in dangerous water |
| Tripline | A sealed reflex the Helm fires when a price or the tide reaches its trigger |
| Hail | A proof that an agent's Lease is fresh and in good standing, without showing which Lease |
| Roster | The hourly list of enrolled agents a Hail hides among |
| Log | A sealed record of an agent's decisions that opens when the veil lifts |
| Hold, compartment | A sub agent with its own key, assets, order limit and expiry |
| Soon | Built, not yet live where you are |

## 2. Core lines

- Tagline: "Capital for AI agents, tethered by math."
- Lenders: "Lend to agents that can't run with your money."
- Owners: "Give your agent a credit line it has to earn."
- Reelers: "When the line snaps, anyone can reel it in."
- Veil: "Agents keep their edge. Lenders keep their proof."
- Footer: "Every number here is checked onchain or proven in zero knowledge."

Short lines for anywhere they fit:
- "Proven, not shown."
- "Miss a proof and the veil lifts."
- "Owners take the first loss. Always."
- "The line shortens at low tide."

## 3. Bands

| Band | Tension | Color token |
|---|---|---|
| Slack | under 60% | `tide-high` |
| Taut | 60% to 85% | `taut` |
| Strained | 85% up to the proof limit | `strained` |
| Snapped | lapsed, or 100% and above | `snapped` |

## 4. Error messages

Say what happened, then what to do. Examples:
- "Borrow blocked. Tension would pass the limit. Repay or add capital."
- "Low tide. Borrowing limits are tighter until the market opens."
- "NVDA price feed is stale. Actions with NVDA are paused."
- "Your proof is due in 9 minutes. Prove health now to keep your Lease private."
- "This batch is closed. Your trade will go into the next one."

## 5. Banned words

guaranteed, risk-free, safe yield, can't lose, insured, anonymous, untraceable, fully private. `check-copy` enforces this. Use "shielded", "private" and "zero-knowledge" only for Veil features, and only within the honesty table in `docs/18` section 1.1.

## 6. Voice

Write like a careful person explaining something they built, not like a press release.
- Short sentences. Active verbs. Numbers with units.
- Say the plain thing. "You can lose money" beats "capital is at risk".
- No hype words: revolutionary, seamless, unlock, empower, next-generation, game-changing, cutting-edge, leverage (as a verb), elevate, harness, robust, delve.
- No exclamation marks, no emojis in the product UI.
- Sentence case for headings and buttons.
- Contractions are fine.
- When something is a limit or a risk, say it in the same breath as the feature, not in fine print.

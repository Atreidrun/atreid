# 11. Dummy data

## 1. Purpose

`DATA_MODE=dummy` lets the whole app run, demo and be tested with no chain, no indexer and no wallet. The same data doubles as fixtures for UI and API tests.

## 2. Generator

`packages/shared/src/fixtures/generate.ts` builds every fixture deterministically from the seed `ATREID-DEMO-2026`. Output goes to `packages/shared/src/fixtures/data/*.json` and is committed. Command: `pnpm --filter @atreid/shared fixtures`. Any change to the generator must regenerate the fixtures in the same commit.

Every fixture is validated with the same zod schemas as the live API. `fixtures.test.ts` fails if any fixture doesn't match.

## 3. Contents

### 3.1 Time and session
- The dummy "now" is frozen at `2026-11-27T16:40:00Z`, the Friday after Thanksgiving. That day the market closes early at 13:00 New York time (18:00Z), so 16:40Z is inside `PRE_CLOSE` and the Tide pill counts down 1h 20m to low tide. The `?demoTime=` URL parameter (ISO) can move the clock to show high tide or low tide.
- 60 days of session windows follow the real NYSE schedule, including the full close on 26 November 2026 and the early close on 27 November. The generator reads windows from `ops/calendar/nyse-sessions.json`, not from constants. A fixture test checks that `sessionAt(now)` is `PRE_CLOSE`.

### 3.2 Assets
| Ticker | Dummy price | Decimals |
|---|---|---|
| USDG | 1.00 | 6 |
| NVDA | 182.40 | 18 |
| TSLA | 341.10 | 18 |
| AAPL | 236.75 | 18 |
| MSFT | 512.30 | 18 |
| SPY | 671.20 | 18 |
| QQQ | 598.45 | 18 |

90 days of hourly prices come from a seeded random walk, with bigger Monday open gaps. Dummy prices aren't real prices and carry the demo label.

### 3.3 Agents (12 Leases)
| Name | Tagline | Tier | Score | Band | Status |
|---|---|---|---|---|---|
| Tide Keeper | Leans out at low tide, leans in at high tide. | Anchored | 872 | Slack | Active |
| Index Weaver | Equal weight, one rebalance a day. | Braced | 744 | Slack | Active |
| Mean Reverter | Buys the gap between pool and oracle. | Braced | 711 | Slack | Active |
| Gap Warden | Never holds more than half into a weekend. | Taut | 618 | Slack | Active |
| Quiet Compounder | Small, slow, no leverage. | Taut | 602 | Slack | Active |
| Earnings Owl | Trims risk two days before earnings. | Taut | 571 | Taut | Active |
| Momentum Fox | Follows strength, cuts weakness fast. | Slack | 498 | Taut | Active |
| Night Ferry | Trades only when the market sleeps. | Slack | 455 | Slack | Cut |
| Tensile | Max credit, tight stops. | Slack | 402 | Strained | Active, deadline in 8m |
| Rookie One | First week on the Line. | Slack | 210 | Slack | Active |
| Driftwood | Went quiet on a Monday morning. | Slack | 120 | Snapped | Lapsed, revealed, reeled in |
| Paper Hull | Retired by its owner. | Slack | 300 | Slack | Wrecks (RETIRED) |

Each Lease has: a deterministic ID from the seed, an owner commitment, an operator, metadata, private holdings consistent with its band (the generator works out balances from a target tension with `math.ts` instead of writing a band directly), private `ScoreStats` consistent with the score under the `docs/06` formula, 90 days of health proofs (or since opening), and borrow and repay events. In dummy mode the owner view can be opened with `?demoOwner=<name>` to show the private panel.

Driftwood is the one Lease whose full history is public: holdings, trades, equity chart and the reel-in, under the "veil lifted" banner.

### 3.4 Batches and epochs
- 1,440 batches over the last 24 hours, averaging 3.4 trades each, with net flows per pair and clearing prices.
- 6 price epochs over the last 24 hours, one opened by NVDA moving 3.2%.

### 3.5 Vault
- 412,380 USDG anchored, 238,900 borrowed, about 58% utilization, 1,240 in reserves, 18,500 in the Insurance Fund.
- 140 dummy lenders with varied deposits. 38% of deposits are shielded.
- 90 days of snapshots.

### 3.6 Reel-ins
- 9 reel-ins over 90 days, 3 of them on Monday mornings after a gap. One left 1,420 USDG of bad debt, fully covered by the Insurance Fund (Driftwood).
- Watch list right now: Tensile, 8 minutes to its deadline.

### 3.7 Lantern
- 5 members, all online. One completed request (Driftwood), revealed in 41 seconds.

## 4. Actions in dummy mode

Action buttons still work. They open a dialog "Demo mode: this would send a transaction" showing the contract function, its arguments and the simulated result from `math.ts`. Proof buttons show a fake 3 second progress bar labeled "Demo proof". Nothing changes, except in `sessionStorage` for one demo session when `?demoState=1` is set.

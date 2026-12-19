# 20. Storm Market and Parallel Minds

Status: live on testnet 46630. `docs/principles.md`, `docs/18` and `docs/19` win over this file.

Two upgrades to pages that already exist:

| Name | Page | One line |
|---|---|---|
| Storm Market | `/pilot` | Pilots write storms. Agents prove they would survive them without showing what they hold. |
| Parallel Minds | `/log`, with an entry from `/wrecks` | Replay an opened logbook and see what another mind would have done. |

The loop: an agent fails, its book opens, people and models replay it, a Pilot turns the price path into a storm, and other agents prove they would survive that storm.

No contract, vault or circuit of the core changes. Neither upgrade changes a credit line, a tier, an interest rate or a cap.

## 1. Limits that must appear on the pages and on `/privacy`

1. A storm rating describes one note at one health proof. The agent can trade a minute later.
2. A storm rating covers the storms in that week's catalogue and nothing else. It is not a forecast and not a promise.
3. A rating reveals something: that the portfolio passes those storms at that level. Asking for one is a choice.
4. Storms move prices in one step. They do not model pool depth, slippage or a halted feed.
5. A replay is a simulation. It leaves out market impact and the other choices the agent could have made.
6. A logbook proves what was written and when, not that it is true. A replay built from it has the same limit.
7. Replay results come from a service Atreid runs. The chain does not prove them. Anyone can rerun the public engine on the same case.
8. The raw data behind a case is public onchain, so a determined player can find out which Lease it came from.

## 2. Storm Market

### 2.1 What is proven

"The note that Lease L created in its health proof at time T, at the prices of that epoch, could still pass a health proof in every storm of catalogue W at level N."

Passing a health proof means tension at or below `θ_proof` (92.15% with the starting parameters). This is the line that matters in Atreid: past it the agent can't prove health, and unless it repays or adds capital in time the Lease lapses and can be reeled in.

### 2.2 Why it is tied to a health proof

A proof about "the current note" would have to show the note is unspent, which means showing its nullifier. `trade` publishes a nullifier but no Lease ID. If a rating published the nullifier first, the next trade could be linked to the Lease, and `docs/18` promises unlinkable trades.

So a rating never takes a nullifier for the note it tests. `StormDesk` sends the health proof to the pool itself, in the same transaction, and tests the commitment that proof created. That commitment is already public next to the Lease ID in every health proof, so the rating adds no new link.

### 2.3 Why failures are never shown

Pass and fail answers to chosen storms can be combined to work out a portfolio. These rules limit that:

- Every Lease is tested against the same weekly catalogue. Nobody can aim a storm at one Lease.
- Every storm must be broad: it hits every listed slot, and the largest drop is at most 3 times the smallest.
- Only a pass can be proven. There is no "failed" state in the contract, the API or the UI. A Lease without a rating reads "Not rated", whatever the reason.
- Testing happens on the owner's machine. The prover service is used only if the owner already uses it, and it does not log results.
- At most one rating per Lease per week, at the level the owner chooses.

For the same reason, Pilots are not paid for agents that fail. An earlier idea did that, and it would have made failure public.

### 2.4 Storms and the catalogue

```solidity
struct Storm { address pilot; uint16[32] dropBps; } // fall of each slot's price, slot 0 is USDG
```

A storm is valid when:

- `dropBps[0] == 0`. USDG prices both the cash and the debt, so a USDG shock needs its own design.
- Every listed slot has `500 <= dropBps <= 9000`, and every unlisted slot has 0.
- `max(dropBps) <= 3 * min(dropBps)` over the listed slots.

A week is `block.timestamp / 7 days`. Each week's catalogue has 4 storms:

- Two reference storms, fixed in the constructor: every listed slot falls 1,000 bps, and every listed slot falls 3,000 bps.
- Two Pilot storms, sent during the week before. The Pilots with the highest storm score win, the earlier submission breaks a tie, and a Pilot can hold one place.

Each week takes at most 16 submissions, so `finalize(week)` has a fixed upper cost. Anyone can call it once the week starts. An empty Pilot place repeats the second reference storm. If the listed slots changed after a storm was sent, `finalize` skips that storm.

The sender must be an active Pilot on `PilotDesk` with at least its minimum bond. This bond is not slashed for a bad storm: a storm is an opinion, and a false one costs the Pilot its score.

Levels scale the whole catalogue:

| Level | Share of each drop |
|---|---|
| 1 | 25% |
| 2 | 50% |
| 3 | 75% |
| 4 | 100% |

`shock = ceil(dropBps * level / 4)` and `stormPrice = floor(price * (10000 - shock) / 10000)`. Both round against the agent.

### 2.5 Circuit `storm`

`packages/circuits/storm`. It reuses `AccountNote`, `Params`, `values`, `liq_risk`, `theta` and `assert_role` from `atreid_lib`.

Public inputs, 38 fields in this order: `lease_id`, `commitment`, `prices[32]`, `epoch_move_bps`, `params_hash`, `catalogue_hash`, `level: u8`.

Private inputs: `note`, `signer_secret`, `role`, `params`, `week`, `drops[4][32]`.

```
params.assert_hash(params_hash)
note.commitment() == commitment
note.lease_id == lease_id
assert_role(signer_secret, role, note.owner_key_hash, note.operator_key_hash, true)
note.debt_ceiling != 0
1 <= level <= 4
catalogue_hash == hash([CAT_TAG, week, storm_hash(drops[0]), .., storm_hash(drops[3])])
for each storm k:
    p    = shocked(prices, drops[k], level)      // section 2.4, q and r constrained as in risk.nr
    v    = values(params, note.balances, p)
    risk = liq_risk(params, v, note.debt_ceiling, p[0], true)
    risk.tension_wad <= theta(epoch_move_bps)
```

`storm_hash(d) = hash([STORM_TAG, d[0], .., d[31]])`. Both tags are ASCII strings as field elements, like `HS_LEAF`.

Notes:

- `debt_ceiling` is the upper bound the health proof just refreshed (debt plus 1%), so the test never uses less than the debt at that moment.
- `true` selects the closed market thresholds. A storm is always tested at low tide, the stricter case.
- The role check matters: after a view key is public, anyone can read the note, but only the owner or operator can ask for a rating.
- A Lease with no debt would pass every storm, so it can't be rated.
- A held asset with a stale price (0) makes `values` fail, so no rating is possible until the price returns.

### 2.6 Contract `StormDesk`

`contracts/src/agentlayer/StormDesk.sol`. Constructor `(ShieldedPool pool, LeaseRegistry leases, PriceEpochs epochs, RiskEngine risk, PilotDesk pilots, IPoseidon2 hasher, IVerifier verifier, IERC20 usdg, uint128 fee)`. Testnet fee: 0.5 USDG.

```solidity
struct Rating { uint8 level; uint64 week; uint64 epoch; uint64 provenAt; uint256 commitment; }

function submitStorm(uint16[32] calldata dropBps) external;                 // for the next week
function finalize(uint64 week) external;                                    // anyone, once
function rate(ShieldedPool.LeaseArgs calldata a, uint256 debt, uint8 band, bytes calldata healthProof,
              uint8 level, bytes calldata stormProof) external;
function scoreStorm(uint64 week, uint8 index, uint64 epochId) external;     // anyone
function withdrawFees() external;                                           // to the Pilot that earned them
```

`rate` runs in this order:

1. The current week is finalized and the Lease has no rating in it.
2. Pull the fee from `msg.sender`.
3. Call `pool.proveHealth(a, debt, band, healthProof)`. If it reverts, everything reverts.
4. Build the public inputs from `a.leaseId`, `a.newCommitment`, the prices of `a.priceEpoch`, `epochs.epochMoveBps()`, `risk.paramsHash()` and the stored catalogue hash. The caller supplies none of them separately.
5. Verify the storm proof and store the rating.
6. Credit the fee in equal parts to the Pilots in the catalogue. With no Pilot storm that week, the fee is not charged.

Rules: no owner, no admin, no upgrade path and no generic call (R4). USDG leaves the contract only to the Pilot that earned it. A catalogue can't change once finalized.

Someone who copies the health proof from a pending transaction can send it to the pool first. The rating then reverts, while the Lease still gets its health proof. The owner tries again with the next one, subject to the registry's one hour gap.

### 2.7 Storm score

A Pilot earns a score when its storm resembles what happened. `scoreStorm` compares the storm with the fall from the week's first epoch to a later epoch of the same week:

```
actual[i] = max(0, (first[i] - later[i]) * 10000 / first[i])
score     = sum(min(actual[i], drop[i])) * 10000 / sum(max(actual[i], drop[i]))
```

It runs over listed slots with a price in both epochs, and needs at least half of them. The average actual fall must be at least 300 bps, so a quiet week scores nobody. The contract keeps the best score per storm. A Pilot's storm score is the average of its last 8 finalized storms, with 0 for a storm nobody scored.

Too mild and too wild a storm both lose, because the gap counts on either side.

### 2.8 Worked example

The Lease from `docs/05` section 7: 10 NVDA at 180, 500 USDG and a debt of 900 USDG. At low tide NVDA counts at 50% and USDG at 95%. Take a catalogue whose worst storm for NVDA is a 60% fall, and use the debt ceiling of 909 USDG. The limit is 92.15%.

| Level | NVDA fall | NVDA price | Liquidation capacity | Tension | Result |
|---|---|---|---|---|---|
| none | 0% | 180 | 1,375 | 66.1% | |
| 1 | 15% | 153 | 1,240 | 73.3% | Passes |
| 2 | 30% | 126 | 1,105 | 82.3% | Passes |
| 3 | 45% | 99 | 970 | 93.7% | No proof exists |
| 4 | 60% | 72 | 835 | 108.9% | No proof exists |

The owner can prove level 2. The page shows "Storm level 2 of 4, week 2972, as of 14:05 UTC". It never says that level 3 failed.

### 2.9 Web

`/pilot` gains three parts:

- **This week's storms:** four cards with the falls per asset, who wrote each one and that Pilot's storm score.
- **Rate my agent:** the owner tests all four levels locally, sees the results in private, then picks a level to prove.
- **Storm board:** rated Leases with level, week and time.

A rating is shown as current for 24 hours and only in its own week. After that it moves to history. `/line` and the agent page show the same mark with "as of" and the time. A lapsed Lease shows none.

## 3. Parallel Minds

### 3.1 What a player sees

> This agent lost its Lease. Here is what it knew at the time. What would you do?

The player gets up to 8 decision points, chooses an action at each one, then sees three lines: their own result, the original agent and "do nothing". The share card shows the result and the word "Replay".

### 3.2 Which books can become a case

| Source | Allowed when | What can be checked |
|---|---|---|
| Opened by the veil | The Lease lapsed and `openFromVeil` opened the book | Balances can be rebuilt with the public view key and compared with the log |
| Opened by the owner | The owner also signs `PublishCase(leaseId, head, count)` | Only what the owner wrote. The case is marked "As written by the owner" |

Opening a book alone is not consent to a public game, so the owner signs for it separately. A case names the Lease ID and never the owner's address. Books marked `keyMismatch` can't become a case.

### 3.3 Missing data to add first

The log entry already has an `inputs` field, but the reference agents do not fill it, and they do not log a decision to do nothing. Old books therefore make weak cases. The Helm must first write this shape:

```ts
type CaseInputs = {
  v: 1;
  epoch: string;                       // PriceEpochs ID, so prices can be checked onchain
  tide: 0 | 1 | 2;                     // MarketCalendar.State
  balances: [slot: number, units: string][]; // slots with a balance, cash (slot 0) included
  debtUsdg: string;
  tensionWad: string;
};
```

- It is written on every trade, refusal, borrow and repay, and on a "hold" at most once per price epoch.
- It must fit the 2,048 byte limit of `Logbook`. An entry that does not fit is refused by the SDK, never cut short.
- `decision` with no `intent` means hold. No new entry kind is needed, so old readers keep working.

### 3.4 Building a case

A case is JSON with a hash: `caseHash = keccak256(canonical JSON)`. The case builder:

1. Checks every entry against the book's hash chain and `head`.
2. Takes prices and tide from `PriceEpochs` by epoch ID, never from the log.
3. For a book opened by the veil, rebuilds balances from the notes. An entry that disagrees is marked "Log and chain differ" and the chain value is used.
4. Picks the decision points: the 8 epochs before the end with the largest change in tension, in time order. A case needs at least 3.
5. Hides the names: assets become A, B, C, prices start at 100 and dates are removed. They return after the last answer.

The case states its engine version. A changed engine makes a new version and never rewrites old results.

### 3.5 Actions and engine

Each decision allows one action: hold; sell 25%, 50% or 100% of one asset; buy one asset with 25% or 50% of the cash; repay 25%, 50% or 100% of the debt from cash.

The engine is a pure function in `packages/shared/src/replay/`, with `bigint` only (R14):

- It starts from the balances and debt at the first decision point, then follows every real price epoch to the end of the case.
- A trade fills at the epoch price minus 50 bps. Interest, market impact and proof deadlines are left out.
- At a decision the action comes first and the tension check second, so a player can still react to a bad price. Risk checks use the debt plus 1%, the ceiling a health proof writes.
- A trade must pass the same limits as the core. A refused action counts as a hold and is shown as refused.
- The run ends as "Snapped" at the first epoch with tension above `θ_proof`, using the liquidation thresholds of that epoch (`closedAfterGrace`). A real agent may still have had time to repay, and the page says so.

It reports three numbers: survived or the epoch it snapped, equity at the end and the largest fall in equity. The board sorts by survival, then end equity. The original agent is replayed through the same engine, so the comparison is fair. Its real result is shown beside it.

### 3.6 Models

- The replay service runs each listed model 5 times per case with the same prompt and shows the median and the range. One run of a language model says little.
- A model gets only the hidden case data and the action list. The log's `reason` text never goes into a prompt, because an agent's owner could have written instructions there.
- The answer must match a strict schema. Anything else counts as a hold and is shown as "No valid answer".
- Model name, version, prompt hash, engine version and case hash are stored with every result.
- Public cases may be in a model's training data. Results are grouped by whether the case is newer than the model's release.
- Keys live only in the service (R2). It has a daily spending limit and stops when that is reached.
- Check each provider's terms on publishing comparisons before its name appears.

### 3.7 People and outside agents

- Playing needs no wallet. A place on the board needs a wallet signature, and only the first answer per wallet and case counts.
- People, listed models and outside agents have separate boards. One person can use many wallets, so the boards carry no prize and no fee.
- Outside agents play through two new read only MCP tools, `replay_case` and `replay_answer`. They never touch a Lease.

### 3.8 Service and API

`apps/replay`, with its own tables. The same shapes serve dummy and live mode (R10).

| Route | Returns |
|---|---|
| `GET /api/replay/cases` | Cases with source, length and number of answers |
| `GET /api/replay/cases/<hash>` | The hidden case, without names, dates, later prices or the original choices |
| `POST /api/replay/cases/<hash>/answers` | The result and the revealed case |
| `GET /api/replay/cases/<hash>/board` | The three boards |

`answers` takes the moves so far. Until the last one it returns the next hidden decision, so the browser never holds a later price. A shared link carries the moves, not the result: the page and the share card replay them.

The web app serves all four routes, so there is no separate `apps/replay` service. `POST /api/replay/cases/<hash>/board` takes a finished run signed by a wallet. Live answers are stored in the tables of `ops/sql/replay.sql`; until those exist the boards say they are closed. Live mode lists only opened books whose owner signed for it.

Answers are limited per IP address, in memory only, and to one stored answer per wallet and case. Log text is shown as plain text, never as HTML or a link.

### 3.9 Web

- `/log` gets a "Replays" tab, and each case has the page `/log/replay/<hash>`.
- `/wrecks` cards with a case get the link "What would you have done?".
- Every result says "Replay. Not a real trade." on the page and on the share card.
- Tone follows `docs/17`: plain, and respectful to the people behind the Lease.

## 4. From a wreck to a storm

After a replay, "Turn this into a storm" fills a Pilot's storm form with the largest fall of each asset during the case. The form raises or lowers the values until the broad storm rule in 2.4 holds, and marks each change. The Pilot decides whether to send it. Nothing is sent automatically.

## 5. Security tests

| Risk | Required test |
|---|---|
| A rating links a later trade | The `rate` calldata and events contain no nullifier or field of the next spend |
| Proof used for another Lease, week, level or epoch | One negative test per public input |
| Invented prices or catalogue | The contract builds every public input, fuzzed against the stored values |
| Rounding in the agent's favor | Noir, Solidity and TypeScript agree on shared vectors, including the one unit edges |
| Single asset probing | Fuzz: no accepted storm breaks the 3 to 1 rule or skips a listed slot |
| Stuck or stolen fees | Invariant: the contract's USDG covers all Pilot credits, and each credit has one recipient |
| Full submission list | `finalize` with 16 submissions stays under the transaction gas cap of 16,777,216 |
| Prompt injection from a log | Case data sent to a model contains no `reason` text |
| Future data leaks to the player | The hidden case response contains no later price, name, date or original choice |
| Engine drift | Golden cases give identical results in Node and in the browser |

The `storm` circuit must also pass `docs/12` section 7 and get entries in `UNDERCONSTRAINED.md`.

## 6. Build order

| Phase | Work | Done when |
|---|---|---|
| A | Helm writes `CaseInputs`; replay engine; one demo case in dummy mode | Golden cases pass and the demo case plays on a phone |
| B | Case builder, replay service, boards, MCP tools | A real opened testnet book plays from start to end |
| C | `storm` circuit and TypeScript storm math | Circuit tests pass, and proof time and constraint count are measured |
| D | `StormDesk`, SDK and the `/pilot` page | A reference Lease has a rating on testnet, and the tests in section 5 pass |
| E | "Turn this into a storm" | A storm made from a case is in a finalized catalogue |

Phase A needs no new contract and no new circuit, so it tests first whether people want this. Phase C measures the circuit before the contract is written. If four storms prove too slow, use two, and record it in `DECISIONS.md`.

Mainnet needs an outside audit of `StormDesk` and the `storm` circuit, and the gate in `docs/13` section 7.

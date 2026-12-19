# 21. Evolving Fleet, Machine Treaties, Herd Immunity, Silent Unwind

Status: live on testnet 46630, deployment recorded in `deployments/46630.addons.json`. `docs/principles.md`, `docs/18`, `docs/19` and `docs/20` win over this file. No core contract, circuit, cap, tier or credit line changes.

| Name | Page | New contract | New circuit |
|---|---|---|---|
| Evolving Fleet | `/holds` | `Fleet` | none, it reads storm ratings |
| Machine Treaties | `/hail` | `TreatyDesk` | `treaty` |
| Herd Immunity | `/cut` | `HerdGuard` | `herd` |
| Silent Unwind | `/tripline` | none | none, the core already nets |

None of the contracts has an owner, an admin function, an upgrade path or a generic call. Only `TreatyDesk` holds USDG, and it can pay only the two parties of a treaty (R4).

## 1. Limits that must appear on the pages

1. A fleet stage shows that a Lease passed storms. It says nothing about profit.
2. The chain does not enforce a fleet budget or an immunity check on trades. The owner's Helm does.
3. A treaty can promise only what its circuit proves: a tier, a fresh health proof and no lapse on record.
4. A party can lose its bond because its Lease was frozen or its machine was offline, not only because it broke its word.
5. An agent states its own components. The chain can't tell which model really runs.
6. A listed component is something owners reported after a Cut. It is not proof that the component caused the loss.
7. Silent Unwind delays a stop by 2 to 4 minutes. The price can fall further in that time.
8. Batch totals and single trade sizes stay public. Which Lease sent them does not.

## 2. Evolving Fleet

A storm rating belongs to a Lease, not to a compartment. So every strain is a top agent with its own Lease, and the fleet records the family tree.

- `launch(seed, ceiling)`: the owner fixes the starting budget of a strain and a ceiling for the whole fleet. Neither can change.
- `addStrain(fleetId, agent, parent, genome)`: same owner, active top agent bound to a Lease, used once. `genome` is a hash of the strategy, so the strategy stays sealed. A strain with a parent needs that parent alive at stage 1 or more.
- Budget: the most a strain may put into new positions in one UTC day. `seed * 2^stage`, stages 0 to 4.
- `record(agent)`: anyone, once a week, reads this week's StormDesk rating. A rating at level `stage + 1` or higher counts as a pass; at stage 4, level 4 keeps the stage. Two passes in consecutive weeks raise the stage by one if the ceiling has room. A rating at the level of the current stage keeps the stage and resets the passes.
- Decay: a strain that records nothing loses one stage for every two full weeks missed. Views apply it at once, so no one has to call anything for the budget to shrink.
- `retire`: the owner at any time. Anyone may retire a strain whose agent was cut or expired or whose Lease lapsed or retired. Budget 0, for good.

Invariant: the budgets of living strains never add up to more than the ceiling.

The Helm refuses a buy that would pass the day's budget (`fleet_budget`). Reductions are never limited.

## 3. Machine Treaties

Two wallets put up USDG bonds and promise, for a number of periods, that their agents stay in good standing.

Terms of one side: lowest tier, oldest allowed health proof, and whether a lapse on record is allowed.

```
party_tag  = H(TAG_PARTY, key_hash, salt)
commitment = H(TAG_TERMS, party_tag, min_tier, max_age, require_clean)
```

`key_hash` is the agent's handshake key. A side shows its counterparty `party_tag` and the terms, so the counterparty can check the commitment without learning which agent it is. The public sees only the commitment. The salt must be random, because key hashes are public.

Circuit `treaty`. Public: roster `root`, `epoch`, `commitment`. It proves that a roster leaf of that hour belongs to the committed key and meets the committed terms.

Flow:

1. `propose`: side A names B, both commitments, both bonds, the period (1 to 30 days) and the number of periods (1 to 52), and pays its bond. A can withdraw the offer until B signs.
2. `sign`: B pays its bond. Period 0 starts.
3. `comply(id, side, epoch, root, proof)`: anyone, for the current period or the one that ended less than one hour ago. The roster hour must start inside that period.
4. `settle`: anyone. The first period whose deadline passed with one side missing ends the treaty and that side's bond goes to the other. If both are missing, each gets its own bond back. When every period is kept, each gets its own bond back.
5. `agreeToEnd`: when both sides call it and nothing is overdue, each gets its own bond back.

Payouts are credits that each party withdraws itself. Bonds are capped by a constructor value.

## 4. Herd Immunity

A manifest has 8 places for component fingerprints (model, prompt, tools, data sources). A fingerprint is `keccak256(kind ":" name)` modulo the field.

```
leaf_i     = H(TAG_LEAF, fingerprint_i, blind_i)
commitment = H(TAG_MANIFEST, agent, leaf_0 .. leaf_7)
```

- `seal(agent, commitment)`: the agent's owner, while the agent is active.
- `report(agent, i, fingerprint, blind, leaves)`: the owner of an agent that was cut opens one place. The manifest must have been sealed at least one day before the Cut and the agent must be bound to a Lease. One report per agent. A fingerprint enters the list after reports from 2 different owners in the same season.
- A season is 90 days and starts with an empty list, at most 64 entries. A wrong listing therefore ends by itself, since no admin can remove it.
- `prove(agent, proof)`: circuit `herd` shows that none of the 8 sealed fingerprints is on the current list. The proof is bound to the agent, so nobody can copy another agent's commitment and proof.

An agent reads "Immune to the current list" or "Not shown". There is no infected state, and a new entry makes every earlier proof out of date.

Open weakness: two wallets with a Lease each can get a harmless component listed for a season. Nothing in the core reads the list, and the page shows how many owners reported each entry.

The Helm option `requireImmunity` refuses new buys without a current proof.

## 5. Silent Unwind

`BatchSettler` already nets every batch: sells meet buys at the oracle price and only the rest reaches the pool. What is missing is that stops of different agents land in the same 60 second batch, since each machine reacts at its own moment.

The rule needs no transaction and no new trust: **an order that fires on a price epoch trades in batch `floor(openedAt / 60) + 3`.** Every Helm works out the same batch from public data. Stops and dip buys that the same epoch set off meet there. A Helm that is late trades at once.

The epoch that set an order off is fixed at that moment: a later price neither moves the batch nor calls the order off, and an order that would expire while it waits trades at once.

The owner turns it on per Helm (`meet`), because waiting costs 2 to 4 minutes. The page shows, per batch, how much traded and how much of it reached the pool.

Not built: a sealed tally of armed stops under Lantern's threshold key, so buyers could see the total before it fires. It needs a second Lantern key and a change to all five member services, because the first key guards escape keys.

## 6. Running it

| Who | What |
|---|---|
| Keeper, hourly | `Fleet.record` for each rated strain, `Fleet.retire` for a dead one, `TreatyDesk.settle` when due, roster enrollment as before |
| Agent | `AGENT_MEET`, `AGENT_REQUIRE_IMMUNITY`, `AGENT_TREATY_KEYS`, `AGENT_TREATY_PARTIES`, `AGENT_MANIFEST`: treaty proofs and a fresh immunity proof every 10 minutes when one is needed |
| Owner, in the browser | Strategy file, treaty card and key file, manifest file. They are made there and never sent |

A treaty card holds the party tag and the terms. It goes to the other side. The key file holds the salt and stays with the Helm: with the salt, anyone can test which public handshake key is behind a side.

## 7. Tests

| Risk | Check |
|---|---|
| Budget over the ceiling | Fuzz: the sum of budgets of living strains stays at or under the ceiling |
| One good week repeated | One record per week, passes must be consecutive |
| Treaty pays a stranger | Fuzz: bonds in equal credits plus live bonds, payouts only to the two sides |
| Old proof for a new period | Roster hour outside the period is refused |
| Copied manifest | Proof for another agent address is refused |
| Report made up after the loss | Manifest sealed under a day before the Cut is refused |
| Hash drift | The same vectors in Noir, Solidity and TypeScript |

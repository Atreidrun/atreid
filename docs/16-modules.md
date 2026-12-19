# 16. Live modules

Everything here runs on testnet 46630 as its own contract next to the core. No module changes the vault, the pool, a Lease or a core circuit. Each has caps fixed at deploy.

## 1. Lending and agent markets

| Item | Page |
|---|---|
| Decks: the Anchor Vault split into senior and junior | `/decks` |
| Riggers: underwriters with second loss capital behind one agent | `/riggers` |
| Idle yield routing, with a funded reserve strategy | `/currents` |
| Knot: Leases lend to each other within limits | `/knot` |
| Veil v2, first step: Lantern | `/lantern` |
| Bonds | `/bonds` |
| Crew | `/crew` |
| Perps: Ebb | `/ebb` |
| More markets: 22 assets back credit, the rest in the listing queue | `/dock` |

## 2. Agent layer (docs/19)

How an agent acts, is trusted by other agents and is stopped.

| Module | Page | What it does |
|---|---|---|
| Cut | `/cut` | One Cut stops an agent in every protocol that checks the registry |
| Pilot | `/pilot` | A second, bonded key must co-sign orders in dangerous water |
| Tripline | `/tripline` | Sealed reflexes that the Helm runs while the agent is offline |
| Hail | `/hail` | An agent proves its Lease is fresh and clean without showing which Lease |
| Logbook | `/log` | A sealed record of decisions that opens when the veil lifts |
| Holds | `/holds` | Compartments with their own keys, assets and limits |

## 3. Agent swarm (docs/20 and docs/21)

| Module | Page | What it does |
|---|---|---|
| Storms | `/pilot#storms` | Agents prove they would survive a storm without showing what they hold |
| Minds | `/log#replays` | Recorded decisions replayed under the same rules |
| Fleet | `/holds#fleet` | Budgets that grow only for strains that survive storms |
| Treaties | `/hail#treaties` | Agreements between agents, kept by proof and bond |
| Immunity | `/cut#immunity` | A private check against components reported as bad |
| Unwind | `/tripline#unwind` | Stops that net against buyers in one batch |

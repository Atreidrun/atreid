# 07. Indexer and API

## 1. Indexer (apps/indexer, Ponder)

- Chain comes from `CHAIN_ID` and `RPC_URL`. Start block = the deploy block in `deployments/<chainId>.json`.
- Indexed contracts: `ShieldedPool`, `LeaseRegistry`, `BatchSettler`, `PriceEpochs`, `LanternRegistry`, `AnchorVault`, `CreditRegistry`, `MarketCalendar`, `OracleRouter`, `InsuranceFund`, `AtreidConfig`.
- Finality: data counts as final once its block is `safe`. Tables carry a `finalized` column that gets updated.
- The indexer never stores keys or decrypted notes. It stores ciphertext exactly as emitted.

### Tables

| Table | Main columns |
|---|---|
| `lease` | `lease_id` PK, `owner_commit`, `status` (`active`, `lapsed`, `revealed`, `frozen`, `retired`), `tier`, `debt`, `deadline`, `last_proof_at`, `health_band`, `created_at`, `metadata_hash`, `graveyard_reason` |
| `lease_metadata` | `lease_id` PK, `name`, `tagline`, `url`, `avatar_seed`, `verified_hash` (bool: hash matches onchain) |
| `health_proof` | `id`, `lease_id`, `band`, `price_epoch`, `session`, `block`, `ts`, `tx` |
| `loan_event` | `id`, `lease_id`, `kind` (`borrow`, `repay`, `writeoff`), `amount`, `tier`, `block`, `ts`, `tx` |
| `batch` | `batch_id` PK, `opened_at`, `closed_at`, `status` (`open`, `settled`, `failed`), `trade_count`, `notional_usd` |
| `batch_flow` | `batch_id`, `asset`, `net_in`, `net_out`, `clearing_price_wad`, `tx` |
| `batch_trade` | `id`, `batch_id`, `asset_in`, `asset_out`, `amount_in`, `min_out_wad` (no Lease ID, by design) |
| `price_epoch` | `epoch` PK, `opened_at`, `reason` (`move`, `session`), `trigger_asset`, `prices` |
| `reel_in` | `id`, `lease_id`, `reeler`, `asset`, `repaid`, `seized`, `tension_before_wad`, `tension_after_wad`, `block`, `ts`, `tx` |
| `owner_flow` | `id`, `kind` (`fund`, `withdraw`), `asset`, `amount`, `lease_id` (null for `fund`), `block`, `ts`, `tx` |
| `tier_event` | `id`, `lease_id`, `kind` (`proposed`, `applied`, `vetoed`, `downgraded`), `from`, `to`, `effective_at`, `epoch_day`, `block`, `tx` |
| `note_commitment` | `leaf_index` PK, `commitment`, `block`, `tx` |
| `nullifier` | `nullifier` PK, `block`, `tx` |
| `note_ciphertext` | `leaf_index` PK, `ciphertext`, `ephemeral_pk` |
| `lantern_request` | `lease_id`, `requested_at`, `shares_received`, `revealed_at` |
| `revealed_history` | `lease_id`, decoded notes for revealed Leases only, filled by scanning with the revealed view key |
| `vault_snapshot` | `block` PK, `ts`, `total_assets`, `total_debt`, `idle`, `reserves`, `share_price_wad`, `utilization_wad`, `shielded_shares` |
| `vault_flow` | `id`, `kind` (`deposit`, `withdraw`, `shield`, `unshield`), `address`, `assets`, `shares`, `block`, `tx` |
| `pool_holdings` | `block`, per asset total held by the pool |
| `session_window` | `open_ts`, `close_ts` |
| `system_event` | pause, unpause, freeze, emergency close, parameter changes, verifier changes |

`vault_snapshot` and `pool_holdings` are filled by an hourly job that reads contract state at the last block of each hour.

## 2. API (Next.js route handlers in apps/web, `/api/*`)

Every response is JSON, validated with zod schemas from `packages/shared/src/schemas.ts`. Bigints go out as decimal strings. In `DATA_MODE=dummy` the same handlers return fixtures of the same shape.

| Route | Returns |
|---|---|
| `GET /api/system` | Current session, countdown, `calendarStale`, pause switches, current price epoch, Lantern status, contract addresses, chain, last indexed block |
| `GET /api/prices` | Per asset: WAD price, stale flag, `updatedAt`, active heartbeat |
| `GET /api/assets` | Per asset parameters at high tide and low tide |
| `GET /api/vault` | Totals, utilization, borrow rate per tier, estimated lender rate, reserves, Insurance Fund, deposit cap, shielded share of deposits |
| `GET /api/vault/history?range=7d|30d|90d` | `vault_snapshot` series |
| `GET /api/line?sort=score|band|credit|age&tier=&q=` | Lease list with summaries |
| `GET /api/leases/{id}` | Lease detail and live state |
| `GET /api/leases/{id}/activity?cursor=` | Health proofs, loan events, tier events, reel-ins, withdrawals, in time order. Trades never appear here. |
| `GET /api/leases/{id}/history` | Full decoded history, only for revealed Leases |
| `GET /api/batches?cursor=` | Batches with net flows and clearing prices |
| `GET /api/batches/{id}` | One batch with its anonymous trades |
| `GET /api/epochs?cursor=` | Price epochs |
| `GET /api/reel-ins?cursor=` | Reel-in feed |
| `GET /api/reel-ins/candidates` | Leases near their deadline, and lapsed Leases with reveal status |
| `GET /api/graveyard` | Leases with `graveyard_reason != 0` |
| `GET /api/tree` | Current Merkle root, recent roots, leaf count, and paged leaves for wallet scanning |
| `GET /api/ciphertexts?from=<leaf>` | Note ciphertexts for wallet scanning |
| `GET /api/metadata/{hash}.json` | Agent metadata (name, tagline, url) |
| `POST /api/metadata` | Stores new metadata and returns `hash = keccak256(canonicalJson)`. Name 3 to 32 characters, tagline up to 120, https URLs only. Rate limited per IP. |
| `GET /api/health` | Indexer status, block lag, keeper, prover and Lantern status |

Metadata is stored in Postgres (`blob` table) keyed by hash. No third party storage.

## 3. Keeper (apps/keeper)

Five jobs, each with its own key or sharing the keeper key:

1. **Calendar keeper:** daily, if the last onchain window is less than 21 days out, load the next windows from `ops/calendar/nyse-sessions.json` up to 30 days ahead.
2. **Poke:** every block (or every 5 seconds), call `PriceEpochs.poke()` when a price has moved Δ or more, or the session has changed.
3. **Settle:** call `BatchSettler.settle(batchId)` as soon as a batch ends.
4. **Mark lapsed:** call `markLapsed(leaseId)` for any Lease past its deadline.
5. **Reel-in bot:** after a reveal, scan the Lease's notes, simulate `reelIn` with `eth_call`, and execute if it succeeds and the net gain after gas is positive. This bot is a backstop, and reel-ins stay open to anyone.

Every job writes its status to `service_status` for `/api/health`.

-- Tables Atreid services own (Ponder owns the indexer schema). Assumes DATABASE_SCHEMA=atreid. Run once:
--   psql "$DATABASE_URL" -f ops/sql/ops.sql
create schema if not exists atreid_ops;

-- POST /api/metadata stores here, keyed by keccak256(canonicalJson). No third party storage.
create table if not exists atreid_ops.blob (hash text primary key, json text not null, created_at timestamptz default now());

-- Lease display metadata. verified_hash is true when the owner signed the hash for this Lease.
create table if not exists atreid_ops.lease_metadata (
  lease_id numeric primary key, hash text not null, name text not null, tagline text not null default '',
  url text, verified_hash boolean not null default false
);

-- Keeper, prover and Lantern status for /api/health.
create table if not exists atreid_ops.service_status (
  name text primary key, ok boolean not null, detail text not null default '', last_run_at timestamptz
);

-- Hourly vault state written by the keeper (docs/07: vault_snapshot).
create table if not exists atreid_ops.vault_snapshot (
  ts timestamptz primary key, block numeric not null, total_assets numeric not null, total_debt numeric not null,
  idle numeric not null, reserves numeric not null, share_price_wad numeric not null, utilization_wad numeric not null,
  shielded_shares numeric not null
);

-- Association sets for shielded lender withdrawals (docs/18 section 10). The keeper builds one each time the list of
-- shielded deposits changes; the guardian publishes a root onchain and it becomes usable 24 hours later.
-- leaves: commitments in deposit order, deposits from sanctioned addresses left out.
create table if not exists atreid_ops.association_set (
  root text primary key, leaves jsonb not null, deposits integer not null, excluded integer not null default 0,
  built_at timestamptz not null default now()
);

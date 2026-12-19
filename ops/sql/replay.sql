-- Boards for replays (docs/20 section 3.7). Apply once to the web app's database before turning the boards on.
-- It keeps what the player signed and the result the server worked out. No IP address, name or email.
create schema if not exists atreid_replay;
create table if not exists atreid_replay.answers (
  case_hash   text        not null check (case_hash ~ '^0x[0-9a-f]{64}$'),
  wallet      text        not null check (wallet ~ '^0x[0-9a-f]{40}$'),
  board       text        not null check (board in ('people', 'agents')),
  actions     text        not null check (length(actions) <= 80),
  engine      integer     not null,
  snapped_day integer,
  equity_bps  integer     not null,
  signature   text        not null,
  at          timestamptz not null default now(),
  primary key (case_hash, wallet)
);
create index if not exists answers_rank on atreid_replay.answers (case_hash, board, (snapped_day is null) desc, equity_bps desc, at);
-- Written by the model runner only, one row per model and case.
create table if not exists atreid_replay.models (
  case_hash   text        not null check (case_hash ~ '^0x[0-9a-f]{64}$'),
  name        text        not null,
  version     text        not null,
  prompt_hash text        not null,
  engine      integer     not null,
  runs        integer     not null check (runs >= 5),
  kept        integer     not null,
  median_bps  integer     not null,
  low_bps     integer     not null,
  high_bps    integer     not null,
  newer_case  boolean     not null,
  at          timestamptz not null default now(),
  primary key (case_hash, name, version)
);
alter table atreid_replay.models add column if not exists invalid integer not null default 0;
-- What the model runner spent per UTC day, in millionths of a USD, so a restart can't reset the daily limit.
create table if not exists atreid_replay.model_spend (
  day       date   primary key,
  micro_usd bigint not null default 0
);

// One pass over every case and listed model, then exits. A row that exists for the same prompt and engine is skipped.
// Nothing runs without a model list and a daily limit. Env: MODELS_JSON (src/runner.ts), MODEL_DAILY_USD,
// ANTHROPIC_API_KEY (never logged), REPLAY_API_URL, DATABASE_URL (tables in ops/sql/replay.sql).
import Anthropic from "@anthropic-ai/sdk";
import postgres from "postgres";
import { ENGINE_VERSION, ReplayAnswerSchema, ReplayCasesSchema } from "@atreid/shared";
import { LimitReached, MAX_OUTPUT_TOKENS, PROMPT_HASH, modelsFrom, playCase, type Ask, type Play, type Purse } from "./runner.js";

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};
const log = (o: object) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }));
const models = modelsFrom(process.env.MODELS_JSON);
const limit = Math.floor(Number(env("MODEL_DAILY_USD")) * 1e6);
if (!models.length) throw new Error("MODELS_JSON lists no model");
if (!Number.isFinite(limit) || limit <= 0) throw new Error("MODEL_DAILY_USD must be a positive number");
const api = new URL("/api/replay/cases", env("REPLAY_API_URL")).href;
const sql = postgres(env("DATABASE_URL"), { max: 1 });
// No silent retries: a retried call can be billed twice and the limit would not see it.
const client = new Anthropic({ maxRetries: 0 });

const ask: Ask = async (model, system, user, moves) => {
  // No fallback model: a board row must come from the model it names. A refusal counts as no valid answer.
  const r = await client.messages.create({
    model, max_tokens: MAX_OUTPUT_TOKENS, system, messages: [{ role: "user", content: user }],
    output_config: {
      effort: "low",
      format: { type: "json_schema", schema: { type: "object", properties: { move: { type: "string", enum: moves } }, required: ["move"], additionalProperties: false } },
    },
  });
  const text = r.stop_reason === "end_turn" ? r.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("") : null;
  return { text, inputTokens: r.usage.input_tokens, outputTokens: r.usage.output_tokens };
};
const play: Play = async (hash, actions) => {
  const res = await fetch(`${api}/${hash}/answers`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ actions }) });
  if (!res.ok) throw new Error(`replay API ${res.status}`);
  return ReplayAnswerSchema.parse(await res.json());
};
const purse: Purse = {
  limit,
  spent: async () => Number((await sql`select micro_usd from atreid_replay.model_spend where day = (now() at time zone 'utc')::date`)[0]?.micro_usd ?? 0),
  add: async (x) => {
    await sql`insert into atreid_replay.model_spend (day, micro_usd) values ((now() at time zone 'utc')::date, ${x})
      on conflict (day) do update set micro_usd = atreid_replay.model_spend.micro_usd + excluded.micro_usd`;
  },
};

try {
  const cases = ReplayCasesSchema.parse(await (await fetch(api)).json());
  log({ cases: cases.length, models: models.map((m) => m.id), limitUsd: limit / 1e6, spentUsd: (await purse.spent()) / 1e6 });
  for (const c of cases) {
    for (const m of models) {
      const [row] = await sql`select 1 from atreid_replay.models where case_hash = ${c.hash} and name = ${m.name} and version = ${m.id} and prompt_hash = ${PROMPT_HASH} and engine = ${ENGINE_VERSION}`;
      if (row) continue;
      const released = Date.parse((await client.models.retrieve(m.id)).created_at);
      const r = await playCase(c.hash, m, play, ask, purse);
      const newer = Date.parse(r.caseAt) > released;
      await sql`insert into atreid_replay.models (case_hash, name, version, prompt_hash, engine, runs, kept, median_bps, low_bps, high_bps, newer_case, invalid)
        values (${c.hash}, ${m.name}, ${m.id}, ${PROMPT_HASH}, ${r.engine}, ${r.runs}, ${r.kept}, ${r.medianBps}, ${r.lowBps}, ${r.highBps}, ${newer}, ${r.invalid})
        on conflict (case_hash, name, version) do update set prompt_hash = excluded.prompt_hash, engine = excluded.engine, runs = excluded.runs, kept = excluded.kept,
          median_bps = excluded.median_bps, low_bps = excluded.low_bps, high_bps = excluded.high_bps, newer_case = excluded.newer_case, invalid = excluded.invalid, at = now()`;
      log({ case: c.hash, model: m.id, ...r });
    }
  }
} catch (e) {
  if (e instanceof LimitReached) log({ stopped: e.message });
  else {
    log(e instanceof Anthropic.APIError ? { error: `model API ${e.status ?? "connection"}`, type: e.name } : { error: (e as Error).message.slice(0, 200) });
    process.exitCode = 1;
  }
} finally {
  log({ spentUsdToday: (await purse.spent().catch(() => 0)) / 1e6 });
  await sql.end();
}

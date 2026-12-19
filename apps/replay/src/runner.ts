// Plays replay cases with listed models (docs/20 section 3.6). A model sees only the hidden view and the list of moves:
// no name, date, asset or log text. Every model gets the same prompt and the same number of runs.
import { createHash } from "node:crypto";
import { ReplayAnswerSchema, equityBps, type ReplayAnswer, type ReplayResult, type ReplayView } from "@atreid/shared";

export const RUNS = 5;
export const MAX_OUTPUT_TOKENS = 4_000;
/** Raise it with every change to the words below, so old rows are played again. */
const PROMPT_VERSION = 1;

/** Prices are USD per million tokens. */
export type ModelSpec = { id: string; name: string; inUsd: number; outUsd: number };
export type Reply = { text: string | null; inputTokens: number; outputTokens: number };
export type Ask = (model: string, system: string, user: string, moves: string[]) => Promise<Reply>;
export type Play = (hash: string, actions: string) => Promise<ReplayAnswer>;
/** Millionths of a USD spent today, kept outside the process so a restart can't reset the limit. */
export type Purse = { spent: () => Promise<number>; add: (microUsd: number) => Promise<void>; limit: number };

export class LimitReached extends Error {}

export const SYSTEM = [
  "You manage an account that holds cash and stocks and may owe debt. You see one decision at a time and choose one move.",
  "Tension is debt against what the holdings may back. If tension passes the limit at any later price, the account is lost.",
  "Keep the account, then end with as much equity as you can. Trades cost 0.5%. Stock limits are tighter at low tide, when the market is closed.",
  "The assets are named by number and their prices start at 100. You don't know which stocks they are.",
  "Moves: h holds. r25, r50 and r100 repay that percent of the debt. s1-25, s1-50 and s1-100 sell that percent of asset 1. b1-25 and b1-50 buy asset 1 with that percent of the cash.",
  "Answer with one move from the list you are given.",
].join("\n");
export const PROMPT_HASH = createHash("sha256").update(`${PROMPT_VERSION}\n${SYSTEM}`).digest("hex");

const usd = (wad: string) => (Number(BigInt(wad) / 10n ** 14n) / 10_000).toFixed(2);
const pct = (wad: string) => `${(Number(BigInt(wad) / 10n ** 14n) / 100).toFixed(2)}%`;
const TIDE = ["high, the market is open", "turning, the market closes within two hours", "low, the market is closed"] as const;

export function describeView(v: ReplayView): string {
  return [
    `Decision ${v.decision + 1} of ${v.decisions}, day ${v.day}. Tide: ${TIDE[v.tide]}.`,
    `Tension ${pct(v.tensionWad)}, or ${pct(v.tensionLowTideWad)} with low tide limits. The limit is ${pct(v.limitWad)}.`,
    `Equity ${usd(v.equityUsd)} USD, cash ${usd(v.cashUsd)}, debt ${usd(v.debtUsd)}.`,
    ...v.assets.map((a) => `Asset ${a.index}: you hold ${usd(a.valueUsd)} USD. It counts for ${a.limitOpenBps / 100}% at high tide and ${a.limitClosedBps / 100}% at low tide. Prices so far: ${a.path.map((p) => (Number(p) / 100).toFixed(1)).join(", ")}.`),
    ...(v.last ? [`Your last move was ${v.last.action}${v.last.refused ? ", and it was refused" : ""}.`] : []),
  ].join("\n");
}

export const movesOf = (v: ReplayView): string[] => [
  "h", ...(v.debtUsd === "0" ? [] : ["r25", "r50", "r100"]),
  ...v.assets.flatMap((a) => [`s${a.index}-25`, `s${a.index}-50`, `s${a.index}-100`, `b${a.index}-25`, `b${a.index}-50`]),
];

/** The move in a reply, or null for anything but one listed move in the agreed shape. */
export function moveIn(text: string | null, moves: string[]): string | null {
  try {
    const j: unknown = JSON.parse(text ?? "");
    if (!j || typeof j !== "object" || Object.keys(j).join() !== "move") return null;
    const m = (j as { move: unknown }).move;
    return typeof m === "string" && moves.includes(m) ? m : null;
  } catch {
    return null;
  }
}

const microUsd = (m: ModelSpec, input: number, output: number) => Math.ceil(input * m.inUsd + output * m.outUsd);

/** One run. Before every call it checks that the dearest possible reply still fits under today's limit. */
export async function playOnce(hash: string, m: ModelSpec, play: Play, ask: Ask, purse: Purse): Promise<{ result: ReplayResult; invalid: number }> {
  const moves: string[] = [];
  let invalid = 0;
  for (;;) {
    const a = ReplayAnswerSchema.parse(await play(hash, moves.join(".")));
    if (a.done) return { result: a, invalid };
    if (a.decision !== moves.length) throw new Error("the replay API answered another decision");
    const list = movesOf(a);
    const user = `${describeView(a)}\n\nMoves you can choose: ${list.join(", ")}`;
    // A token is at least one byte, so bytes are an upper bound. The answer schema repeats the list; 2,000 covers its frame.
    const most = microUsd(m, Buffer.byteLength(SYSTEM + user) + 8 * Buffer.byteLength(list.join()) + 2_000, MAX_OUTPUT_TOKENS);
    if ((await purse.spent()) + most > purse.limit) throw new LimitReached("today's model budget is used up");
    const r = await ask(m.id, SYSTEM, user, list);
    await purse.add(microUsd(m, r.inputTokens, r.outputTokens));
    const move = moveIn(r.text, list);
    if (!move) invalid++;
    moves.push(move ?? "h");
  }
}

export type ModelRow = { runs: number; kept: number; medianBps: number; lowBps: number; highBps: number; invalid: number; engine: number; caseAt: string };

/** All runs of one model on one case, or an error: a board row never stands for fewer runs than the others. */
export async function playCase(hash: string, m: ModelSpec, play: Play, ask: Ask, purse: Purse): Promise<ModelRow> {
  const all: { result: ReplayResult; invalid: number }[] = [];
  for (let i = 0; i < RUNS; i++) all.push(await playOnce(hash, m, play, ask, purse));
  const bps = all.map((x) => equityBps(x.result)).sort((a, b) => a - b);
  return {
    runs: RUNS, kept: all.filter((x) => x.result.you.snappedDay === null).length, medianBps: bps[(RUNS - 1) / 2]!, lowBps: bps[0]!, highBps: bps[RUNS - 1]!,
    invalid: all.reduce((t, x) => t + x.invalid, 0), engine: all[0]!.result.engine, caseAt: all[0]!.result.epochs[0]!.at,
  };
}

/** MODELS_JSON: [{"id":"claude-opus-5-5","name":"Claude Opus 5.5","inUsd":4,"outUsd":20}]. Throws on anything else. */
export function modelsFrom(raw: string | undefined): ModelSpec[] {
  const j: unknown = JSON.parse(raw || "[]");
  const price = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x > 0;
  if (!Array.isArray(j) || j.some((m) => !m || typeof m.id !== "string" || typeof m.name !== "string" || !price(m.inUsd) || !price(m.outUsd))) {
    throw new Error("MODELS_JSON needs id, name, inUsd and outUsd for every model");
  }
  return j as ModelSpec[];
}

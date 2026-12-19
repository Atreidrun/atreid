// The boards of a replay (docs/20 section 3.7): people, listed models and outside agents, each on its own. A place
// needs a wallet signature over the moves; the server replays the moves, so nobody can claim a result.
import { z } from "zod";
import { answerReplay, type ReplayResult } from "./view.js";
import { ENGINE_VERSION, caseHash, type ReplayCase } from "./engine.js";
import { demoCase } from "./demo.js";

export const REPLAY_ANSWER_TYPES = {
  ReplayAnswer: [{ name: "caseHash", type: "bytes32" }, { name: "actions", type: "string" }, { name: "board", type: "string" }, { name: "engine", type: "uint32" }],
} as const;
export const replayAnswerDomain = (chainId: number) => ({ name: "Atreid Replays", version: "1", chainId }) as const;

export const ReplayBoardIdSchema = z.enum(["people", "agents"]);
export type ReplayBoardId = z.infer<typeof ReplayBoardIdSchema>;
export const ReplayEntrySchema = z.strictObject({ wallet: z.string().regex(/^0x[0-9a-f]{40}$/), snappedDay: z.number().nullable(), equityBps: z.number(), at: z.string() });
export type ReplayEntry = z.infer<typeof ReplayEntrySchema>;
export const ReplayModelSchema = z.strictObject({
  name: z.string(), version: z.string(), runs: z.number(), kept: z.number(), medianBps: z.number(), lowBps: z.number(), highBps: z.number(),
  invalid: z.number(), // moves with no valid answer, over all runs; each counted as a hold
  newerCase: z.boolean(), // the case is newer than the model's release, so it can't be in its training data
});
export type ReplayModel = z.infer<typeof ReplayModelSchema>;
export const ReplayBoardSchema = z.strictObject({ hash: z.string(), open: z.boolean(), answers: z.number(), people: z.array(ReplayEntrySchema), agents: z.array(ReplayEntrySchema), models: z.array(ReplayModelSchema) });
export type ReplayBoard = z.infer<typeof ReplayBoardSchema>;
export const ReplaySubmitSchema = z.strictObject({
  actions: z.string().min(1).max(80), board: ReplayBoardIdSchema, wallet: z.string().regex(/^0x[0-9a-fA-F]{40}$/), signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
});
export const BOARD_SIZE = 20;

/** The result to store for a finished run, or null when the moves are refused, unfinished or written another way. */
export function boardResult(c: ReplayCase, actions: string): { snappedDay: number | null; equityBps: number; engine: number } | null {
  const r = answerReplay(c, actions);
  // `actions` in a result stops at a snap, so two texts can't stand for one run.
  if (!r?.done || r.actions !== actions) return null;
  return { snappedDay: r.you.snappedDay, equityBps: equityBps(r), engine: ENGINE_VERSION };
}
export const equityBps = (r: ReplayResult): number => Number((BigInt(r.you.endEquityUsd) * 10_000n) / (BigInt(r.startEquityUsd) || 1n));

/** Runs that kept the Lease first, then more equity, then the earlier answer. */
export const rankEntries = (xs: ReplayEntry[]): ReplayEntry[] =>
  [...xs].sort((a, b) => Number(b.snappedDay === null) - Number(a.snappedDay === null) || b.equityBps - a.equityBps || a.at.localeCompare(b.at)).slice(0, BOARD_SIZE);

// ---------- Demo data: made up players, real results from the engine ----------

const play = (n: string, actions: string, hour: number): ReplayEntry => {
  const r = boardResult(demoCase, actions);
  if (!r) throw new Error(`demo board: ${actions}`);
  return { wallet: `0x${n.repeat(40)}`.slice(0, 42), snappedDay: r.snappedDay, equityBps: r.equityBps, at: `2026-11-27T${String(hour).padStart(2, "0")}:05:00.000Z` };
};
export function demoBoard(): ReplayBoard {
  const people = [play("a1", "s3-100.h.h.h.h.h.h", 9), play("b7", "s3-50.r50.h.h.h.h.h", 11), play("c4", "h.h.r25.s3-50.h.h.h", 13)];
  const agents = [play("d2", "r100.h.h.h.h.h.h", 10), play("e9", "s3-25.s3-50.r50.h.h.h.h", 12)];
  return { hash: caseHash(demoCase), open: true, answers: people.length + agents.length, people: rankEntries(people), agents: rankEntries(agents), models: [] };
}

// Storage for the replay boards (docs/20 section 3.7). Dummy mode shows demo players and stores nothing. Live mode uses
// the tables in ops/sql/replay.sql; without them the boards stay closed and replays keep working.
import "server-only";
import { verifyTypedData, type Hex } from "viem";
import {
  BOARD_SIZE, REPLAY_ANSWER_TYPES, boardResult, caseHash, demoBoard, replayAnswerDomain,
  type ReplayBoard, type ReplayBoardId, type ReplayCase, type ReplayEntry, type ReplayModel,
} from "@atreid/shared";
import { CHAIN_ID } from "@/components/addons/data";
import { DATA_MODE } from "./data";

const closed = (hash: string): ReplayBoard => ({ hash, open: false, answers: 0, people: [], agents: [], models: [] });
const db = async () => (await import("./liveCore")).sql;
type Row = { wallet: string; snapped_day: number | null; equity_bps: number; at: Date };
const entry = (r: Row): ReplayEntry => ({ wallet: r.wallet, snappedDay: r.snapped_day, equityBps: r.equity_bps, at: new Date(r.at).toISOString() });

export async function replayBoard(c: ReplayCase): Promise<ReplayBoard> {
  const hash = caseHash(c);
  if (DATA_MODE === "dummy") return { ...demoBoard(), hash };
  try {
    const sql = await db();
    const of = (b: ReplayBoardId) => sql<Row[]>`select wallet, snapped_day, equity_bps, at from atreid_replay.answers where case_hash = ${hash} and board = ${b}
      order by (snapped_day is null) desc, equity_bps desc, at limit ${BOARD_SIZE}`;
    const [people, agents, models, [n]] = await Promise.all([
      of("people"), of("agents"),
      sql<{ name: string; version: string; runs: number; kept: number; median_bps: number; low_bps: number; high_bps: number; newer_case: boolean; invalid: number }[]>`
        select name, version, runs, kept, median_bps, low_bps, high_bps, newer_case, invalid from atreid_replay.models where case_hash = ${hash} order by kept desc, median_bps desc limit ${BOARD_SIZE}`,
      sql<{ n: number }[]>`select count(*)::int as n from atreid_replay.answers where case_hash = ${hash}`,
    ]);
    return {
      hash, open: true, answers: n?.n ?? 0, people: people.map(entry), agents: agents.map(entry),
      models: models.map((m): ReplayModel => ({ name: m.name, version: m.version, runs: m.runs, kept: m.kept, medianBps: m.median_bps, lowBps: m.low_bps, highBps: m.high_bps, newerCase: m.newer_case, invalid: m.invalid })),
    };
  } catch {
    return closed(hash);
  }
}

export type SubmitOutcome = "stored" | "already" | "unfinished" | "bad_signature" | "closed";

/** Checks the signature, replays the moves and keeps the first answer of a wallet for a case. */
export async function submitAnswer(c: ReplayCase, a: { actions: string; board: ReplayBoardId; wallet: string; signature: string }): Promise<SubmitOutcome> {
  if (DATA_MODE === "dummy") return "closed";
  const r = boardResult(c, a.actions);
  if (!r) return "unfinished";
  const hash = caseHash(c);
  const good = await verifyTypedData({
    address: a.wallet as Hex, domain: replayAnswerDomain(CHAIN_ID), types: REPLAY_ANSWER_TYPES, primaryType: "ReplayAnswer",
    message: { caseHash: hash, actions: a.actions, board: a.board, engine: r.engine }, signature: a.signature as Hex,
  }).catch(() => false);
  if (!good) return "bad_signature";
  try {
    const sql = await db();
    const rows = await sql`insert into atreid_replay.answers (case_hash, wallet, board, actions, engine, snapped_day, equity_bps, signature)
      values (${hash}, ${a.wallet.toLowerCase()}, ${a.board}, ${a.actions}, ${r.engine}, ${r.snappedDay}, ${r.equityBps}, ${a.signature}) on conflict (case_hash, wallet) do nothing returning wallet`;
    return rows.length ? "stored" : "already";
  } catch (e) {
    console.error("replay board:", (e as Error).message.slice(0, 160));
    return "closed";
  }
}

// What a player sees (docs/20 sections 3.4 and 3.8). Until the last answer a view holds no name, date, epoch ID, Lease,
// later price or original choice: assets are letters and prices start at 100.
import { z } from "zod";
import { WAD, assetValue } from "../math.js";
import {
  ENGINE_VERSION, caseHash, decodeActions, encodeActions, equityUsd, holdActions, proofLimit, proofRisk, replay, replayOriginal,
  type ReplayCase, type ReplayRun,
} from "./engine.js";

const Int = z.string().regex(/^\d+$/);
const Hash = z.string().regex(/^0x[0-9a-f]{64}$/);
const Refused = z.enum(["no_cash", "no_balance", "no_debt", "limit"]);
const Source = z.enum(["demo", "veil", "owner"]);

export const ReplayCaseRowSchema = z.strictObject({ hash: Hash, source: Source, decisions: z.number(), assets: z.number(), days: z.number() });
export type ReplayCaseRow = z.infer<typeof ReplayCaseRowSchema>;
export const ReplayCasesSchema = z.array(ReplayCaseRowSchema);

export const ReplayViewSchema = z.strictObject({
  done: z.literal(false),
  hash: Hash,
  source: Source,
  engine: z.number(),
  decision: z.number(), // 0 based
  decisions: z.number(),
  day: z.number(), // 1 based, counted from the first decision
  tide: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  tensionWad: Int,
  tensionLowTideWad: Int, // the same holdings with the closed thresholds
  limitWad: Int,
  cashUsd: Int, // WAD
  debtUsd: Int,
  equityUsd: Int,
  startEquityUsd: Int,
  assets: z.array(z.strictObject({
    index: z.number(), letter: z.string(), valueUsd: Int, limitOpenBps: z.number(), limitClosedBps: z.number(),
    path: z.array(Int), // price history so far, hundredths, first = 10000
  })),
  last: z.strictObject({ action: z.string(), refused: Refused.nullable() }).nullable(),
});
export type ReplayView = z.infer<typeof ReplayViewSchema>;

const RunSchema = z.strictObject({
  snappedDay: z.number().nullable(),
  endEquityUsd: Int,
  maxFallBps: z.number(),
  equity: z.array(Int), // from the first decision; stops at a snap
  steps: z.array(z.strictObject({ action: z.string(), refused: Refused.nullable() })),
});
export const ReplayResultSchema = z.strictObject({
  done: z.literal(true),
  hash: Hash,
  source: Source,
  engine: z.number(),
  actions: z.string(),
  startEquityUsd: Int,
  debt: z.boolean(), // false when the agent owed nothing, so no run could snap
  you: RunSchema,
  agent: RunSchema,
  hold: RunSchema,
  epochs: z.array(z.strictObject({ at: z.string(), tide: z.number() })), // the x axis of `equity`
  decisions: z.array(z.strictObject({ at: z.string(), index: z.number(), agentAction: z.string(), agentReason: z.string() })),
  reveal: z.strictObject({ leaseId: z.string(), agentName: z.string(), ending: z.string(), tickers: z.array(z.string()), falls: z.array(z.strictObject({ slot: z.number(), bps: z.number() })) }), // ticker 0 is USDG; falls skips it
});
export type ReplayResult = z.infer<typeof ReplayResultSchema>;
export const ReplayAnswerSchema = z.union([ReplayViewSchema, ReplayResultSchema]);
export type ReplayAnswer = z.infer<typeof ReplayAnswerSchema>;

export const letterOf = (index: number): string => String.fromCharCode(64 + index);
const dayOf = (c: ReplayCase, epoch: number): number => Math.floor((Date.parse(c.epochs[epoch]!.at) - Date.parse(c.epochs[c.decisions[0]!]!.at)) / 86_400_000) + 1;

export const caseRow = (c: ReplayCase): ReplayCaseRow => ({
  hash: caseHash(c), source: c.source, decisions: c.decisions.length, assets: c.assets.length - 1, days: dayOf(c, c.epochs.length - 1),
});

const runOut = (c: ReplayCase, r: ReplayRun) => ({
  snappedDay: r.snappedAt === null ? null : dayOf(c, r.snappedAt),
  endEquityUsd: r.endEquityUsd.toString(), maxFallBps: Number(r.maxFallBps), equity: r.equity.map(String),
  steps: r.steps.map((s) => ({ action: encodeActions([s.action]), refused: s.refused })),
});

/** The largest fall of each asset from an earlier high during the case, in bps (docs/20 section 4). Only in the result. */
export function largestFalls(c: ReplayCase): { slot: number; bps: number }[] {
  return c.assets.slice(1).map((a, j) => {
    let high = 0n, worst = 0n;
    for (const e of c.epochs.slice(c.decisions[0]!)) {
      const p = BigInt(e.prices[j + 1]!);
      if (p === 0n) continue;
      if (p > high) high = p;
      const fall = ((high - p) * 10_000n) / high;
      if (fall > worst) worst = fall;
    }
    return { slot: a.slot, bps: Number(worst) };
  });
}

/** The answer to "these actions so far": the next hidden decision, or the result. Null for actions the case refuses to read. */
export function answerReplay(c: ReplayCase, actions: string): ReplayAnswer | null {
  const acts = decodeActions(c, actions);
  if (!acts) return null;
  const run = replay(c, acts);
  const first = c.decisions[0]!;
  const start = run.snappedAt === null && acts.length === 0 ? run.endEquityUsd : replay(c, []).endEquityUsd;
  const base = { hash: caseHash(c), source: c.source, engine: ENGINE_VERSION };

  if (run.snappedAt === null && acts.length < c.decisions.length) {
    const e = c.epochs[run.at]!;
    const p0 = c.epochs[first]!.prices.map(BigInt);
    const lastStep = run.steps[run.steps.length - 1];
    return {
      done: false, ...base, decision: acts.length, decisions: c.decisions.length, day: dayOf(c, run.at), tide: e.tide,
      tensionWad: proofRisk(c, e, run.state).tensionWad.toString(), tensionLowTideWad: proofRisk(c, e, run.state, true).tensionWad.toString(),
      limitWad: proofLimit(c).toString(),
      cashUsd: assetValue(run.state.balances[0]!, BigInt(e.prices[0]!), c.assets[0]!.decimals).toString(),
      debtUsd: assetValue(run.state.debt, BigInt(e.prices[0]!), c.assets[0]!.decimals).toString(),
      equityUsd: equityUsd(c, e, run.state).toString(), startEquityUsd: start.toString(),
      assets: c.assets.slice(1).map((a, j) => ({
        index: j + 1, letter: letterOf(j + 1), limitOpenBps: a.ltOpenBps, limitClosedBps: a.ltClosedBps,
        valueUsd: assetValue(run.state.balances[j + 1]!, BigInt(e.prices[j + 1]!), a.decimals).toString(),
        path: c.epochs.slice(first, run.at + 1).map((x) => ((BigInt(x.prices[j + 1]!) * 10_000n) / p0[j + 1]!).toString()),
      })),
      last: lastStep ? { action: encodeActions([lastStep.action]), refused: lastStep.refused } : null,
    };
  }
  return {
    done: true, ...base, actions: encodeActions(acts.slice(0, run.steps.length)), startEquityUsd: start.toString(), debt: c.startDebtUsdg !== "0",
    you: runOut(c, run), agent: runOut(c, replayOriginal(c)), hold: runOut(c, replay(c, holdActions(c))),
    epochs: c.epochs.slice(first).map((e) => ({ at: e.at, tide: e.tide })),
    decisions: c.decisions.map((d, i) => ({ at: c.epochs[d]!.at, index: d - first, agentAction: c.original[i]!.action, agentReason: c.original[i]!.reason })),
    reveal: { leaseId: c.leaseId, agentName: c.agentName, ending: c.ending, tickers: c.assets.map((a) => a.ticker), falls: largestFalls(c) },
  };
}

/** WAD ratio as hundredths of a percent, for display. */
export const ratioBps = (wad: string): number => Number((BigInt(wad) * 10_000n) / WAD);

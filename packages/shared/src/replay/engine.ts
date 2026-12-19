// The replay engine (docs/20 section 3.5): a pure function over one case, bigint only (R14), the same in Node and in
// the browser. It uses the core's risk math and leaves out interest, market impact and proof deadlines.
// Any change to the results needs a new ENGINE_VERSION; old results are never rewritten.
import { keccak256, toBytes, type Hex } from "viem";
import { BPS, WAD, assetValue, debtUsd, mulDivDown, mulDivUp, risk, thetaProofWad, type Risk } from "../math.js";

export const ENGINE_VERSION = 1;
export const MAX_DECISIONS = 8;
export const MIN_DECISIONS = 3;
/** A trade fills at the epoch price less 50 bps. */
export const FILL_COST_BPS = 50n;
/** The debt ceiling a health proof writes: debt plus 1% (circuits/lib). Every risk check uses it. */
export const DEBT_PAD_BPS = 10_100n;

export type CaseAsset = { slot: number; ticker: string; decimals: number; ltvOpenBps: number; ltvClosedBps: number; ltOpenBps: number; ltClosedBps: number };
export type CaseEpoch = {
  id: string;
  at: string;
  tide: 0 | 1 | 2;
  /** Liquidation thresholds are the closed ones (2 hours after the close). */
  closedAfterGrace: boolean;
  /** WAD per whole token, one per asset, in the order of `assets`. */
  prices: string[];
};
/** Asset indexes point into `assets`; index 0 is always USDG, the cash. */
export type ReplayAction =
  | { k: "hold" }
  | { k: "sell"; asset: number; pct: 25 | 50 | 100 }
  | { k: "buy"; asset: number; pct: 25 | 50 }
  | { k: "repay"; pct: 25 | 50 | 100 };
/** A move with its real size, from an opened book. Players never get these. */
export type ExactMove =
  | { k: "buy"; asset: number; amountIn: string }
  | { k: "sell"; asset: number; amountIn: string }
  | { k: "borrow"; usdg: string }
  | { k: "repay"; usdg: string };
export type ReplayCase = {
  v: 1;
  engine: number;
  source: "demo" | "veil" | "owner";
  leaseId: string;
  agentName: string;
  assets: CaseAsset[];
  epochMoveBps: number;
  epochs: CaseEpoch[];
  /** Units per asset, in the order of `assets`, at the first decision. */
  startBalances: string[];
  startDebtUsdg: string;
  /** Epoch indexes, rising. The first is the start of the run. */
  decisions: number[];
  original: { action: string; reason: string }[];
  /** The agent's real moves with exact sizes, in order. With a path, `original` is only for display. */
  path?: { epoch: number; move: ExactMove }[];
  /** What really happened to the Lease, one sentence. */
  ending: string;
};

export type RefusedWhy = "no_cash" | "no_balance" | "no_debt" | "limit";
export type ReplayStep = { decision: number; epoch: number; action: ReplayAction; refused: RefusedWhy | null };
export type ReplayState = { balances: bigint[]; debt: bigint };
export type ReplayRun = {
  /** Epoch index where tension passed the proof limit, or null. */
  snappedAt: number | null;
  /** Epoch index the run stands at: the next decision, the snap or the end. */
  at: number;
  state: ReplayState;
  steps: ReplayStep[];
  /** Equity in WAD USD per epoch from the first decision to `at`. */
  equity: bigint[];
  endEquityUsd: bigint;
  /** Largest fall from an earlier high, in bps of that high. */
  maxFallBps: bigint;
};

const sortKeys = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])])) : v;
export const caseHash = (c: ReplayCase): Hex => keccak256(toBytes(JSON.stringify(sortKeys(c))));

// ---------- actions as text ----------

/** "h", "s2-50", "b1-25", "r100", joined with dots. Short enough for a shared link. */
export const encodeAction = (a: ReplayAction): string =>
  a.k === "hold" ? "h" : a.k === "repay" ? `r${a.pct}` : `${a.k === "sell" ? "s" : "b"}${a.asset}-${a.pct}`;
export const encodeActions = (a: readonly ReplayAction[]): string => a.map(encodeAction).join(".");

/** Null for anything that is not an allowed action on this case. */
export function decodeActions(c: ReplayCase, s: string): ReplayAction[] | null {
  if (s === "") return [];
  if (s.length > 80) return null;
  const parts = s.split(".");
  if (parts.length > c.decisions.length) return null;
  const out: ReplayAction[] = [];
  for (const p of parts) {
    const m = /^(?:(h)|r(25|50|100)|s([1-9]\d?)-(25|50|100)|b([1-9]\d?)-(25|50))$/.exec(p);
    if (!m) return null;
    const asset = Number(m[3] ?? m[5] ?? 0);
    if (asset >= c.assets.length) return null;
    if (m[1]) out.push({ k: "hold" });
    else if (m[2]) out.push({ k: "repay", pct: Number(m[2]) as 25 | 50 | 100 });
    else if (m[3]) out.push({ k: "sell", asset, pct: Number(m[4]) as 25 | 50 | 100 });
    else out.push({ k: "buy", asset, pct: Number(m[6]) as 25 | 50 });
  }
  return out;
}

/** Throws when a case is malformed. Builders and tests call it; the engine trusts a checked case. */
export function checkCase(c: ReplayCase): void {
  const bad = (m: string) => { throw new Error(`replay case: ${m}`); };
  if (c.v !== 1 || c.engine !== ENGINE_VERSION) bad("wrong version");
  if (c.assets.length < 2 || c.assets.length > 32 || c.assets[0]!.slot !== 0) bad("asset 0 must be USDG and at least one more is needed");
  if (c.startBalances.length !== c.assets.length) bad("one start balance per asset");
  if (c.decisions.length < MIN_DECISIONS || c.decisions.length > MAX_DECISIONS) bad(`${MIN_DECISIONS} to ${MAX_DECISIONS} decisions`);
  if (c.original.length !== c.decisions.length) bad("one original action per decision");
  c.decisions.forEach((d, i) => { if (!Number.isInteger(d) || d < 0 || d >= c.epochs.length || (i > 0 && d <= c.decisions[i - 1]!)) bad("decisions must rise and stay inside the epochs"); });
  for (const e of c.epochs) if (e.prices.length !== c.assets.length || e.prices.some((p) => !/^[1-9]\d*$/.test(p))) bad(`epoch ${e.id} needs a price above zero for every asset`);
  if (!c.path) {
    if (!decodeActions(c, c.original.map((o) => o.action).join("."))) bad("an original action is not allowed");
    return;
  }
  if (c.original.some((o) => !/^(?:h|r\d{1,3}|[sb]\d{1,2}-\d{1,3})$/.test(o.action))) bad("an original action can't be shown");
  c.path.forEach((m, i) => {
    if (m.epoch < c.decisions[0]! || m.epoch >= c.epochs.length || (i > 0 && m.epoch < c.path![i - 1]!.epoch)) bad("path moves must follow the epochs");
    if (m.move.k === "borrow") bad("a path can't borrow: the case must start after it");
    if ("asset" in m.move && (m.move.asset < 1 || m.move.asset >= c.assets.length)) bad("a path move names an unknown asset");
  });
}

// ---------- risk ----------

const ceiling = (debt: bigint) => mulDivUp(debt, DEBT_PAD_BPS, BPS);

function riskWith(c: ReplayCase, e: CaseEpoch, s: ReplayState, ltv: (a: CaseAsset) => number, lt: (a: CaseAsset) => number): Risk {
  return risk({
    values: s.balances.map((b, i) => assetValue(b, BigInt(e.prices[i]!), c.assets[i]!.decimals)),
    ltvBps: c.assets.map((a) => BigInt(ltv(a))), ltBps: c.assets.map((a) => BigInt(lt(a))),
    debtUsd: debtUsd(ceiling(s.debt), BigInt(e.prices[0]!), c.assets[0]!.decimals),
  });
}
/** Mode.LIQUIDATION, what a health proof checks. `closed` overrides the epoch to look ahead to low tide. */
export function proofRisk(c: ReplayCase, e: CaseEpoch, s: ReplayState, closed = e.closedAfterGrace): Risk {
  return riskWith(c, e, s, () => 0, (a) => (closed ? a.ltClosedBps : a.ltOpenBps));
}
/** Mode.ACTION: open parameters only at high tide. */
function actionRisk(c: ReplayCase, e: CaseEpoch, s: ReplayState): Risk {
  const open = e.tide === 0;
  return riskWith(c, e, s, (a) => (open ? a.ltvOpenBps : a.ltvClosedBps), (a) => (open ? a.ltOpenBps : a.ltClosedBps));
}
export const proofLimit = (c: ReplayCase): bigint => thetaProofWad(BigInt(c.epochMoveBps));

/** Value less debt, in WAD USD. Zero when the debt is larger. */
export function equityUsd(c: ReplayCase, e: CaseEpoch, s: ReplayState): bigint {
  const v = s.balances.reduce((t, b, i) => t + assetValue(b, BigInt(e.prices[i]!), c.assets[i]!.decimals), 0n);
  const d = debtUsd(s.debt, BigInt(e.prices[0]!), c.assets[0]!.decimals);
  return v > d ? v - d : 0n;
}

// ---------- one action ----------

/** The state after one action, or why the core would refuse it. A refused action changes nothing. */
export function applyAction(c: ReplayCase, e: CaseEpoch, s: ReplayState, a: ReplayAction): { state: ReplayState; refused: RefusedWhy | null } {
  const no = (refused: RefusedWhy) => ({ state: s, refused });
  if (a.k === "hold") return { state: s, refused: null };
  const cash = s.balances[0]!;
  if (a.k === "repay") {
    if (s.debt === 0n) return no("no_debt");
    if (cash === 0n) return no("no_cash");
    const want = mulDivUp(s.debt, BigInt(a.pct), 100n);
    const pay = want < cash ? want : cash;
    const balances = [...s.balances];
    balances[0] = cash - pay;
    return { state: { balances, debt: s.debt - pay }, refused: null };
  }
  const [inI, outI] = a.k === "sell" ? [a.asset, 0] : [0, a.asset];
  return trade(c, e, s, inI, outI, (s.balances[inI]! * BigInt(a.pct)) / 100n);
}

function trade(c: ReplayCase, e: CaseEpoch, s: ReplayState, inI: number, outI: number, amountIn: bigint): { state: ReplayState; refused: RefusedWhy | null } {
  const no = (refused: RefusedWhy) => ({ state: s, refused });
  const selling = outI === 0;
  if (amountIn === 0n) return no(selling ? "no_balance" : "no_cash");
  const usd = assetValue(amountIn, BigInt(e.prices[inI]!), c.assets[inI]!.decimals);
  const out = mulDivDown((usd * (BPS - FILL_COST_BPS)) / BPS, 10n ** BigInt(c.assets[outI]!.decimals), BigInt(e.prices[outI]!));
  if (out === 0n) return no(selling ? "no_balance" : "no_cash");
  const balances = [...s.balances];
  balances[inI] = balances[inI]! - amountIn;
  balances[outI] = balances[outI]! + out;
  const next = { balances, debt: s.debt };
  if (s.debt > 0n) {
    // The trade circuit's rule: within both limits, or lower tension than before and under the proof limit.
    const th = proofLimit(c);
    const after = actionRisk(c, e, next);
    const within = after.borrowTensionWad <= WAD && after.tensionWad <= th;
    const reduces = after.tensionWad < actionRisk(c, e, s).tensionWad && after.tensionWad <= th;
    if (!within && !reduces) return no("limit");
  }
  return { state: next, refused: null };
}

// ---------- a run ----------

/**
 * Follows every epoch from the first decision. At a decision the action applies first, then tension is checked, so a
 * player can still react to a bad price. With fewer actions than decisions the run stops, unacted, at the next one.
 */
export function replay(c: ReplayCase, actions: readonly ReplayAction[]): ReplayRun {
  return walk(c, actions, null);
}

/** The agent's own run through the same engine: its exact moves when the case has a path, else `original`. */
export function replayOriginal(c: ReplayCase): ReplayRun {
  if (!c.path) return walk(c, decodeActions(c, c.original.map((o) => o.action).join("."))!, null);
  return walk(c, holdActions(c), c.path);
}

function exact(c: ReplayCase, e: CaseEpoch, s: ReplayState, m: ExactMove): ReplayState {
  const min = (x: bigint, y: bigint) => (x < y ? x : y);
  if (m.k === "borrow") return s;
  if (m.k === "repay") {
    const pay = min(min(BigInt(m.usdg), s.balances[0]!), s.debt);
    return { balances: s.balances.map((b, i) => (i === 0 ? b - pay : b)), debt: s.debt - pay };
  }
  const [i, o] = m.k === "sell" ? [m.asset, 0] : [0, m.asset];
  return trade(c, e, s, i, o, min(BigInt(m.amountIn), s.balances[i]!)).state;
}

function walk(c: ReplayCase, actions: readonly ReplayAction[], path: ReplayCase["path"] | null): ReplayRun {
  if (actions.length > c.decisions.length) throw new Error("more actions than decisions");
  const limit = proofLimit(c);
  let state: ReplayState = { balances: c.startBalances.map(BigInt), debt: BigInt(c.startDebtUsdg) };
  const steps: ReplayStep[] = [];
  const equity: bigint[] = [];
  let peak = 0n, maxFallBps = 0n, snappedAt: number | null = null;
  let at = c.decisions[0]!;
  for (let i = at; i < c.epochs.length; i++) {
    at = i;
    const e = c.epochs[i]!;
    const d = c.decisions.indexOf(i);
    const waiting = d >= 0 && d >= actions.length;
    if (d >= 0 && !waiting) {
      const r = applyAction(c, e, state, actions[d]!);
      state = r.state;
      steps.push({ decision: d, epoch: i, action: actions[d]!, refused: r.refused });
    }
    for (const m of path ?? []) if (m.epoch === i) state = exact(c, e, state, m.move);
    const eq = equityUsd(c, e, state);
    equity.push(eq);
    if (eq > peak) peak = eq;
    const fall = peak === 0n ? 0n : ((peak - eq) * BPS) / peak;
    if (fall > maxFallBps) maxFallBps = fall;
    if (waiting) break;
    if (proofRisk(c, e, state).tensionWad > limit) { snappedAt = i; break; }
  }
  return { snappedAt, at, state, steps, equity, endEquityUsd: equity[equity.length - 1]!, maxFallBps };
}

export const holdActions = (c: ReplayCase): ReplayAction[] => c.decisions.map(() => ({ k: "hold" as const }));

// Builds a replay case from an opened book (docs/20 section 3.4): a pure function, so the same book, epochs and
// parameters always give the same case hash. Prices and tide come from the chain by epoch ID, never from the log.
import type { Address, Hex } from "viem";
import { BPS, assetValue, mulDivDown } from "../math.js";
import { nextLogHead, type LogPlain } from "../logbook.js";
import { parseCaseInputs, type CaseInputs } from "./inputs.js";
import {
  ENGINE_VERSION, FILL_COST_BPS, MAX_DECISIONS, MIN_DECISIONS, checkCase, equityUsd, proofRisk,
  type CaseAsset, type CaseEpoch, type ExactMove, type ReplayCase, type ReplayState,
} from "./engine.js";

// ---------- the owner's consent ----------

/** Opening a book is not consent to a public game: the owner signs this for the exact entries used (section 3.2). */
export const PUBLISH_CASE_TYPES = {
  PublishCase: [{ name: "leaseId", type: "uint256" }, { name: "head", type: "bytes32" }, { name: "count", type: "uint64" }],
} as const;
export const publishCaseDomain = (chainId: number, logbook: Address) => ({ name: "Atreid Replay", version: "1", chainId, verifyingContract: logbook }) as const;

// ---------- input ----------

export type ChainEpoch = { id: bigint; openedAt: bigint; sessionState: number; closedAfterGrace: boolean; prices: readonly bigint[] };
export type BookSource = {
  source: "veil" | "owner";
  leaseId: bigint;
  agentName: string;
  /** Sealed entries from index 0, with their plaintext. */
  entries: { index: bigint; entry: Hex; plain: LogPlain }[];
  /** The head the chain (veil) or the owner's signature (owner) names for exactly these entries. */
  head: Hex;
  epochs: ChainEpoch[];
  /** Per slot, in slot order; slot 0 is USDG. */
  assets: CaseAsset[];
  epochMoveBps: number;
  /** Unix seconds where the case ends: the lapse (veil) or the last entry (owner). */
  endAt: bigint;
  ending: string;
  /** Veil only: balances and debt rebuilt from the notes at an entry's time. They win over the log. */
  chainState?: (entry: { index: bigint; t: number }) => { balances: readonly [slot: number, units: bigint][]; debt: bigint } | null;
};
export type BuildResult = { ok: true; case: ReplayCase; differs: number[] } | { ok: false; why: string };

const no = (why: string): BuildResult => ({ ok: false, why });
/** A gap between two entries that the agent's own moves do not explain: 2% of the value held, at least 1 cent. */
const GAP_BPS = 200n;
const ZERO: Hex = `0x${"0".repeat(64)}`;
const num = (x: unknown): number | null => (typeof x === "number" && Number.isInteger(x) ? x : null);
const big = (x: unknown): bigint | null => (typeof x === "string" && /^\d{1,30}$/.test(x) ? BigInt(x) : null);

type Point = { index: bigint; epoch: number; state: ReplayState; move: ExactMove | null; reason: string };

export function buildCase(b: BookSource): BuildResult {
  // 1. The entries are the whole book, in order, and end at the named head.
  let h = ZERO;
  for (const [i, e] of b.entries.entries()) {
    if (e.index !== BigInt(i)) return no(`entry ${i} is missing`);
    h = nextLogHead(h, b.leaseId, e.index, e.entry);
  }
  if (h.toLowerCase() !== b.head.toLowerCase()) return no("the entries do not match the book's head");

  // 2. Epochs with a price for every asset the agent ever held. An epoch with a stale price is left out.
  const seen = b.entries.map((e) => ({ ...e, inputs: e.plain.kind === "decision" || e.plain.kind === "refusal" ? parseCaseInputs(e.plain.inputs) : null })).filter((e): e is typeof e & { inputs: CaseInputs } => e.inputs !== null);
  if (!seen.length) return no("no entry says what the agent saw");
  const slots = new Set<number>([0]);
  for (const e of seen) {
    for (const [s] of e.inputs.balances) slots.add(s);
    const s = num((e.plain.intent as Record<string, unknown> | undefined)?.slot);
    if (s !== null && e.plain.kind === "decision") slots.add(s);
  }
  const assets = b.assets.filter((a) => slots.has(a.slot)).sort((x, y) => x.slot - y.slot);
  if (assets.length !== slots.size || assets[0]?.slot !== 0) return no("an asset in the book is not listed");
  if (assets.length < 2) return no("the agent never held an asset, so there is nothing to decide");
  const at = new Map(assets.map((a, i) => [a.slot, i]));
  const firstId = BigInt(seen[0]!.inputs.epoch);
  const epochs = b.epochs.filter((e) => e.id >= firstId && e.openedAt <= b.endAt && assets.every((a) => (e.prices[a.slot] ?? 0n) > 0n)).sort((x, y) => (x.id < y.id ? -1 : 1));
  const position = new Map(epochs.map((e, i) => [e.id.toString(), i]));
  const out: CaseEpoch[] = epochs.map((e) => ({
    id: e.id.toString(), at: new Date(Number(e.openedAt) * 1000).toISOString(), tide: (e.sessionState === 0 ? 0 : e.sessionState === 1 ? 1 : 2),
    closedAfterGrace: e.closedAfterGrace, prices: assets.map((a) => e.prices[a.slot]!.toString()),
  }));
  const shell = { v: 1 as const, engine: ENGINE_VERSION, source: b.source, leaseId: b.leaseId.toString(), agentName: b.agentName, assets, epochMoveBps: b.epochMoveBps, epochs: out };
  const worth = (e: CaseEpoch, u: readonly bigint[]) => u.reduce((t, x, i) => t + assetValue(x, BigInt(e.prices[i]!), assets[i]!.decimals), 0n);

  // 3. What the agent held and did at each entry. The chain wins where it can be read.
  const differs: number[] = [];
  const points: Point[] = [];
  for (const e of seen) {
    const epoch = position.get(BigInt(e.inputs.epoch).toString());
    if (epoch === undefined) continue;
    const row = (bal: readonly (readonly [number, bigint])[]) => { const u = assets.map(() => 0n); for (const [s, x] of bal) { const i = at.get(s); if (i !== undefined) u[i] = x; } return u; };
    let state: ReplayState = { balances: row(e.inputs.balances.map(([s, x]) => [s, BigInt(x)] as const)), debt: BigInt(e.inputs.debtUsdg) };
    const chain = b.chainState?.({ index: e.index, t: e.plain.t });
    if (chain) {
      const real = { balances: row(chain.balances), debt: chain.debt };
      if (gap(out[epoch]!, state, real)) differs.push(Number(e.index));
      state = real;
    }
    points.push({ index: e.index, epoch, state, move: e.plain.kind === "decision" ? moveOf(e.plain.intent, state, out[epoch]!) : null, reason: e.plain.reason.slice(0, 400) });
  }

  function gap(e: CaseEpoch, a: ReplayState, x: ReplayState): boolean {
    const size = worth(e, x.balances) + x.debt * 10n ** 12n;
    const room = (size * GAP_BPS) / BPS > 10n ** 16n ? (size * GAP_BPS) / BPS : 10n ** 16n;
    const off = (p: bigint, q: bigint) => (p > q ? p - q : q - p);
    const one = assets.map((_, i) => assets.map((__, j) => (i === j ? off(a.balances[i]!, x.balances[i]!) : 0n)));
    return one.some((u) => worth(e, u) > room) || off(a.debt, x.debt) * 10n ** 12n > room;
  }

  function moveOf(intent: unknown, s: ReplayState, e: CaseEpoch): ExactMove | null {
    if (!intent || typeof intent !== "object") return null;
    const i = intent as Record<string, unknown>;
    const usdg = big(i.usdg) ?? 0n;
    if (i.action === "borrow" && usdg > 0n) return { k: "borrow", usdg: usdg.toString() };
    if (i.action === "repay" && usdg > 0n) return { k: "repay", usdg: usdg.toString() };
    const slot = num(i.slot), size = big(i.orderUsdg);
    const asset = slot === null ? undefined : at.get(slot);
    if (!asset || !size || typeof i.buy !== "boolean") return null;
    if (i.buy) return { k: "buy", asset, amountIn: (size < s.balances[0]! ? size : s.balances[0]!).toString() };
    // A sale is logged by its USDG value at the epoch price; turn it back into units.
    const units = mulDivDown(size * 10n ** 12n, 10n ** BigInt(assets[asset]!.decimals), BigInt(e.prices[asset]!));
    const held = s.balances[asset]!;
    // Rounding to whole USDG units leaves dust: within 0.1% of the position means all of it.
    const all = units >= held - held / 1000n;
    return { k: "sell", asset, amountIn: (all ? held : units).toString() };
  }

  function after(s: ReplayState, m: ExactMove | null, e: CaseEpoch): ReplayState {
    if (!m) return s;
    const u = [...s.balances];
    if (m.k === "borrow") { u[0] = u[0]! + BigInt(m.usdg); return { balances: u, debt: s.debt + BigInt(m.usdg) }; }
    if (m.k === "repay") { const x = BigInt(m.usdg); const pay = [x, u[0]!, s.debt].reduce((p, q) => (p < q ? p : q)); u[0] = u[0]! - pay; return { balances: u, debt: s.debt - pay }; }
    const [i, o] = m.k === "buy" ? [0, m.asset] : [m.asset, 0];
    const x = BigInt(m.amountIn);
    const usd = (assetValue(x, BigInt(e.prices[i]!), assets[i]!.decimals) * (BPS - FILL_COST_BPS)) / BPS;
    u[i] = u[i]! - x;
    u[o] = u[o]! + mulDivDown(usd, 10n ** BigInt(assets[o]!.decimals), BigInt(e.prices[o]!));
    return { balances: u, debt: s.debt };
  }

  // 4. Start after the last borrow, deposit, withdrawal or other change the agent's moves do not explain: a player
  //    can't make those, so the comparison would not be fair.
  let start = 0;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]!, cur = points[i]!;
    if (prev.move?.k === "borrow" || gap(out[cur.epoch]!, after(prev.state, prev.move, out[prev.epoch]!), cur.state)) start = i;
  }
  const run = points.slice(start);
  if (run[run.length - 1]?.move?.k === "borrow") return no("the book ends with a borrow");

  // 5. One decision per epoch: the first real move in it, else the hold or refusal. Later moves in the same epoch
  //    still count in the agent's own line.
  const byEpoch = new Map<number, Point>();
  for (const p of run) { const was = byEpoch.get(p.epoch); if (!was || (!was.move && p.move)) byEpoch.set(p.epoch, p); }
  const all = [...byEpoch.values()].filter((p) => p.epoch < out.length - 1).sort((x, y) => x.epoch - y.epoch);
  if (all.length < MIN_DECISIONS) return no(`only ${all.length} decisions with a price after them, a case needs ${MIN_DECISIONS}`);
  const first = run[0]!;
  const view = { ...shell, startBalances: [], startDebtUsdg: "0", decisions: [], original: [], ending: "" } satisfies ReplayCase;
  const level = (p: Point) => (p.state.debt > 0n ? proofRisk(view, out[p.epoch]!, p.state).tensionWad : equityUsd(view, out[p.epoch]!, p.state));
  const ranked = all.slice(1).map((p, i) => {
    const x = level(p), y = level(all[i]!);
    const change = y === 0n ? 0n : ((x > y ? x - y : y - x) * 10n ** 9n) / y;
    return { p, key: (p.move ? 10n ** 12n : 0n) + change }; // a move always beats a hold
  }).sort((x, y) => (x.key === y.key ? x.p.epoch - y.p.epoch : x.key > y.key ? -1 : 1));
  const picked = [all[0]!, ...ranked.slice(0, MAX_DECISIONS - 1).map((r) => r.p)].sort((x, y) => x.epoch - y.epoch);

  const pctOf = (x: bigint, of: bigint) => { const p = of === 0n ? 0n : (x * 100n + of / 2n) / of; return p < 1n ? 1n : p > 100n ? 100n : p; };
  const code = (p: Point): string => {
    const m = p.move;
    if (!m) return "h";
    if (m.k === "borrow") return "h"; // unreachable: the run starts after the last borrow
    if (m.k === "repay") return `r${pctOf(BigInt(m.usdg), p.state.debt)}`;
    const i = m.k === "buy" ? 0 : m.asset;
    return `${m.k === "buy" ? "b" : "s"}${m.asset}-${pctOf(BigInt(m.amountIn), p.state.balances[i]!)}`;
  };
  const c: ReplayCase = {
    ...shell,
    startBalances: first.state.balances.map(String),
    startDebtUsdg: first.state.debt.toString(),
    decisions: picked.map((p) => p.epoch),
    original: picked.map((p) => ({ action: code(p), reason: p.reason })),
    path: run.filter((p) => p.move).map((p) => ({ epoch: p.epoch, move: p.move! })),
    ending: b.ending,
  };
  // The case starts at its first decision, so drop the epochs before it.
  const cut = c.decisions[0]!;
  c.epochs = c.epochs.slice(cut);
  c.decisions = c.decisions.map((d) => d - cut);
  c.path = c.path!.map((m) => ({ ...m, epoch: m.epoch - cut }));
  try {
    checkCase(c);
  } catch (e) {
    return no((e as Error).message);
  }
  return { ok: true, case: c, differs };
}

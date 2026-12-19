import { describe, expect, it } from "vitest";
import {
  answerReplay, buildCase, caseHash, caseInputs, checkCase, nextLogHead, replayOriginal,
  type BookSource, type CaseAsset, type ChainEpoch, type LogPlain, type ReplayResult, type ReplayView,
} from "../src/index.js";

const W = 10n ** 18n;
const T0 = 1_797_000_000n;
const assets: CaseAsset[] = [
  { slot: 0, ticker: "USDG", decimals: 6, ltvOpenBps: 9500, ltvClosedBps: 9500, ltOpenBps: 9500, ltClosedBps: 9500 },
  ...[1, 2, 3].map((slot) => ({ slot, ticker: ["NVDA", "TSLA", "AAPL"][slot - 1]!, decimals: 18, ltvOpenBps: 5000, ltvClosedBps: 3500, ltOpenBps: 6500, ltClosedBps: 5000 })),
];
// Ten epochs, four hours apart. Slot 2 falls, slot 1 is steady.
const px = [200n, 198n, 190n, 185n, 188n, 176n, 170n, 165n, 160n, 150n];
const epochs: ChainEpoch[] = px.map((p, i) => ({ id: BigInt(100 + i), openedAt: T0 + BigInt(i) * 14_400n, sessionState: i % 3 === 2 ? 2 : 0, closedAfterGrace: i % 3 === 2, prices: [W, 100n * W, p * W, 50n * W] }));
const usdg = (n: number) => BigInt(Math.round(n * 1e6));

type Row = { ep: number; bal: bigint[]; debt?: bigint; intent?: Record<string, unknown>; kind?: LogPlain["kind"]; reason?: string };
function book(rows: Row[], over: Partial<BookSource> = {}): BookSource {
  let head = `0x${"0".repeat(64)}` as `0x${string}`;
  const entries = rows.map((r, i) => {
    const entry = `0x${(i + 1).toString(16).padStart(64, "0")}` as `0x${string}`;
    head = nextLogHead(head, 7n, BigInt(i), entry);
    const plain: LogPlain = {
      v: 1, t: Number(epochs[r.ep]!.openedAt) + 60, kind: r.kind ?? "decision", intent: r.intent, reason: r.reason ?? `entry ${i}`,
      inputs: caseInputs({ epoch: BigInt(100 + r.ep), tide: 0, balances: r.bal, debtUsdg: r.debt ?? 0n, tensionWad: 0n }),
    };
    return { index: BigInt(i), entry, plain };
  });
  return { source: "owner", leaseId: 7n, agentName: "Lease 7", entries, head, epochs, assets, epochMoveBps: 300, endAt: epochs[9]!.openedAt, ending: "The owner opened the book.", ...over };
}
const buy = (slot: number, d: number) => ({ slot, buy: true, orderUsdg: usdg(d).toString(), reduce: false });
const sell = (slot: number, d: number) => ({ slot, buy: false, orderUsdg: usdg(d).toString(), reduce: true });
/** Units bought with d USDG at price p, less 50 bps. */
const got = (d: number, p: bigint) => (usdg(d) * 9_950n * 10n ** 8n) / p;

// 1,000 USDG, buys 500 of slot 2, holds, sells half, holds to the end.
const b1 = got(500, 198n);
const plain: Row[] = [
  { ep: 1, bal: [usdg(1000)], intent: buy(2, 500), reason: "secret plan" },
  { ep: 2, bal: [usdg(500), 0n, b1] },
  { ep: 4, bal: [usdg(500), 0n, b1] },
  { ep: 5, bal: [usdg(500), 0n, b1], intent: sell(2, Number((b1 * 176n) / 10n ** 12n) / 1e6 / 2) },
  { ep: 7, bal: [usdg(500) + (b1 * 176n * 9_950n) / 2n / 10_000n / 10n ** 12n, 0n, b1 - b1 / 2n] },
];
const built = (b: BookSource) => { const r = buildCase(b); if (!r.ok) throw new Error(r.why); return r; };

describe("case builder", () => {
  it("builds the same checked case every time, from the first decision on, with chain prices", () => {
    const a = built(book(plain)), b = built(book(plain));
    expect(caseHash(a.case)).toBe(caseHash(b.case));
    expect(() => checkCase(a.case)).not.toThrow();
    expect(a.case.assets.map((x) => x.ticker)).toEqual(["USDG", "TSLA"]); // only what the agent held or traded
    expect(a.case.epochs[0]!.id).toBe("101");
    expect(a.case.decisions).toEqual([0, 1, 3, 4, 6]);
    expect(a.case.original.map((o) => o.action)).toEqual(["b1-50", "h", "h", "s1-50", "h"]);
    expect(a.case.epochs.map((e) => BigInt(e.prices[1]!) / W)).toEqual(px.slice(1));
  });
  it("replays the agent with its real sizes, close to what the log says it held", () => {
    const { case: c } = built(book(plain));
    const run = replayOriginal(c);
    const cash = Number(run.state.balances[0]) / 1e6, logged = Number(caseInputsCash(plain[4]!)) / 1e6;
    expect(cash).toBeCloseTo(logged, 1);
    expect(run.snappedAt).toBeNull();
  });
  it("gives a playable case that hides the book", () => {
    const { case: c } = built(book(plain));
    const v = answerReplay(c, "") as ReplayView;
    const { hash: _h, ...rest } = v;
    for (const w of ["TSLA", "secret plan", "Lease 7", "\"101\""]) expect(JSON.stringify(rest)).not.toContain(w);
    const r = answerReplay(c, "h.h.h.h.h") as ReplayResult;
    expect(r.done).toBe(true);
    expect(r.decisions[0]!.agentReason).toBe("secret plan");
  });
  it("refuses a book with a missing, reordered or changed entry", () => {
    const b = book(plain);
    expect(buildCase({ ...b, entries: b.entries.slice(1) })).toMatchObject({ ok: false, why: "entry 0 is missing" });
    expect(buildCase({ ...b, entries: b.entries.slice(0, 4) })).toMatchObject({ ok: false, why: expect.stringContaining("head") });
    expect(buildCase({ ...b, entries: b.entries.map((e, i) => (i === 2 ? { ...e, entry: "0xabcd" as const } : e)) })).toMatchObject({ ok: false, why: expect.stringContaining("head") });
  });
  it("starts after a borrow or a deposit, which a player can't make", () => {
    const d = usdg(400);
    const b = got(600, 188n);
    const rows: Row[] = [
      { ep: 0, bal: [usdg(300)] },
      { ep: 1, bal: [usdg(600)] }, // the owner added 300
      { ep: 3, bal: [usdg(600)], intent: { action: "borrow", usdg: d.toString() } },
      { ep: 4, bal: [usdg(1000)], debt: d, intent: buy(2, 600) },
      { ep: 5, bal: [usdg(400), 0n, b], debt: d },
      { ep: 6, bal: [usdg(400), 0n, b], debt: d },
      { ep: 8, bal: [usdg(400), 0n, b], debt: d, intent: { action: "repay", usdg: usdg(200).toString() } },
    ];
    const { case: c } = built(book(rows));
    expect([c.epochs[0]!.id, c.startDebtUsdg, c.original.map((o) => o.action)]).toEqual(["104", "400000000", ["b1-60", "h", "h", "r50"]]);
    expect(replayOriginal(c).state.debt).toBe(usdg(200));
  });
  it("takes the chain's balances over the log and names the entries that differ", () => {
    const honest = book(plain);
    const rows = structuredClone(plain);
    rows[2]!.bal = [usdg(5_000), 0n, b1]; // the log claims ten times the cash
    const veil = (b: BookSource): BookSource => ({ ...b, source: "veil", chainState: (e) => ({ balances: plain[Number(e.index)]!.bal.map((x, s) => [s, x] as const), debt: 0n }) });
    const r = built(veil(book(rows)));
    expect(r.differs).toEqual([2]);
    expect(caseHash(r.case)).toBe(caseHash(built(veil(honest)).case));
  });
  it("leaves out epochs with a stale price and old entries without inputs", () => {
    const b = book(plain);
    b.epochs = epochs.map((e, i) => (i === 3 ? { ...e, prices: [W, 100n * W, 0n, 50n * W] } : e));
    expect(built(b).case.epochs.map((e) => e.id)).not.toContain("103");
    b.entries[1]!.plain = { ...b.entries[1]!.plain, inputs: "0x12" };
    expect(built(b).case.original).toHaveLength(4);
  });
  it("says why a book can't become a case", () => {
    const why = (rows: Row[], o: Partial<BookSource> = {}) => { const r = buildCase(book(rows, o)); return r.ok ? "ok" : r.why; };
    expect(why([])).toMatch(/what the agent saw/);
    expect(why([0, 1, 2, 3].map((ep) => ({ ep, bal: [usdg(3)] })))).toMatch(/never held an asset/);
    expect(why(plain.slice(0, 2))).toMatch(/only 2 decisions/);
    expect(why(plain, { endAt: epochs[2]!.openedAt })).toMatch(/only 1 decisions/);
    expect(why([...plain, { ep: 8, bal: [usdg(5)], intent: buy(9, 1) }])).toMatch(/not listed/);
  });
  it("keeps at most 8 decisions and never drops a real move for a hold", () => {
    const many: Row[] = px.slice(0, 9).map((_, ep) => ({ ep, bal: [usdg(500), 0n, b1] }));
    const half = usdg(250);
    many[8] = { ep: 8, bal: [usdg(500), 0n, b1], intent: buy(2, 250) };
    many.splice(4, 0, { ep: 3, bal: [usdg(500), 0n, b1], kind: "refusal", intent: buy(1, 5), reason: "policy" });
    const { case: c } = built(book(many));
    expect(c.decisions).toHaveLength(8);
    expect(c.original.at(-1)!.action).toBe("b1-50");
    expect(c.path).toEqual([{ epoch: 8, move: { k: "buy", asset: 1, amountIn: half.toString() } }]);
  });
});

function caseInputsCash(r: Row): bigint {
  return r.bal[0]!;
}

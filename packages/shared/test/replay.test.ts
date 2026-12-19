import { describe, expect, it } from "vitest";
import {
  WAD, answerReplay, applyAction, caseHash, checkCase, decodeActions, demoCase as c, encodeActions, equityUsd, holdActions,
  proofLimit, proofRisk, replay, ReplayAnswerSchema, type ReplayAction, type ReplayCase, type ReplayResult, type ReplayView,
} from "../src/index.js";

const run = (s: string) => replay(c, decodeActions(c, s)!);
const orig = c.original.map((o) => o.action).join(".");
const HOLD = "h.h.h.h.h.h.h";

describe("replay engine", () => {
  // Golden results of engine version 1. A change here needs a new ENGINE_VERSION (docs/20 section 5, engine drift).
  it("matches the golden runs", () => {
    const g = Object.fromEntries([orig, HOLD, "s3-50.r50.h.h.h.h.h", "s3-100.r100.b1-50.h.s1-25.b2-25.r25"].map((s) => {
      const r = run(s);
      return [s, [r.snappedAt, r.endEquityUsd.toString(), r.maxFallBps.toString(), r.state.balances.map(String).join(), r.state.debt.toString(), r.steps.map((x) => x.refused ?? "ok").join()]];
    }));
    expect(g).toMatchInlineSnapshot(`
      {
        "b3-25.b3-50.h.s2-100.b3-50.h.h": [
          24,
          "678704147562289049784",
          "2869",
          "243451578,2150000000000000000,0,12695364533565119433",
          "790000000",
          "ok,ok,ok,ok,ok,ok,ok",
        ],
        "h.h.h.h.h.h.h": [
          27,
          "616013800000000000000",
          "3530",
          "250000000,2150000000000000000,594000000000000000,7608000000000000000",
          "790000000",
          "ok,ok,ok,ok,ok,ok,ok",
        ],
        "s3-100.r100.b1-50.h.s1-25.b2-25.r25": [
          null,
          "878808990054633238909",
          "736",
          "138216016,1903540268346774194,662955542982851985,0",
          "0",
          "ok,ok,ok,ok,ok,ok,no_debt",
        ],
        "s3-50.r50.h.h.h.h.h": [
          null,
          "748573690000000000000",
          "2123",
          "197540690,2150000000000000000,594000000000000000,3804000000000000000",
          "395000000",
          "ok,ok,ok,ok,ok,ok,ok",
        ],
      }
    `);
    expect(caseHash(c)).toMatchInlineSnapshot(`"0x9852e928b8f281f594d3c65135b5035e1ced1ba2f6f40ef2b447e425db8a498a"`);
  });
  it("is a fair game: the agent and doing nothing both snap, acting early survives", () => {
    expect(run(orig).snappedAt).not.toBeNull();
    expect(run(HOLD).snappedAt).not.toBeNull();
    expect(run("s3-50.r50.h.h.h.h.h").snappedAt).toBeNull();
  });
  it("plays the original agent without a refused action before its snap", () => expect(run(orig).steps.every((s) => s.refused === null)).toBe(true));
  it("stops unacted at the next decision", () => {
    const r = replay(c, holdActions(c).slice(0, 2));
    expect([r.at, r.steps.length, r.snappedAt]).toEqual([c.decisions[2], 2, null]);
  });
  it("charges 50 bps on a trade and never creates value", () => {
    const e = c.epochs[c.decisions[0]!]!;
    const s = { balances: c.startBalances.map(BigInt), debt: BigInt(c.startDebtUsdg) };
    const before = equityUsd(c, e, s);
    for (const a of [{ k: "sell", asset: 1, pct: 100 }, { k: "buy", asset: 2, pct: 50 }, { k: "sell", asset: 3, pct: 25 }] as ReplayAction[]) {
      const r = applyAction(c, e, s, a);
      expect(r.refused).toBeNull();
      expect(equityUsd(c, e, r.state)).toBeLessThan(before);
      const traded = a.k === "sell" ? s.balances[a.asset]! - r.state.balances[a.asset]! : 0n;
      if (a.k === "sell") expect(Number(before - equityUsd(c, e, r.state)) / Number((traded * BigInt(e.prices[a.asset]!)) / WAD)).toBeCloseTo(0.005, 4);
    }
    const paid = applyAction(c, e, s, { k: "repay", pct: 100 }); // cash covers only part of the debt
    expect([paid.state.balances[0], paid.state.debt, equityUsd(c, e, paid.state)]).toEqual([0n, 540_000_000n, before]);
  });
  it("refuses what the core would refuse and changes nothing", () => {
    const e = c.epochs[c.decisions[0]!]!;
    const s = { balances: [400_000_000n, 0n, 0n, 0n], debt: 360_000_000n };
    expect(applyAction(c, e, s, { k: "buy", asset: 3, pct: 50 })).toEqual({ state: s, refused: "limit" });
    expect(applyAction(c, e, s, { k: "sell", asset: 1, pct: 50 }).refused).toBe("no_balance");
    expect(applyAction(c, e, { ...s, balances: [0n, 1n, 0n, 0n] }, { k: "buy", asset: 1, pct: 25 }).refused).toBe("no_cash");
    expect(applyAction(c, e, { ...s, debt: 0n }, { k: "repay", pct: 25 }).refused).toBe("no_debt");
  });
  it("uses the closed limits after the close, and theta as the limit", () => {
    const s = { balances: c.startBalances.map(BigInt), debt: BigInt(c.startDebtUsdg) };
    const e = c.epochs[4]!;
    expect(proofRisk(c, e, s).tensionWad).toBe(proofRisk(c, e, s, true).tensionWad);
    expect(proofRisk(c, e, s, false).tensionWad).toBeLessThan(proofRisk(c, e, s).tensionWad);
    expect(proofLimit(c)).toBe(921_500_000_000_000_000n);
  });
});

describe("actions as text", () => {
  it("round trips", () => expect(encodeActions(decodeActions(c, orig)!)).toBe(orig));
  it("refuses anything else", () => {
    for (const s of ["x", "h.", "s0-50", "b4-25", "b1-100", "r10", "s1-50 ", "H", `${HOLD}.h`, "s1-50;r50", "h".repeat(200)]) expect(decodeActions(c, s)).toBeNull();
  });
  it("checks a case", () => {
    expect(() => checkCase(c)).not.toThrow();
    const bad = (o: Partial<ReplayCase>) => () => checkCase({ ...c, ...o });
    expect(bad({ decisions: [5, 1, 11, 15, 16, 20, 22] })).toThrow(/rise/);
    expect(bad({ decisions: [1, 2], original: c.original.slice(0, 2) })).toThrow(/decisions/);
    expect(bad({ epochs: [{ ...c.epochs[0]!, prices: ["1", "0", "1", "1"] }, ...c.epochs.slice(1)] })).toThrow(/price/);
  });
});

describe("what the player sees", () => {
  const views = Array.from({ length: 7 }, (_, n) => answerReplay(c, Array(n).fill("h").join(".")) as ReplayView);
  it("parses against the API schema", () => {
    for (const v of [...views, answerReplay(c, orig), answerReplay(c, "s3-50.r50.h.h.h.h.h")]) expect(ReplayAnswerSchema.parse(v)).toEqual(v);
  });
  it("leaks no name, date, Lease, epoch ID, raw price, later price or original choice before the end", () => {
    for (const [n, v] of views.entries()) {
      expect(v.done).toBe(false);
      const { hash: _h, ...rest } = v;
      const text = JSON.stringify(rest);
      for (const word of [...c.assets.map((a) => a.ticker), c.agentName, "2026", "leaseId", "original", "reason", ...c.original.map((o) => o.reason), ...c.epochs.map((e) => `"${e.id}"`), ...c.epochs.flatMap((e) => e.prices.slice(1).map((p) => `"${p}"`))]) expect(text).not.toContain(word);
      for (const a of v.assets) {
        expect(a.path[0]).toBe("10000");
        expect(a.path.length).toBe(c.decisions[n]! - c.decisions[0]! + 1);
      }
    }
  });
  it("does not let later prices change an earlier view", () => {
    const cut = c.decisions[3]!;
    const moved: ReplayCase = { ...c, epochs: c.epochs.map((e, i) => (i > cut ? { ...e, prices: e.prices.map((p) => (BigInt(p) * 3n).toString()) } : e)) };
    const strip = (v: unknown) => ({ ...(v as object), hash: "" });
    expect(strip(answerReplay(moved, "h.h.h"))).toEqual(strip(answerReplay(c, "h.h.h")));
  });
  it("returns the result early on a snap, and null for bad input", () => {
    const r = answerReplay(c, orig) as ReplayResult;
    expect(r.done).toBe(true);
    expect(r.you).toEqual(r.agent);
    expect(r.you.equity.length).toBeLessThan(r.epochs.length);
    expect(r.reveal.tickers).toEqual(["USDG", "NVDA", "SPY", "CRCL"]);
    expect(answerReplay(c, "nope")).toBeNull();
  });
});

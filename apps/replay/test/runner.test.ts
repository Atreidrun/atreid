import { describe, expect, it } from "vitest";
import { answerReplay, caseHash, demoCase, type ReplayView } from "@atreid/shared";
import { LimitReached, describeView, modelsFrom, moveIn, movesOf, playCase, type Ask, type Purse } from "../src/runner.js";

const hash = caseHash(demoCase);
const play = async (_: string, actions: string) => answerReplay(demoCase, actions)!;
const purse = (limit = 1e9) => {
  const p = { limit, total: 0, spent: async () => p.total, add: async (x: number) => { p.total += x; } };
  return p satisfies Purse;
};
const model = { id: "m", name: "M", inUsd: 4, outUsd: 20 };
const says = (f: (i: number) => string | null) => {
  const seen: string[] = [];
  const ask: Ask = async (_m, system, user) => { seen.push(system + user); return { text: f(seen.length - 1), inputTokens: 500, outputTokens: 100 }; };
  return { seen, ask };
};

describe("model runner", () => {
  it("plays five runs and reports median and range", async () => {
    const p = purse();
    const r = await playCase(hash, model, play, says((i) => JSON.stringify({ move: i === 0 ? "s3-100" : "h" })).ask, p);
    expect(r.runs).toBe(5);
    expect(r.kept).toBe(1); // the first run sold the falling asset, the others held and snapped
    expect(r.lowBps).toBeLessThanOrEqual(r.medianBps);
    expect(r.medianBps).toBeLessThan(r.highBps);
    expect(r.invalid).toBe(0);
    expect(p.total).toBeGreaterThanOrEqual(30 * 4_000);
  });
  it("never shows a name, ticker, date or the agent's words", async () => {
    const s = says(() => '{"move":"h"}');
    await playCase(hash, model, play, s.ask, purse());
    const all = s.seen.join("\n");
    for (const w of ["Driftwood", "1370", "NVDA", "SPY", "CRCL", "2026", ...demoCase.original.map((o) => o.reason).filter(Boolean)]) expect(all, w).not.toContain(w);
  });
  it("counts anything but a listed move as a hold", async () => {
    for (const t of [null, "", "h", '{"move":"s9-50"}', '{"move":"h","why":"x"}', "[]"]) expect(moveIn(t, ["h"])).toBeNull();
    const r = await playCase(hash, model, play, says(() => null).ask, purse());
    expect(r.invalid).toBeGreaterThanOrEqual(30);
    expect(r.kept).toBe(0);
  });
  it("stops before a call that could pass the limit", async () => {
    const p = purse(200_000);
    await expect(playCase(hash, model, play, says(() => '{"move":"h"}').ask, p)).rejects.toBeInstanceOf(LimitReached);
    expect(p.total).toBeGreaterThan(0);
    expect(p.total).toBeLessThanOrEqual(200_000);
    const none = says(() => '{"move":"h"}');
    await expect(playCase(hash, model, play, none.ask, purse(10))).rejects.toBeInstanceOf(LimitReached);
    expect(none.seen).toEqual([]);
  });
  it("lists only moves the engine reads", () => {
    const v = answerReplay(demoCase, "") as ReplayView;
    for (const m of movesOf(v)) expect(answerReplay(demoCase, m), m).not.toBeNull();
    expect(describeView(v)).toContain("Decision 1 of 7");
  });
  it("refuses a model list without prices", () => {
    expect(() => modelsFrom('[{"id":"a","name":"A"}]')).toThrow();
    expect(modelsFrom(undefined)).toEqual([]);
  });
});

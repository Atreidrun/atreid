import { describe, expect, it } from "vitest";
import { ReplayBoardSchema, boardResult, demoBoard, demoCase, rankEntries, type ReplayEntry } from "../src/index.js";

describe("replay boards", () => {
  it("stores only finished runs, worked out from the moves", () => {
    expect(boardResult(demoCase, "h.h")).toBeNull();
    expect(boardResult(demoCase, "sell all")).toBeNull();
    const r = boardResult(demoCase, "s3-100.h.h.h.h.h.h")!;
    expect(r.snappedDay).toBeNull();
    expect(r.equityBps).toBeGreaterThan(5000);
  });
  it("accepts one text per run: moves after a snap are refused", () => {
    const longest = "b3-50.b3-50.b3-50.b3-50.b3-50.b3-50.b3-50";
    const own = demoCase.original.map((o) => o.action).join(".");
    for (const a of [longest, own]) {
      const r = boardResult(demoCase, a);
      if (r) expect(r.snappedDay === null || boardResult(demoCase, `${a}.h`) === null).toBe(true);
    }
  });
  it("ranks kept Leases first, then equity, then time", () => {
    const e = (snappedDay: number | null, equityBps: number, at: string): ReplayEntry => ({ wallet: `0x${"1".repeat(40)}`, snappedDay, equityBps, at });
    const xs = [e(3, 9000, "1"), e(null, 5000, "2"), e(null, 6000, "3"), e(null, 6000, "1")];
    expect(rankEntries(xs).map((x) => [x.snappedDay, x.equityBps, x.at])).toEqual([[null, 6000, "1"], [null, 6000, "3"], [null, 5000, "2"], [3, 9000, "1"]]);
  });
  it("the demo board fits the schema", () => {
    ReplayBoardSchema.parse(demoBoard());
  });
});

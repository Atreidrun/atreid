import { describe, expect, it } from "vitest";
import { answerReplay, demoCase, fitStorm, stormCurrent, stormFixture, stormProblem, StormViewSchema, type ReplayResult } from "@atreid/shared";
import { fallBps, parseStormLink, stormFalls, stormLink } from "../components/agentlayer/storm";

describe("storm links", () => {
  it("carry the falls of a finished replay into a valid storm", () => {
    const r = answerReplay(demoCase, "h.h.h.h.h.h.h") as ReplayResult;
    const url = stormLink(r.reveal.falls);
    const got = parseStormLink(new URL(url, "http://x").searchParams.get("storm")!, stormFixture.listed)!;
    for (const f of r.reveal.falls) expect(got[f.slot]).toBe(f.bps);
    const fit = fitStorm(got.map(BigInt), stormFixture.listed);
    expect(stormProblem(fit.drops, stormFixture.listed)).toBeNull();
  });
  it("does not show a fall before the case is finished", () => {
    expect(JSON.stringify(answerReplay(demoCase, "h"))).not.toContain("falls");
  });
  it("drop anything malformed", () => {
    expect(parseStormLink("0:100,99:5,x:1,2:99999", 5)).toBeNull();
    expect(parseStormLink("1:3000,<script>", 3)).toEqual([0, 3000, 0]);
    expect(parseStormLink(undefined, 3)).toBeNull();
  });
});

describe("storm views", () => {
  it("demo storms are valid and fit the schema", () => {
    StormViewSchema.parse(stormFixture);
    for (const s of stormFixture.storms) expect(stormProblem(s.dropBps.map(BigInt), stormFixture.listed)).toBeNull();
  });
  it("lists a storm briefly and loses no asset", () => {
    expect(stormFalls([0, 1000, 1000])).toEqual({ all: 1000, top: [], rest: null, more: [] });
    const f = stormFalls([0, 4500, 1500, 1500, 1500, 3000]);
    expect(f).toEqual({ all: null, top: [{ slot: 1, bps: 4500 }, { slot: 5, bps: 3000 }], rest: 1500, more: [] });
  });
  it("a rating counts for 24 hours, in its own week, and never after a lapse", () => {
    const r = stormFixture.ratings[0]!;
    const t = Date.parse(r.provenAt);
    expect(stormCurrent(r, t + 3_600_000)).toBe(true);
    expect(stormCurrent(r, t + 25 * 3_600_000)).toBe(false);
    expect(stormCurrent({ ...r, week: r.week - 1 }, t + 1)).toBe(false);
    expect(stormCurrent({ ...r, lapsed: true }, t + 1)).toBe(false);
  });
  it("reads percent text", () => {
    expect([fallBps("12.5"), fallBps("90"), fallBps("91"), fallBps("a"), fallBps("")]).toEqual([1250, 9000, null, null, null]);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { REPLAY_ANSWER_TYPES, caseHash, demoCase, replayAnswerDomain } from "@atreid/shared";

// Live mode with a fake database: the checks before the insert are what matters here.
const rows: unknown[][] = [];
let taken = false;
vi.mock("../lib/data", () => ({ DATA_MODE: "live" }));
vi.mock("../components/addons/data", () => ({ CHAIN_ID: 46630 }));
vi.mock("../lib/liveCore", () => ({ sql: async (_: TemplateStringsArray, ...v: unknown[]) => (taken ? [] : (rows.push(v), [{ wallet: v[1] }])) }));
const { submitAnswer } = await import("../lib/replayBoard");
const { allow } = await import("../lib/rateLimit");

const me = privateKeyToAccount(`0x${"11".repeat(32)}`); // a test key, never funded
const DONE = "s3-100.h.h.h.h.h.h";
const sign = (o: { actions?: string; board?: string; chain?: number } = {}) => me.signTypedData({
  domain: replayAnswerDomain(o.chain ?? 46630), types: REPLAY_ANSWER_TYPES, primaryType: "ReplayAnswer",
  message: { caseHash: caseHash(demoCase), actions: o.actions ?? DONE, board: o.board ?? "people", engine: 1 },
});
const send = async (o: { actions?: string; board?: "people" | "agents"; wallet?: string; signature?: string } = {}) =>
  submitAnswer(demoCase, { actions: DONE, board: "people", wallet: me.address, signature: await sign(), ...o });

describe("replay board answers", () => {
  beforeEach(() => { rows.length = 0; taken = false; });
  it("stores a signed, finished run with the server's own result", async () => {
    expect(await send()).toBe("stored");
    expect(rows[0]!.slice(0, 5)).toEqual([caseHash(demoCase), me.address.toLowerCase(), "people", DONE, 1]);
  });
  it("refuses other moves, another board, chain or wallet under the same signature", async () => {
    expect(await send({ actions: "h.h.h.h.h.h.h" })).not.toBe("stored");
    expect(await send({ board: "agents" })).toBe("bad_signature");
    expect(await send({ signature: await sign({ chain: 4663 }) })).toBe("bad_signature");
    expect(await send({ wallet: `0x${"22".repeat(20)}` })).toBe("bad_signature");
    expect(rows).toEqual([]);
  });
  it("refuses an unfinished run and keeps only the first answer", async () => {
    expect(await send({ actions: "h", signature: await sign({ actions: "h" }) })).toBe("unfinished");
    taken = true;
    expect(await send()).toBe("already");
  });
});

it("limits one address without touching another", () => {
  const t = 1_000_000;
  expect([1, 2, 3].map(() => allow("a", 2, 1000, t))).toEqual([true, true, false]);
  expect(allow("b", 2, 1000, t)).toBe(true);
  expect(allow("a", 2, 1000, t + 1001)).toBe(true);
});

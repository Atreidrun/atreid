import { describe, expect, it } from "vitest";
import { TOOLS, callTool, writesAllowed, LIMITS, type Backend } from "../src/tools.js";

const calls: string[] = [];
const b = new Proxy({} as Backend, { get: (_, k: string) => async (a?: unknown) => (calls.push(k), { ok: k, a }) });

describe("mcp tools", () => {
  it("has every tool from docs/10", () => {
    expect(TOOLS.map((t) => t.name).sort()).toEqual(
      ["agent_status", "handshake_verify", "replay_answer", "replay_case", "atreid_history", "atreid_lease", "atreid_system", "veil_borrow", "veil_claim", "veil_prove_health", "veil_quote_borrow", "veil_quote_trade", "veil_repay", "veil_status", "veil_trade"].sort(),
    );
    expect(LIMITS).toContain("can never send funds anywhere except its owner");
  });
  it("valid input runs", async () => {
    const r = await callTool(b, "veil_quote_trade", { slotIn: 0, slotOut: 1, amountIn: "100" }, false);
    expect(r.isError).toBe(false);
    expect(r.text).toContain('"amountIn": "100"');
  });
  it("invalid input is rejected", async () => {
    expect((await callTool(b, "veil_quote_trade", { slotIn: 9, slotOut: 1, amountIn: "x" }, false)).isError).toBe(true);
  });
  it("read-only mode refuses writes", async () => {
    calls.length = 0;
    const r = await callTool(b, "veil_borrow", { amount: "1" }, false);
    expect(r.isError).toBe(true);
    expect(calls).toEqual([]);
  });
  it("agent layer tools are read only and check their input", async () => {
    expect(TOOLS.filter((t) => t.name === "agent_status" || t.name === "handshake_verify").every((t) => !t.writes)).toBe(true);
    expect((await callTool(b, "agent_status", { agent: "0x1234" }, false)).isError).toBe(true);
    expect((await callTool(b, "agent_status", { agent: "0x00000000000000000000000000000000000000a1" }, false)).isError).toBe(false);
  });
  it("replay tools are read only and check the case hash and moves", async () => {
    expect(TOOLS.filter((t) => t.name.startsWith("replay_")).map((t) => t.writes)).toEqual([false, false]);
    const hash = `0x${"a".repeat(64)}`;
    expect((await callTool(b, "replay_case", {}, false)).isError).toBe(false);
    expect((await callTool(b, "replay_case", { hash: "0x12/../../system" }, false)).isError).toBe(true);
    expect((await callTool(b, "replay_answer", { hash, actions: "h.s1-50.r25" }, false)).isError).toBe(false);
    expect((await callTool(b, "replay_answer", { hash, actions: "sell everything" }, false)).isError).toBe(true);
  });
  it("writes need all three env settings", () => {
    expect(writesAllowed({ ATREID_ALLOW_WRITES: "true" })).toBe(false);
    expect(writesAllowed({ ATREID_ALLOW_WRITES: "true", ATREID_OPERATOR_KEY: "1", ATREID_LEASE_SECRET: "2" })).toBe(true);
  });
});

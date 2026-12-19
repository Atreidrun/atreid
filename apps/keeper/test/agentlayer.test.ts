import { describe, expect, it } from "vitest";
import { agentLayerJob, type AgentLayerCtx } from "../src/agentlayer.js";

const DESK = `0x${"5d".repeat(20)}` as const;
const run = async (o: { hash: bigint; reverts?: boolean; chain?: number }) => {
  const sent: string[] = [];
  const pub = {
    getChainId: async () => o.chain ?? 46630,
    readContract: async ({ functionName }: { functionName: string }) => (functionName === "weekNow" ? 2972n : o.hash),
    simulateContract: async () => { if (o.reverts) throw new Error("revert"); },
    waitForTransactionReceipt: async () => ({}),
  };
  const send = async (_a: string, _abi: unknown, fn: string, args?: unknown[]) => { sent.push(`${fn} ${args}`); return "0x" as const; };
  const out = await agentLayerJob({ pub, send, A: {}, addrs: { StormDesk: DESK }, account: DESK, log: () => undefined } as unknown as AgentLayerCtx);
  return { out, sent };
};

describe("weekly storms", () => {
  it("fixes an open week once", async () => {
    expect(await run({ hash: 0n })).toEqual({ out: "storms of week 2972 fixed", sent: ["finalize 2972"] });
    expect((await run({ hash: 7n })).sent).toEqual([]);
  });
  it("sends nothing when the call would revert or on another chain", async () => {
    expect((await run({ hash: 0n, reverts: true })).sent).toEqual([]);
    expect((await run({ hash: 0n, chain: 4663 })).sent).toEqual([]);
  });
});

it("scores last week's Pilot storm with the best epoch of that week, once, after a failed try", async () => {
  const W = 604_800n, week = 2973n, start = (week - 1n) * W;
  const row = (p: bigint) => [1n, p, p, ...Array.from({ length: 29 }, () => 0n)];
  const epochs = [[start - 5n, 100n], [start + 5n, 1000n], [start + 50n, 900n], [start + 90n, 780n], [start + 95n, 990n], [start + W + 5n, 800n]] as const;
  const drops = [0, 2000, 2000, ...Array.from({ length: 29 }, () => 0)];
  const zero = `0x${"0".repeat(40)}`;
  const sent: string[] = [];
  let tries = 0;
  const pub = {
    getChainId: async () => 46630,
    readContract: async ({ functionName: f, args }: { functionName: string; args: bigint[] }) =>
      f === "weekNow" ? week : f === "catalogueHash" ? 1n : f === "count" ? BigInt(epochs.length)
        : f === "epoch" ? { openedAt: epochs[Number(args[0])]![0], prices: row(epochs[Number(args[0])]![1]) }
        : [[drops, drops, drops, drops], [zero, zero, DESK, zero], [0n, 0n, 0n, 0n]],
    simulateContract: async () => { if (tries++ === 0) throw new Error("no answer"); },
    waitForTransactionReceipt: async () => ({}),
  };
  const send = async (_a: string, _abi: unknown, fn: string, args?: unknown[]) => { sent.push(`${fn} ${args}`); return "0x" as const; };
  const ctx = { pub, send, A: { PriceEpochs: DESK }, addrs: { StormDesk: DESK }, account: DESK, log: () => undefined } as unknown as AgentLayerCtx;
  await agentLayerJob(ctx);
  expect(sent).toEqual([]);
  await agentLayerJob(ctx);
  await agentLayerJob(ctx);
  expect(sent).toEqual(["scoreStorm 2972,2,1,3"]); // 22% is closer to 20% than 10% or 1%
});

describe("fleets and treaties", () => {
  const FLEET = `0x${"f1".repeat(20)}` as const, TREATY = `0x${"7e".repeat(20)}` as const;
  const A = (n: number) => `0x${String(n).repeat(40)}`;
  const go = async (o: { can: (fn: string, arg: string) => boolean; states?: number[] }) => {
    const sent: string[] = [], reads: string[] = [];
    const states = o.states ?? [];
    const pub = {
      getChainId: async () => 46630,
      readContract: async ({ functionName: f, args }: { functionName: string; args: unknown[] }) => {
        reads.push(`${f} ${args}`);
        if (f === "fleetCount") return 1n;
        if (f === "membersOf") return [A(1), A(2), A(3)];
        if (f === "strain") return { retired: args[0] === A(3) };
        if (f === "treatyCount") return BigInt(states.length);
        if (f === "treaty") return { state: states[Number(args[0])] };
        throw new Error(f);
      },
      simulateContract: async ({ functionName: f, args }: { functionName: string; args: unknown[] }) => { if (!o.can(f, String(args[0]))) throw new Error("revert"); },
      waitForTransactionReceipt: async () => ({}),
    };
    const send = async (_a: string, _abi: unknown, fn: string, args?: unknown[]) => { sent.push(`${fn} ${args}`); return "0x" as const; };
    const out = await agentLayerJob({ pub, send, A: {}, addrs: { Fleet: FLEET, TreatyDesk: TREATY }, account: FLEET, log: () => undefined } as unknown as AgentLayerCtx);
    return { out, sent, reads };
  };
  it("records a rated strain, retires a dead one and skips a retired one", async () => {
    const r = await go({ can: (fn, a) => (fn === "record" ? a === A(1) : fn === "retire" && a === A(2)) });
    expect(r.sent).toEqual([`record ${A(1)}`, `retire ${A(2)}`]);
    expect(r.out).toBe("fleet: 1 recorded, 1 retired");
  });
  it("settles only signed treaties that are due, and never reads a closed one again", async () => {
    const can = (fn: string, a: string) => fn === "settle" && a === "1";
    const first = await go({ can, states: [1, 2, 2, 4] });
    expect(first.sent).toEqual(["settle 1"]);
    expect((await go({ can, states: [1, 2, 2, 4] })).reads).not.toContain("treaty 3");
  });
});

import { describe, expect, it } from "vitest";
import type { Address, Hex, PublicClient } from "viem";
import { addonJob, type AddonAddrs } from "../src/addons.js";

const A = { LeaseRegistry: "0x00000000000000000000000000000000000000a1" } as Record<string, Address>;
const ADDR = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const ADDONS: AddonAddrs = { YieldRouter: ADDR(1), BondMarket: ADDR(2), KnotDesk: ADDR(3), AgentEquity: ADDR(4), LanternStake: ADDR(5), TideHedge: ADDR(6) };
const NOW = 1_800_000_000n;

type World = {
  chainId?: number;
  mode?: number;
  lastRebalance?: bigint;
  moves?: [bigint, bigint];
  strategyRate?: bigint | "missing";
  bonds?: { state: number; saleEndsAt: bigint; sold: bigint; canDefault?: boolean; activateFails?: boolean }[];
  loans?: boolean[];
  rounds?: { state: number; saleEndsAt: bigint; raised: bigint; goLiveFails?: boolean }[];
  leases?: { status: number; requested: boolean; seenAt: bigint; slashable?: number[] }[];
  opened?: { trader: Address; asset: Address; under: boolean; fresh: boolean }[];
};

function run(w: World, addons: AddonAddrs = ADDONS) {
  const sent: string[] = [];
  const pub = {
    getChainId: async () => w.chainId ?? 46630,
    getBlockNumber: async () => 100n,
    getLogs: async () => (w.opened ?? []).map((o) => ({ args: { trader: o.trader, asset: o.asset } })),
    readContract: async ({ address, functionName, args = [] }: { address: Address; functionName: string; args?: unknown[] }) => {
      const id = Number(args[0] ?? 0);
      switch (functionName) {
        case "mode": return w.mode ?? 0;
        case "lastRebalance": return w.lastRebalance ?? 0n;
        case "strategy": return ADDR(77);
        case "currentRateWad": if (w.strategyRate === "missing") throw new Error("no getter"); return w.strategyRate ?? 40_000_000_000_000_000n;
        case "bondCount": return BigInt(w.bonds?.length ?? 0);
        case "bond": return w.bonds![id];
        case "canDefault": return address === ADDONS.BondMarket ? !!w.bonds![id]!.canDefault : !!w.loans![id];
        case "loanCount": return BigInt(w.loans?.length ?? 0);
        case "roundCount": return BigInt(w.rounds?.length ?? 0);
        case "round": return w.rounds![id];
        case "lantern": return ADDR(99);
        case "nextLeaseId": return BigInt((w.leases?.length ?? 0) + 1);
        case "status": return w.leases![id - 1]!.status;
        case "requested": return w.leases![id - 1]!.requested;
        case "requestSeenAt": return w.leases![id - 1]!.seenAt;
        case "canSlash": return (w.leases![id - 1]!.slashable ?? []).includes(Number(args[1]));
        case "positionValue": {
          // A closed or unknown position reads as empty, as the contract returns it.
          const o = (w.opened ?? []).find((x) => x.trader === args[0] && x.asset === args[1]);
          return [0n, 0n, 0n, 0n, o?.under ?? false, o?.fresh ?? false];
        }
        default: throw new Error(functionName);
      }
    },
    simulateContract: async ({ address, functionName, args = [] }: { address: Address; functionName: string; args?: unknown[] }) => {
      const id = Number(args[0] ?? 0);
      if (functionName === "rebalance") return { result: w.moves ?? [0n, 0n] };
      if (functionName === "activate" && w.bonds![id]!.activateFails) throw new Error("LeaseNotEligible");
      if (functionName === "goLive" && address === ADDONS.AgentEquity && w.rounds![id]!.goLiveFails) throw new Error("LeaseNotEligible");
      return { result: undefined };
    },
    waitForTransactionReceipt: async () => ({ status: "success" }),
  } as unknown as PublicClient;
  const send = async (_to: Address, _abi: unknown, fn: string, args: unknown[] = []) => {
    sent.push(`${fn}(${args.map(String).join(",")})`);
    return "0x01" as Hex;
  };
  return addonJob({ pub, send, A, addons, account: ADDR(0xee), hedgeFrom: 0n, log: () => {}, now: () => NOW }).then((detail) => ({ detail, sent }));
}

describe("add-on keeper job", () => {
  it("runs on mainnet and testnet, refuses any other chain", async () => {
    const r = await run({ chainId: 1, mode: 1, moves: [5_000_000n, 0n] });
    expect(r.detail).toBe("refused: unknown chain");
    expect(r.sent).toEqual([]);
    const m = await run({ chainId: 4663, mode: 1, moves: [5_000_000n, 0n] });
    expect(m.detail).not.toBe("refused: unknown chain");
    expect(m.sent.length).toBeGreaterThan(0);
  });

  it("rebalances only out of the band, at most hourly, and only when money would move", async () => {
    expect((await run({ mode: 0, moves: [5_000_000n, 0n] })).sent).toEqual([]);
    expect((await run({ mode: 1, lastRebalance: NOW - 60n, moves: [5_000_000n, 0n] })).sent).toEqual([]);
    expect((await run({ mode: 1, moves: [0n, 0n] })).sent).toEqual([]);
    expect((await run({ mode: 2, moves: [0n, 7_000_000n] })).sent).toEqual(["rebalance()"]);
  });

  it("moves money out only to a strategy that pays, and always brings it back", async () => {
    expect((await run({ mode: 1, moves: [5_000_000n, 0n] })).sent).toEqual(["rebalance()"]);
    const empty = await run({ mode: 1, moves: [5_000_000n, 0n], strategyRate: 0n });
    expect(empty.sent).toEqual([]);
    expect(empty.detail).toContain("hold: strategy pays nothing");
    expect((await run({ mode: 1, moves: [5_000_000n, 0n], strategyRate: "missing" })).sent).toEqual(["rebalance()"]);
    expect((await run({ mode: 2, moves: [0n, 7_000_000n], strategyRate: 0n })).sent).toEqual(["rebalance()"]);
  });

  it("starts a bond whose sale ended, cancels one that can't start, and marks overdue ones in default", async () => {
    const r = await run({
      bonds: [
        { state: 1, saleEndsAt: NOW - 1n, sold: 500n }, // started
        { state: 1, saleEndsAt: NOW - 1n, sold: 500n, activateFails: true }, // lapsed: cancelled for refunds
        { state: 1, saleEndsAt: NOW + 100n, sold: 500n }, // still on sale: left alone
        { state: 2, saleEndsAt: 0n, sold: 1n, canDefault: true }, // overdue
        { state: 2, saleEndsAt: 0n, sold: 1n }, // running
      ],
    });
    expect(r.sent).toEqual(["markDefault(3)", "cancel(1)", "activate(0)"]);
  });

  it("marks only overdue Knot loans in default", async () => {
    expect((await run({ loans: [false, true, false] })).sent).toEqual(["markDefault(1)"]);
  });

  it("starts or cancels equity rounds after the sale only", async () => {
    const r = await run({ rounds: [{ state: 1, saleEndsAt: NOW, raised: 10n }, { state: 1, saleEndsAt: NOW - 5n, raised: 0n }, { state: 2, saleEndsAt: 0n, raised: 5n }, { state: 1, saleEndsAt: NOW + 1n, raised: 5n }] });
    expect(r.sent).toEqual(["cancel(1)", "goLive(0)"]);
  });

  it("notes Lantern requests first, then slashes late members", async () => {
    const r = await run({
      leases: [
        { status: 1, requested: false, seenAt: 0n },
        { status: 3, requested: true, seenAt: 0n, slashable: [2] }, // first sighting: note only
        { status: 3, requested: true, seenAt: NOW - 90_000n, slashable: [0, 4] },
        { status: 3, requested: false, seenAt: 0n },
      ],
    });
    expect(r.sent).toEqual(["noteRequest(2)", "slashLate(3,0)", "slashLate(3,4)"]);
  });

  it("reels in hedge positions only under maintenance at a fresh price", async () => {
    const r = await run({
      opened: [
        { trader: ADDR(0x10), asset: ADDR(0x20), under: true, fresh: true },
        { trader: ADDR(0x11), asset: ADDR(0x20), under: true, fresh: false },
        { trader: ADDR(0x12), asset: ADDR(0x20), under: false, fresh: true },
      ],
    }, { TideHedge: ADDR(0x66) }); // its own contract, so the log scan starts from the beginning
    expect(r.sent).toEqual([`liquidate(${ADDR(0x10)},${ADDR(0x20)})`]);
    // A second run keeps the positions it found and scans only new blocks.
    const again = await run({ opened: [{ trader: ADDR(0x10), asset: ADDR(0x20), under: false, fresh: true }] }, { TideHedge: ADDR(0x66) });
    expect(again.sent).toEqual([]);
  });

  it("does nothing for a positive equity position that is not stale", async () => {
    const r = await run({ opened: [{ trader: ADDR(0x13), asset: ADDR(0x21), under: false, fresh: true }] }, { TideHedge: ADDR(0x67) });
    expect(r.sent).toEqual([]);
  });
});

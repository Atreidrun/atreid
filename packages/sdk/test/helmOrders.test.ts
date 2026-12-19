import { describe, expect, it } from "vitest";
import { encodeAbiParameters, keccak256, type PublicClient } from "viem";
import { agentLayer } from "../src/index.js";

const { Helm, MemoryStore, OrderKind } = agentLayer;
const AGENT = "0x00000000000000000000000000000000000a11ce", REG = "0x00000000000000000000000000000000000000a1", ZERO = `0x${"0".repeat(40)}`;
const policy: agentLayer.HelmPolicy = { v: 1, maxOrderUsdg: "0", dailyVolumeUsdg: "0", assets: [], noNewBuysInPreClose: false, noTradesWhenClosed: false };
const order = { slot: 1, kind: OrderKind.TIDE, triggerWad: 0n, tideState: 0, actionBps: 500, reduce: false, expiresAt: 90_000n };

/** A chain with StandingOrders state that outlives the Helm. */
function chain() {
  const slips: { leaseId: bigint; orderHash: string; armedAt: bigint; expiresAt: bigint; state: number }[] = [];
  const w = { now: 1_000, tide: 2, openedAt: 900n, failFire: false, fires: 0 };
  const hashOf = (o: agentLayer.Order) => keccak256(encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }, { type: "uint16" }], [o.leaseId, o.salt, o.actionBps]));
  const client = {
    readContract: async ({ functionName: f, args }: { functionName: string; args: never[] }) => {
      switch (f) {
        case "agent": return { owner: AGENT, parent: ZERO, leaseId: 1n, assetMask: (1n << 256n) - 1n, maxOrderUsdg: 0n, expiresAt: 0n, cutAt: 0n, policyHash: `0x${"0".repeat(64)}` };
        case "statusOf": return 1;
        case "currentSession": return { state: w.tide, calendarStale: false };
        case "current": return 9n;
        case "epoch": return { openedAt: w.openedAt, sessionState: w.tide, prices: [1n, 90n] };
        case "orderHash": return hashOf(args[0]!);
        case "slipsOf": return slips.map((_, i) => BigInt(i));
        case "slip": return slips[Number(args[0])];
        default: throw new Error(f);
      }
    },
    simulateContract: async ({ functionName, args }: { functionName: string; args: never[] }) => ({ result: BigInt(slips.length), request: { functionName, args } }),
    waitForTransactionReceipt: async () => ({ status: "success" }),
  } as unknown as PublicClient;
  const writeContract = async ({ functionName: f, args }: { functionName: string; args: never[] }) => {
    if (f === "arm") slips.push({ leaseId: args[0]!, orderHash: args[1]!, armedAt: BigInt(w.now), expiresAt: args[2]!, state: 1 });
    else {
      if (w.failFire) throw new Error("rpc down");
      slips[Number(args[0])]!.state = 2;
      w.fires++;
    }
    return "0x01";
  };
  /** A fresh process: nothing but the chain is left. */
  const start = () => new Helm({ client, chainId: 1, agent: AGENT, leaseId: 1n, policy, store: new MemoryStore(), now: () => w.now, meet: true, wallet: { account: { address: AGENT }, writeContract } as never, addresses: { registry: REG, calendar: REG, epochs: REG, orders: REG } as never });
  return { w, slips, start };
}

describe("a dated order across restarts", () => {
  it("is armed once, restored while armed, and never again after it fired", async () => {
    const c = chain();
    const a = c.start();
    expect(await a.ensure(order, 77n)).toBe("armed");
    expect(await a.ensure(order, 77n)).toBe("held");
    c.w.now = 1_100;
    const b = c.start();
    expect(await b.ensure(order, 77n)).toBe("restored");
    expect((await b.armed())[0]!.armedAt).toBe(1_000n); // the window starts at the arm, not at the restart
    expect(c.slips).toHaveLength(1);

    let trades = 0;
    const tick = () => b.tick(async () => 10n, async () => { trades++; });
    expect(await tick()).toEqual([]); // low tide
    c.w.tide = 0;
    c.w.openedAt = 1_140n;
    c.w.now = 1_200;
    expect((await tick())[0]).toMatchObject({ fired: false, reason: "waits for batch 22" });
    c.w.now = 1_323;
    expect((await tick())[0]).toMatchObject({ fired: true });
    expect([trades, c.w.fires]).toEqual([1, 1]);
    expect(await c.start().ensure(order, 77n)).toBe("closed");
    expect(await c.start().ensure(order, 78n)).toBe("armed"); // another order
  });
  it("does not trade again when only the record failed", async () => {
    const c = chain();
    const h = c.start();
    await h.ensure(order, 77n);
    c.w.tide = 0;
    c.w.openedAt = 1_140n;
    c.w.now = 1_323;
    c.w.failFire = true;
    let trades = 0;
    const tick = () => h.tick(async () => (trades ? 0n : 10n), async () => { trades++; });
    await expect(tick()).rejects.toThrow("rpc down");
    await expect(tick()).rejects.toThrow("rpc down");
    c.w.failFire = false;
    expect((await tick())[0]).toMatchObject({ fired: true });
    expect([trades, c.w.fires]).toEqual([1, 1]);
    expect(await h.armed()).toEqual([]);
  });
});

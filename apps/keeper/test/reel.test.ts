import { describe, expect, it } from "vitest";
import type { Address, Hex, PublicClient } from "viem";
import { reelOnce } from "../src/reel.js";

const KEEPER = "0x00000000000000000000000000000000000000ee" as Address;
const USDG = "0x00000000000000000000000000000000000000aa" as Address;
const A = { LeaseRegistry: "0x01", AnchorVault: "0x02", ShieldedPool: "0x03" } as unknown as Record<string, Address>;
const WAD = 10n ** 18n;

/** One revealed Lease with debt, a prover plan, and a USDG token that tracks the keeper's allowance to the pool. */
function world(o: { repay: bigint; allowance?: bigint; balance?: bigint; simFails?: boolean; gain?: boolean }) {
  let allowance = o.allowance ?? 0n;
  const approvals: bigint[] = [];
  const sent: string[] = [];
  const pub = {
    readContract: async ({ functionName, args }: { functionName: string; args?: unknown[] }) => {
      switch (functionName) {
        case "nextLeaseId": return 2n;
        case "lease": return { status: 3, revealed: true };
        case "debtOf": return 1_000n;
        case "asset": return USDG;
        case "balanceOf": return o.balance ?? 10n ** 12n;
        case "allowance": return (args as Address[])[1] === A.ShieldedPool ? allowance : 0n;
        default: throw new Error(functionName);
      }
    },
    simulateContract: async () => {
      // The pool pulls exactly `repay` with transferFrom: the simulation needs that allowance.
      if (o.simFails || allowance < o.repay) throw new Error("execution reverted");
      return {};
    },
    waitForTransactionReceipt: async () => ({ status: "success" }),
  } as unknown as PublicClient;
  const send = async (_to: Address, _abi: unknown, fn: string, args: unknown[] = []) => {
    sent.push(fn);
    if (fn === "approve") {
      allowance = args[1] as bigint;
      approvals.push(allowance);
    }
    if (fn === "reelIn") allowance -= o.repay;
    return "0x1" as Hex;
  };
  const plan = {
    args: [{
      leaseId: "1", root: "1", nullifier: "1", remainingCommitment: "1", debt: "1000", usdgFirst: "0", repayRequested: "1000", repay: String(o.repay),
      seizeSlot: 1, seize: "5", emptied: false, priceEpoch: "1", minSeize: "4", ciphertext: "0x",
    }, "0xproof"],
    seizeValueUsd: String((o.gain ?? true) ? 100n * WAD : 1n), repayUsd: String(10n * WAD), gasCostUsd: String(5n * WAD),
  };
  const fetchImpl = (async () => new Response(JSON.stringify(plan))) as unknown as typeof fetch;
  const ctx = { pub, account: KEEPER, send, A, proverUrl: "http://prover", apiUrl: "http://api", log: () => {}, fetchImpl };
  return { ctx, approvals, sent, allowance: () => allowance };
}

describe("keeper reel-in", () => {
  it("approves exactly the repay before simulating, and ends with no allowance left", async () => {
    const w = world({ repay: 700n });
    expect(await reelOnce(w.ctx)).toBe("1 reeled");
    expect(w.approvals).toEqual([700n]);
    expect(w.sent).toEqual(["approve", "reelIn"]);
    expect(w.allowance()).toBe(0n);
  });

  it("brings a larger allowance down to the exact repay (through zero)", async () => {
    const w = world({ repay: 700n, allowance: 5_000n });
    await reelOnce(w.ctx);
    expect(w.approvals).toEqual([0n, 700n]);
    expect(Math.max(...w.approvals.map(Number))).toBeLessThanOrEqual(700);
    expect(w.allowance()).toBe(0n);
  });

  it("keeps the exact allowance after a failed simulation and does not approve again for the same plan", async () => {
    const w = world({ repay: 700n, simFails: true });
    expect(await reelOnce(w.ctx)).toBe("0 reeled");
    expect(w.approvals).toEqual([700n]);
    expect(w.sent).not.toContain("reelIn");
    expect(w.allowance()).toBe(700n);
    // The next loop with the same plan spends no gas on approvals.
    expect(await reelOnce(w.ctx)).toBe("0 reeled");
    expect(w.approvals).toEqual([700n]);
  });

  it("approves nothing for a reel-in without gain, or without enough USDG", async () => {
    const a = world({ repay: 700n, gain: false });
    await reelOnce(a.ctx);
    expect(a.sent).toEqual([]);
    const b = world({ repay: 700n, balance: 699n });
    await reelOnce(b.ctx);
    expect(b.sent).toEqual([]);
  });

  it("needs no approval when the Lease USDG covers the debt (repay 0)", async () => {
    const w = world({ repay: 0n });
    expect(await reelOnce(w.ctx)).toBe("1 reeled");
    expect(w.sent).toEqual(["reelIn"]);
  });
});

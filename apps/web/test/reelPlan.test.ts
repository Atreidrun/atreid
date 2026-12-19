import { describe, expect, it } from "vitest";
import { MerkleTree, emptyStats, accountCommitment, paramsHashOf, poseidon2, SLOTS, type AccountNote } from "@atreid/veil";
import { proveReel, type ReelChainState } from "../lib/reelPlan";

const E18 = 10n ** 18n;

// A Lapsed Lease with 500 USDG and 10 NVDA (slot 1), 900 USDG of debt: the docs/05 section 7 case.
function state(): ReelChainState {
  const balances = Array.from({ length: SLOTS }, () => 0n);
  balances[0] = 500_000_000n;
  balances[1] = 10n * E18;
  const n: AccountNote = {
    kind: 1, leaseId: 7n, leaseKeyHash: 11n, ownerKeyHash: 12n, operatorKeyHash: 13n, debtCeiling: 909_000_000n,
    balances, stats: emptyStats(), nonce: 3n, salt: 99n,
  };
  const tree = new MerkleTree();
  tree.insert(accountCommitment(n));
  // 7 globals then 9 fields per slot; the bonus is field 7 of each slot.
  const paramsFields = Array.from({ length: 7 + SLOTS * 9 }, (_, i) => BigInt(i + 1));
  const prices = Array.from({ length: SLOTS }, () => 0n);
  prices[0] = E18;
  prices[1] = 85n * E18;
  const decimals = Array.from({ length: SLOTS }, () => 0);
  decimals[0] = 6;
  decimals[1] = 18;
  return {
    leaseId: 7n, pc: {} as never, A: {} as never, leaseSecret: 5n, viewKey: 6n, note: { n, leafIndex: 0 }, tree, liveDebt: 900_000_000n,
    input: {
      debt: 900_000_000n, balances, prices, decimals,
      ltBps: Array.from({ length: SLOTS }, (_, s) => (s === 0 ? 9_500n : 5_000n)),
      bonusBps: Array.from({ length: SLOTS }, (_, s) => (s === 1 ? 800n : 0n)),
      closeFactorBps: 5_000n, fullCloseTensionWad: 105n * 10n ** 16n, dustUsd: 10n * E18,
    },
    epochId: 4n, paramsFields, closedAfterGrace: true,
  };
}

describe("browser reel witness", () => {
  it("uses the two level params hash the circuit and RiskEngine check, not a flat hash", async () => {
    const st = state();
    let witness: Record<string, unknown> = {};
    await proveReel(st, 1, 200_000_000n, async (circuit, w) => {
      expect(circuit).toBe("reel");
      witness = w as Record<string, unknown>;
      return { proof: "0x" as const };
    });
    expect(witness.params_hash).toBe(paramsHashOf(st.paramsFields).toString());
    expect(witness.params_hash).not.toBe(poseidon2(st.paramsFields).toString());
  });
});

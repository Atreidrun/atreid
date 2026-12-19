import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { PublicClient } from "viem";
import { Noir } from "@noir-lang/noir_js";
import { MerkleTree, SLOTS, paramsHashOf, poseidon2, leaseKeyHash, accountCommitment } from "@atreid/veil";
import { emptyNote, NOTE_PAGE, type ChainParams, type NoteRow } from "@atreid/sdk";
import { buildReel, planReel, statedDebt, type ReelState } from "../src/reelPlan.js";

const WAD = 10n ** 18n;
const USDG = 10n ** 6n;
const artifact = fileURLToPath(new URL("../../../packages/circuits/target/reel.json", import.meta.url));

/** A lapsed Lease: 100 USDG and 10 shares of a 150 USD asset (slot 1), 1,000 USDG debt. */
function scenario(): ReelState {
  // asset, enabled, decimals, ltvOpen, ltvClosed, ltOpen, ltClosed, reelBonus, maxExposureUsd
  const slot = (asset: bigint, dec: bigint, lt: bigint, bonus: bigint) => [asset, 1n, dec, lt - 1000n, lt - 2000n, lt, lt - 1000n, bonus, 1_000_000n * WAD];
  // minEquity, maxSlippage, closeFactor 50%, fullCloseTension 1.2, dust 10 USD, grace, staleHaircut
  const f: bigint[] = [1000n, 100n, 5000n, 12n * 10n ** 17n, 10n * WAD, 1800n, 0n];
  for (let s = 0; s < SLOTS; s++) {
    if (s === 0) f.push(...slot(0x1111n, 6n, 9500n, 0n));
    else if (s === 1) f.push(...slot(0x2222n, 18n, 8000n, 500n));
    else f.push(0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n);
  }
  const col = (k: number) => Array.from({ length: SLOTS }, (_, s) => f[7 + s * 9 + k]);
  const params: ChainParams = {
    decimals: col(2).map((d, s) => (s < 2 ? Number(d) : 18)), enabled: col(1).map((e) => e === 1n),
    ltvOpenBps: col(3), ltvClosedBps: col(4), ltOpenBps: col(5), ltClosedBps: col(6), maxExposureUsd: col(8),
    minEquityBps: f[0], maxSlippageBps: f[1], epochMoveBps: 300n,
  };
  const prices = Array.from({ length: SLOTS }, (_, s) => (s === 0 ? WAD : s === 1 ? 150n * WAD : 0n));
  const leaseSecret = 1234567n;
  const n = emptyNote(7n, leaseKeyHash(leaseSecret), 11n, 22n, 33n);
  n.balances[0] = 100n * USDG;
  n.balances[1] = 10n * WAD;
  n.nonce = 5n;
  const tree = new MerkleTree();
  tree.insert(99n);
  tree.insert(poseidon2([1n, 2n]));
  const leafIndex = tree.insert(accountCommitment(n));
  return {
    leaseId: 7n, leaseSecret, viewKey: 4242n, note: { n, leafIndex }, tree, debt: statedDebt(1000n * USDG),
    snap: { params, paramsFields: f, market: { prices, sessionOpen: true, closedAfterGrace: false }, epochId: 3n },
  };
}

describe("reel plan", () => {
  it("states params_hash with the two level hash RiskEngine and the circuit use", () => {
    const s = scenario();
    const b = buildReel(s)!;
    expect(b.inputs.params_hash).toBe(paramsHashOf(s.snap.paramsFields).toString());
    expect(b.inputs.params_hash).not.toBe(poseidon2(s.snap.paramsFields).toString());
  });

  it("repays the Lease USDG first, then the close factor share of the rest with the bonus", () => {
    const s = scenario();
    const b = buildReel(s)!;
    expect(b.call.usdgFirst).toBe(100n * USDG);
    // tension 0.75 is under full close (1.2), so the close factor (50%) caps the repay
    expect(b.call.repay).toBe((s.debt - 100n * USDG) / 2n);
    expect(b.call.seize).toBeGreaterThan(0n);
    expect(b.call.minSeize).toBe((b.call.seize * 995n) / 1000n);
    expect(b.seizeValueUsd).toBeGreaterThan(b.repayUsd);
  });

  it.runIf(existsSync(artifact))("executes the reel circuit witness (noir_js, no bb needed)", async () => {
    const s = scenario();
    const b = buildReel(s)!;
    const noir = new Noir(JSON.parse(readFileSync(artifact, "utf8")));
    const { witness } = await noir.execute(b.inputs as never);
    expect(witness.length).toBeGreaterThan(0);
    // The old one level hash is refused by the circuit.
    await expect(noir.execute({ ...b.inputs, params_hash: poseidon2(s.snap.paramsFields).toString() } as never)).rejects.toThrow();
  }, 120_000);

  it("reads every page of the note list, past the first 5,000 leaves", async () => {
    const all: NoteRow[] = Array.from({ length: NOTE_PAGE + 3 }, (_, i) => ({ leafIndex: i, commitment: String(i + 1), ciphertext: null, blockNumber: "1" }));
    const calls: number[] = [];
    const fetchImpl = (async (url: string) => {
      const from = Number(new URL(url).searchParams.get("from"));
      calls.push(from);
      return new Response(JSON.stringify(all.slice(from, from + NOTE_PAGE)));
    }) as typeof fetch;
    const client = {
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "lease" ? { status: 3, revealed: true, leaseSecret: 1n, viewKey: 2n } : functionName === "debtOf" ? 5n * USDG : false,
    } as unknown as PublicClient;
    const addresses = { pool: "0x1", risk: "0x2", epochs: "0x3", vault: "0x4", credit: "0x5", leases: "0x6", settler: "0x7" } as never;
    // No ciphertext opens with this key, so the plan stops after the scan: what matters is that every page was read.
    expect(await planReel({ rpcUrl: "", apiUrl: "http://api", addresses, client, fetchImpl }, 1n)).toBeNull();
    expect(calls).toEqual([0, NOTE_PAGE]);
  });
});

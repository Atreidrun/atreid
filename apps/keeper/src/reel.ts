// Reel-in bot (docs/07 job 5). For each revealed Lease: scan its notes with the revealed view key,
// build the reel proof, simulate with eth_call, and send only if it succeeds and gains after gas.
// USDG approval to ShieldedPool is exact: the plan's repay, set right before the simulation (the pool pulls exactly
// that amount from its caller, this keeper). Never more than one reel needs.
import { erc20Abi, type Address, type Hex, type PublicClient } from "viem";
import { leaseRegistryAbi, shieldedPoolAbi, anchorVaultAbi } from "@atreid/shared";
import { reelWorthIt, reviveReelPlan } from "./logic.js";

/** The keeper's sender: estimates with headroom, manages the nonce, returns the hash without waiting. */
export type Send = (address: Address, abi: unknown, functionName: string, args?: unknown[]) => Promise<Hex>;

type Ctx = {
  pub: PublicClient; account: Address; send: Send; A: Record<string, Address>; proverUrl?: string; apiUrl?: string; log: (o: object) => void;
  fetchImpl?: typeof fetch;
};

async function confirmed(c: Ctx, hash: Hex): Promise<boolean> {
  return (await c.pub.waitForTransactionReceipt({ hash })).status === "success";
}

/** Sets the keeper's USDG allowance to ShieldedPool to exactly `amount` (through zero, for tokens that need it). */
export async function setAllowance(c: Ctx, usdg: Address, amount: bigint) {
  const pool = c.A.ShieldedPool;
  const cur = (await c.pub.readContract({ address: usdg, abi: erc20Abi, functionName: "allowance", args: [c.account, pool] })) as bigint;
  if (cur === amount) return;
  if (cur !== 0n && amount !== 0n && !(await confirmed(c, await c.send(usdg, erc20Abi, "approve", [pool, 0n])))) throw new Error("approve(0) reverted");
  if (!(await confirmed(c, await c.send(usdg, erc20Abi, "approve", [pool, amount])))) throw new Error("approve reverted");
}

export async function reelOnce(c: Ctx): Promise<string> {
  if (!c.proverUrl || !c.apiUrl) return "disabled: PROVER_URL and API_URL not set";
  const f = c.fetchImpl ?? fetch;
  const next = (await c.pub.readContract({ address: c.A.LeaseRegistry, abi: leaseRegistryAbi, functionName: "nextLeaseId" })) as bigint;
  let usdg: Address | undefined;
  let done = 0;
  for (let id = 1n; id < next; id++) {
    const l = (await c.pub.readContract({ address: c.A.LeaseRegistry, abi: leaseRegistryAbi, functionName: "lease", args: [id] })) as { status: number; revealed: boolean };
    if (l.status !== 3 || !l.revealed) continue;
    const debt = (await c.pub.readContract({ address: c.A.AnchorVault, abi: anchorVaultAbi, functionName: "debtOf", args: [id] })) as bigint;
    if (debt === 0n) continue;
    // Witness building mirrors packages/sdk (VeilAccount) with role "leaseSecret only"; the proof comes from PROVER_URL.
    const raw = await f(`${c.proverUrl}/plan/reel/${id}`, { headers: process.env.PROVER_TOKEN ? { authorization: `Bearer ${process.env.PROVER_TOKEN}` } : {} })
      .then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!raw) continue;
    const plan = reviveReelPlan(raw);
    // Gain first, from the plan alone: nothing is approved for a reel-in that would lose money.
    if (!reelWorthIt({ ok: true, seizeValueUsd: BigInt(plan.seizeValueUsd), repayUsd: BigInt(plan.repayUsd), gasCostUsd: BigInt(plan.gasCostUsd) })) {
      c.log({ job: "reel", leaseId: String(id), skipped: "no gain after gas" });
      continue;
    }
    const repay = plan.args[0].repay;
    if (repay > 0n) {
      usdg ??= (await c.pub.readContract({ address: c.A.AnchorVault, abi: anchorVaultAbi, functionName: "asset" })) as Address;
      const bal = (await c.pub.readContract({ address: usdg, abi: erc20Abi, functionName: "balanceOf", args: [c.account] })) as bigint;
      if (bal < repay) {
        c.log({ job: "reel", leaseId: String(id), skipped: "keeper USDG below the repay", repay: String(repay) });
        continue;
      }
      await setAllowance(c, usdg, repay);
    }
    let ok = false;
    try {
      await c.pub.simulateContract({ address: c.A.ShieldedPool, abi: shieldedPoolAbi, functionName: "reelIn", args: plan.args, account: c.account });
      const tx = await c.send(c.A.ShieldedPool, shieldedPoolAbi, "reelIn", plan.args as unknown as unknown[]);
      ok = await confirmed(c, tx);
      c.log({ job: "reel", leaseId: String(id), tx, ok });
      if (ok) done++;
    } catch (e) {
      c.log({ job: "reel", leaseId: String(id), skipped: "simulation or send failed", error: String(e instanceof Error ? e.message : e).split("\n")[0].slice(0, 120) });
    }
    // A successful reel-in pulls exactly `repay`. After a failure the exact allowance stays: ShieldedPool only pulls
    // from its caller (this keeper), and resetting it would cost two approvals on every loop for a Lease that keeps
    // failing. The next plan sets it to its own exact repay.
  }
  return `${done} reeled`;
}

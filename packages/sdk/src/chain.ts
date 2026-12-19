// Reads the public inputs every proof needs straight from the contracts.
import type { PublicClient, Address } from "viem";
import { riskEngineAbi, priceEpochsAbi, anchorVaultAbi, creditRegistryAbi, leaseRegistryAbi } from "@atreid/shared";
import { SLOTS } from "@atreid/veil";
import type { ChainParams, Market } from "./quote.js";

export type Addresses = {
  pool: Address;
  risk: Address;
  epochs: Address;
  vault: Address;
  credit: Address;
  leases: Address;
  settler: Address;
};

export type Snapshot = {
  params: ChainParams;
  paramsFields: bigint[]; // 7 + SLOTS * 9 fields, same layout as RiskEngine.paramsHash()
  market: Market;
  epochId: bigint;
  sessionState: number;
};

export async function readSnapshot(c: PublicClient, a: Addresses): Promise<Snapshot> {
  const g = (await c.readContract({ address: a.risk, abi: riskEngineAbi, functionName: "g" })) as readonly [number, number, number, bigint, bigint, number, number];
  const n = Number(await c.readContract({ address: a.risk, abi: riskEngineAbi, functionName: "assetCount" }));
  const f: bigint[] = [BigInt(g[0]), BigInt(g[1]), BigInt(g[2]), g[3], g[4], BigInt(g[5]), BigInt(g[6])];
  const slots: bigint[][] = Array.from({ length: SLOTS }, () => Array(9).fill(0n));
  const p: ChainParams = {
    decimals: Array(SLOTS).fill(18), enabled: Array(SLOTS).fill(false),
    ltvOpenBps: Array(SLOTS).fill(0n), ltvClosedBps: Array(SLOTS).fill(0n), ltOpenBps: Array(SLOTS).fill(0n), ltClosedBps: Array(SLOTS).fill(0n),
    maxExposureUsd: Array(SLOTS).fill(0n), minEquityBps: BigInt(g[0]), maxSlippageBps: BigInt(g[1]), epochMoveBps: 0n,
  };
  for (let i = 0; i < n; i++) {
    const asset = (await c.readContract({ address: a.risk, abi: riskEngineAbi, functionName: "assets", args: [BigInt(i)] })) as Address;
    const r = (await c.readContract({ address: a.risk, abi: riskEngineAbi, functionName: "params", args: [asset] })) as readonly [boolean, number, number, number, number, number, number, number, number, bigint];
    const [enabled, slot, dec, ltvO, ltvC, ltO, ltC, bonus, , maxExp] = r;
    slots[slot] = [BigInt(asset), enabled ? 1n : 0n, BigInt(dec), BigInt(ltvO), BigInt(ltvC), BigInt(ltO), BigInt(ltC), BigInt(bonus), maxExp];
    p.decimals[slot] = dec;
    p.enabled[slot] = enabled;
    p.ltvOpenBps[slot] = BigInt(ltvO);
    p.ltvClosedBps[slot] = BigInt(ltvC);
    p.ltOpenBps[slot] = BigInt(ltO);
    p.ltClosedBps[slot] = BigInt(ltC);
    p.maxExposureUsd[slot] = maxExp;
  }
  p.epochMoveBps = BigInt(await c.readContract({ address: a.epochs, abi: priceEpochsAbi, functionName: "epochMoveBps" }));
  const epochId = (await c.readContract({ address: a.epochs, abi: priceEpochsAbi, functionName: "current" })) as bigint;
  const e = (await c.readContract({ address: a.epochs, abi: priceEpochsAbi, functionName: "epoch", args: [epochId] })) as {
    sessionState: number; sessionOpen: boolean; closedAfterGrace: boolean; prices: readonly bigint[];
  };
  return {
    params: p,
    paramsFields: [...f, ...slots.flat()],
    market: { prices: [...e.prices], sessionOpen: e.sessionOpen, closedAfterGrace: e.closedAfterGrace },
    epochId,
    sessionState: e.sessionState,
  };
}

export async function readDebt(c: PublicClient, a: Addresses, leaseId: bigint) {
  const debt = (await c.readContract({ address: a.vault, abi: anchorVaultAbi, functionName: "debtOf", args: [leaseId] })) as bigint;
  const line = (await c.readContract({ address: a.credit, abi: creditRegistryAbi, functionName: "creditLine", args: [leaseId] })) as bigint;
  const deadline = (await c.readContract({ address: a.leases, abi: leaseRegistryAbi, functionName: "deadline", args: [leaseId] })) as bigint;
  return { debt, creditLine: line, deadline };
}

/** A small buffer over the live debt, so the proof still holds a few blocks later (debt only ever states high). */
export const withInterestBuffer = (debt: bigint) => debt + debt / 10_000n + 1n;

/**
 * debt_after for a repay of `amount` against `debt` read before proving. Interest keeps accruing on the whole debt
 * while the proof is built and the wallet confirms, and ShieldedPool.repay reverts when the vault then holds more than
 * debt_after. So the buffer goes on the whole debt, not on the remainder: max(buffered debt - amount, 0). Zero means
 * the repay clears the debt; it is accepted while amount still covers the live debt at execution (the pool sends any
 * surplus to the Lease owner address).
 */
export const repayDebtAfter = (debt: bigint, amount: bigint) => {
  const b = withInterestBuffer(debt);
  return b > amount ? b - amount : 0n;
};

/**
 * The most a repay should take from the note: the buffered debt, capped by the note's USDG. When it covers the
 * buffered debt the repay clears the debt; the few units above the live debt go to the owner address.
 */
export function maxRepayOf(noteUsdg: bigint, debt: bigint): { amount: bigint; clearsDebt: boolean } {
  if (debt === 0n) return { amount: 0n, clearsDebt: true };
  const b = withInterestBuffer(debt);
  return noteUsdg >= b ? { amount: b, clearsDebt: true } : { amount: noteUsdg, clearsDebt: false };
}

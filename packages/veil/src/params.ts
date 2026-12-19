// Same layout as RiskEngine.paramsHash(): 7 global fields, then SLOTS slots of 9 fields.
// The hash is two level: Poseidon2(7 globals, then Poseidon2 of each slot's 9 fields).
import { poseidon2 } from "./hash.js";
import { SLOTS } from "./notes.js";

export type GlobalParams = {
  minEquityBps: bigint;
  maxSlippageBps: bigint;
  closeFactorBps: bigint;
  fullCloseTensionWad: bigint;
  dustUsd: bigint;
  liquidationGraceSeconds: bigint;
  staleHaircutBps: bigint;
};

export type SlotParams = {
  asset: `0x${string}`;
  enabled: boolean;
  decimals: bigint;
  ltvOpenBps: bigint;
  ltvClosedBps: bigint;
  ltOpenBps: bigint;
  ltClosedBps: bigint;
  reelBonusBps: bigint;
  maxExposureUsd: bigint;
};

export function paramsFields(g: GlobalParams, slots: (SlotParams | undefined)[]): bigint[] {
  const f = [g.minEquityBps, g.maxSlippageBps, g.closeFactorBps, g.fullCloseTensionWad, g.dustUsd, g.liquidationGraceSeconds, g.staleHaircutBps];
  for (let i = 0; i < SLOTS; i++) {
    const s = slots[i];
    if (!s) {
      f.push(0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n);
      continue;
    }
    f.push(BigInt(s.asset), s.enabled ? 1n : 0n, s.decimals, s.ltvOpenBps, s.ltvClosedBps, s.ltOpenBps, s.ltClosedBps, s.reelBonusBps, s.maxExposureUsd);
  }
  return f;
}

/** Hash of the 7 + SLOTS * 9 fields, as RiskEngine and params.nr compute it. */
export function paramsHashOf(f: bigint[]): bigint {
  if (f.length !== 7 + SLOTS * 9) throw new Error(`params must have ${7 + SLOTS * 9} fields`);
  const top = f.slice(0, 7);
  for (let s = 0; s < SLOTS; s++) top.push(poseidon2(f.slice(7 + s * 9, 16 + s * 9)));
  return poseidon2(top);
}

export const paramsHash = (g: GlobalParams, slots: (SlotParams | undefined)[]): bigint => paramsHashOf(paramsFields(g, slots));

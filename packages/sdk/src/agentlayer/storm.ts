// Storm ratings, the owner's side (docs/20 section 2). Everything here runs on the owner's machine: a level that fails
// is for the owner only and is never sent anywhere.
import { stormPrice, thetaProofWad, STORM_LEVELS, type StormLevel } from "@atreid/shared";
import { liquidationRisk, type ChainParams } from "../quote.js";

export type StormTest = { level: StormLevel; worstTensionWad: bigint; passes: boolean };

/** All four levels against a catalogue, at low tide, with the note's debt ceiling, as the circuit tests them. */
export function testStorms(p: ChainParams, prices: bigint[], balances: bigint[], debtCeiling: bigint, catalogue: readonly (readonly bigint[])[]): StormTest[] {
  if (debtCeiling === 0n) throw new Error("A Lease without debt can't be rated.");
  if (balances.some((b, s) => b !== 0n && prices[s] === 0n)) throw new Error("A price feed is stale. Try again when it is back.");
  const limit = thetaProofWad(p.epochMoveBps);
  return STORM_LEVELS.map((level) => {
    const worst = catalogue.reduce((max, drops) => {
      const shocked = prices.map((x, s) => stormPrice(x, drops[s] ?? 0n, level));
      // The circuit refuses a held asset whose shocked price rounds to zero.
      if (balances.some((b, s) => b !== 0n && shocked[s] === 0n)) return (1n << 256n) - 1n;
      const t = liquidationRisk(p, { prices: shocked, sessionOpen: false, closedAfterGrace: true }, balances, debtCeiling).tensionWad;
      return t > max ? t : max;
    }, 0n);
    return { level, worstTensionWad: worst, passes: worst <= limit };
  });
}

// Catalogue hashes of the Storm Market (docs/20 section 2.5), the same as packages/circuits/storm and StormDesk.sol.
import { poseidon2 } from "./hash.js";
import { SLOTS } from "./notes.js";

const tag = (s: string) => BigInt(`0x${[...s].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("")}`);
export const STORM_TAG = tag("storm.drops");
export const CAT_TAG = tag("storm.catalogue");

export function stormHash(drops: readonly bigint[]): bigint {
  if (drops.length !== SLOTS) throw new Error(`a storm has ${SLOTS} slots`);
  return poseidon2([STORM_TAG, ...drops]);
}
export function catalogueHash(week: bigint, storms: readonly (readonly bigint[])[]): bigint {
  if (storms.length !== 4) throw new Error("a catalogue has 4 storms");
  return poseidon2([CAT_TAG, week, ...storms.map(stormHash)]);
}

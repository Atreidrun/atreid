// The reference Pilot's weekly storm: the falls named in PILOT_STORM, fitted to the contract's rules.
import { fitStorm, stormProblem } from "@atreid/shared";

export function stormFrom(text: string, listed: number): number[] {
  const wanted = Array.from({ length: 32 }, () => 0n);
  for (const part of text.split(",")) {
    const m = /^([1-9]\d?):(\d{1,5})$/.exec(part.trim());
    if (!m || Number(m[1]) >= 32) throw new Error("PILOT_STORM must look like 1:1400,5:380");
    wanted[Number(m[1])] = BigInt(m[2]!);
  }
  const { drops } = fitStorm(wanted, listed);
  const bad = stormProblem(drops, listed);
  if (bad) throw new Error(`PILOT_STORM: ${bad}`);
  return drops.map(Number);
}

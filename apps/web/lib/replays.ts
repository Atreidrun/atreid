// Replay cases (docs/20 section 3). Dummy mode has one practice case with made up prices. Live mode builds cases from
// opened books only (lib/replayLive.ts), never from made up data. Same shapes in both modes (R10).
import "server-only";
import { caseHash, demoCases, type ReplayCase } from "@atreid/shared";
import { DATA_MODE } from "./data";

/** Never throws: a page that links to cases must not fail because one can't be built. */
export async function replayCases(): Promise<ReplayCase[]> {
  if (DATA_MODE === "dummy") return demoCases;
  try {
    return await (await import("./replayLive")).liveCases();
  } catch (e) {
    console.error("replay cases:", (e as Error).message.slice(0, 160));
    return [];
  }
}
export const replayCase = async (hash: string): Promise<ReplayCase | null> => (await replayCases()).find((c) => caseHash(c) === hash.toLowerCase()) ?? null;

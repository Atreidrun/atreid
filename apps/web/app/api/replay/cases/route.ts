import { ReplayCasesSchema, caseRow } from "@atreid/shared";
import { ok } from "@/lib/api";
import { replayCases } from "@/lib/replays";

export const dynamic = "force-dynamic";
export const GET = async () => ok(ReplayCasesSchema, (await replayCases()).map(caseRow), 30);

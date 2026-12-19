// The first decision of a case, with names, dates and later prices hidden (docs/20 section 3.8).
import { ReplayAnswerSchema, answerReplay } from "@atreid/shared";
import { notFound, ok } from "@/lib/api";
import { replayCase } from "@/lib/replays";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ hash: string }> }) {
  const c = await replayCase((await ctx.params).hash);
  return c ? ok(ReplayAnswerSchema, answerReplay(c, ""), 30) : notFound();
}

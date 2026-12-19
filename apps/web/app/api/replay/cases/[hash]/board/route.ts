// The boards of a case, and one signed answer per wallet and case (docs/20 section 3.7). The server replays the moves,
// so the result can't be claimed.
import { NextResponse } from "next/server";
import { ReplayBoardSchema, ReplaySubmitSchema } from "@atreid/shared";
import { notFound, ok } from "@/lib/api";
import { allow, clientKey } from "@/lib/rateLimit";
import { replayBoard, submitAnswer } from "@/lib/replayBoard";
import { replayCase } from "@/lib/replays";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ hash: string }> };
const no = (status: number, error: string) => NextResponse.json({ error }, { status });

export async function GET(_req: Request, ctx: Ctx) {
  const c = await replayCase((await ctx.params).hash);
  return c ? ok(ReplayBoardSchema, await replayBoard(c), 10) : notFound();
}

export async function POST(req: Request, ctx: Ctx) {
  if (!allow(`board:${clientKey(req)}`, 10, 60_000)) return no(429, "Too many answers. Try again in a minute.");
  const c = await replayCase((await ctx.params).hash);
  if (!c) return notFound();
  const body = ReplaySubmitSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return no(400, "Send actions, board, wallet and signature.");
  const r = await submitAnswer(c, body.data);
  if (r === "unfinished") return no(400, "Finish the case first.");
  if (r === "bad_signature") return no(401, "The signature does not match the wallet and the moves.");
  if (r === "already") return no(409, "This wallet already has an answer for this case. Only the first one counts.");
  if (r === "closed") return no(503, "The boards are not open here.");
  return ok(ReplayBoardSchema, await replayBoard(c), 0);
}

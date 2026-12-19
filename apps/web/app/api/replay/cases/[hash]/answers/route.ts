// The moves so far in, the next hidden decision or the result out. Nothing is stored here: the server replays
// the case from the start each time, so the browser never holds a later price.
import { NextResponse } from "next/server";
import { z } from "zod";
import { ReplayAnswerSchema, answerReplay } from "@atreid/shared";
import { notFound, ok } from "@/lib/api";
import { allow, clientKey } from "@/lib/rateLimit";
import { replayCase } from "@/lib/replays";

export const dynamic = "force-dynamic";
const Body = z.strictObject({ actions: z.string().max(80) });
const bad = () => NextResponse.json({ error: "actions must be moves this case allows, such as \"h.s1-50.r25\"" }, { status: 400 });

export async function POST(req: Request, ctx: { params: Promise<{ hash: string }> }) {
  if (!allow(`answers:${clientKey(req)}`, 120, 60_000)) return NextResponse.json({ error: "Too many moves. Try again in a minute." }, { status: 429 });
  const c = await replayCase((await ctx.params).hash);
  if (!c) return notFound();
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return bad();
  const a = answerReplay(c, body.data.actions);
  return a ? ok(ReplayAnswerSchema, a, 0) : bad();
}

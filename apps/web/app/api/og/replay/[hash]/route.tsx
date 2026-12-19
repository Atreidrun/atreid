// Share card of a replay. The result comes from the moves in ?a=, replayed here, and names nothing the case hides.
import { ImageResponse } from "next/og";
import { replayCopy as k } from "@atreid/shared";
import { OgFrame, OG_SIZE } from "@/lib/og";
import { replayCase } from "@/lib/replays";
import { keptPct, sharedResult, verdict } from "@/components/replay/text";

export async function GET(req: Request, ctx: { params: Promise<{ hash: string }> }) {
  const c = await replayCase((await ctx.params).hash);
  if (!c) return new Response("not found", { status: 404 });
  const r = sharedResult(c, new URL(req.url).searchParams.get("a") ?? undefined);
  const big = r ? verdict(r) : k.ogAsk;
  return new ImageResponse(
    (
      <OgFrame eyebrow={k.ogEyebrow[c.source]}>
        <div style={{ fontSize: r ? 84 : 72, letterSpacing: -3, lineHeight: 1.05, maxWidth: 640, color: r && r.you.snappedDay !== null ? "#F0958A" : "#EAF4F1" }}>{big}</div>
        <div style={{ fontSize: 30, color: "#B4C6CC", marginTop: 22, maxWidth: 600 }}>{r ? `${keptPct(r.you.endEquityUsd, r.startEquityUsd)} of the starting equity. ${k.ogAsk}` : k.desc[c.source]}</div>
        <div style={{ display: "flex", marginTop: "auto", fontSize: 24, color: "#8FA6AE" }}>{k.notReal}</div>
      </OgFrame>
    ),
    { ...OG_SIZE, headers: { "cache-control": "public, max-age=300, s-maxage=300" } },
  );
}

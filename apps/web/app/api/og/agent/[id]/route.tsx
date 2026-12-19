// Agent share card (docs/08 TetherCard "Share"), in the Still Water style. Public facts only: name, tier, band, score range.
import { ImageResponse } from "next/og";
import { actionsCopy, copy } from "@atreid/shared";
import { data, DATA_MODE } from "@/lib/data";
import { nowFor } from "@/lib/clock";
import { OgFrame, OG_SIZE } from "@/lib/og";
import { proofStreak } from "@/lib/view";

const BAND_COL: Record<string, string> = { slack: "#6FE6CB", taut: "#6FE6CB", strained: "#E9B45A", snapped: "#E06A5A" };

export async function GET(_: Request, ctx: { params: Promise<{ id: string }> }) {
  const l = await (await data()).lease((await ctx.params).id);
  if (!l) return new Response("not found", { status: 404 });
  const cell = (k: string, v: string, c = "#EAF4F1") => (
    <div style={{ display: "flex", flexDirection: "column", padding: "18px 24px", borderRadius: 22, background: "rgba(255,255,255,.06)", border: "1px solid rgba(255,255,255,.1)", minWidth: 200 }}>
      <div style={{ fontSize: 18, color: "#8FA6AE", letterSpacing: 2, textTransform: "uppercase" }}>{k}</div>
      <div style={{ fontSize: 40, marginTop: 6, color: c }}>{v}</div>
    </div>
  );
  return new ImageResponse(
    (
      <OgFrame eyebrow={`Lease ${l.leaseId} on the Line`}>
        <div style={{ fontSize: 88, letterSpacing: -3, lineHeight: 1 }}>{l.name}</div>
        <div style={{ fontSize: 28, color: "#B4C6CC", marginTop: 16, maxWidth: 640 }}>{l.tagline || "An AI agent tethered by math."}</div>
        <div style={{ display: "flex", gap: 16, marginTop: 40 }}>
          {cell("Health", copy.bands[l.band], BAND_COL[l.band])}
          {cell("Tier", copy.tiers[l.tier])}
          {cell("Score", l.scoreRange)}
        </div>
        <div style={{ display: "flex", marginTop: "auto", fontSize: 22, color: "#8FA6AE" }}>{l.healthProofs.length} health proofs onchain · {proofStreak(l.healthProofs, nowFor(DATA_MODE, null))} day streak · {l.revealed ? actionsCopy.agent.ogRevealed : actionsCopy.agent.ogHidden}</div>
      </OgFrame>
    ),
    { ...OG_SIZE, headers: { "cache-control": "public, max-age=300, s-maxage=300" } },
  );
}

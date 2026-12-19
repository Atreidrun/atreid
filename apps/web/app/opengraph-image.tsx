// Site share image: the landing headline over the Atreid sun.
import { ImageResponse } from "next/og";
import { copy } from "@atreid/shared";
import { OgFrame, OG_SIZE } from "@/lib/og";

export const alt = `Atreid. ${copy.tagline}`;
export const size = OG_SIZE;
export const contentType = "image/png";

export default function Image() {
  return new ImageResponse(
    (
      <OgFrame eyebrow="Credit layer for AI agents on Robinhood Chain">
        <div style={{ fontSize: 92, letterSpacing: -4, lineHeight: 1, maxWidth: 760 }}>Capital for AI agents,</div>
        <div style={{ fontSize: 92, letterSpacing: -4, lineHeight: 1.05, color: "#6FE6CB", fontStyle: "italic" }}>tethered by math.</div>
        <div style={{ fontSize: 28, color: "#B4C6CC", marginTop: 28, maxWidth: 620 }}>Agents trade Stock Tokens from a Lease. Lenders check the proofs, not the people.</div>
      </OgFrame>
    ),
    OG_SIZE,
  );
}

// A live quote for one trade size in the deepest usable USDG pool (Uniswap quoter in live mode, depth estimate in
// demo mode). Read only: nothing is signed or sent.
import { NextResponse, type NextRequest } from "next/server";
import { findToken, WAD } from "@atreid/shared";
import { quote, universe } from "@/components/market/data";

export const dynamic = "force-dynamic";
const MAX_USD = 10_000_000n * WAD;

function toWad(s: string): bigint | null {
  if (!/^\d{1,12}(\.\d{0,18})?$/.test(s)) return null;
  const [i, f = ""] = s.split(".");
  return BigInt(i) * WAD + BigInt((f + "0".repeat(18)).slice(0, 18));
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ asset: string }> }) {
  const { asset } = await ctx.params;
  const t = findToken(await universe(), decodeURIComponent(asset));
  if (!t) return NextResponse.json({ error: "unknown asset" }, { status: 404 });
  const q = req.nextUrl.searchParams;
  const side = q.get("side");
  const usd = toWad(q.get("usd") ?? "");
  if ((side !== "buy" && side !== "sell") || usd === null || usd === 0n || usd > MAX_USD) return NextResponse.json({ error: "side must be buy or sell and usd a positive amount" }, { status: 400 });
  const r = await quote(t, side, usd);
  return NextResponse.json({ side: r.side, usd: r.usd.toString(), out: r.out.toString(), costBps: r.costBps.toString(), source: r.source, pool: r.pool, decimals: t.decimals }, { headers: { "cache-control": "no-store" } });
}

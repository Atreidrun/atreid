// The asset terminal's live data: price, feed, gap, 24 hour statistics, candles and the swap tape. Polled by the
// terminal every few seconds. Same shape in demo and live mode (R10).
import { NextResponse, type NextRequest } from "next/server";
import { findToken } from "@atreid/shared";
import { universe } from "@/components/market/data";
import { isTimeframe } from "@/components/market/gecko";
import { terminalData } from "@/components/market/terminal";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ asset: string }> }) {
  const { asset } = await ctx.params;
  const t = findToken(await universe(), decodeURIComponent(asset));
  if (!t) return NextResponse.json({ error: "unknown asset" }, { status: 404 });
  const q = req.nextUrl.searchParams;
  const tf = q.get("tf");
  const pool = q.get("pool");
  if (pool !== null && !/^0x[0-9a-fA-F]{40}$/.test(pool)) return NextResponse.json({ error: "pool must be a 0x address" }, { status: 400 });
  if (tf !== null && tf !== "" && !isTimeframe(tf)) return NextResponse.json({ error: "tf must be one of 1m, 5m, 15m, 1h, 4h, 1d" }, { status: 400 });
  const d = await terminalData(t, isTimeframe(tf) ? tf : "15m", pool, Date.now());
  return NextResponse.json(d, { headers: { "cache-control": "no-store" } });
}

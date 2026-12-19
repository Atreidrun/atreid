// Every token with its live price, 24 hour change and volume, for the terminal's market list.
import { NextResponse } from "next/server";
import { universe } from "@/components/market/data";
import { watchlist } from "@/components/market/terminal";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await watchlist(await universe(), Date.now()), { headers: { "cache-control": "no-store" } });
}

// A Logbook's entries as ciphertext (docs/19 section 5), same shape in dummy and live mode (R10). Decryption happens
// in the browser; the server never sees a key.
import { NextResponse } from "next/server";
import { LogEntriesSchema } from "@atreid/shared";
import { ok } from "@/lib/api";
import { logEntries } from "@/components/agentlayer/data";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ lease: string }> }) {
  const { lease } = await ctx.params;
  if (!/^\d{1,30}$/.test(lease)) return NextResponse.json({ error: "lease must be a whole number" }, { status: 400 });
  return ok(LogEntriesSchema, await logEntries(BigInt(lease)), 10);
}

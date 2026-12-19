import "server-only";
import { NextResponse } from "next/server";
import type { ZodType } from "zod";

/** Validates against the shared schema before sending (docs/07 section 2). */
export function ok<T>(schema: ZodType<T>, body: unknown, maxAge = 5) {
  const parsed = schema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "response failed validation" }, { status: 500 });
  return NextResponse.json(parsed.data, { headers: { "cache-control": `public, max-age=${maxAge}` } });
}

export const notFound = () => NextResponse.json({ error: "not found" }, { status: 404 });

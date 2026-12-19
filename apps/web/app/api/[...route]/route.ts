// docs/07 section 2. One handler table for every GET route; same shapes in dummy and live mode.
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import * as S from "@atreid/shared";
import { data, DATA_MODE } from "@/lib/data";
import { ok, notFound } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ route: string[] }> }) {
  const r = (await ctx.params).route;
  const q = req.nextUrl.searchParams;
  const d = await data();
  const [a, b, c] = r;

  if (a === "system" && !b) return ok(S.SystemSchema, await d.system());
  if (a === "prices") return ok(S.PricesSchema, await d.prices());
  if (a === "assets") return ok(S.AssetsSchema, await d.assets());
  if (a === "vault" && !b) return ok(S.VaultSchema, await d.vault());
  if (a === "vault" && b === "history") {
    const range = z.enum(["7d", "30d", "90d"]).catch("30d").parse(q.get("range"));
    return ok(S.VaultHistorySchema, await d.vaultHistory(range), 60);
  }
  if (a === "line") {
    const tier = q.get("tier");
    // ?owner=0x... lists one wallet's Leases (the owner address is public in LeaseOpened).
    const owner = q.get("owner");
    if (owner !== null && !/^0x[0-9a-fA-F]{40}$/.test(owner)) return NextResponse.json({ error: "owner must be a 0x address" }, { status: 400 });
    return ok(S.LineSchema, await d.line({ sort: q.get("sort") ?? undefined, tier: tier ? Number(tier) : undefined, q: q.get("q") ?? undefined, owner: owner ?? undefined }), owner ? 0 : 5);
  }
  if (a === "leases" && b) {
    const l = await d.lease(b);
    if (!l) return notFound();
    if (!c) return ok(S.LeaseDetailSchema, l);
    if (c === "activity") return ok(z.array(S.ActivitySchema), l.activity);
    // Full history only for revealed Leases.
    if (c === "history") return l.revealed ? NextResponse.json(l.revealed) : notFound();
    // Leaf of the latest unspent note of a revealed Lease, so a reeler's browser can skip the full scan.
    // Public: the keys are onchain after the reveal, and the browser checks the note again before proving.
    if (c === "note") {
      if (DATA_MODE === "dummy" || !l.revealed) return notFound();
      const note = await (await import("@/lib/live")).revealedNote(BigInt(b));
      return note ? NextResponse.json(note, { headers: { "cache-control": "no-store" } }) : notFound();
    }
  }
  if (a === "batches" && !b) return ok(S.BatchesSchema, await d.batches(q.get("cursor") ?? undefined));
  if (a === "batches" && b) {
    const x = await d.batch(b);
    return x ? ok(S.BatchSchema, x) : notFound();
  }
  if (a === "epochs") return ok(S.EpochsSchema, await d.epochs());
  if (a === "reel-ins" && b === "candidates") return ok(S.CandidatesSchema, await d.candidates());
  if (a === "reel-ins") return ok(S.ReelInsSchema, await d.reelIns());
  if (a === "graveyard") return ok(S.LineSchema, await d.graveyard());
  if (a === "health") return ok(S.HealthSchema, await d.health(), 0);
  if (a === "tree" || a === "ciphertexts") {
    if (DATA_MODE === "dummy") return NextResponse.json(a === "tree" ? { root: "0", recentRoots: [], leafCount: 0, leaves: [] } : []);
    // Paged: ?from=<leaf>&limit=<n>, at most 5,000 leaves per request. A page shorter than the limit is the last one.
    const from = z.coerce.number().int().min(0).catch(0).parse(q.get("from") ?? 0);
    const limit = z.coerce.number().int().min(1).max(5_000).catch(5_000).parse(q.get("limit") ?? 5_000);
    const live = await import("@/lib/live");
    return NextResponse.json(a === "tree" ? await live.tree(from, limit) : await live.ciphertexts(from, limit), { headers: { "cache-control": "no-store" } });
  }
  if (a === "association") {
    if (DATA_MODE === "dummy") return ok(S.AssociationSchema, { deposits: [], sets: [] });
    const after = z.coerce.number().int().min(-1).catch(-1).parse(q.get("after") ?? -1);
    return ok(S.AssociationSchema, await (await import("@/lib/live")).association(after), after === -1 ? 30 : 5);
  }
  if (a === "logo" && b && /^\d+$/.test(b)) {
    if (DATA_MODE === "dummy") return notFound();
    const logo = await (await import("@/lib/live")).logoOf(BigInt(b));
    const m = logo?.match(/^data:(image\/(?:png|webp|jpeg));base64,([A-Za-z0-9+/=]+)$/);
    if (!m) return notFound();
    return new NextResponse(Buffer.from(m[2], "base64"), { headers: { "content-type": m[1], "cache-control": "public, max-age=86400, immutable", "x-content-type-options": "nosniff" } });
  }
  if (a === "metadata" && b) {
    const hash = b.replace(/\.json$/, "");
    if (DATA_MODE === "dummy") return notFound();
    const m = await (await import("@/lib/live")).getMetadata(hash);
    return m ? NextResponse.json(m) : notFound();
  }
  return notFound();
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ route: string[] }> }) {
  const r = (await ctx.params).route;
  if (r[0] === "lantern" && r[1] === "heartbeat" && r.length === 2) {
    if (DATA_MODE !== "live") return notFound();
    const b = (await req.json().catch(() => null)) as { index?: unknown; ts?: unknown; signature?: unknown } | null;
    if (!b || !Number.isInteger(b.index) || (b.index as number) < 0 || (b.index as number) > 4 || !Number.isInteger(b.ts) || typeof b.signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(b.signature))
      return NextResponse.json({ error: "index, ts and signature" }, { status: 400 });
    const ok = await (await import("@/lib/live")).lanternHeartbeat(b.index as number, b.ts as number, b.signature as `0x${string}`).catch(() => false);
    return ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "not a Lantern member signature" }, { status: 403 });
  }
  if (r[0] !== "metadata" || r.length !== 1) return notFound();
  const parsed = S.MetadataSchema.safeParse(await req.clone().json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Name 3 to 32 characters, tagline up to 120, https URLs only, logo as a PNG, WebP or JPEG up to 64 KB." }, { status: 400 });
  const { keccak256, toHex } = await import("viem");
  // The logo key is only present when there is a logo, so hashes of metadata without one stay the same.
  const canonical = JSON.stringify({ name: parsed.data.name, tagline: parsed.data.tagline, url: parsed.data.url, ...(parsed.data.logo ? { logo: parsed.data.logo } : {}) });
  const hash = keccak256(toHex(canonical));
  if (DATA_MODE === "live") {
    // Optional link to a Lease, signed by its owner wallet. Metadata is stored only once a Lease owner signed it,
    // so unsigned posts can't fill the database: without a signature the server only returns the hash to sign.
    const body = (await req.clone().json().catch(() => ({}))) as { leaseId?: unknown; signature?: unknown };
    if (body.leaseId !== undefined || body.signature !== undefined) {
      if (typeof body.leaseId !== "string" || !/^\d{1,20}$/.test(body.leaseId) || typeof body.signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(body.signature))
        return NextResponse.json({ error: "Send a Lease number and the owner's signature." }, { status: 400 });
      const live = await import("@/lib/live");
      const linked = await live.linkMetadata(BigInt(body.leaseId), hash, body.signature as `0x${string}`, parsed.data).catch(() => false);
      if (!linked) return NextResponse.json({ error: "Signature does not match the Lease owner." }, { status: 403 });
      await live.putMetadata(hash, canonical);
      return NextResponse.json({ hash, linked: true });
    }
  }
  return NextResponse.json({ hash });
}

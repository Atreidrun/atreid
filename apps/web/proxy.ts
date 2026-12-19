// Passes the request URL to server components (for ?demoTime= and ?demoOwner=), and rate limits POST /api/metadata.
import { NextResponse, type NextRequest } from "next/server";

const hits = new Map<string, { n: number; t: number }>();

/** REDIRECT_TO (an https origin, set on the old staging site after launch) sends every visit to the live site, same
 * path and query. Unset, nothing changes. */
function redirectOrigin(): string | null {
  const to = process.env.REDIRECT_TO;
  if (!to) return null;
  try {
    const u = new URL(to);
    return u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

/** CANONICAL_HOST (a bare host such as atreid.run) sends visits on its www name to the bare host, same path and query.
 * Other hosts, such as the platform's own service domain, are left alone. */
export function canonicalRedirect(host: string | null, canonical: string | undefined, pathAndQuery: string): string | null {
  if (!host || !canonical || !/^[a-z0-9.-]+$/.test(canonical)) return null;
  return host.toLowerCase().split(":")[0] === `www.${canonical}` ? `https://${canonical}${pathAndQuery}` : null;
}

export function proxy(req: NextRequest) {
  const to = redirectOrigin();
  if (to && req.nextUrl.origin !== to) return NextResponse.redirect(`${to}${req.nextUrl.pathname}${req.nextUrl.search}`, 308);
  const canon = canonicalRedirect(req.headers.get("x-forwarded-host") ?? req.headers.get("host"), process.env.CANONICAL_HOST, `${req.nextUrl.pathname}${req.nextUrl.search}`);
  if (canon) return NextResponse.redirect(canon, 308);
  if (req.method === "POST" && req.nextUrl.pathname === "/api/metadata") {
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0] ?? "local";
    const now = Date.now();
    const h = hits.get(ip);
    if (h && now - h.t < 60_000 && h.n >= 10) return NextResponse.json({ error: "Too many requests. Try again in a minute." }, { status: 429 });
    hits.set(ip, h && now - h.t < 60_000 ? { n: h.n + 1, t: h.t } : { n: 1, t: now });
  }
  const res = NextResponse.next({ request: { headers: new Headers({ ...Object.fromEntries(req.headers), "x-url": req.url }) } });
  return res;
}

export const config = { matcher: ["/((?!_next/|brand/).*)"] };

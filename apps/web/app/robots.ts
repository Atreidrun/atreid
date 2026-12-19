// robots.txt: every page may be crawled except the API and the benchmark page.
import type { MetadataRoute } from "next";
import { SITE } from "@/lib/site";

// Read at request time, so SITE_URL set on the service applies without a rebuild.
export const dynamic = "force-dynamic";

export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/bench"] }, sitemap: `${SITE}/sitemap.xml`, host: SITE };
}

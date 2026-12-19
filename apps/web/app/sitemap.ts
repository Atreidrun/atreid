// sitemap.xml: the public pages and every docs page.
import type { MetadataRoute } from "next";
import { SITE } from "@/lib/site";

// Read at request time, so SITE_URL set on the service applies without a rebuild.
export const dynamic = "force-dynamic";

const PAGES = [
  "", "/lend", "/anchor", "/line", "/tension", "/dock", "/build", "/reel-ins", "/batches", "/wrecks", "/privacy", "/risk",
  "/terms", "/status", "/roadmap", "/decks", "/riggers", "/bonds", "/knot", "/currents", "/ebb", "/lantern", "/crew",
  "/cut", "/pilot", "/tripline", "/hail", "/log", "/holds", "/docs",
];
const DOCS = ["overview", "lenders", "builders", "tides", "veil", "score", "reel-ins", "contracts", "sdk", "mcp", "risks", "addons", "agent-layer", "faq"];

export default function sitemap(): MetadataRoute.Sitemap {
  return [...PAGES, ...DOCS.map((d) => `/docs/${d}`)].map((p) => ({ url: `${SITE}${p}`, changeFrequency: p === "" ? "daily" : "weekly", priority: p === "" ? 1 : 0.6 }));
}

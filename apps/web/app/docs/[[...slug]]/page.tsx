import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import Link from "next/link";
import { notFound } from "next/navigation";
import { marked } from "marked";


const PAGES: [string, string][] = [
  ["overview", "Overview"], ["lenders", "For lenders"], ["builders", "For agent builders"], ["tides", "Tension and tides"],
  ["veil", "Veil and proofs"], ["score", "Atreid Score"], ["reel-ins", "Reel-ins"], ["contracts", "Contracts"],
  ["sdk", "SDK"], ["mcp", "MCP"], ["risks", "Risks"], ["addons", "Add-ons"], ["agent-layer", "Agent layer"], ["faq", "FAQ"],
];

/** Each docs page has its own title, "For lenders · Docs", so tabs and search results tell them apart. */
export async function generateMetadata({ params }: { params: Promise<{ slug?: string[] }> }) {
  const slug = (await params).slug?.[0] ?? "overview";
  const page = PAGES.find(([s]) => s === slug);
  return { title: page && slug !== "overview" ? `${page[1]} · Docs` : "Docs" };
}

export function generateStaticParams() {
  return [{ slug: [] }, ...PAGES.map(([s]) => ({ slug: [s] }))];
}

export default async function Docs({ params }: { params: Promise<{ slug?: string[] }> }) {
  const slug = (await params).slug?.[0] ?? "overview";
  const idx = PAGES.findIndex(([s]) => s === slug);
  if (idx < 0) notFound();
  const file = join(process.cwd(), "content", "docs", `${slug}.md`);
  // Content is our own Markdown from the repo, not user input.
  const raw = existsSync(file) ? await marked.parse(readFileSync(file, "utf8")) : "<p>Coming later.</p>";
  // Large headings never break at a hyphen ("Add-" / "ons" on phones): hyphenated words stay on one line.
  const html = raw.replace(/<h1([^>]*)>([^<]*)<\/h1>/g, (_m, attrs: string, text: string) =>
    `<h1${attrs}>${text.replace(/[A-Za-z]+(?:-[A-Za-z]+)+/g, (w) => `<span class="nowrap">${w}</span>`)}</h1>`);
  const prev = PAGES[idx - 1];
  const next = PAGES[idx + 1];
  const n = (i: number) => String(i).padStart(2, "0");
  return (
    <div className="page grid g12" style={{ marginTop: 18 }}>
      <div className="c3">
        <nav aria-label="Docs" className="card" style={{ position: "sticky", top: 90 }}>
          {PAGES.map(([s, t], i) => (
            <Link key={s} href={`/docs/${s}`} aria-current={s === slug ? "page" : undefined}
              style={{ display: "block", padding: "9px 12px", borderRadius: 12, fontSize: 14, ...(s === slug ? { background: "var(--mintS)", color: "var(--mintT)", fontWeight: 600 } : { color: "var(--ink2)" }) }}>
              <span className="mono" style={{ color: "var(--mute)", marginRight: 8, fontSize: 11 }}>{n(i)}</span>{t}
            </Link>
          ))}
        </nav>
      </div>
      <div className="c9">
        <article className="card" style={{ padding: "44px 52px" }}>
          <div className="eyebrow">Docs · {n(idx)}</div>
          <div className="prose" dangerouslySetInnerHTML={{ __html: html }} />
          <div style={{ display: "flex", justifyContent: "space-between", marginTop: 34, paddingTop: 22, borderTop: "1px solid var(--line)", gap: 12 }}>
            {prev ? <Link className="muted" href={`/docs/${prev[0]}`}>← {n(idx - 1)} {prev[1]}</Link> : <span />}
            {next ? <Link style={{ fontWeight: 600 }} href={`/docs/${next[0]}`}>{n(idx + 1)} {next[1]} →</Link> : <span />}
          </div>
        </article>
      </div>
    </div>
  );
}

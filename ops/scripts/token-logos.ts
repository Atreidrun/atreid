// Logos for every token in the market universe, keyed by contract address on Robinhood Chain mainnet (4663).
//
//   tsx scripts/token-logos.ts
//
// Two sources, both keyed by contract address so a token that copies a famous name never borrows its logo:
//  - Stock and ETF Tokens with an official source (Robinhood's list): the company or fund logo curated in
//    apps/web/public/tokens/<ticker>.png, with its source in SOURCES.md there. The token images that aggregators
//    serve for Stock Tokens are one generic Robinhood mark, which would not tell the assets apart.
//  - Every other token (WETH, cbBTC, LINK, memecoins): the token's own image from GeckoTerminal's metadata for
//    network "robinhood" (https://api.geckoterminal.com/api/v2/networks/robinhood/tokens/multi/<addresses>), else the
//    image its team set on its DexScreener token profile (https://api.dexscreener.com/tokens/v1/robinhood/<addresses>),
//    matched on the pair's base token address.
// A token with none of these gets no logo and the app draws a plain monogram.
//
// Each image is resized to 96x96 WebP and served from the app itself (apps/web/public/tokens/), so a visitor's
// browser never calls a third party for a logo. Writes apps/web/content/market/logos.json with the source of each.
import { readFileSync, writeFileSync, mkdirSync, existsSync, unlinkSync } from "node:fs";
import sharp from "sharp";

const ROOT = new URL("../../", import.meta.url);
const UNIVERSE = new URL("apps/web/content/market/4663.universe.json", ROOT);
const OUT_DIR = new URL("apps/web/public/tokens/", ROOT);
const MANIFEST = new URL("apps/web/content/market/logos.json", ROOT);
const API = "https://api.geckoterminal.com/api/v2/networks/robinhood/tokens/multi/";
const DEXSCREENER = "https://api.dexscreener.com/tokens/v1/robinhood/";
const UA = { "user-agent": "atreid-token-logos/1.0 (build script)", accept: "application/json" };
const BATCH = 30;
// Memecoins whose own image copies a company's or product's mark, found by looking at every new image. They get no
// logo: on a Robinhood Chain app a familiar mark on an unrelated token would mislead. A memecoin whose symbol is the
// ticker of an official Stock or ETF Token is skipped by rule as well.
const BRAND_COPIES: Record<string, string> = {
  "0x32ac8c1d7672667d5ebdea22935f7b06fc8d496f": "HOOD memecoin: its profile image is Robinhood's feather",
  "0xc1a0805ec513e51a93375064aa2e6b3a97eb241f": "00 memecoin: its profile image is OpenAI's mark",
  "0xc1a02352582ce5dcddd40964163e2f893f07bbd3": "VARO memecoin: its contract image is the Varo launchpad's logo, inverted",
  "0xc1a09b3fcd7ecae009a1fb55a486efff8823189e": "TOAD memecoin: its contract image puts Rialto's logo on the shirt",
  "0xc1a0bf772b80ff771b3837e269813f7b62e047be": "CIAO memecoin: its contract image is drawn on Rialto's quatrefoil",
};
// Third source, for tokens neither GeckoTerminal nor DexScreener has an image for: the image the token itself names,
// checked by hand on 2026-12-15. The URL comes from the contract (imageURI() on Varo launches, tokenURI() metadata) or
// from the token's official site or asset list that names this exact address. Looked at before use, like every image.
const OWN_IMAGES: Record<string, { url: string; source: string }> = {
  "0xc1a0fd2b35dc2c3100305a8345a32e076148ec14": { source: "Token contract imageURI() (Varo launch), RIALTOES", url: "https://varo-staging.s3.us-east-1.amazonaws.com/launchpad/0x31f77f253f6b4fd7dc1d32671e327274bd52c429/1f/1ffedfc46f0c475930a3d103d107bb99c382d97945ab86ede7a5ce6d95342b61.png" },
  "0xc1a04277dc59718639e36b5c709a8b756a664594": { source: "Token contract imageURI() (Varo launch), CHAD", url: "https://varo-staging.s3.us-east-1.amazonaws.com/launchpad/0x5be26245a4a7104eda806545876826561ef8db1d/80/8012a40cadc79524bb210789546c3c186e5611c5fb05bfe81ca690d75aa3e69d.png" },
  "0xc1a0a5f487081af37b82058ce0f2d3554abecc80": { source: "Token contract imageURI() (Varo launch), RA", url: "https://varo-staging.s3.us-east-1.amazonaws.com/launchpad/0x31f77f253f6b4fd7dc1d32671e327274bd52c429/52/5232ab1bf596c79f9e49fffceba6b49fb2b5754b6478e797427830ed3876c873.png" },
  "0x3b9b713a3bba6c3388371cfdb072cd70118bb727": { source: "Token contract tokenURI() metadata image, RH67", url: "https://ocssl3scspw444n4.public.blob.vercel-storage.com/coins/ab0da467-ffca-4259-86b6-5c2cedf846c4.png" },
  "0x7c886aedba7874f154c4ad5f8bffbcd5e8584551": { source: "Official site vicicoin.io, which links this Robinhood Chain address, VCNT", url: "https://vicicoin.io/wp-content/uploads/2024/04/cropped-testViciCoin_Icon_Large_100sm.webp" },
  "0x9e148c5716b5aadcfd3b71ceae9ee7a9e22c29e2": { source: "SmolDapp tokenAssets for chain 4663 at this address (Aero's xAERO, address per velodrome-finance/indexer)", url: "https://raw.githubusercontent.com/SmolDapp/tokenAssets/main/tokens/4663/0x9e148c5716b5aadcfd3b71ceae9ee7a9e22c29e2/logo.svg" },
};
const SIZE = 96;

type Entry = { src: string; source: string; image: string; fetchedAt: string };
type Tok = { address: string; symbol: string; class: string; checks: { officialSource: boolean } };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getJson(url: string): Promise<unknown> {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(url, { headers: UA });
    if (r.status === 429) {
      await sleep(15_000 * (i + 1));
      continue;
    }
    if (!r.ok) throw new Error(`${r.status} ${url}`);
    return r.json();
  }
  throw new Error(`rate limited: ${url}`);
}

async function main() {
  const u = JSON.parse(readFileSync(UNIVERSE, "utf8")) as { tokens: Tok[] };
  const usdg = readUsdg().toLowerCase();
  const curated = new Map<string, string>([[usdg, "usdg.png"]]);
  for (const t of u.tokens) {
    if ((t.class === "stock" || t.class === "etf") && t.checks.officialSource) {
      const f = ["png", "svg"].map((x) => `${t.symbol.toLowerCase()}.${x}`).find((x) => existsSync(new URL(x, OUT_DIR)));
      curated.set(t.address.toLowerCase(), f ?? "");
    }
  }
  const tickers = new Set(u.tokens.filter((t) => t.class === "stock" || t.class === "etf").map((t) => t.symbol.toUpperCase()));
  const copies = new Set(u.tokens.filter((t) => t.class === "meme" && (tickers.has(t.symbol.toUpperCase()) || BRAND_COPIES[t.address.toLowerCase()])).map((t) => t.address.toLowerCase()));
  const addrs = [...new Set([usdg, ...u.tokens.map((t) => t.address)].map((a) => a.toLowerCase()))];
  const remote = addrs.filter((a) => !curated.has(a) && !copies.has(a));
  for (const a of copies) {
    const f = new URL(`${a}.webp`, OUT_DIR);
    if (existsSync(f)) unlinkSync(f);
  }
  const old: Record<string, Entry> = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, "utf8")).logos : {};
  mkdirSync(OUT_DIR, { recursive: true });
  const images = new Map<string, string>();
  for (let i = 0; i < remote.length; i += BATCH) {
    const part = remote.slice(i, i + BATCH);
    const d = (await getJson(API + part.join(","))) as { data: { attributes: { address: string; image_url: string | null } }[] };
    for (const x of d.data) {
      const img = x.attributes.image_url;
      if (img && !/missing/i.test(img)) images.set(x.attributes.address.toLowerCase(), img);
    }
    await sleep(2_500);
  }
  // Second source for tokens GeckoTerminal has no image for: the DexScreener profile, by base token address.
  const from = new Map<string, string>();
  for (const a of images.keys()) from.set(a, "GeckoTerminal token metadata, network robinhood");
  const missing = remote.filter((a) => !images.has(a));
  for (let i = 0; i < missing.length; i += BATCH) {
    const part = missing.slice(i, i + BATCH);
    const pairs = (await getJson(DEXSCREENER + part.join(","))) as { baseToken: { address: string }; info?: { imageUrl?: string } }[];
    for (const x of pairs) {
      const a = x.baseToken.address.toLowerCase();
      const img = x.info?.imageUrl;
      if (img && part.includes(a) && !images.has(a)) {
        images.set(a, img.replace(/format=auto/, "format=png").replace(/width=\d+&height=\d+/, "width=256&height=256"));
        from.set(a, "DexScreener token profile, chain robinhood");
      }
    }
    await sleep(1_000);
  }
  for (const a of remote) {
    const own = OWN_IMAGES[a];
    if (own && !images.has(a)) {
      images.set(a, own.url);
      from.set(a, own.source);
    }
  }
  const logos: Record<string, Entry> = {};
  const now = new Date().toISOString();
  let fresh = 0;
  for (const [a, f] of curated) {
    if (f) logos[a] = { src: `/tokens/${f}`, source: "Company or fund logo, see public/tokens/SOURCES.md", image: f, fetchedAt: old[a]?.fetchedAt ?? now };
    const stale = new URL(`${a}.webp`, OUT_DIR);
    if (existsSync(stale)) unlinkSync(stale);
  }
  for (const a of remote) {
    const img = images.get(a);
    if (!img) continue;
    const file = `${a}.webp`;
    if (old[a]?.image === img && existsSync(new URL(file, OUT_DIR))) {
      logos[a] = old[a];
      continue;
    }
    try {
      const r = await fetch(img);
      if (!r.ok) throw new Error(String(r.status));
      const buf = Buffer.from(await r.arrayBuffer());
      const webp = await sharp(buf).resize(SIZE, SIZE, { fit: "cover" }).webp({ quality: 86 }).toBuffer();
      writeFileSync(new URL(file, OUT_DIR), webp);
      logos[a] = { src: `/tokens/${file}`, source: from.get(a)!, image: img, fetchedAt: now };
      fresh++;
    } catch (e) {
      console.warn(`skip ${a}: ${(e as Error).message}`);
    }
    await sleep(150);
  }
  writeFileSync(
    MANIFEST,
    JSON.stringify(
      {
        chainId: 4663,
        note: "Logos by contract address. Stock and ETF Tokens: curated company or fund logos (public/tokens/SOURCES.md). Other tokens: their own image from GeckoTerminal (network robinhood), else from their DexScreener profile, else the image the token itself names (contract metadata or official site), resized to 96x96 WebP. All served by the app. Tokens not listed here show a monogram.",
        generatedAt: now,
        logos,
      },
      null,
      1,
    ) + "\n",
  );
  console.log(`tokens ${addrs.length}, with logo ${Object.keys(logos).length} (${fresh} new), without ${addrs.length - Object.keys(logos).length}`);
}

// USDG from deployments/4663.json, where it was checked against the official source (R1).
function readUsdg(): string {
  const d = JSON.parse(readFileSync(new URL("deployments/4663.json", ROOT), "utf8")) as { thirdParty: { USDG: { address: string } } };
  return d.thirdParty.USDG.address;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

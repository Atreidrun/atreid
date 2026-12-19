// Every token that trades on Robinhood Chain mainnet against USDG or WETH, ranked by pool depth, with the checks
// docs/03 asks before an asset can back credit. Read only. Feeds the Listing Queue and the asset terminal.
//
//   tsx scripts/market-universe.ts            (RPC_MAINNET overrides the public RPC)
//
// Sources: USDG, the Uniswap v3 factory and the stock tokens from candidates.json (each with its source); WETH from
// https://docs.robinhood.com/chain/contracts and /chain/protocol-contracts (L2 Weth); price feeds from Chainlink's
// directory for Robinhood Chain (https://reference-data-directory.vercel.app/feeds-robinhood-mainnet.json, the data
// behind https://docs.chain.link/data-feeds/price-feeds/addresses?network=robinhood). A token named like a feed's
// asset is not that asset: without an official address it never counts as sourced (R1).
//
// Writes deployments/market/4663.universe.json (the ranked list, committed) and keeps the raw pool list in
// ops/out/cache/ (large, not committed) so the next run scans only new blocks.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { createPublicClient, http, parseAbi, parseAbiItem, getAddress, type Address } from "viem";

const RPC = process.env.RPC_MAINNET ?? "https://rpc.mainnet.chain.robinhood.com";
const FEEDS_URL = "https://reference-data-directory.vercel.app/feeds-robinhood-mainnet.json";
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11" as Address;
const WETH = getAddress("0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73");
const WETH_SOURCE = "https://docs.robinhood.com/chain/contracts (WETH) and /chain/protocol-contracts (L2 Weth), checked 2026-12-14";
const CBBTC = getAddress("0xCEC185eB182c47d1bA1EFc84e6959e18cd620Be4");
const CBBTC_SOURCE = "https://docs.chain.link/ccip/directory/mainnet/token/cbBTC (Robinhood Chain, BurnMint; cbBTC crosses chains only through CCIP), checked 2026-12-14";
// Robinhood's own list of Stock Tokens, the source behind https://docs.robinhood.com/chain/contracts. Where this
// machine's network blocks the host, RH_ASSETS_FILE can point at a saved copy of the same response.
const RH_ASSETS_URL = "https://api.robinhood.com/rhj/assets";
const WAD = 10n ** 18n;
const MIN_DEPTH_USD = 10_000n * WAD; // docs/03 step 4
const MAX_GAP_BPS = 500n; // docs/03 step 5
const KEEP_QUOTE_USD = 1_000n * WAD; // pools with less on the quote side are left out of the list
const TOP = 150;

const root = new URL("../../", import.meta.url);
const cands = JSON.parse(readFileSync(new URL("ops/scripts/candidates.json", root), "utf8"))["4663"];
const config = JSON.parse(readFileSync(new URL("deployments/config/4663.json", root), "utf8"));
const USDG = getAddress(cands.usdg);
const FACTORY = getAddress(cands.uniswap.factory);

const client = createPublicClient({ transport: http(RPC, { retryCount: 5, timeout: 60_000 }) });
const erc20 = parseAbi([
  "function balanceOf(address) view returns (uint256)", "function symbol() view returns (string)", "function name() view returns (string)",
  "function decimals() view returns (uint8)", "function totalSupply() view returns (uint256)",
]);
const poolAbi = parseAbi(["function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)", "function token0() view returns (address)"]);
const feedAbi = parseAbi(["function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)", "function decimals() view returns (uint8)"]);
const CREATED = parseAbiItem("event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)");

type Pool = { pool: Address; token: Address; quote: Address; fee: number; block: number };
type Cache = { lastBlock: number; pools: [string, string, string, number, number][] };

// ---------- Feeds ----------
type Feed = { name: string; proxy: Address; tier: string; heartbeat: number; deviationPct: number; decimals: number; assetClass: string };
async function loadFeeds(): Promise<Map<string, Feed>> {
  const raw = (await (await fetch(FEEDS_URL)).json()) as Record<string, unknown>[];
  const out = new Map<string, Feed>();
  for (const f of raw) {
    const docs = (f.docs ?? {}) as Record<string, string>;
    if (docs.quoteAsset !== "USD" || !f.proxyAddress || String(f.name).includes("Exchange Rate")) continue;
    const base = String(docs.baseAsset ?? "").toUpperCase();
    if (!base) continue;
    out.set(base, {
      name: String(f.name), proxy: getAddress(String(f.proxyAddress)), tier: String(f.feedCategory ?? ""), heartbeat: Number(f.heartbeat),
      deviationPct: Number(f.threshold), decimals: Number(f.decimals), assetClass: String(docs.assetClass ?? ""),
    });
  }
  return out;
}

// ---------- Pools ----------
async function scanSide(quote: Address, pos: 0 | 1, from: bigint, to: bigint, out: Pool[]) {
  let s = from;
  let step = 10_000_000n;
  while (s <= to) {
    const e = s + step - 1n > to ? to : s + step - 1n;
    try {
      const logs = await client.getLogs({ address: FACTORY, event: CREATED, args: pos === 0 ? { token0: quote } : { token1: quote }, fromBlock: s, toBlock: e });
      for (const l of logs) {
        const a = l.args;
        out.push({ pool: getAddress(a.pool!), token: getAddress(pos === 0 ? a.token1! : a.token0!), quote, fee: Number(a.fee), block: Number(l.blockNumber) });
      }
      s = e + 1n;
      if (step < 10_000_000n) step *= 2n;
    } catch (err) {
      if (step <= 50_000n) throw err;
      step /= 4n;
    }
  }
}

async function pools(head: bigint): Promise<Pool[]> {
  const file = new URL("ops/out/cache/market-pools-4663.json", root);
  const cache: Cache = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { lastBlock: -1, pools: [] };
  const fresh: Pool[] = [];
  const from = BigInt(cache.lastBlock + 1);
  for (const q of [USDG, WETH]) for (const pos of [0, 1] as const) await scanSide(q, pos, from, head, fresh);
  const cs = (a: string) => getAddress(a.toLowerCase());
  const all = [...cache.pools.map(([pool, token, quote, fee, block]) => ({ pool: cs(pool), token: cs(token), quote: cs(quote), fee, block })), ...fresh];
  mkdirSync(new URL("ops/out/cache/", root), { recursive: true });
  writeFileSync(file, JSON.stringify({ lastBlock: Number(head), pools: all.map((p) => [p.pool, p.token, p.quote, p.fee, p.block]) }));
  console.log(`pools: ${all.length} (${fresh.length} new since block ${from})`);
  return all;
}

// ---------- Batched reads ----------
async function many<T>(calls: { address: Address; abi: unknown; functionName: string; args?: unknown[] }[], chunk = 1500): Promise<(T | undefined)[]> {
  const out: (T | undefined)[] = [];
  for (let i = 0; i < calls.length; i += chunk * 3) {
    const parts = [0, 1, 2].map((k) => calls.slice(i + k * chunk, i + (k + 1) * chunk)).filter((p) => p.length);
    const res = await Promise.all(parts.map((p) => client.multicall({ contracts: p as never, allowFailure: true, multicallAddress: MULTICALL3, batchSize: 0 })));
    for (const r of res) for (const x of r as { status: string; result?: unknown }[]) out.push(x.status === "success" ? (x.result as T) : undefined);
    if (calls.length > chunk * 6 && (i / (chunk * 3)) % 20 === 0) console.log(`  read ${Math.min(i + chunk * 3, calls.length)} of ${calls.length}`);
  }
  return out;
}

const usdOf = (amount: bigint, decimals: number, priceWad: bigint) => (amount * priceWad) / 10n ** BigInt(decimals);

// ---------- Main ----------
const chainId = await client.getChainId();
if (chainId !== 4663) throw new Error(`chain ${chainId} is not Robinhood Chain mainnet`);
const head = await client.getBlockNumber();
const feeds = await loadFeeds();
const ethFeed = feeds.get("ETH");
if (!ethFeed) throw new Error("no ETH / USD feed in Chainlink's directory");
const [, ethAnswer, , ethUpdated] = (await client.readContract({ address: ethFeed.proxy, abi: feedAbi, functionName: "latestRoundData" })) as readonly [bigint, bigint, bigint, bigint, bigint];
const ethUsdWad = (ethAnswer * WAD) / 10n ** BigInt(ethFeed.decimals);
const quoteUsd = (q: Address, amount: bigint) => (q === USDG ? usdOf(amount, 6, WAD) : usdOf(amount, 18, ethUsdWad));

const all = await pools(head);
const quoteBal = await many<bigint>(all.map((p) => ({ address: p.quote, abi: erc20, functionName: "balanceOf", args: [p.pool] })));
const deep = all.map((p, i) => ({ ...p, quoteUsd: quoteUsd(p.quote, quoteBal[i] ?? 0n) })).filter((p) => p.quoteUsd >= KEEP_QUOTE_USD);
console.log(`pools with at least 1,000 USD on the quote side: ${deep.length}`);

const tokens = [...new Set(deep.map((p) => p.token))];
const meta = await many<unknown>(tokens.flatMap((t) => ["symbol", "name", "decimals", "totalSupply"].map((f) => ({ address: t, abi: erc20, functionName: f }))), 400);
const poolReads = await many<unknown>(deep.flatMap((p) => [
  { address: p.token, abi: erc20, functionName: "balanceOf", args: [p.pool] },
  { address: p.pool, abi: poolAbi, functionName: "slot0" },
  { address: p.pool, abi: poolAbi, functionName: "token0" },
]), 400);

const rhAssets = (process.env.RH_ASSETS_FILE ? JSON.parse(readFileSync(process.env.RH_ASSETS_FILE, "utf8")) : await (await fetch(RH_ASSETS_URL)).json()) as {
  assets: { tokenSymbol: string; tokenName: string; status: string; deployments: { contractAddress: string; chainId: number }[] }[];
};
const stockSet = new Map<string, { ticker: string; source: string; etf: boolean }>();
for (const a of rhAssets.assets) for (const d of a.deployments) {
  if (d.chainId !== 4663) continue;
  stockSet.set(getAddress(d.contractAddress), { ticker: a.tokenSymbol, source: `${RH_ASSETS_URL} (${a.tokenName}), checked ${new Date().toISOString().slice(0, 10)}`, etf: /\bETF\b|Trust|Fund|SPDR|iShares|Invesco/i.test(a.tokenName) });
}
console.log(`Robinhood Stock Tokens on 4663: ${stockSet.size}`);
for (const a of cands.assets as { token: string; ticker: string; source: string }[]) if (!stockSet.has(getAddress(a.token))) stockSet.set(getAddress(a.token), { ticker: a.ticker, source: a.source, etf: false });
const listedSet = new Map<string, { ticker: string; indexEtf: boolean; poolFee: number }>(config.assets.map((a: { token: string; ticker: string; indexEtf: boolean; poolFee: number }) => [getAddress(a.token), a]));
const officialCrypto = new Map<string, string>([[WETH, WETH_SOURCE], [CBBTC, CBBTC_SOURCE]]);

type Row = {
  address: Address; symbol: string; name: string; decimals: number; class: "stock" | "etf" | "crypto" | "stable" | "meme";
  listed: boolean; officialSource: string | null; feed: (Feed & { answerUsd: string; updatedAt: number }) | null;
  priceUsd: string; depthUsd: string; usdgDepthUsd: string; pools: { pool: Address; quote: "USDG" | "WETH"; fee: number; depthUsd: string; priceUsd: string; createdBlock: number }[];
  checks: { officialSource: boolean; feed: boolean; feedTier: boolean; usdgPool: boolean; priceGap: boolean | null };
  gapBps: number | null; listable: boolean; missing: string[];
};
const rows = new Map<string, Row>();
const STABLES = new Set(["USDC", "USDT", "USDE", "EURC", "USDS", "DAI", "PYUSD", "USDG", "SYRUPUSDC", "SYRUPUSDG"]);

const tokenIndex = new Map(tokens.map((t, i) => [t, i]));
deep.forEach((p, i) => {
  if (p.token === USDG) return; // the quote asset itself
  const ti = tokenIndex.get(p.token)!;
  const [symbol, name, decimals, totalSupply] = [0, 1, 2, 3].map((k) => meta[ti * 4 + k]);
  if (decimals === undefined || totalSupply === undefined) return; // not a readable ERC-20
  const dec = Number(decimals);
  const tb = (poolReads[i * 3] as bigint | undefined) ?? 0n;
  const slot0 = poolReads[i * 3 + 1] as readonly [bigint] | undefined;
  const token0 = poolReads[i * 3 + 2] as Address | undefined;
  if (!slot0 || !token0 || slot0[0] === 0n) return;
  const qd = p.quote === USDG ? 6 : 18;
  const qPrice = p.quote === USDG ? WAD : ethUsdWad;
  const sq = slot0[0];
  const raw = (sq * sq * WAD) >> 192n; // token1 raw per token0 raw, WAD
  const tokenIs0 = getAddress(token0) === p.token;
  const scale = (10n ** BigInt(dec) * WAD) / 10n ** BigInt(qd);
  const inQuoteWad = tokenIs0 ? (raw * scale) / WAD : raw === 0n ? 0n : (scale * WAD) / raw; // quote per whole token, WAD
  const priceWad = (inQuoteWad * qPrice) / WAD;
  const depth = p.quoteUsd + usdOf(tb, dec, priceWad);
  const sym = String(symbol ?? "?").slice(0, 24);
  const r = rows.get(p.token) ?? (() => {
    const stock = stockSet.get(p.token);
    const listed = listedSet.get(p.token);
    const feedKey = stock ? stock.ticker : sym.toUpperCase().replace(/^W(?=ETH$)/, "");
    const official = stock?.source ?? officialCrypto.get(p.token) ?? null;
    const f = feeds.get(feedKey);
    const cls: Row["class"] = listed?.indexEtf || stock?.etf ? "etf" : stock ? "stock" : STABLES.has(sym.toUpperCase()) ? "stable" : f && f.assetClass === "Crypto" ? "crypto" : "meme";
    const row: Row = {
      address: p.token, symbol: sym, name: String(name ?? "").slice(0, 48), decimals: dec, class: cls, listed: !!listed, officialSource: official,
      feed: f && official ? { ...f, answerUsd: "", updatedAt: 0 } : null, priceUsd: "0", depthUsd: "0", usdgDepthUsd: "0", pools: [],
      checks: { officialSource: !!official, feed: false, feedTier: false, usdgPool: false, priceGap: null }, gapBps: null, listable: false, missing: [],
    };
    rows.set(p.token, row);
    return row;
  })();
  r.pools.push({ pool: p.pool, quote: p.quote === USDG ? "USDG" : "WETH", fee: p.fee, depthUsd: String(depth), priceUsd: String(priceWad), createdBlock: p.block });
});

// Feed answers for the sourced tokens that have a feed.
const withFeed = [...rows.values()].filter((r) => r.feed);
const answers = await many<readonly [bigint, bigint, bigint, bigint, bigint]>(withFeed.map((r) => ({ address: r.feed!.proxy, abi: feedAbi, functionName: "latestRoundData" })));
withFeed.forEach((r, i) => {
  const a = answers[i];
  if (!a) { r.feed = null; return; }
  r.feed!.answerUsd = String((a[1] * WAD) / 10n ** BigInt(r.feed!.decimals));
  r.feed!.updatedAt = Number(a[3]);
});

for (const r of rows.values()) {
  r.pools.sort((a, b) => (BigInt(b.depthUsd) > BigInt(a.depthUsd) ? 1 : -1));
  const best = r.pools[0];
  // A 1% fee pool is not usable: its fee alone takes the 1% settlement slippage limit (DECISIONS 2026-12-12).
  const bestUsdg = r.pools.find((x) => x.quote === "USDG" && x.fee < 10_000);
  r.depthUsd = String(r.pools.reduce((s, x) => s + BigInt(x.depthUsd), 0n));
  r.usdgDepthUsd = bestUsdg?.depthUsd ?? "0";
  r.priceUsd = r.feed?.answerUsd || best.priceUsd;
  r.checks.feed = !!r.feed;
  // Chainlink's risk tier is a crypto rule; stock feeds were checked under docs/03 already.
  r.checks.feedTier = !!r.feed && (r.class === "stock" || r.class === "etf" || ["low", "medium"].includes(r.feed.tier));
  r.checks.usdgPool = BigInt(r.usdgDepthUsd) >= MIN_DEPTH_USD;
  if (r.feed && bestUsdg) {
    const f = BigInt(r.feed.answerUsd), p = BigInt(bestUsdg.priceUsd);
    const gap = f === 0n ? 10_000n : ((p > f ? p - f : f - p) * 10_000n) / f;
    r.gapBps = Number(gap);
    r.checks.priceGap = gap <= MAX_GAP_BPS;
  }
  const miss: string[] = [];
  if (!r.checks.officialSource) miss.push("official address");
  if (!r.checks.feed) miss.push("Chainlink feed");
  else if (!r.checks.feedTier) miss.push("feed risk tier low or medium");
  if (!r.checks.usdgPool) miss.push("USDG pool of 10,000 USD below the 1% fee tier");
  if (r.checks.priceGap === false) miss.push("pool within 5% of feed");
  r.missing = miss;
  r.listable = r.class !== "stable" && miss.length === 0;
}

const ranked = [...rows.values()].sort((a, b) => (BigInt(b.depthUsd) > BigInt(a.depthUsd) ? 1 : -1));
const keep = ranked.filter((r, i) => i < TOP || r.listed || r.listable || r.class === "crypto");
const out = {
  chainId: 4663, block: Number(head), generatedAt: new Date().toISOString(),
  ethUsd: String(ethUsdWad), ethUsdUpdatedAt: Number(ethUpdated),
  rules: { minDepthUsd: "10000", maxGapBps: Number(MAX_GAP_BPS), feedTiers: ["low", "medium"], source: "docs/03 section 3" },
  counted: { pools: all.length, deepPools: deep.length, tokens: rows.size },
  sources: { usdg: cands.usdgSource ?? "candidates.json", weth: WETH_SOURCE, feeds: FEEDS_URL, factory: FACTORY },
  tokens: keep.map((r) => ({ ...r, pools: r.pools.slice(0, 4) })),
};
mkdirSync(new URL("deployments/market/", root), { recursive: true });
writeFileSync(new URL("deployments/market/4663.universe.json", root), JSON.stringify(out, null, 2) + "\n");
// The web app reads its own copy (it builds without files outside apps/web).
mkdirSync(new URL("apps/web/content/market/", root), { recursive: true });
writeFileSync(new URL("apps/web/content/market/4663.universe.json", root), JSON.stringify(out) + "\n");
const byClass = keep.reduce<Record<string, number>>((m, r) => ((m[r.class] = (m[r.class] ?? 0) + 1), m), {});
console.log(`kept ${keep.length} of ${rows.size} tokens`, byClass);
console.table(keep.slice(0, 40).map((r) => ({ symbol: r.symbol, class: r.class, depthUsd: (BigInt(r.depthUsd) / WAD).toString(), usdg: (BigInt(r.usdgDepthUsd) / WAD).toString(), listable: r.listable, missing: r.missing.join("; ") })));

// docs/03 section 3. Checks every candidate third party address onchain.
// Read only. Writes ops/out/chain-facts-<chainId>.json and exits 1 on any failure.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createPublicClient, http, parseAbi, getAddress, type Address } from "viem";

// feedBase: the asset the feed's description names when it differs from the ticker (WETH uses "ETH / USD").
type Asset = { ticker: string; token: Address; feed: Address; source: string; feedBase?: string; class?: "crypto" };
type Candidates = { usdg: Address | null; feedUsdg: Address | null; uniswap: { factory: Address | null }; assets: Asset[]; crypto?: Asset[] };

const chainId = Number(process.argv[process.argv.indexOf("--chain") + 1]);
const RPC: Record<number, string> = {
  46630: process.env.RPC_TESTNET ?? "https://rpc.testnet.chain.robinhood.com",
  4663: process.env.RPC_MAINNET ?? "https://rpc.mainnet.chain.robinhood.com",
};
if (!RPC[chainId]) throw new Error("use --chain 46630 or --chain 4663");

const erc20 = parseAbi(["function name() view returns (string)", "function symbol() view returns (string)", "function decimals() view returns (uint8)", "function totalSupply() view returns (uint256)"]);
const feedAbi = parseAbi(["function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)", "function description() view returns (string)", "function decimals() view returns (uint8)"]);
const factoryAbi = parseAbi(["function getPool(address,address,uint24) view returns (address)"]);

const client = createPublicClient({ transport: http(RPC[chainId]) });
const all = JSON.parse(readFileSync(new URL("./candidates.json", import.meta.url), "utf8"));
const c: Candidates = all[String(chainId)];
type Row = { key: string; address: string | null; pass: boolean; detail: Record<string, unknown> };
const rows: Row[] = [];
const SEVEN_DAYS = 7n * 86400n;

async function hasCode(a: Address) { const code = await client.getCode({ address: a }); return !!code && code !== "0x"; }

async function checkToken(key: string, a: Address, ticker?: string) {
  const detail: Record<string, unknown> = {};
  try {
    if (!(await hasCode(a))) return rows.push({ key, address: a, pass: false, detail: { error: "no code" } });
    const [name, symbol, decimals, totalSupply] = await Promise.all(["name", "symbol", "decimals", "totalSupply"].map((f) => client.readContract({ address: a, abi: erc20, functionName: f as "name" })));
    Object.assign(detail, { name, symbol, decimals: Number(decimals), totalSupply: String(totalSupply) });
    const pass = !ticker || String(symbol).toUpperCase().startsWith(ticker.toUpperCase());
    rows.push({ key, address: a, pass, detail });
  } catch (e) { rows.push({ key, address: a, pass: false, detail: { error: String(e) } }); }
}

async function checkFeed(key: string, a: Address, ticker: string) {
  try {
    if (!(await hasCode(a))) return rows.push({ key, address: a, pass: false, detail: { error: "no code" } });
    const [round, description, decimals] = await Promise.all([
      client.readContract({ address: a, abi: feedAbi, functionName: "latestRoundData" }),
      client.readContract({ address: a, abi: feedAbi, functionName: "description" }),
      client.readContract({ address: a, abi: feedAbi, functionName: "decimals" }),
    ]);
    const answer = round[1], updatedAt = round[3];
    const now = BigInt(Math.floor(Date.now() / 1000));
    const pass = answer > 0n && now - updatedAt <= SEVEN_DAYS && description.toUpperCase().includes(ticker.toUpperCase());
    rows.push({ key, address: a, pass, detail: { answer: String(answer), updatedAt: String(updatedAt), description, decimals } });
  } catch (e) { rows.push({ key, address: a, pass: false, detail: { error: String(e) } }); }
}

const balAbi = parseAbi(["function balanceOf(address) view returns (uint256)", "function decimals() view returns (uint8)"]);
const poolAbi = parseAbi(["function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)", "function token0() view returns (address)"]);
const ZERO = "0x0000000000000000000000000000000000000000";

/** docs/03 steps 4 and 5: the deepest usable USDG pool must hold at least 10,000 USD, and its price must be within 5% of
 * the feed. A 1% fee pool is not usable: its fee alone takes the whole 1% settlement slippage limit (DECISIONS 2026-12-12). */
async function checkPools(ticker: string, token: Address, feedPriceWad: bigint | undefined) {
  if (!c.uniswap.factory || !c.usdg) return rows.push({ key: `POOL_${ticker}`, address: null, pass: false, detail: { error: "no factory or USDG" } });
  const usdg = getAddress(c.usdg);
  const [td, ud] = await Promise.all([token, usdg].map((t) => client.readContract({ address: t, abi: balAbi, functionName: "decimals" })));
  const found: { fee: number; pool: Address; depthUsd: bigint; priceWad: bigint }[] = [];
  for (const fee of [100, 500, 3000, 10000]) {
    const pool = (await client.readContract({ address: c.uniswap.factory, abi: factoryAbi, functionName: "getPool", args: [token, usdg, fee] })) as Address;
    if (pool === ZERO) continue;
    const [tb, ub, slot0, token0] = await Promise.all([
      client.readContract({ address: token, abi: balAbi, functionName: "balanceOf", args: [pool] }),
      client.readContract({ address: usdg, abi: balAbi, functionName: "balanceOf", args: [pool] }),
      client.readContract({ address: pool, abi: poolAbi, functionName: "slot0" }),
      client.readContract({ address: pool, abi: poolAbi, functionName: "token0" }),
    ]);
    // Raw price token1 per token0 = sqrtP^2 / 2^192; turn it into USD (WAD) per whole stock token.
    const sq = (slot0 as unknown as readonly [bigint])[0];
    const raw = (sq * sq * 10n ** 18n) >> 192n; // token1 raw per token0 raw, WAD
    const tokenIs0 = getAddress(token0 as string) === getAddress(token);
    const scale = 10n ** BigInt(Number(td)) * 10n ** 18n / 10n ** BigInt(Number(ud)); // raw unit conversion, WAD
    const priceWad = tokenIs0 ? (raw * scale) / 10n ** 18n : raw === 0n ? 0n : (scale * 10n ** 18n) / raw;
    const p = feedPriceWad ?? priceWad;
    const depthUsd = (ub as bigint) * 10n ** 18n / 10n ** BigInt(Number(ud)) + ((tb as bigint) * p) / 10n ** BigInt(Number(td));
    found.push({ fee, pool, depthUsd, priceWad });
  }
  const best = found.filter((x) => x.fee < 10000).sort((a, b) => (b.depthUsd > a.depthUsd ? 1 : -1))[0];
  const deepEnough = !!best && best.depthUsd >= 10_000n * 10n ** 18n;
  const gapBps = best && feedPriceWad ? Number(((best.priceWad > feedPriceWad ? best.priceWad - feedPriceWad : feedPriceWad - best.priceWad) * 10_000n) / feedPriceWad) : null;
  const priceOk = gapBps !== null && gapBps <= 500;
  rows.push({
    key: `POOL_${ticker}`, address: best?.pool ?? null, pass: deepEnough && priceOk,
    detail: {
      pools: found.map((x) => ({ fee: x.fee, pool: x.pool, depthUsd: String(x.depthUsd / 10n ** 18n), priceUsd: String(x.priceWad / 10n ** 16n / 100n) })),
      deepest: best ? { fee: best.fee, depthUsd: String(best.depthUsd / 10n ** 18n) } : null, gapBps,
      rule: "deepest pool below the 1% fee tier at least 10,000 USD and within 5% of the feed (docs/03 steps 4 and 5)",
    },
  });
}

const actual = await client.getChainId();
rows.push({ key: "CHAIN_ID", address: null, pass: actual === chainId, detail: { actual } });
if (c.usdg) await checkToken("USDG", getAddress(c.usdg), "USDG"); else rows.push({ key: "USDG", address: null, pass: false, detail: { error: "no sourced address" } });
if (c.uniswap.factory) rows.push({ key: "UNISWAP_V3_FACTORY", address: c.uniswap.factory, pass: await hasCode(c.uniswap.factory), detail: {} });
for (const a of [...c.assets, ...(c.crypto ?? []).map((x) => ({ ...x, class: "crypto" as const }))]) {
  await checkToken(`${a.class === "crypto" ? "CRYPTO" : "STOCK"}_${a.ticker}`, getAddress(a.token), a.ticker);
  await checkFeed(`FEED_${a.ticker}`, getAddress(a.feed), a.feedBase ?? a.ticker);
  const fr = rows.find((r) => r.key === `FEED_${a.ticker}`)?.detail as { answer?: string; decimals?: number } | undefined;
  const feedWad = fr?.answer ? (BigInt(fr.answer) * 10n ** 18n) / 10n ** BigInt(fr.decimals ?? 8) : undefined;
  await checkPools(a.ticker, getAddress(a.token), feedWad);
}

console.table(rows.map((r) => ({ key: r.key, address: r.address ?? "", result: r.pass ? "PASS" : "FAIL" })));
mkdirSync(new URL("../out/", import.meta.url), { recursive: true });
writeFileSync(new URL(`../out/chain-facts-${chainId}.json`, import.meta.url), JSON.stringify({ chainId, checkedAt: new Date().toISOString(), rows }, null, 2));
process.exit(rows.every((r) => r.pass) ? 0 : 1);

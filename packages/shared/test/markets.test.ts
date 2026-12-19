import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  PROFILES, MarketUniverseSchema, adviseLimits, bandOf, findToken, impactBps, limitsNow, liquidationCapacityUsd, profileFor,
  realizedVolDailyBps, roundVolDailyBps, simulateTrade, slugOf, usableUsdgPool, THETA_PROOF_WAD, USDG_LIMIT_BPS, displayName, displaySymbol,
} from "../src/markets.js";
import { WAD } from "../src/math.js";

const root = new URL("../../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8");
const usd = (n: number) => BigInt(Math.round(n * 100)) * WAD / 100n;

describe("risk profiles", () => {
  it("match contracts/script/Caps.sol line for line", () => {
    const caps = read("contracts/script/Caps.sol");
    const num = (re: RegExp) => Number(caps.match(re)![1]);
    expect(PROFILES.crypto.ltvOpenBps).toBe(num(/ltvOpenBps = (\d+);\n\s+p\.ltvClosedBps = 3500/));
    expect(PROFILES.crypto.ltOpenBps).toBe(num(/ltOpenBps = (\d+);\n\s+p\.ltClosedBps = 5000/));
    expect(PROFILES.crypto.reelBonusBps).toBe(num(/reelBonusBps = (\d+);\n\s+p\.poolFee = poolFee;\n\s+p\.maxExposureUsd = MAX_EXPOSURE_CRYPTO_USD/));
    expect(caps).toContain("ltvOpenBps = indexEtf ? 6000 : 5000");
    expect(caps).toContain("ltClosedBps = indexEtf ? 6000 : 5000");
    expect(caps).toContain("MAX_EXPOSURE_CRYPTO_USD = 1_000e18");
    expect(PROFILES.stock).toMatchObject({ ltvOpenBps: 5000, ltvClosedBps: 3500, ltOpenBps: 6500, ltClosedBps: 5000, reelBonusBps: 800 });
    expect(PROFILES.etf).toMatchObject({ ltvOpenBps: 6000, ltvClosedBps: 4500, ltOpenBps: 7500, ltClosedBps: 6000, reelBonusBps: 500 });
  });

  it("keep crypto limits the same in every session and memecoins unlisted", () => {
    expect(limitsNow(PROFILES.crypto, true)).toEqual(limitsNow(PROFILES.crypto, false));
    expect(limitsNow(PROFILES.stock, false).ltBps).toBeLessThan(limitsNow(PROFILES.stock, true).ltBps);
    expect(profileFor("meme")).toBeNull();
    expect(profileFor("stable")).toBeNull();
  });

  it("bands follow docs/05: slack, taut, strained up to the proof limit, then snapped", () => {
    expect(bandOf((59n * WAD) / 100n)).toBe("slack");
    expect(bandOf((84n * WAD) / 100n)).toBe("taut");
    expect(bandOf(THETA_PROOF_WAD)).toBe("strained");
    expect(bandOf(THETA_PROOF_WAD + 1n)).toBe("snapped");
  });
});

describe("liquidity", () => {
  it("impact grows with size and shrinks with depth", () => {
    expect(impactBps(usd(1000), usd(1_000_000))).toBeLessThan(impactBps(usd(10_000), usd(1_000_000)));
    expect(impactBps(usd(1000), usd(10_000_000))).toBeLessThan(impactBps(usd(1000), usd(1_000_000)));
    expect(impactBps(0n, usd(1000))).toBe(0n);
    expect(impactBps(usd(1), 0n)).toBe(10_000n);
  });

  it("a 1% fee pool has no liquidation capacity inside the 1% limit", () => {
    expect(liquidationCapacityUsd(usd(1_000_000), 100n)).toBe(0n);
    const cap = liquidationCapacityUsd(usd(1_000_000), 5n);
    expect(impactBps(cap, usd(1_000_000)) + 5n).toBeLessThanOrEqual(101n);
  });
});

describe("pre-trade simulator", () => {
  const cash = (n: number) => ({ ticker: "USDG", valueUsd: usd(n), ltvBps: USDG_LIMIT_BPS, ltBps: USDG_LIMIT_BPS });
  const weth = { ltvBps: 3500, ltBps: 5000 };

  it("a buy with cash moves capacity from 95% to the asset's threshold and raises tension", () => {
    const r = simulateTrade({ positions: [cash(1000)], debtUsd: usd(400), trade: { ticker: "WETH", side: "buy", usd: usd(500), costBps: 10n, ...weth }, maxExposureUsd: PROFILES.crypto.maxExposureUsd });
    expect(r.ok).toBe(true);
    expect(r.after.tensionWad).toBeGreaterThan(r.before.tensionWad);
    expect(r.after.exposureUsd).toBe(usd(500) - r.costUsd);
    expect(r.costUsd).toBe(usd(0.5));
    expect(r.after.cashUsd).toBe(usd(500));
  });

  it("refuses a buy above the exposure cap, without the cash, or past the proof limit", () => {
    const cap = simulateTrade({ positions: [cash(5000)], debtUsd: 0n, trade: { ticker: "WETH", side: "buy", usd: usd(1500), costBps: 0n, ...weth }, maxExposureUsd: PROFILES.crypto.maxExposureUsd });
    expect(cap.ok).toBe(false);
    expect(cap.reasons.join(" ")).toMatch(/exposure cap/);
    const noCash = simulateTrade({ positions: [cash(100)], debtUsd: 0n, trade: { ticker: "WETH", side: "buy", usd: usd(200), costBps: 0n, ...weth }, maxExposureUsd: PROFILES.crypto.maxExposureUsd });
    expect(noCash.reasons.join(" ")).toMatch(/Not enough USDG/);
    const tense = simulateTrade({ positions: [cash(1000)], debtUsd: usd(800), trade: { ticker: "WETH", side: "buy", usd: usd(900), costBps: 0n, ...weth }, maxExposureUsd: usd(5000) });
    expect(tense.ok).toBe(false);
    expect(tense.after.band).toBe("snapped");
  });

  it("the largest safe buy lands exactly at the proof limit or the cap", () => {
    const base = { positions: [cash(2000)], debtUsd: usd(1200), maxExposureUsd: usd(5000) };
    const r = simulateTrade({ ...base, trade: { ticker: "WETH", side: "buy", usd: usd(1), costBps: 10n, ...weth } });
    expect(r.maxBuyUsd).toBeGreaterThan(0n);
    const at = simulateTrade({ ...base, trade: { ticker: "WETH", side: "buy", usd: r.maxBuyUsd, costBps: 10n, ...weth } });
    expect(at.after.tensionWad).toBeLessThanOrEqual(THETA_PROOF_WAD + 1n);
    const over = simulateTrade({ ...base, trade: { ticker: "WETH", side: "buy", usd: r.maxBuyUsd + usd(5), costBps: 10n, ...weth } });
    expect(over.after.tensionWad).toBeGreaterThan(THETA_PROOF_WAD);
    const capped = simulateTrade({ positions: [cash(5000)], debtUsd: 0n, maxExposureUsd: PROFILES.crypto.maxExposureUsd, trade: { ticker: "WETH", side: "buy", usd: usd(1), costBps: 0n, ...weth } });
    expect(capped.maxBuyUsd).toBe(PROFILES.crypto.maxExposureUsd);
  });

  it("the liquidation move is the fall that takes tension to 1", () => {
    // Only WETH backs 300 of debt: capacity 1000 × 0.5 = 500, so a 40% fall leaves exactly 300.
    const r = simulateTrade({ positions: [cash(0), { ticker: "WETH", valueUsd: usd(1000), ...weth }], debtUsd: usd(300), trade: { ticker: "WETH", side: "sell", usd: 0n, costBps: 0n, ...weth }, maxExposureUsd: usd(5000) });
    expect(r.liquidationMoveBps).toBe(4000n);
    // Cash alone covers the debt: no price of WETH can snap the Lease.
    const safe = simulateTrade({ positions: [cash(1000), { ticker: "WETH", valueUsd: usd(100), ...weth }], debtUsd: usd(300), trade: { ticker: "WETH", side: "sell", usd: 0n, costBps: 0n, ...weth }, maxExposureUsd: usd(5000) });
    expect(safe.liquidationMoveBps).toBeNull();
  });

  it("a sale lowers tension when the asset's threshold is below cash", () => {
    const r = simulateTrade({ positions: [cash(0), { ticker: "NVDA", valueUsd: usd(1000), ltvBps: 5000, ltBps: 6500 }], debtUsd: usd(500), trade: { ticker: "NVDA", side: "sell", usd: usd(400), costBps: 5n, ltvBps: 5000, ltBps: 6500 }, maxExposureUsd: usd(2500) });
    expect(r.after.tensionWad).toBeLessThan(r.before.tensionWad);
  });
});

describe("volatility and the limit advisor", () => {
  it("measures daily volatility from evenly spaced prices and from Chainlink rounds", () => {
    const flat = [1n, 1n, 1n].map((x) => x * WAD);
    expect(realizedVolDailyBps(flat, 3600)).toBe(0);
    const zig = Array.from({ length: 50 }, (_, k) => (k % 2 ? 101n : 100n) * WAD);
    const hourly = realizedVolDailyBps(zig, 3600);
    expect(hourly).toBeGreaterThan(realizedVolDailyBps(zig, 86_400));
    const rounds: [number, bigint][] = zig.map((p, k) => [k * 3600, p]);
    expect(Math.abs(roundVolDailyBps(rounds) - hourly)).toBeLessThan(hourly * 0.2);
  });

  it("finds today's profiles inside the model at ordinary volatility and flags a wild asset", () => {
    expect(adviseLimits({ cls: "crypto", dailyVolBps: 350, depthUsd: usd(7_800_000), feeBps: 1n }).verdict).toBe("within");
    expect(adviseLimits({ cls: "stock", dailyVolBps: 250, depthUsd: usd(1_500_000), feeBps: 5n }).verdict).not.toBe("above");
    const wild = adviseLimits({ cls: "crypto", dailyVolBps: 2500, depthUsd: usd(50_000), feeBps: 30n });
    expect(wild.verdict).toBe("above");
    expect(wild.ltMaxBps).toBeLessThan(PROFILES.crypto.ltClosedBps);
  });
});

describe("the committed market universe", () => {
  const u = MarketUniverseSchema.parse(JSON.parse(read("deployments/market/4663.universe.json")));
  const config = JSON.parse(read("deployments/config/4663.json")) as { assets: { ticker: string; token: string; class?: string }[] };

  it("parses, is mainnet, and the web copy is the same data", () => {
    expect(u.chainId).toBe(4663);
    expect(MarketUniverseSchema.parse(JSON.parse(read("apps/web/content/market/4663.universe.json")))).toEqual(u);
  });

  it("marks every configured asset as listed and nothing else", () => {
    const listed = u.tokens.filter((t) => t.listed).map((t) => t.address.toLowerCase()).sort();
    expect(listed).toEqual(config.assets.map((a) => a.token.toLowerCase()).sort());
  });

  it("never treats a token as sourced without an official source, and never lists a memecoin", () => {
    for (const t of u.tokens) {
      if (t.checks.officialSource) expect(t.officialSource).toBeTruthy();
      if (t.class === "meme") {
        expect(t.listed).toBe(false);
        expect(t.listable).toBe(false);
      }
      if (t.listable) expect(t.missing).toEqual([]);
    }
  });

  it("shows token names and symbols without dashes or words Atreid never uses", () => {
    const banned = [/guaranteed/i, /risk-free/i, /safe yield/i, /can't lose/i, /\binsured\b/i, /\banonymous\b/i, /untraceable/i, /fully private/i, /—/, /–/];
    for (const t of u.tokens) for (const s of [displaySymbol(t), displayName(t)]) for (const b of banned) expect(s, t.address).not.toMatch(b);
    const nasty = { address: "0x1234567890123456789012345678901234567890", symbol: "SAFE—YIELD", name: "Guaranteed Safe Yield" };
    expect(displaySymbol(nasty)).toBe("SAFE-YIELD");
    expect(displayName(nasty)).toBe("SAFE-YIELD");
    expect(displaySymbol({ ...nasty, symbol: "INSURED" })).toBe("0x1234…7890");
    expect(displayName({ ...nasty, name: "NVIDIA • Robinhood Token" })).toBe("NVIDIA");
    expect(displayName({ ...nasty, name: "Taiwan Semiconductor Manufacturing • Robinhood T" })).toBe("Taiwan Semiconductor Manufacturing");
  });

  it("finds tokens by symbol only when sourced, otherwise by address", () => {
    const weth = u.tokens.find((t) => t.symbol === "WETH" && t.listed)!;
    expect(findToken(u, slugOf(weth))?.address).toBe(weth.address);
    const meme = u.tokens.find((t) => t.class === "meme")!;
    expect(slugOf(meme)).toBe(meme.address.toLowerCase());
    expect(findToken(u, slugOf(meme))?.address).toBe(meme.address);
    expect(usableUsdgPool(weth)?.fee).toBeLessThan(10_000);
  });
});

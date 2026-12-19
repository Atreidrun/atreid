import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WAD, findToken } from "@atreid/shared";

// The asset terminal's data: demo candles and swaps only in demo mode, never in live mode; logos by contract address;
// GeckoTerminal values parsed into WAD without float math.
const load = async (env: Record<string, string>) => {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return { t: await import("../components/market/terminal"), d: await import("../components/market/data"), g: await import("../components/market/gecko"), l: await import("../components/market/logos") };
};
const NOW = Date.UTC(2026, 11, 14, 15, 0);

describe("asset terminal data", () => {
  beforeEach(() => vi.unstubAllEnvs());
  afterEach(() => vi.unstubAllEnvs());

  it("builds demo candles, a demo tape and 24 hour figures in demo mode", async () => {
    const { t, d } = await load({ DATA_MODE: "dummy" });
    const u = await d.universe();
    const weth = findToken(u, "WETH")!;
    const x = await t.terminalData(weth, "15m", null, NOW);
    expect(x.mode).toBe("demo");
    expect(x.chart.source).toBe("demo");
    expect(x.chart.bars).toHaveLength(240);
    for (let i = 1; i < x.chart.bars.length; i++) expect(x.chart.bars[i].t - x.chart.bars[i - 1].t).toBe(900);
    const last = x.chart.bars.at(-1)!;
    expect(Math.abs(last.c - Number(BigInt(weth.priceUsd) / 10n ** 12n) / 1e6)).toBeLessThan(0.01);
    expect(x.tape).toHaveLength(24);
    expect(x.tapeSource).toBe("demo");
    expect(x.stats.changeBps24).not.toBeNull();
    expect(x.stats.source).toBe("demo");
    expect(BigInt(x.stats.volumeUsd24!)).toBeGreaterThan(0n);
    expect(BigInt(x.stats.high24!)).toBeGreaterThanOrEqual(BigInt(x.stats.low24!));
    // Same inputs, same demo: deterministic.
    expect((await t.terminalData(weth, "15m", null, NOW)).chart.bars).toEqual(x.chart.bars);
  });

  it("never shows demo values in live mode, even without a market RPC", async () => {
    const { t, d } = await load({ DATA_MODE: "live", MARKET_RPC_URL: "" });
    const u = await d.universe();
    const nvda = findToken(u, "NVDA")!;
    const x = await t.terminalData(nvda, "1h", null, NOW);
    expect(x.mode).toBe("live");
    expect(x.chart.bars).toEqual([]);
    expect(x.chart.source).toBe("none");
    expect(x.tape).toEqual([]);
    expect(x.stats.changeBps24).toBeNull();
    expect(x.stats.volumeUsd24).toBeNull();
    expect(x.stats.source).toBe("snapshot");
    expect((await d.history(nvda, NOW)).source).toBe("none");
    const w = await t.watchlist(u, NOW);
    expect(w.every((r) => r.changeBps24 === null)).toBe(true);
  });

  it("gives logos by contract address, so a token with a famous name gets none of its own", async () => {
    const { t, d, l } = await load({ DATA_MODE: "dummy" });
    const u = await d.universe();
    const w = await t.watchlist(u, NOW);
    expect(w).toHaveLength(u.tokens.length);
    const nvda = findToken(u, "NVDA")!;
    expect(l.logoFor(nvda.address)).toBe("/tokens/nvda.png");
    expect(l.logoFor(nvda.address.toUpperCase().replace("0X", "0x"))).toBe("/tokens/nvda.png");
    // A memecoin called HOOD is not Robinhood: no logo borrowed by ticker.
    const hood = u.tokens.find((x) => x.class === "meme" && x.symbol === "HOOD");
    if (hood) expect(l.logoFor(hood.address)).toBeNull();
    // Curated company logos only for official Stock and ETF Tokens.
    for (const r of w) if (r.logo && /^\/tokens\/[a-z]+\.png$/.test(r.logo) && r.logo !== "/tokens/usdg.png") expect(["stock", "etf"]).toContain(r.cls);
    expect(l.logoFor("0x0000000000000000000000000000000000000001")).toBeNull();
  });

  it("parses decimal USD strings into WAD exactly", async () => {
    const { g } = await load({ DATA_MODE: "dummy" });
    expect(g.decToWad("7905043.6681")).toBe(7_905_043n * WAD + 668_100_000_000_000_000n);
    expect(g.decToWad("0.000000000000000001")).toBe(1n);
    expect(g.decToWad("-1.5")).toBe(-15n * 10n ** 17n);
    expect(g.decToWad(null)).toBe(0n);
    expect(g.decToWad("abc")).toBe(0n);
    expect(g.isTimeframe("4h")).toBe(true);
    expect(g.isTimeframe("2h")).toBe(false);
  });
});

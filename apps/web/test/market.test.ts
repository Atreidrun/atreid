import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WAD } from "@atreid/shared";

// The market data layer. Demo mode serves the committed mainnet snapshot and reads no chain (R10). The live half
// runs only with MARKET_TEST_RPC set to a Robinhood Chain mainnet RPC, and reads real feeds, pools and the quoter.
const load = async (env: Record<string, string>) => {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return import("../components/market/data");
};

describe("market data in demo mode", () => {
  beforeEach(() => vi.unstubAllEnvs());
  afterEach(() => vi.unstubAllEnvs());

  it("serves the snapshot without a chain, even when an RPC is set", async () => {
    const m = await load({ DATA_MODE: "dummy", MARKET_RPC_URL: "http://127.0.0.1:1" });
    expect(m.marketLive()).toBe(false);
    const u = await m.universe();
    expect(u.liveAt).toBeNull();
    expect(u.chainId).toBe(4663);
    expect(await m.swaps(u.tokens[0])).toEqual([]);
  });

  it("builds a demo series that ends at the snapshot price and estimates exit costs that grow with size", async () => {
    const m = await load({ DATA_MODE: "dummy" });
    const u = await m.universe();
    const weth = u.tokens.find((t) => t.symbol === "WETH" && t.listed)!;
    const s = await m.history(weth, Date.UTC(2026, 11, 14));
    expect(s.source).toBe("demo");
    expect(s.points).toHaveLength(96);
    expect(s.points.at(-1)!.p).toBe(BigInt(weth.priceUsd));
    const again = await m.history(weth, Date.UTC(2026, 11, 14));
    expect(again.points.map((x) => x.p)).toEqual(s.points.map((x) => x.p));
    const costs = await m.exitCosts(weth);
    expect(costs.map((c) => c.source)).toEqual(Array(5).fill("estimate"));
    for (let k = 1; k < costs.length; k++) expect(costs[k].costBps).toBeGreaterThanOrEqual(costs[k - 1].costBps);
  });
});

const RPC = process.env.MARKET_TEST_RPC;
describe.skipIf(!RPC)("market data from Robinhood Chain mainnet", () => {
  it("refreshes prices, reads Chainlink rounds, quotes exits and reads swaps", { timeout: 120_000 }, async () => {
    const m = await load({ DATA_MODE: "live", MARKET_RPC_URL: RPC! });
    expect(m.marketLive()).toBe(true);
    const u = await m.universe();
    expect(u.liveAt).not.toBeNull();
    const weth = u.tokens.find((t) => t.symbol === "WETH" && t.listed)!;
    const p = BigInt(weth.priceUsd);
    expect(p).toBeGreaterThan(100n * WAD);
    expect(weth.feed!.updatedAt).toBeGreaterThan(Date.now() / 1000 - 2 * 86_400);
    expect(weth.gapBps).toBeLessThan(500); // read again on live pool and feed prices
    expect(weth.checks.priceGap).toBe(true);
    const s = await m.history(weth, Date.now());
    expect(s.source).toBe("feed");
    expect(s.points.length).toBeGreaterThan(5);
    const costs = await m.exitCosts(weth);
    expect(costs.filter((c) => c.source === "quoter").length).toBeGreaterThanOrEqual(4);
    expect(costs[0].costBps).toBeLessThan(50n);
    const tape = await m.swaps(weth);
    expect(tape.length).toBeGreaterThan(0);
    expect(tape[0].t).toBeGreaterThan(Date.now() - 30 * 86_400_000);
    expect(tape[0].t).toBeGreaterThanOrEqual(tape.at(-1)!.t);
    for (const x of tape) {
      expect(x.priceWad).toBeGreaterThan((p * 8n) / 10n);
      expect(x.priceWad).toBeLessThan((p * 12n) / 10n);
    }
  });

  it("prices a Stock Token from its feed and a memecoin from its pool", { timeout: 120_000 }, async () => {
    const m = await load({ DATA_MODE: "live", MARKET_RPC_URL: RPC! });
    const u = await m.universe();
    const nvda = u.tokens.find((t) => t.symbol === "NVDA" && t.listed)!;
    expect((await m.history(nvda, Date.now())).source).toBe("feed");
    const meme = u.tokens.find((t) => t.class === "meme")!;
    const snap = (await import("../content/market/4663.universe.json")).default.tokens.find((t: { address: string }) => t.address === meme.address)!;
    const live = BigInt(meme.priceUsd), was = BigInt(snap.priceUsd);
    expect(live).toBeGreaterThan(0n);
    expect(live).toBeLessThan(was * 10n); // same order of magnitude: decimals and pool side read the right way
    expect(live * 10n).toBeGreaterThan(was);
    expect(["pool", "none"]).toContain((await m.history(meme, Date.now())).source);
  });
});

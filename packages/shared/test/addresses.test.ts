import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ADDRESSES } from "../src/addresses/index.js";

// docs/12 section 6, check-addresses: every third party address in the registry has a passing verification entry,
// and the mainnet registry is exactly the asset list Configure.s.sol lists (R1).
const root = new URL("../../../", import.meta.url);
const json = (p: string) => JSON.parse(readFileSync(new URL(p, root), "utf8"));
const facts = json("ops/out/chain-facts-4663.json") as { rows: { key: string; address: string | null; pass: boolean; detail: Record<string, unknown> }[] };
const rows = new Map(facts.rows.map((r) => [r.key, r]));
const config = json("deployments/config/4663.json") as { assets: { ticker: string; token: string; feed: string }[] };
const candidates = json("ops/scripts/candidates.json")["4663"];
const lc = (a: string | null | undefined) => (a ?? "").toLowerCase();

describe("mainnet address registry", () => {
  const m = ADDRESSES[4663];

  it("lists the configured assets in order, with the same token and feed", () => {
    expect(m.assets.map((a) => a.ticker)).toEqual(config.assets.map((a) => a.ticker));
    m.assets.forEach((a, i) => {
      expect(lc(a.token)).toBe(lc(config.assets[i].token));
      expect(lc(a.feed)).toBe(lc(config.assets[i].feed));
    });
  });

  it("holds only addresses that passed verify-chain-facts", () => {
    expect(rows.get("USDG")?.pass).toBe(true);
    expect(lc(rows.get("USDG")?.address)).toBe(lc(m.usdg));
    expect(rows.get("UNISWAP_V3_FACTORY")?.pass).toBe(true);
    expect(lc(rows.get("UNISWAP_V3_FACTORY")?.address)).toBe(lc(m.uniswapV3Factory));
    expect(lc(candidates.uniswap.router)).toBe(lc(m.uniswapV3Router));
    for (const a of m.assets) {
      const tk = a.class === "crypto" ? "CRYPTO" : "STOCK";
      for (const k of [tk, "FEED", "POOL"]) expect(rows.get(`${k}_${a.ticker}`)?.pass, `${k}_${a.ticker}`).toBe(true);
      expect(lc(rows.get(`${tk}_${a.ticker}`)?.address)).toBe(lc(a.token));
      expect(lc(rows.get(`FEED_${a.ticker}`)?.address)).toBe(lc(a.feed));
      expect(rows.get(`${tk}_${a.ticker}`)?.detail.decimals).toBe(a.decimals);
    }
  });

  it("marks exactly the configured crypto assets as the 24/7 profile", () => {
    const cfg = config.assets as { ticker: string; class?: string }[];
    expect(m.assets.filter((a) => a.class === "crypto").map((a) => a.ticker)).toEqual(cfg.filter((a) => a.class === "crypto").map((a) => a.ticker));
    expect(m.assets.filter((a) => a.class === "crypto").map((a) => a.ticker)).toEqual(["WETH", "cbBTC"]);
  });

  it("keeps the four 1% pool tokens out (DECISIONS 2026-12-12)", () => {
    for (const t of ["TSM", "SNDK", "MSTR", "ASML"]) expect(m.assets.some((a) => a.ticker === t)).toBe(false);
  });
});

import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { ROBINHOOD_CHAINS, CHAIN_NAMES, EXPLORER_URLS, chainInfo } from "../src/chains.js";
import { SUPPORTED_CHAINS } from "../src/index.js";

describe("Robinhood Chain facts", () => {
  it("covers exactly the supported chains", () => {
    expect(Object.keys(ROBINHOOD_CHAINS).map(Number).sort()).toEqual([SUPPORTED_CHAINS.mainnet, SUPPORTED_CHAINS.testnet].sort());
  });

  it("names, RPCs, explorers and gas token", () => {
    expect(chainInfo(4663)).toMatchObject({ name: "Robinhood Chain", publicRpc: "https://rpc.mainnet.chain.robinhood.com", explorer: "https://robinhoodchain.blockscout.com", testnet: false });
    expect(chainInfo(46630)).toMatchObject({ name: "Robinhood Chain Testnet", publicRpc: "https://rpc.testnet.chain.robinhood.com", explorer: "https://explorer.testnet.chain.robinhood.com", testnet: true });
    for (const c of Object.values(ROBINHOOD_CHAINS)) expect(c.nativeCurrency).toEqual({ name: "Ether", symbol: "ETH", decimals: 18 });
    expect(CHAIN_NAMES[4663]).toBe("Robinhood Chain");
    expect(EXPLORER_URLS[46630]).toBe("https://explorer.testnet.chain.robinhood.com");
    expect(chainInfo(1)).toBeUndefined();
  });

  // A migration to Elysium was studied and cancelled on 2026-12-14. Its chain IDs, gas token and URLs must never
  // reach code or config; only the history files may name it.
  it("no Elysium value outside the history files", () => {
    const root = new URL("../../../", import.meta.url);
    // Case sensitive for HYPE (the gas token), so the plain word "hype" in the voice rules does not match.
    const args = ["grep", "-n", "-E", "[Ee]lysium|ELYSIUM|[Kk]inetiq|\\b9980[1-9]\\b|\\b9990[1-9]\\b|\\bHYPE\\b", "--", ".", ":!BUILD_LOG.md", ":!DECISIONS.md", ":!deployments/archive", ":!packages/shared/test/chains.test.ts"];
    let out = "";
    try {
      out = execFileSync("git", args, { cwd: root, encoding: "utf8" });
    } catch (e) {
      // git grep exits 1 when nothing matches; anything else is a real error.
      if ((e as { status?: number }).status !== 1) throw e;
    }
    expect(out.trim()).toBe("");
  });
});

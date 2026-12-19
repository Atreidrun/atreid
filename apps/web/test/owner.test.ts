import { describe, expect, it } from "vitest";
import { actionsCopy } from "@atreid/shared";
import { explainError } from "../components/explain";
import { mcpConfig, parseKey, keyHex } from "../components/mcpConfig";

const E = actionsCopy.errors;

describe("explainError", () => {
  it("says a wallet rejection plainly", () => {
    expect(explainError({ code: 4001, message: "User rejected the request." }).text).toBe(E.rejected);
    expect(explainError({ name: "AtreidRuleError", code: "UserRejected", message: "x" }).text).toBe(E.rejected);
  });
  it("names custom contract errors, also when nested in a cause", () => {
    expect(explainError({ name: "AtreidContractError", errorName: "CreditLineExceeded", message: "x" }).text).toBe(actionsCopy.contract.CreditLineExceeded);
    expect(explainError({ name: "ContractFunctionExecutionError", message: "x", cause: { name: "ContractFunctionRevertedError", data: { errorName: "NullifierUsed" } } }).text).toBe(actionsCopy.contract.NullifierUsed);
  });
  it("tells a timeout from a revert and keeps the hash for the explorer link", () => {
    const t = explainError({ name: "AtreidTxError", code: "Timeout", hash: "0xabc", message: "x" });
    expect(t.text).toBe(E.timeout);
    expect(t.hash).toBe("0xabc");
    expect(explainError({ name: "AtreidTxError", code: "Reverted", hash: "0xabc", message: "x" }).text).toBe(E.reverted);
  });
  it("names the network for a wallet on the wrong chain", () => {
    expect(explainError({ name: "ChainMismatchError", message: "x" }, 46630).text).toBe(E.wrongNetwork("Robinhood Chain Testnet"));
  });
  it("never shows a raw message as the main text", () => {
    const r = explainError(new Error("execution reverted: 0x1234abcd weird internals"));
    expect(r.text).toBe(E.unknown);
    expect(r.detail).toContain("0x1234abcd");
  });
  it("drops keys after a wallet change", () => {
    const e = Object.assign(new Error("changed"), { name: "WalletChangedError" });
    expect(explainError(e).text).toBe(E.walletChanged);
  });
});

describe("view keys and MCP settings", () => {
  it("parses decimal and 0x keys and rejects the rest", () => {
    expect(parseKey("0x1f")).toBe(31n);
    expect(parseKey(" 12 ")).toBe(12n);
    expect(parseKey("0")).toBeNull();
    expect(parseKey("abc")).toBeNull();
    expect(parseKey("0x" + "f".repeat(65))).toBeNull();
    expect(parseKey(keyHex(123n))).toBe(123n);
  });
  it("uses the env names packages/mcp reads, with every address the SDK needs", () => {
    const contracts = { ShieldedPool: "0x1", RiskEngine: "0x2", PriceEpochs: "0x3", AnchorVault: "0x4", CreditRegistry: "0x5", LeaseRegistry: "0x6", BatchSettler: "0x7" };
    const c = mcpConfig({ leaseId: "7", chainId: 46630, rpcUrl: "https://rpc", apiUrl: "https://site", contracts });
    const env = c.mcpServers.atreid.env;
    expect(env.ATREID_CHAIN_ID).toBe("46630");
    expect(env.ATREID_LEASE_ID).toBe("7");
    expect(JSON.parse(env.ATREID_ADDRESSES)).toEqual({ pool: "0x1", risk: "0x2", epochs: "0x3", vault: "0x4", credit: "0x5", leases: "0x6", settler: "0x7" });
    expect(env.ATREID_VIEW_KEY.startsWith("<")).toBe(true);
    expect(env.ATREID_ALLOW_WRITES).toBe("false");
    const s = mcpConfig({ leaseId: "7", chainId: 46630, rpcUrl: "r", apiUrl: "a", contracts }, { leaseSecret: 5n, viewKey: 9n }).mcpServers.atreid.env;
    expect([s.ATREID_LEASE_SECRET, s.ATREID_VIEW_KEY]).toEqual(["5", "9"]);
    expect(JSON.parse(mcpConfig({ leaseId: "1", chainId: 1, rpcUrl: "r", apiUrl: "a", contracts: {} }).mcpServers.atreid.env.ATREID_ADDRESSES).credit).toBe("<CreditRegistry address>");
  });
});

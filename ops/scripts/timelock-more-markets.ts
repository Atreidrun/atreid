// Prepares the timelock batches that list the testnet "More markets" mocks (decision 2026-12-11).
// Reads deployments/46630.json (timelock, admin) and deployments/config/46630.json (assets after the first three),
// encodes OracleRouter.setFeed and RiskEngine.listAsset with the docs/05 section 6.2 parameters (same as Caps.sol),
// and writes deployments/timelock/46630-more-markets.json: per batch, the scheduleBatch and executeBatch calldata the
// admin sends to the TimelockController. Three assets per batch keep each execute well under 16,777,216 gas (listAsset costs up to 3.45 M) (EIP-7825).
// Signs nothing and sends nothing: only the admin can schedule and execute.
// Run: pnpm --filter @atreid/ops exec tsx scripts/timelock-more-markets.ts
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { encodeFunctionData, keccak256, toHex, type Address, type Hex } from "viem";

const root = new URL("../../", import.meta.url);
const dep = JSON.parse(readFileSync(new URL("deployments/46630.json", root), "utf8"));
const cfg = JSON.parse(readFileSync(new URL("deployments/config/46630.json", root), "utf8"));
const timelock: Address = dep.roles.timelock;
const oracle: Address = dep.contracts.OracleRouter;
const risk: Address = dep.contracts.RiskEngine;
const minDelay = BigInt(dep.roles.minDelay);

const feedAbi = [{ type: "function", name: "setFeed", stateMutability: "nonpayable", outputs: [], inputs: [
  { name: "asset", type: "address" },
  { name: "cfg", type: "tuple", components: [
    { name: "feed", type: "address" }, { name: "multiplierMode", type: "uint8" }, { name: "multiplierSelector", type: "bytes4" },
    { name: "multiplierDecimals", type: "uint8" }, { name: "heartbeatOpen", type: "uint32" }, { name: "heartbeatClosed", type: "uint32" }, { name: "set", type: "bool" },
  ] },
] }] as const;
const listAbi = [{ type: "function", name: "listAsset", stateMutability: "nonpayable", outputs: [], inputs: [
  { name: "asset", type: "address" },
  { name: "p", type: "tuple", components: [
    { name: "enabled", type: "bool" }, { name: "slot", type: "uint8" }, { name: "decimals", type: "uint8" },
    { name: "ltvOpenBps", type: "uint16" }, { name: "ltvClosedBps", type: "uint16" }, { name: "ltOpenBps", type: "uint16" },
    { name: "ltClosedBps", type: "uint16" }, { name: "reelBonusBps", type: "uint16" }, { name: "poolFee", type: "uint24" }, { name: "maxExposureUsd", type: "uint128" },
  ] },
] }] as const;
const tlAbi = [
  { type: "function", name: "scheduleBatch", stateMutability: "nonpayable", outputs: [], inputs: [
    { name: "targets", type: "address[]" }, { name: "values", type: "uint256[]" }, { name: "payloads", type: "bytes[]" },
    { name: "predecessor", type: "bytes32" }, { name: "salt", type: "bytes32" }, { name: "delay", type: "uint256" },
  ] },
  { type: "function", name: "executeBatch", stateMutability: "payable", outputs: [], inputs: [
    { name: "targets", type: "address[]" }, { name: "values", type: "uint256[]" }, { name: "payloads", type: "bytes[]" },
    { name: "predecessor", type: "bytes32" }, { name: "salt", type: "bytes32" },
  ] },
] as const;

const MAX_EXPOSURE_USD = 2_500n * 10n ** 18n; // Caps.MAX_EXPOSURE_USD (docs/18 section 13)
const params = (indexEtf: boolean, poolFee: number) => ({
  enabled: true, slot: 0, decimals: 0, // slot and decimals are set by the contract
  ltvOpenBps: indexEtf ? 6000 : 5000, ltvClosedBps: indexEtf ? 4500 : 3500,
  ltOpenBps: indexEtf ? 7500 : 6500, ltClosedBps: indexEtf ? 6000 : 5000,
  reelBonusBps: indexEtf ? 500 : 800, poolFee, maxExposureUsd: MAX_EXPOSURE_USD,
});

type A = { ticker: string; token: Address; feed: Address; indexEtf: boolean; poolFee: number; heartbeatOpen: number; heartbeatClosed: number };
// Testnet mirrors the mainnet listing: only mocks of tokens in deployments/config/4663.json (DECISIONS 2026-12-12).
const mainnetTickers = new Set((JSON.parse(readFileSync(new URL("deployments/config/4663.json", root), "utf8")).assets as { ticker: string }[]).map((x) => x.ticker));
const assets: A[] = (cfg.assets.slice(3) as A[]).filter((x) => mainnetTickers.has(x.ticker.replace(/^MOCK_/, "")));
if (assets.length === 0) throw new Error("No new assets in deployments/config/46630.json. Run TestnetMoreMarkets.s.sol first.");

const batches = [];
for (let i = 0; i < assets.length; i += 3) {
  const part = assets.slice(i, i + 3);
  const targets: Address[] = [];
  const payloads: Hex[] = [];
  for (const a of part) {
    targets.push(oracle);
    payloads.push(encodeFunctionData({ abi: feedAbi, functionName: "setFeed", args: [a.token, { feed: a.feed, multiplierMode: 0, multiplierSelector: "0x00000000", multiplierDecimals: 0, heartbeatOpen: a.heartbeatOpen, heartbeatClosed: a.heartbeatClosed, set: false }] }));
    targets.push(risk);
    payloads.push(encodeFunctionData({ abi: listAbi, functionName: "listAsset", args: [a.token, params(a.indexEtf, a.poolFee)] }));
  }
  const values = targets.map(() => 0n);
  const salt = keccak256(toHex(`atreid more markets 46630 batch ${i / 3 + 1}`));
  const predecessor = `0x${"0".repeat(64)}` as Hex;
  batches.push({
    batch: i / 3 + 1,
    tickers: part.map((a) => a.ticker),
    to: timelock,
    schedule: encodeFunctionData({ abi: tlAbi, functionName: "scheduleBatch", args: [targets, values, payloads, predecessor, salt, minDelay] }),
    execute: encodeFunctionData({ abi: tlAbi, functionName: "executeBatch", args: [targets, values, payloads, predecessor, salt] }),
  });
}

mkdirSync(new URL("deployments/timelock/", root), { recursive: true });
const out = {
  chainId: 46630,
  from: dep.roles.admin,
  timelock,
  minDelaySeconds: Number(minDelay),
  note: "Send each schedule from the admin, wait minDelaySeconds, then send each execute. Batches are independent.",
  batches,
};
writeFileSync(new URL("deployments/timelock/46630-more-markets.json", root), JSON.stringify(out, null, 2) + "\n");
console.log(`wrote ${batches.length} batches for ${assets.length} assets`);

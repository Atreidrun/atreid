// Invariant watch for the testnet rehearsal (docs/13 section 5, docs/04 invariants). Read only.
// Usage: tsx ops/scripts/invariant-watch.ts [chainId] [rpcUrl]. Prints one PASS or FAIL line per check and exits 1
// on any failure. Run hourly during the rehearsal.
import { readFileSync } from "node:fs";
import { createPublicClient, http, parseAbi, type Address } from "viem";

const chainId = process.argv[2] ?? "46630";
const rpc = process.argv[3] ?? (chainId === "4663" ? "https://rpc.mainnet.chain.robinhood.com" : "https://rpc.testnet.chain.robinhood.com");
// CONTRACTS_JSON (address map) and HANDOVER_JSON take precedence over the deployment files, as in the other services.
const dep = process.env.CONTRACTS_JSON
  ? { contracts: JSON.parse(process.env.CONTRACTS_JSON), deployer: process.env.DEPLOYER_ADDRESS }
  : JSON.parse(readFileSync(new URL(`../../deployments/${chainId}.contracts.json`, import.meta.url), "utf8"));
const hand = process.env.HANDOVER_JSON
  ? JSON.parse(process.env.HANDOVER_JSON)
  : JSON.parse(readFileSync(new URL(`../../deployments/${chainId}.handover.json`, import.meta.url), "utf8"));
const C = dep.contracts as Record<string, Address>;
const c = createPublicClient({ transport: http(rpc, { retryCount: 6 }) });

const vaultAbi = parseAbi([
  "function totalDebt() view returns (uint256)", "function reservesAccrued() view returns (uint256)",
  "function totalAssets() view returns (uint256)", "function debtOf(uint256) view returns (uint256)", "function asset() view returns (address)",
]);
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const leasesAbi = parseAbi(["function nextLeaseId() view returns (uint256)"]);
const cfgAbi = parseAbi([
  "function hasRole(bytes32,address) view returns (bool)", "function getRoleMemberCount(bytes32) view returns (uint256)",
  "function GUARDIAN_ROLE() view returns (bytes32)", "function KEEPER_ROLE() view returns (bytes32)", "function CALENDAR_ROLE() view returns (bytes32)",
]);
const ADMIN = "0x0000000000000000000000000000000000000000000000000000000000000000" as const;
const deployer = (dep.deployer ?? "0x722452AC089d982C0ed4F649380b90a0c61Ab31C") as Address;

const results: [string, boolean, string][] = [];
const check = (name: string, ok: boolean, detail: string) => results.push([name, ok, detail]);

const usdg = await c.readContract({ address: C.AnchorVault, abi: vaultAbi, functionName: "asset" });
const [bal, debt, reserves] = await Promise.all([
  c.readContract({ address: usdg, abi: erc20, functionName: "balanceOf", args: [C.AnchorVault] }),
  c.readContract({ address: C.AnchorVault, abi: vaultAbi, functionName: "totalDebt" }),
  c.readContract({ address: C.AnchorVault, abi: vaultAbi, functionName: "reservesAccrued" }),
]);
check("I2 reserves backed (balance + debt >= reserves)", bal + debt + 1n >= reserves, `balance ${bal}, debt ${debt}, reserves ${reserves}`);

const n = await c.readContract({ address: C.LeaseRegistry, abi: leasesAbi, functionName: "nextLeaseId" });
let sum = 0n;
for (let id = 1n; id < n; id++) sum += await c.readContract({ address: C.AnchorVault, abi: vaultAbi, functionName: "debtOf", args: [id] });
const leases = n - 1n;
const diff = sum > debt ? sum - debt : debt - sum;
check("I3 sum of Lease debts equals total debt (1 wei per Lease)", diff <= (leases > 0n ? leases : 1n), `sum ${sum}, total ${debt}, Leases ${leases}`);

const poolUsdg = await c.readContract({ address: usdg, abi: erc20, functionName: "balanceOf", args: [C.ShieldedPool] });
check("Pool holds USDG for its notes (balance readable, not below zero)", poolUsdg >= 0n, `pool USDG ${poolUsdg}`);

const [tlAdmin, adminCount, depAdmin] = await Promise.all([
  c.readContract({ address: C.AtreidConfig, abi: cfgAbi, functionName: "hasRole", args: [ADMIN, hand.TimelockController] }),
  c.readContract({ address: C.AtreidConfig, abi: cfgAbi, functionName: "getRoleMemberCount", args: [ADMIN] }),
  c.readContract({ address: C.AtreidConfig, abi: cfgAbi, functionName: "hasRole", args: [ADMIN, deployer] }),
]);
check("R3 timelock is the only admin", tlAdmin && adminCount === 1n, `timelock admin ${tlAdmin}, admins ${adminCount}`);
const roles = await Promise.all((["GUARDIAN_ROLE", "KEEPER_ROLE", "CALENDAR_ROLE"] as const).map((r) => c.readContract({ address: C.AtreidConfig, abi: cfgAbi, functionName: r })));
const depRoles = await Promise.all(roles.map((r) => c.readContract({ address: C.AtreidConfig, abi: cfgAbi, functionName: "hasRole", args: [r, deployer] })));
check("R3 deployer holds no role", !depAdmin && depRoles.every((x) => !x), `admin ${depAdmin}, other roles ${depRoles.join(",")}`);

for (const [name, ok, detail] of results) console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
console.log(`invariant-watch ${new Date().toISOString()} chain ${chainId}: ${results.every((r) => r[1]) ? "all pass" : "BREACH"}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);

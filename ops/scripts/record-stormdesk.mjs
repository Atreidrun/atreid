// Records the StormDesk deploy (ops/deploy-ci/stormdesk.sh) in deployments/46630.addons.json from the forge broadcast.
// Usage: node record-stormdesk.mjs <repo root>. COMMIT names the source commit.
import { readFileSync, writeFileSync } from "node:fs";

const root = process.argv[2] ?? ".";
const run = JSON.parse(readFileSync(`${root}/contracts/broadcast/DeployStormDesk.s.sol/46630/runStorm-latest.json`, "utf8"));
const made = run.transactions.filter((t) => t.transactionType === "CREATE");
// The bb verifiers all share one contract name, so the order of the script decides: verifier first, then StormDesk.
if (run.transactions.length !== 2 || made.length !== 2 || made[1].contractName !== "StormDesk") throw new Error("unexpected broadcast");
const receipts = new Map(run.receipts.map((r) => [r.transactionHash.toLowerCase(), r]));
const entry = (t) => {
  const r = receipts.get(t.hash.toLowerCase());
  if (!r || r.status !== "0x1") throw new Error(`${t.contractName}: no successful receipt`);
  return { address: t.contractAddress.toLowerCase(), tx: t.hash, block: Number(BigInt(r.blockNumber)), gasUsed: Number(BigInt(r.gasUsed)) };
};
const out = { StormVerifier: entry(made[0]), StormDesk: entry(made[1]) };

const path = `${root}/deployments/46630.addons.json`;
const d = JSON.parse(readFileSync(path, "utf8"));
d.stormMarket = {
  note: "Storm Market (docs/20 section 2). Testnet only, no owner, role or upgrade path; no core contract changed.",
  commit: process.env.COMMIT ?? "unknown",
  deployedAt: new Date().toISOString(),
  feeUsdg: "500000",
  stormVkHash: "0x" + readFileSync(`${root}/packages/circuits/vk/storm.vk_hash`).toString("hex"),
  contracts: out,
};
for (const [name, c] of Object.entries(out)) d.contracts[name] = { ...c, addon: "stormMarket" };
writeFileSync(path, JSON.stringify(d, null, 2) + "\n");
console.log("recorded", out.StormVerifier.address, out.StormDesk.address);

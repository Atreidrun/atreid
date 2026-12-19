// Records the Fleet, TreatyDesk and HerdGuard deploy (ops/deploy-ci/fleet.sh) in deployments/46630.addons.json from the
// forge broadcast. Usage: node record-fleet.mjs <repo root>. COMMIT names the source commit.
import { readFileSync, writeFileSync } from "node:fs";

const root = process.argv[2] ?? ".";
const run = JSON.parse(readFileSync(`${root}/contracts/broadcast/DeployFleetLayer.s.sol/46630/runFleet-latest.json`, "utf8"));
// The bb verifiers share one contract name, so the order of the script decides.
const order = ["TreatyVerifier", "HerdVerifier", "Fleet", "TreatyDesk", "HerdGuard"];
const made = run.transactions.filter((t) => t.transactionType === "CREATE");
if (run.transactions.length !== order.length || made.length !== order.length || order.slice(2).some((n, i) => made[i + 2].contractName !== n)) throw new Error("unexpected broadcast");
const receipts = new Map(run.receipts.map((r) => [r.transactionHash.toLowerCase(), r]));
const entry = (t) => {
  const r = receipts.get(t.hash.toLowerCase());
  if (!r || r.status !== "0x1") throw new Error(`${t.contractName}: no successful receipt`);
  return { address: t.contractAddress.toLowerCase(), tx: t.hash, block: Number(BigInt(r.blockNumber)), gasUsed: Number(BigInt(r.gasUsed)) };
};
const out = Object.fromEntries(order.map((n, i) => [n, entry(made[i])]));
const vk = (c) => "0x" + readFileSync(`${root}/packages/circuits/vk/${c}.vk_hash`).toString("hex");

const path = `${root}/deployments/46630.addons.json`;
const d = JSON.parse(readFileSync(path, "utf8"));
d.fleetLayer = {
  note: "Evolving Fleet, Machine Treaties and Herd Immunity (docs/21). Testnet only, no owner, role or upgrade path; no core contract changed.",
  commit: process.env.COMMIT ?? "unknown",
  deployedAt: new Date().toISOString(),
  maxBondUsdg: "100000000",
  treatyVkHash: vk("treaty"),
  herdVkHash: vk("herd"),
  contracts: out,
};
for (const [name, c] of Object.entries(out)) d.contracts[name] = { ...c, addon: "fleetLayer" };
writeFileSync(path, JSON.stringify(d, null, 2) + "\n");
console.log("recorded", order.map((n) => `${n} ${out[n].address}`).join(", "));

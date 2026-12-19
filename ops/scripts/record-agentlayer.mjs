// Records the agent layer deploy (ops/deploy-ci/agentlayer.sh) in deployments/46630.addons.json from the forge
// broadcast, and prints the ADDONS_JSON entries the services need. Usage: node record-agentlayer.mjs <repo root>
import { readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";

const root = process.argv[2] ?? ".";
const run = JSON.parse(readFileSync(`${root}/contracts/broadcast/DeployAgentLayer.s.sol/46630/run-latest.json`, "utf8"));
const NAMES = { HonkVerifier: "HandshakeVerifier" };
const WANT = ["AgentRegistry", "CutEnforcer", "HandshakeRoster", "HandshakeVerifier", "HandshakeGate", "Logbook", "StandingOrders", "PilotDesk"];
const receipts = new Map(run.receipts.map((r) => [r.transactionHash.toLowerCase(), r]));
const out = {};
for (const t of run.transactions) {
  if (t.transactionType !== "CREATE" || !t.contractName) continue;
  const name = NAMES[t.contractName] ?? t.contractName;
  if (!WANT.includes(name)) continue;
  const r = receipts.get(t.hash.toLowerCase());
  if (!r || r.status !== "0x1") throw new Error(`${name}: no successful receipt`);
  out[name] = { address: t.contractAddress, tx: t.hash, block: Number(BigInt(r.blockNumber)), gasUsed: Number(BigInt(r.gasUsed)) };
}
for (const n of WANT) if (!out[n]) throw new Error(`missing ${n} in the broadcast`);

const path = `${root}/deployments/46630.addons.json`;
const d = JSON.parse(readFileSync(path, "utf8"));
const commit = execSync("git describe --always --dirty --abbrev=7", { cwd: root }).toString().trim();
d.agentLayer = {
  note: "Agent layer (docs/19, decision 2026-12-15): Universal Cut, Harbor Pilot, Standing Orders, Proof Handshake, Logbook, Bulkheads. Testnet only, separate contracts with no owner, role or upgrade path; no core contract or existing circuit changed.",
  commit,
  deployedAt: new Date().toISOString(),
  fromBlock: Math.min(...Object.values(out).map((c) => c.block)),
  handshakeVkHash: "0x" + readFileSync(`${root}/packages/circuits/vk/handshake.vk_hash`).toString("hex"),
  contracts: out,
};
// VerifyAgentLayer reads .contracts.<Name>.address, the same place as every other testnet add-on.
d.contracts ??= {};
for (const [name, c] of Object.entries(out)) d.contracts[name] = { ...c, addon: "agentLayer" };
writeFileSync(path, JSON.stringify(d, null, 2) + "\n");
const env = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.address]));
env.AgentLayerFromBlock = String(d.agentLayer.fromBlock);
console.log("AGENT_LAYER_ADDONS " + JSON.stringify(env));

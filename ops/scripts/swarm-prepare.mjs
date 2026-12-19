// Writes the private input of apps/agents/src/swarm-setup.ts: salts, blinds, treaty keys and the agents' wallet keys.
// Usage: node ops/scripts/swarm-prepare.mjs <key folder>. Keeps an existing file, because new salts would no longer
// match what is sealed onchain. Prints names only. Needs a built @atreid/sdk.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
const sdk = await import(pathToFileURL("packages/sdk/dist/index.js").href);
const { handshakeSecretOf } = await import(pathToFileURL("apps/agents/dist/helm.js").href);
const L = sdk.agentLayer, dir = process.argv[2], out = `${dir}/SWARM_46630.json`;
if (existsSync(out)) { console.log("kept", out); process.exit(0); }
const agents = ["tide-keeper", "mean-reverter", "index-weaver"].map((name) => {
  const k = readFileSync(`${dir}/${name.toUpperCase().replace("-", "_")}_OPERATOR.key`, "utf8");
  const address = k.match(/\b0x[0-9a-fA-F]{40}\b/)[0], walletKey = "0x" + k.match(/\b(?:0x)?([0-9a-fA-F]{64})\b/)[1];
  const { operatorKey } = JSON.parse(readFileSync(`${dir}/AGENT_${name}.json`, "utf8"));
  const strategy = `@atreid/agents strategy ${name}`, salt = randomBytes(24).toString("hex");
  // The parts these agents really run on. They are rule based, so there is no model or prompt.
  const parts = [{ kind: "tool", name: `${strategy} 2026-12` }, { kind: "tool", name: "atreid helm 2026-12" }, { kind: "data", name: "atreid price epochs 46630" }];
  return { name, address, walletKey, operatorKey, strategy, salt, genome: L.genomeHash(strategy, salt), manifest: L.manifestToJson(L.newManifest(address, parts)) };
});
const terms = { minTier: 0, maxAge: 43_200n, requireClean: true };
const key = (n) => { const a = agents.find((x) => x.name === n); return L.newTreatySide(a.address, L.handshakeKeyHash(handshakeSecretOf(BigInt(a.operatorKey))), terms).key; };
// Both sides must prove their health every UTC day, or a bond is lost. The mean reverter missed 2026-12-17.
const treaty = { a: "tide-keeper", b: "index-weaver", keyA: key("tide-keeper"), keyB: key("index-weaver"), bond: "250000", period: 86_400, periods: 7 };
writeFileSync(out, JSON.stringify({ fleet: { seed: "5000000", ceiling: "60000000" }, agents, treaty }));
console.log("wrote", out, agents.map((a) => `${a.name} ${a.address}`).join(", "));

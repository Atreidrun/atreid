// Mainnet Lantern genesis (docs/18 section 7.3, DECISIONS 2026-12-03): runs the one-time Feldman dealer in memory and
// writes each member's share straight into that member's own Railway service, as LANTERN_SHARE_SECRET. No file, log or
// terminal line ever holds a share. Only public values are written, to deployments/config/<chain>.lantern.json, which
// LanternGenesis.s.sol then registers onchain. Each Lantern node checks its share against that registration on start.
//
// Run from the repo root, logged in to Railway (railway CLI), once, before LanternGenesis.s.sol:
//   LANTERN_GENESIS_CONFIRM=yes pnpm --filter @atreid/ops exec tsx scripts/lantern-genesis-mainnet.ts \
//     --chain 4663 --project <atreid-mainnet project id> --environment production --services lantern-1,lantern-2,lantern-3,lantern-4,lantern-5 \
//     --accounts <gas address of member 1>,...,<member 5>
// --dry installs nothing and writes ops/out/lantern-genesis-dry.json instead, to rehearse the flow. --out <file> writes the
// public values to another file (used by the Railway rehearsal on a mainnet fork).
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { getAddress, keccak256, toHex, type Address } from "viem";
import { GRUMPKIN_N, mod, mul, add, eq, G, randomFieldSecret } from "../../packages/veil/src/index.js";

const arg = (k: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const dry = process.argv.includes("--dry");
const chainId = Number(arg("chain") ?? 4663);
const environment = arg("environment") ?? "production";
// Always explicit: the Railway CLI would otherwise use whatever project the current folder is linked to.
const project = arg("project");
const services = (arg("services") ?? "lantern-1,lantern-2,lantern-3,lantern-4,lantern-5").split(",");
const accounts = (arg("accounts") ?? "").split(",").filter(Boolean).map((a) => getAddress(a)) as Address[];
if (services.length !== 5 || accounts.length !== 5) throw new Error("give 5 services and 5 member gas addresses (--services, --accounts)");
if (new Set(accounts.map((a) => a.toLowerCase())).size !== 5) throw new Error("member gas addresses must differ");
if (!dry && !project) throw new Error("give --project <Railway project id of atreid-mainnet>");
if (process.env.LANTERN_GENESIS_CONFIRM !== "yes") throw new Error("set LANTERN_GENESIS_CONFIRM=yes: this creates the Lantern key for good");
// --out writes the public values elsewhere (the Railway rehearsal on a fork), never over a real genesis record.
const outArg = arg("out");
const out = outArg ? pathToFileURL(outArg) : dry ? new URL("../out/lantern-genesis-dry.json", import.meta.url) : new URL(`../../deployments/config/${chainId}.lantern.json`, import.meta.url);
if (!dry && existsSync(out)) throw new Error(`${out.pathname} exists: genesis already ran for chain ${chainId}`);

// Degree 2 polynomial: any 3 of the 5 shares open an escape, 2 can't (docs/18 section 13, Lantern 3 of 5).
const coeffs = [randomFieldSecret(), randomFieldSecret(), randomFieldSecret()];
const commitments = coeffs.map((c) => mul(c, G));
const combined = commitments[0];
const shares = [1n, 2n, 3n, 4n, 5n].map((i) => mod(coeffs[0] + coeffs[1] * i + coeffs[2] * i * i, GRUMPKIN_N));
for (let i = 0; i < coeffs.length; i++) coeffs[i] = 0n;

// Feldman check before anything leaves this process: d_i * G == C0 + i * C1 + i^2 * C2.
const pubs = shares.map((d) => mul(d, G));
pubs.forEach((P, k) => {
  const i = BigInt(k + 1);
  if (!eq(P, add(add(commitments[0], mul(i, commitments[1])), mul(i * i, commitments[2])))) throw new Error(`Feldman check failed for member ${k + 1}`);
});

let installed = 0;
try {
  for (let k = 0; k < 5; k++) {
    const secret = "0x" + shares[k].toString(16).padStart(64, "0");
    if (dry) {
      console.log(`member ${k + 1}: would set LANTERN_SHARE_SECRET and LANTERN_INDEX=${k} on ${services[k]} (${environment})`);
      continue;
    }
    // The value goes to the CLI as an argument and is never echoed: only the exit status is shown.
    const r = spawnSync("railway", ["variables", "--project", project!, "--environment", environment, "--service", services[k], "--set", `LANTERN_SHARE_SECRET=${secret}`, "--set", `LANTERN_INDEX=${k}`, "--skip-deploys"], { stdio: ["ignore", "ignore", "ignore"], shell: process.platform === "win32" });
    if (r.status !== 0) throw new Error(`could not set the share on ${services[k]} (exit ${r.status}); nothing is registered onchain yet, run again from the start`);
    installed++;
    console.log(`member ${k + 1}: share installed on ${services[k]} (${environment})`);
  }
} finally {
  for (let i = 0; i < shares.length; i++) shares[i] = 0n;
}

const destroyedAt = new Date().toISOString();
const pub = {
  combinedPubX: String(combined.x),
  combinedPubY: String(combined.y),
  members: pubs.map((P, k) => ({ account: accounts[k], shareX: String(P.x), shareY: String(P.y) })),
  feldmanCommitments: commitments.map((c) => ({ x: String(c.x), y: String(c.y) })),
};
// Evidence that ships onchain with genesis: the hash of the public values and the time the polynomial was wiped.
const evidence = keccak256(toHex(JSON.stringify({ chainId, ...pub, polynomialWipedAt: destroyedAt })));
mkdirSync(new URL(".", out), { recursive: true });
writeFileSync(out, JSON.stringify({
  note: `Public Lantern genesis values (docs/18 section 7.3). Shares went straight into ${services.join(", ")} (${environment}); no file holds them. dealerDestroyedEvidence = keccak256 of these public values plus polynomialWipedAt.`,
  ...pub, polynomialWipedAt: destroyedAt, dealerDestroyedEvidence: evidence,
}, null, 2) + "\n");
console.log(`${dry ? "dry run" : `${installed} of 5 shares installed`}; public values in ${out.pathname}`);

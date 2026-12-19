// Creates (once) an operator key per reference agent and derives each agent's Lease secret and view key
// from the reference owner's Veil key (same derivation as the SDK and apps/agents/src/bootstrap.ts).
// Writes secrets only to the key folder given as argv[2]; prints only the public operator key hashes.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { privateKeyToAccount } from "viem/accounts";
import { deriveVeilKeys, deriveLeaseKeys, VEIL_KEY_MESSAGE, mul, G, keyHash, randomFieldSecret } from "../../packages/veil/src/index.js";

const dir = process.argv[2];
const ownerKey = readFileSync(`${dir}/REFERENCE_OWNER.key`, "utf8").match(/0x[0-9a-fA-F]{64}/)![0] as `0x${string}`;
const account = privateKeyToAccount(ownerKey);
const keys = deriveVeilKeys(await account.signMessage({ message: VEIL_KEY_MESSAGE }));
const names = ["tide-keeper", "mean-reverter", "index-weaver"];
const hashes: string[] = [];
names.forEach((name, slot) => {
  const f = `${dir}/AGENT_${name}.json`;
  let op: bigint;
  if (existsSync(f)) op = BigInt(JSON.parse(readFileSync(f, "utf8")).operatorKey);
  else op = randomFieldSecret();
  const { leaseSecret, viewKey } = deriveLeaseKeys(keys, slot);
  writeFileSync(f, JSON.stringify({ slot, operatorKey: op.toString(), leaseSecret: leaseSecret.toString(), viewKey: viewKey.toString() }));
  const P = mul(op, G);
  hashes.push(keyHash(P).toString());
  console.log(`${name}: slot ${slot}, operator key hash ${keyHash(P)}`);
});
writeFileSync(`${dir}/AGENT_OPERATOR_HASHES.txt`, hashes.join(","));

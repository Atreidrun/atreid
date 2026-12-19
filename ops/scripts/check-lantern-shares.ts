// Checks that each Lantern member share secret d_i matches the public share d_i * G registered onchain.
// Reads the protected dealer output; prints only true/false per member, never a secret.
import { readFileSync } from "node:fs";
import { createPublicClient, http } from "viem";
import { mul, G } from "../../packages/veil/src/index.js";

const [file, rpc, registry] = process.argv.slice(2);
const g = JSON.parse(readFileSync(file, "utf8"));
const c = createPublicClient({ transport: http(rpc, { retryCount: 6 }) });
const abi = [{ type: "function", name: "members", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ type: "address" }, { type: "uint256" }, { type: "uint256" }] }] as const;
for (let i = 0; i < 5; i++) {
  const P = mul(BigInt(g.members[i].shareSecret), G);
  const [acct, x, y] = await c.readContract({ address: registry as `0x${string}`, abi, functionName: "members", args: [BigInt(i)] });
  console.log(`member ${i}: share matches onchain = ${P.x === x && P.y === y}, account ${acct}`);
}

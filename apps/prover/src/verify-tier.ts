#!/usr/bin/env node
// docs/06 section 6: `pnpm --filter prover verify-tier <txHash> --rpc <url>`.
// Rebuilds the tier proof public inputs from the transaction and asks the deployed verifier.
import { createPublicClient, decodeFunctionData, http, type Hex } from "viem";
import { shieldedPoolAbi, iVerifierAbi } from "@atreid/shared";

const args = process.argv.slice(2);
const tx = args[0] as Hex;
const rpc = args[args.indexOf("--rpc") + 1] ?? process.env.RPC_URL;
if (!tx || !rpc) {
  console.error("usage: verify-tier <txHash> --rpc <url>");
  process.exit(2);
}

const client = createPublicClient({ transport: http(rpc) });
const t = await client.getTransaction({ hash: tx });
const receipt = await client.getTransactionReceipt({ hash: tx });
const { functionName, args: fa } = decodeFunctionData({ abi: shieldedPoolAbi, data: t.input });
if (functionName !== "proveTier") throw new Error(`not a proveTier transaction: ${functionName}`);
const [a, targetTier, epochDay, proof] = fa as unknown as [
  { leaseId: bigint; root: bigint; nullifier: bigint; newCommitment: bigint },
  number,
  number,
  Hex,
];
const pad = (x: bigint | number) => ("0x" + BigInt(x).toString(16).padStart(64, "0")) as Hex;
// Same order as packages/circuits/tier/src/main.nr.
const publicInputs = [a.leaseId, targetTier, epochDay, a.root, a.nullifier, a.newCommitment].map(pad);

const slot = await client.readContract({
  address: t.to!,
  abi: shieldedPoolAbi,
  functionName: "verifiers",
  args: ["0x7469657200000000000000000000000000000000000000000000000000000000"],
  blockNumber: receipt.blockNumber,
});
const verifier = (slot as readonly [Hex, Hex, bigint])[0];
const ok = await client.readContract({ address: verifier, abi: iVerifierAbi, functionName: "verify", args: [proof, publicInputs], blockNumber: receipt.blockNumber });
console.log(JSON.stringify({ tx, block: String(receipt.blockNumber), leaseId: String(a.leaseId), targetTier, epochDay, verifier, valid: ok }));
process.exit(ok ? 0 : 1);

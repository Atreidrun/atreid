// Testnet rehearsal: one operator cut and restore (docs/13 section 5). Run once as a job with the reference owner
// key. Cuts the operator of the owner's Lease at SLOT (setOperator with key hash 0), waits HOLD_SECONDS so the
// running agent tries and fails to act, then sets the same operator key hash again. Env: RPC_URL, API_URL,
// PROVER_URL, PROVER_TOKEN, CONTRACTS_JSON, OWNER_KEY, OPERATOR_KEY_HASHES (three, comma separated), SLOT,
// HOLD_SECONDS. Logs no secrets.
import { createPublicClient, createWalletClient, http, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createAtreid, httpProver } from "@atreid/sdk";
import { deriveVeilKeys, deriveLeaseKeys, VEIL_KEY_MESSAGE, leaseKeyHash } from "@atreid/veil";
import { leaseRegistryAbi } from "@atreid/shared";

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`missing ${k}`);
  return v;
};
const log = (o: Record<string, unknown>) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const C = JSON.parse(env("CONTRACTS_JSON")) as Record<string, Address>;
const addresses = {
  pool: C.ShieldedPool, risk: C.RiskEngine, epochs: C.PriceEpochs, vault: C.AnchorVault, credit: C.CreditRegistry,
  leases: C.LeaseRegistry, settler: C.BatchSettler,
};
const rpc = env("RPC_URL");
const account = privateKeyToAccount(env("OWNER_KEY") as Hex);
const client = createPublicClient({ transport: http(rpc, { retryCount: 6 }) });
const wallet = createWalletClient({ account, transport: http(rpc, { retryCount: 6 }) });
const prove = httpProver(env("PROVER_URL"), env("PROVER_TOKEN"));
const atreid = createAtreid({ chainId: 46630, rpcUrl: rpc, apiUrl: env("API_URL"), prove, addresses });
const slot = Number(env("SLOT"));
const restoreHash = BigInt(env("OPERATOR_KEY_HASHES").split(",")[slot].trim());
const hold = Number(process.env.HOLD_SECONDS ?? 600) * 1000;

const keys = deriveVeilKeys(await wallet.signMessage({ account, message: VEIL_KEY_MESSAGE }));
const { leaseSecret, viewKey } = deriveLeaseKeys(keys, slot);
const lkh = leaseKeyHash(leaseSecret);
const n = (await client.readContract({ address: addresses.leases, abi: leaseRegistryAbi, functionName: "nextLeaseId" })) as bigint;
let leaseId: bigint | undefined;
for (let id = 1n; id < n; id++) {
  const l = (await client.readContract({ address: addresses.leases, abi: leaseRegistryAbi, functionName: "lease", args: [id] })) as { leaseKeyHash: bigint };
  if (l.leaseKeyHash === lkh) leaseId = id;
}
if (leaseId === undefined) throw new Error(`no Lease at slot ${slot}`);
log({ owner: account.address, slot, leaseId, step: "Lease found" });

// The agent may spend the same note at the same moment; on a clash read the chain again and retry.
async function change(hash: bigint, label: string) {
  for (let i = 0; i < 6; i++) {
    try {
      const acc = await atreid.veil.fromKeys({ leaseId: leaseId!, signerSecret: keys.spendingKey, role: 0, leaseSecret, viewKey });
      await acc.status();
      const tx = await acc.setOperator(wallet as never, hash);
      const r = await client.waitForTransactionReceipt({ hash: tx, timeout: 180_000 });
      if (r.status !== "success") throw new Error(`reverted ${tx}`);
      log({ leaseId, step: label, tx, block: r.blockNumber });
      return;
    } catch (e) {
      log({ leaseId, step: `${label} retry`, attempt: i + 1, error: String((e as Error).message ?? e).split("\n")[0] });
      await sleep(20_000);
    }
  }
  throw new Error(`${label} failed`);
}

await change(0n, "operator cut");
log({ step: "holding", seconds: hold / 1000 });
await sleep(hold);
await change(restoreHash, "operator restored");
log({ step: "OPERATOR CUT DONE" });

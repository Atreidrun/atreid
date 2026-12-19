// Bootstrap for the reference agents: three on testnet (docs/13 section 5), one on mainnet (Tide Keeper, docs/13
// section 8). Run once as a job; safe to run again: a Lease slot already used is not opened again, a funded note is
// not funded again, the testnet router top-up only tops up to its target. Env: CHAIN_ID (46630 or 4663, checked
// against the RPC), LEASES (how many reference Leases, default 3; 1 on mainnet), RPC_URL, API_URL, PROVER_URL,
// PROVER_TOKEN, CONTRACTS_JSON (deployments map), DEPLOY_BLOCK, OWNER_KEY (reference owner EVM key, job only),
// OPERATOR_KEY_HASHES (one per Lease, comma separated), FUND_EACH (USDG raw), and on testnet ROUTER and
// ROUTER_TARGET (USDG raw) for the MOCK_ router. Logs no secrets.
import { createPublicClient, createWalletClient, http, erc20Abi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createAtreid, httpProver, openLease, nextLeaseSlot, atreidChain } from "@atreid/sdk";
import { deriveVeilKeys, deriveLeaseKeys, VEIL_KEY_MESSAGE, leaseKeyHash } from "@atreid/veil";
import { leaseRegistryAbi } from "@atreid/shared";

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`missing ${k}`);
  return v;
};
const log = (o: Record<string, unknown>) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }, (_, v) => (typeof v === "bigint" ? v.toString() : v)));

const C = JSON.parse(env("CONTRACTS_JSON")) as Record<string, Address>;
const addresses = {
  pool: C.ShieldedPool, risk: C.RiskEngine, epochs: C.PriceEpochs, vault: C.AnchorVault, credit: C.CreditRegistry,
  leases: C.LeaseRegistry, settler: C.BatchSettler,
};
const rpc = env("RPC_URL");
const chainId = Number(process.env.CHAIN_ID ?? 46630);
if (chainId !== 46630 && chainId !== 4663) throw new Error(`CHAIN_ID ${chainId} is neither testnet (46630) nor mainnet (4663)`);
const account = privateKeyToAccount(env("OWNER_KEY") as Hex);
const client = createPublicClient({ transport: http(rpc, { retryCount: 6 }) });
if ((await client.getChainId()) !== chainId) throw new Error(`RPC_URL is not chain ${chainId}`);
const wallet = createWalletClient({ account, chain: atreidChain(chainId, rpc), transport: http(rpc, { retryCount: 6 }) });
const prove = httpProver(env("PROVER_URL"), env("PROVER_TOKEN"));
const atreid = createAtreid({ chainId, rpcUrl: rpc, apiUrl: env("API_URL"), prove, addresses });
const leases = Number(process.env.LEASES ?? (chainId === 4663 ? 1 : 3));
const opHashes = env("OPERATOR_KEY_HASHES").split(",").map((x) => BigInt(x.trim()));
if (!(leases >= 1 && leases <= 3) || opHashes.length < leases) throw new Error(`LEASES ${leases} needs as many OPERATOR_KEY_HASHES (at most 3 Leases per owner)`);
const fundEach = BigInt(env("FUND_EACH"));
const fromBlock = BigInt(env("DEPLOY_BLOCK"));
const usdg = (await client.readContract({ address: addresses.risk, abi: [{ type: "function", name: "usdg", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] }] as const, functionName: "usdg" })) as Address;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const wait = (hash: Hex) => client.waitForTransactionReceipt({ hash, timeout: 180_000 });

const keys = deriveVeilKeys(await wallet.signMessage({ account, message: VEIL_KEY_MESSAGE }));
log({ owner: account.address, step: "veil keys derived" });

// Lease id of an owner slot, if it was opened before.
async function leaseOfSlot(slot: number): Promise<bigint | undefined> {
  const lkh = leaseKeyHash(deriveLeaseKeys(keys, slot).leaseSecret);
  const n = (await client.readContract({ address: addresses.leases, abi: leaseRegistryAbi, functionName: "nextLeaseId" })) as bigint;
  for (let id = 1n; id < n; id++) {
    const l = (await client.readContract({ address: addresses.leases, abi: leaseRegistryAbi, functionName: "lease", args: [id] })) as { leaseKeyHash: bigint };
    if (l.leaseKeyHash === lkh) return id;
  }
  return undefined;
}

for (let slot = 0; slot < leases; slot++) {
  let id = await leaseOfSlot(slot);
  if (id === undefined) {
    if ((await nextLeaseSlot(client as never, addresses.leases, keys, fromBlock)) !== slot) throw new Error(`slot order differs at ${slot}`);
    const r = await openLease({ client: client as never, wallet: wallet as never, prove, keys, operatorKeyHash: opHashes[slot], addresses: { pool: addresses.pool, leases: addresses.leases, lantern: C.LanternRegistry }, fromBlock });
    await wait(r.tx);
    id = r.leaseId;
    log({ slot, leaseId: id, step: "opened", tx: r.tx });
  } else log({ slot, leaseId: id, step: "already open" });

  // The new note shows up once the indexer and the API have it.
  const { leaseSecret, viewKey } = deriveLeaseKeys(keys, slot);
  let acc;
  for (let i = 0; i < 40; i++) {
    try {
      acc = await atreid.veil.fromKeys({ leaseId: id, signerSecret: keys.spendingKey, role: 0, leaseSecret, viewKey });
      await acc.status();
      break;
    } catch {
      acc = undefined;
      await sleep(15_000);
    }
  }
  if (!acc) throw new Error(`note for Lease ${id} not found through the API`);
  const st = await acc.status();
  if (st.balances[0] > 0n) {
    log({ leaseId: id, step: "already funded", usdg: st.balances[0] });
    continue;
  }
  await wait(await wallet.writeContract({ address: usdg, abi: erc20Abi, functionName: "approve", args: [addresses.pool, fundEach] }));
  const tx = await acc.fund(wallet as never, fundEach);
  await wait(tx);
  log({ leaseId: id, step: "funded", usdg: fundEach, tx });
}

// Testnet only: the MOCK_ router pays sells from its own testnet USDG. Mainnet swaps go through Uniswap.
if (chainId === 46630) {
  const router = env("ROUTER") as Address;
  const target = BigInt(env("ROUTER_TARGET"));
  const have = (await client.readContract({ address: usdg, abi: erc20Abi, functionName: "balanceOf", args: [router] })) as bigint;
  if (have < target) {
    const tx = await wallet.writeContract({ address: usdg, abi: erc20Abi, functionName: "transfer", args: [router, target - have] });
    await wait(tx);
    log({ step: "router topped up", usdg: target - have, tx });
  } else log({ step: "router has enough", usdg: have });
}
log({ step: "BOOTSTRAP DONE" });

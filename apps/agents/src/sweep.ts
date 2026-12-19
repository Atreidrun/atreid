// One-off testnet job: move a service wallet's spare ETH to another service wallet (for example the deployer's
// leftover gas to the keeper). Env: RPC_URL, SWEEP_PK (never logged), SWEEP_TO, SWEEP_KEEP_WEI. Refuses mainnet.
import { createPublicClient, createWalletClient, http, formatEther, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { atreidChain } from "@atreid/sdk";

const rpc = process.env.RPC_URL!;
const account = privateKeyToAccount(process.env.SWEEP_PK as Hex);
const to = process.env.SWEEP_TO as Address;
const keep = BigInt(process.env.SWEEP_KEEP_WEI ?? "0");
const pub = createPublicClient({ transport: http(rpc) });
const wallet = createWalletClient({ account, chain: atreidChain(Number(process.env.CHAIN_ID ?? 46630), rpc), transport: http(rpc) });

const chain = await pub.getChainId();
if (chain !== 46630) throw new Error(`refused: chain ${chain} is not testnet`);
const bal = await pub.getBalance({ address: account.address });
const gasPrice = await pub.getGasPrice();
const fee = gasPrice * 2n * 100_000n; // generous: Arbitrum L1 data fee is folded into gas
const value = bal - keep - fee;
console.log(JSON.stringify({ from: account.address, to, balance: formatEther(bal), toBalanceBefore: formatEther(await pub.getBalance({ address: to })) }));
if (value <= 0n) {
  console.log(JSON.stringify({ sent: false, reason: "nothing spare" }));
} else {
  const hash = await wallet.sendTransaction({ to, value });
  await pub.waitForTransactionReceipt({ hash });
  console.log(JSON.stringify({ sent: formatEther(value), tx: hash, toBalanceAfter: formatEther(await pub.getBalance({ address: to })) }));
}
setInterval(() => {}, 1 << 30); // stay idle so Railway does not restart the job

// Testnet rehearsal of the lender flows the web app sends (components/lender.ts): exact approval, AnchorVault.deposit,
// AnchorVault.withdraw, and ShieldedPool.shieldDeposit with a Veil-derived salt, then finds the note again from the
// public ShieldedDeposit event exactly as the browser does. Env: RPC_URL, LENDER_PK (never logged), CONTRACTS_JSON,
// DEPLOY_BLOCK, AMOUNT (USDG base units). Refuses mainnet.
import { createPublicClient, createWalletClient, erc20Abi, http, parseAbiItem, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { atreidChain } from "@atreid/sdk";
import { anchorVaultAbi, shieldedPoolAbi } from "@atreid/shared";
import { deriveVeilKeys, lenderCommitment, lenderNullifier, poseidon2, mod, FR, VEIL_KEY_MESSAGE } from "@atreid/veil";

const rpc = process.env.RPC_URL!;
const A = JSON.parse(process.env.CONTRACTS_JSON!) as Record<string, Address>;
const account = privateKeyToAccount(process.env.LENDER_PK as Hex);
const pub = createPublicClient({ transport: http(rpc) });
const wallet = createWalletClient({ account, chain: atreidChain(Number(process.env.CHAIN_ID ?? 46630), rpc), transport: http(rpc) });
const amount = BigInt(process.env.AMOUNT ?? "1000000");
const log = (o: object) => console.log(JSON.stringify({ check: "lender", ...o }, (_, v) => (typeof v === "bigint" ? v.toString() : v)));

const send = async (address: Address, abi: unknown, functionName: string, args: unknown[]) => {
  const hash = await wallet.writeContract({ address, abi: abi as never, functionName: functionName as never, args: args as never });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${functionName} failed ${hash}`);
  return { hash, block: r.blockNumber };
};
const approveExact = async (usdg: Address, spender: Address, amt: bigint) => {
  const al = await pub.readContract({ address: usdg, abi: erc20Abi, functionName: "allowance", args: [account.address, spender] });
  if (al < amt) log({ step: "approve", spender, ...(await send(usdg, erc20Abi, "approve", [spender, amt])) });
};

if ((await pub.getChainId()) !== 46630) throw new Error("refused: not testnet");
const usdg = (await pub.readContract({ address: A.AnchorVault, abi: anchorVaultAbi, functionName: "asset" })) as Address;
const bal = await pub.readContract({ address: usdg, abi: erc20Abi, functionName: "balanceOf", args: [account.address] });
log({ step: "start", lender: account.address, usdg: bal });
if (bal < amount * 2n) throw new Error("not enough testnet USDG for the check");

// 1. Public deposit and partial withdrawal.
await approveExact(usdg, A.AnchorVault, amount);
log({ step: "deposit", ...(await send(A.AnchorVault, anchorVaultAbi, "deposit", [amount, account.address])) });
const maxW = (await pub.readContract({ address: A.AnchorVault, abi: anchorVaultAbi, functionName: "maxWithdraw", args: [account.address] })) as bigint;
log({ step: "position", maxWithdraw: maxW });
log({ step: "withdraw", ...(await send(A.AnchorVault, anchorVaultAbi, "withdraw", [amount / 2n, account.address, account.address])) });

// 2. Shielded deposit with the browser's salt scheme, then find the note from the public event.
const keys = deriveVeilKeys(await wallet.signMessage({ message: VEIL_KEY_MESSAGE }));
const ev = parseAbiItem("event ShieldedDeposit(uint256 amount, uint256 shares, uint256 commitment)");
const head = await pub.getBlockNumber();
const from = BigInt(process.env.DEPLOY_BLOCK ?? "0");
const past = [];
for (let b = from; b <= head; b += 5_000_000n) past.push(...(await pub.getLogs({ address: A.ShieldedPool, event: ev, fromBlock: b, toBlock: b + 4_999_999n > head ? head : b + 4_999_999n })));
const salt = (i: number) => mod(poseidon2([keys.spendingKey, 303n, BigInt(i)]), FR);
let next = 0;
for (let i = 0; i < 64; i++) if (past.some((l) => lenderCommitment({ kind: 2, ownerKeyHash: keys.ownerKeyHash, shares: l.args.shares!, salt: salt(i) }) === l.args.commitment)) next = i + 1;
await approveExact(usdg, A.ShieldedPool, amount);
const sd = await send(A.ShieldedPool, shieldedPoolAbi, "shieldDeposit", [amount, keys.ownerKeyHash, salt(next), "0x"]);
const mine = (await pub.getLogs({ address: A.ShieldedPool, event: ev, fromBlock: sd.block, toBlock: sd.block })).find((l) => l.transactionHash === sd.hash)!;
const found = lenderCommitment({ kind: 2, ownerKeyHash: keys.ownerKeyHash, shares: mine.args.shares!, salt: salt(next) }) === mine.args.commitment;
const spent = await pub.readContract({ address: A.ShieldedPool, abi: shieldedPoolAbi, functionName: "nullifierUsed", args: [lenderNullifier(keys.spendingKey, salt(next))] });
log({ step: "shieldDeposit", hash: sd.hash, noteIndex: next, shares: mine.args.shares, foundFromEvent: found, spent });
log({ step: "done", ok: found && !spent });
setInterval(() => {}, 1 << 30);

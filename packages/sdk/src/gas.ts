// Gas with headroom. Estimates run against the latest block; a vault call that lands one block later can do more work
// (AnchorVault.accrue runs the interest loop once time has moved), so an exact estimate can run out of gas. Found on
// testnet: a withdraw right after a deposit used its whole 101,371 gas limit and reverted.
import type { PublicClient, WalletClient, Abi, Address, Hex, Chain } from "viem";
import { chainFor } from "./net.js";

export const gasWithHeadroom = (estimate: bigint) => (estimate * 13n) / 10n + 30_000n;

/** Estimates, adds headroom and sends. The chain is always set, so a wallet on another network is refused. */
export async function writeWithHeadroom(
  pub: PublicClient,
  wallet: WalletClient,
  req: { address: Address; abi: Abi | readonly unknown[]; functionName: string; args: readonly unknown[]; chain?: Chain },
): Promise<Hex> {
  const account = wallet.account!;
  const chain = req.chain ?? (await chainFor(pub, wallet));
  const est = await pub.estimateContractGas({ address: req.address, abi: req.abi as Abi, functionName: req.functionName as never, args: req.args as never, account });
  return wallet.writeContract({ address: req.address, abi: req.abi as Abi, functionName: req.functionName as never, args: req.args as never, chain, account, gas: gasWithHeadroom(est) });
}

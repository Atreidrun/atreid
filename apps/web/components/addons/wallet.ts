"use client";
// Wallet helper for the add-on panels. Always sends with an explicit chain (never chain: null), so a wallet that
// switched networks after connecting gets a chain mismatch error instead of sending to the wrong chain.
// Approvals are exact, every send waits for its receipt, and a revert is reported as a failure.
import { createPublicClient, createWalletClient, custom, defineChain, erc20Abi, http, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { CHAIN_NAMES as NAMES, chainInfo } from "@atreid/shared";

type Eth = { request(a: { method: string; params?: unknown[] }): Promise<unknown>; on?: (e: string, f: () => void) => void; removeListener?: (e: string, f: () => void) => void };
export type AddonCfg = { chainId: number; rpcUrl: string; explorer: string; usdg: Address };
export type AddonSession = { wc: WalletClient; pc: PublicClient; account: Address; cfg: AddonCfg };

const ETH = { name: "Ether", symbol: "ETH", decimals: 18 };
const chainOf = (cfg: AddonCfg) =>
  defineChain({ id: cfg.chainId, name: NAMES[cfg.chainId] ?? `Chain ${cfg.chainId}`, nativeCurrency: chainInfo(cfg.chainId)?.nativeCurrency ?? ETH, rpcUrls: { default: { http: [cfg.rpcUrl] } } });

export const eth = () => (window as unknown as { ethereum?: Eth }).ethereum;

export async function connectAddon(cfg: AddonCfg): Promise<AddonSession> {
  const e = eth();
  if (!e) throw new Error("No browser wallet found. Install one to continue.");
  const [account] = (await e.request({ method: "eth_requestAccounts" })) as Address[];
  if (!account) throw new Error("The wallet returned no account.");
  const want = `0x${cfg.chainId.toString(16)}`;
  if (((await e.request({ method: "eth_chainId" })) as string).toLowerCase() !== want) {
    try {
      await e.request({ method: "wallet_switchEthereumChain", params: [{ chainId: want }] });
    } catch (err) {
      if ((err as { code?: number }).code !== 4902) throw new Error(`Switch your wallet to ${NAMES[cfg.chainId] ?? `chain ${cfg.chainId}`}.`);
      await e.request({ method: "wallet_addEthereumChain", params: [{ chainId: want, chainName: NAMES[cfg.chainId], rpcUrls: [cfg.rpcUrl], nativeCurrency: chainInfo(cfg.chainId)?.nativeCurrency ?? ETH, blockExplorerUrls: [cfg.explorer] }] });
    }
  }
  const chain = chainOf(cfg);
  return {
    wc: createWalletClient({ account, chain, transport: custom(e) }),
    pc: createPublicClient({ chain, transport: http(cfg.rpcUrl) }) as PublicClient,
    account,
    cfg,
  };
}

/** Calls back when the wallet changes account or network, so panels drop their session. */
export function onWalletChange(f: () => void): () => void {
  const e = eth();
  e?.on?.("accountsChanged", f);
  e?.on?.("chainChanged", f);
  return () => {
    e?.removeListener?.("accountsChanged", f);
    e?.removeListener?.("chainChanged", f);
  };
}

export async function sendTx(s: AddonSession, address: Address, abi: unknown, functionName: string, args: unknown[], onSent?: (h: Hex) => void): Promise<Hex> {
  // Simulate first: a call that would revert stops here with the contract's reason, before the wallet opens.
  const { request } = await s.pc.simulateContract({ address, abi: abi as never, functionName: functionName as never, args: args as never, account: s.account });
  const est = await s.pc.estimateContractGas({ address, abi: abi as never, functionName: functionName as never, args: args as never, account: s.account });
  const hash = await s.wc.writeContract({ ...(request as object), chain: chainOf(s.cfg), account: s.account, gas: (est * 13n) / 10n } as never);
  onSent?.(hash);
  const r = await s.pc.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error("The transaction failed onchain. Nothing changed. Check the amounts and try again.");
  return hash;
}

/** Approves exactly `amount` USDG to `spender` when the allowance is short. */
export async function approveExact(s: AddonSession, spender: Address, amount: bigint, onSent?: (h: Hex) => void) {
  const have = (await s.pc.readContract({ address: s.cfg.usdg, abi: erc20Abi, functionName: "allowance", args: [s.account, spender] })) as bigint;
  if (have >= amount) return;
  await sendTx(s, s.cfg.usdg, erc20Abi, "approve", [spender, amount], onSent);
}

export async function usdgBalance(s: AddonSession): Promise<bigint> {
  return (await s.pc.readContract({ address: s.cfg.usdg, abi: erc20Abi, functionName: "balanceOf", args: [s.account] })) as bigint;
}

/** A short plain sentence for an error, never a raw stack. */
export function plainError(e: unknown): string {
  const m = String((e as { shortMessage?: string })?.shortMessage ?? (e as Error)?.message ?? e);
  if (/User rejected|denied/i.test(m)) return "You rejected the request in your wallet. Nothing was sent.";
  if (/chain/i.test(m) && /mismatch|does not match/i.test(m)) return "Your wallet is on another network. Switch to the network shown here and try again.";
  if (/InsufficientLiquidity|liquidity/i.test(m)) return "The Anchor Vault has too little free cash right now. Try a smaller amount or wait for agents to repay.";
  if (/exceeds balance|insufficient funds/i.test(m)) return "Your wallet doesn't hold enough for this. Lower the amount or add funds.";
  const reason = m.match(/reverted with the following reason:\s*(.+)/)?.[1] ?? m.match(/Error: ([A-Za-z]+\(.*?\))/)?.[1];
  return reason ? `The contract refused it: ${reason.slice(0, 120)}. Nothing was sent.` : `${m.split("\n")[0].slice(0, 160)}`;
}

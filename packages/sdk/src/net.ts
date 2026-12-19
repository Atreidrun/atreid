// Chain objects for viem built from the Atreid config. Every write passes one, so viem checks that the wallet is on the
// right network before it signs (a wallet that switched networks would otherwise send to the same address elsewhere).
import { defineChain, type Chain, type PublicClient } from "viem";
import { CHAIN_NAMES, EXPLORER_URLS, chainInfo } from "@atreid/shared";

/** Robinhood Chain names and explorers, from the one list in @atreid/shared (chains.ts). */
export { CHAIN_NAMES, EXPLORER_URLS };

export function atreidChain(chainId: number, rpcUrl = ""): Chain {
  const explorer = EXPLORER_URLS[chainId];
  return defineChain({
    id: chainId,
    name: CHAIN_NAMES[chainId] ?? `Chain ${chainId}`,
    nativeCurrency: chainInfo(chainId)?.nativeCurrency ?? { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: rpcUrl ? [rpcUrl] : [] } },
    ...(explorer ? { blockExplorers: { default: { name: "Explorer", url: explorer } } } : {}),
  });
}

const fromRpc = new WeakMap<object, Promise<Chain>>();

/**
 * The chain a write must land on: the wallet client's own chain, else the public client's, else the chain its RPC
 * reports. Never null, so viem always compares it with the wallet's current network.
 */
export function chainFor(pub: PublicClient, wallet: { chain?: Chain | undefined }): Promise<Chain> {
  if (wallet.chain) return Promise.resolve(wallet.chain);
  if (pub.chain) return Promise.resolve(pub.chain);
  let c = fromRpc.get(pub);
  if (!c) {
    c = pub.getChainId().then((id) => atreidChain(id));
    fromRpc.set(pub, c);
  }
  return c;
}

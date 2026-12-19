// Robinhood Chain network facts: one source for the SDK, the web app and the wallet prompts.
// Chain IDs read from the public RPCs with `cast chain-id` (4663 on 2026-12-14, 46630 on 2026-11-29); the mainnet
// explorer is the one Robinhood's docs name (checked 2026-12-12). Gas is paid in ETH on both networks.
export type ChainInfo = {
  id: number;
  name: string;
  /** Public endpoint. Rate limited: services use their own RPC_URL. */
  publicRpc: string;
  explorer: string;
  nativeCurrency: { name: string; symbol: string; decimals: number };
  testnet: boolean;
};

const ETH = { name: "Ether", symbol: "ETH", decimals: 18 } as const;

export const ROBINHOOD_CHAINS: Record<4663 | 46630, ChainInfo> = {
  4663: { id: 4663, name: "Robinhood Chain", publicRpc: "https://rpc.mainnet.chain.robinhood.com", explorer: "https://robinhoodchain.blockscout.com", nativeCurrency: ETH, testnet: false },
  46630: { id: 46630, name: "Robinhood Chain Testnet", publicRpc: "https://rpc.testnet.chain.robinhood.com", explorer: "https://explorer.testnet.chain.robinhood.com", nativeCurrency: ETH, testnet: true },
};

export const chainInfo = (id: number): ChainInfo | undefined => ROBINHOOD_CHAINS[id as 4663 | 46630];
export const CHAIN_NAMES: Record<number, string> = Object.fromEntries(Object.values(ROBINHOOD_CHAINS).map((c) => [c.id, c.name]));
export const EXPLORER_URLS: Record<number, string> = Object.fromEntries(Object.values(ROBINHOOD_CHAINS).map((c) => [c.id, c.explorer]));

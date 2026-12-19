// Light helpers for lender UI that render without loading viem or the Veil crypto (components/lender.ts loads on click).
import type { Address } from "viem";
import { CHAIN_NAMES, EXPLORER_URLS, type Association } from "@atreid/shared";

export type LiveCfg = { chainId: number; rpcUrl: string; contracts: Record<string, Address> };
export type LenderNote = { commitment: bigint; shares: bigint; salt: bigint; index: number; assets: bigint };

// Names and explorers come from the one Robinhood Chain list in @atreid/shared (chains.ts).
export const EXPLORERS: Record<number, string> = EXPLORER_URLS;
export const chainNameOf = (chainId: number) => CHAIN_NAMES[chainId] ?? `chain ${chainId}`;
export const explorerTx = (chainId: number, hash: string) => `${EXPLORERS[chainId] ?? ""}/tx/${hash}`;

/** Why a note cannot be unshielded yet, or the association set to use. */
export function usableSet(a: Association, commitment: bigint, now = Date.now()) {
  const c = commitment.toString();
  const sets = a.sets.filter((x) => x.leaves.includes(c));
  const active = sets.filter((x) => x.activeAt && Date.parse(x.activeAt) <= now).sort((x, y) => Date.parse(y.activeAt!) - Date.parse(x.activeAt!))[0];
  type R = { set: Association["sets"][number]; waitUntil?: undefined } | { set?: undefined; waitUntil: string | null };
  if (active) return { set: active } as R;
  const pending = sets.filter((x) => x.activeAt).sort((x, y) => Date.parse(x.activeAt!) - Date.parse(y.activeAt!))[0];
  return { waitUntil: pending ? pending.activeAt! : null } as R;
}

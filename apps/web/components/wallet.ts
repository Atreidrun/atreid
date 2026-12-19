"use client";
// One wallet state for the whole tab (docs/08: one connector). The header button and every panel read it, so connecting
// once is enough. When the wallet switches account or network, everything derived from the old one is dropped: the
// session with its viem clients, the Veil keys and every decrypted Lease. Light module: no viem, no Veil crypto.
import { useSyncExternalStore } from "react";

export type Eth = {
  request(a: { method: string; params?: unknown[] }): Promise<unknown>;
  on?(event: string, fn: (...a: unknown[]) => void): void;
};

export type WalletSnap = {
  account: `0x${string}` | null;
  chainId: number | null;
  /** Bumps on every account or network change. Work started under an older epoch is thrown away. */
  epoch: number;
};

const SERVER: WalletSnap = { account: null, chainId: null, epoch: 0 };
let snap: WalletSnap = SERVER;
const subs = new Set<() => void>();
const cache = new Map<string, unknown>();
let listening = false;

const emit = () => subs.forEach((f) => f());

export const browserWallet = (): Eth | undefined =>
  typeof window === "undefined" ? undefined : (window as unknown as { ethereum?: Eth }).ethereum;

export const walletSnap = () => snap;

export function subscribeWallet(fn: () => void) {
  subs.add(fn);
  return () => void subs.delete(fn);
}

/** The shared wallet state, for components. */
export function useWallet(): WalletSnap {
  return useSyncExternalStore(subscribeWallet, walletSnap, () => SERVER);
}

/** Records the connected account and network without dropping anything. */
export function setWallet(account: `0x${string}`, chainId: number) {
  if (snap.account?.toLowerCase() === account.toLowerCase() && snap.chainId === chainId) return;
  if (snap.account && snap.account.toLowerCase() !== account.toLowerCase()) return resetWallet({ account, chainId });
  snap = { ...snap, account, chainId };
  emit();
}

/** Drops every cached session, key and decrypted Lease, and starts a new epoch. */
export function resetWallet(next: Partial<Pick<WalletSnap, "account" | "chainId">> = {}) {
  cache.clear();
  snap = { ...snap, ...next, epoch: snap.epoch + 1 };
  emit();
}

/** Cached per epoch: the session, the Veil keys, unlocked Leases. */
export const cached = <T>(key: string): T | undefined => cache.get(key) as T | undefined;

/** Stores a value only if the wallet did not change since `epoch`; otherwise throws, so stale keys never stick. */
export function remember<T>(epoch: number, key: string, value: T): T {
  if (snap.epoch !== epoch) throw new WalletChangedError();
  cache.set(key, value);
  return value;
}

export function forget(key: string) {
  cache.delete(key);
}

export class WalletChangedError extends Error {
  constructor() {
    super("The wallet account or network changed.");
    this.name = "WalletChangedError";
  }
}

/** Throws when the wallet changed since `epoch`. */
export function assertEpoch(epoch: number) {
  if (snap.epoch !== epoch) throw new WalletChangedError();
}

/** Listens once to the injected wallet's account and network events. */
export function listenWallet(eth: Eth) {
  if (listening || !eth.on) return;
  listening = true;
  eth.on("accountsChanged", (a) => {
    const next = ((a as string[] | undefined)?.[0] ?? null) as `0x${string}` | null;
    if ((next ?? "").toLowerCase() === (snap.account ?? "").toLowerCase()) return;
    resetWallet({ account: next });
  });
  eth.on("chainChanged", (id) => {
    const next = Number(id);
    if (next === snap.chainId) return;
    resetWallet({ chainId: next });
  });
  eth.on("disconnect", () => resetWallet({ account: null }));
}

// Browser reel-in for a lapsed, revealed Lease (docs/05 section 4, docs/18 section 7.2, docs/08 section 8).
// Port of apps/prover/src/reelPlan.ts that takes the reeler's asset and repay amount and proves in this browser.
// Only public data is used: after the reveal the Lease secret and view key are onchain. The send sequence follows
// apps/keeper/src/reel.ts: exact USDG approval, eth_call simulation, then ShieldedPool.reelIn with minSeize.
import {
  BaseError, ContractFunctionRevertedError, UserRejectedRequestError, createPublicClient, createWalletClient, custom, defineChain, encodeAbiParameters, erc20Abi, http,
  type Address, type Chain, type Hex, type PublicClient, type WalletClient,
} from "viem";
import { anchorVaultAbi, leaseRegistryAbi, shieldedPoolAbi, priceEpochsAbi, actionsCopy, copy, CHAIN_NAMES, chainInfo } from "@atreid/shared";
import { readSnapshot, decodeAccount, successor, noteWitness, pathWitness, gasWithHeadroom, type Addresses, type ProveFn } from "@atreid/sdk";
import { MerkleTree, scan, accountCommitment, accountFields, accountNullifier, debtCeilingOf, paramsHashOf, mul, G, encrypt, SLOTS, type AccountNote, type Ciphertext } from "@atreid/veil";
import { reelQuote, minSeizeOf, statedDebt, type ReelInput } from "./reel";

export type ReelCfg = { chainId: number; rpcUrl: string; contracts: Record<string, Address>; explorer?: string };
type Eth = { request(a: { method: string; params?: unknown[] }): Promise<unknown> };
type CtRow = { leafIndex: number; commitment: string; ciphertext: { ephemeral: { x: string; y: string }; data: string[]; tag: string } | null; blockNumber: string };

const PAGE = 5_000;

/** The chain from the live config, always explicit: viem then refuses to send from a wallet on another network. */
export function chainOf(cfg: ReelCfg): Chain {
  return defineChain({
    id: cfg.chainId, name: CHAIN_NAMES[cfg.chainId] ?? `Chain ${cfg.chainId}`, nativeCurrency: chainInfo(cfg.chainId)?.nativeCurrency ?? { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [cfg.rpcUrl] } }, ...(cfg.explorer ? { blockExplorers: { default: { name: "Explorer", url: cfg.explorer } } } : {}),
  });
}

const addresses = (c: Record<string, Address>): Addresses => ({
  pool: c.ShieldedPool, risk: c.RiskEngine, epochs: c.PriceEpochs, vault: c.AnchorVault, credit: c.CreditRegistry, leases: c.LeaseRegistry, settler: c.BatchSettler,
});

/** Every leaf, page by page (the API returns at most 5,000 per request). */
async function allLeaves(): Promise<CtRow[]> {
  const out: CtRow[] = [];
  for (;;) {
    const page = (await (await fetch(`/api/ciphertexts?from=${out.length}&limit=${PAGE}`, { cache: "no-store" })).json()) as CtRow[];
    out.push(...page);
    if (page.length < PAGE) return out;
  }
}
const toCt = (c: NonNullable<CtRow["ciphertext"]>): Ciphertext => ({ ephemeral: { x: BigInt(c.ephemeral.x), y: BigInt(c.ephemeral.y) }, data: c.data.map(BigInt), tag: BigInt(c.tag) });

export type ReelChainState = {
  leaseId: bigint; pc: PublicClient; A: Addresses; leaseSecret: bigint; viewKey: bigint;
  note: { n: AccountNote; leafIndex: number }; tree: MerkleTree; liveDebt: bigint;
  input: ReelInput; epochId: bigint; paramsFields: bigint[]; closedAfterGrace: boolean;
};

/** Reads the revealed Lease from the chain: keys, latest unspent note, debt and the price epoch. */
export async function loadReel(cfg: ReelCfg, leaseId: bigint): Promise<ReelChainState> {
  const pc = createPublicClient({ chain: chainOf(cfg), transport: http(cfg.rpcUrl) }) as PublicClient;
  const A = addresses(cfg.contracts);
  const l = (await pc.readContract({ address: A.leases, abi: leaseRegistryAbi, functionName: "lease", args: [leaseId] })) as { status: number; revealed: boolean; leaseSecret: bigint; viewKey: bigint };
  if (l.status !== 3 || !l.revealed) throw new Error(copy.reel.errNotRevealed);
  const [liveDebt, leaves, hint, snap] = await Promise.all([
    pc.readContract({ address: A.vault, abi: anchorVaultAbi, functionName: "debtOf", args: [leaseId] }) as Promise<bigint>,
    allLeaves(),
    fetch(`/api/leases/${leaseId}/note`, { cache: "no-store" }).then((r) => (r.ok ? (r.json() as Promise<{ leafIndex: number }>) : null)).catch(() => null),
    readSnapshot(pc, A),
  ]);
  if (liveDebt === 0n) throw new Error(copy.reel.errNoDebt);
  const tree = new MerkleTree();
  for (const e of leaves) tree.insert(BigInt(e.commitment));

  // The server names the latest note; this browser checks it. Without a hint, scan every note (slower).
  const latestUnspent = async (rows: typeof leaves) => {
    let found: { n: AccountNote; leafIndex: number } | undefined;
    for (const f of scan(rows.map((e) => ({ leafIndex: e.leafIndex, commitment: BigInt(e.commitment), blockNumber: BigInt(e.blockNumber), ciphertext: toCt(e.ciphertext!) })), l.viewKey)) {
      const n = decodeAccount(f.plaintext);
      if (!n || n.leaseId !== leaseId || accountCommitment(n) !== f.commitment) continue;
      if (found && n.nonce <= found.n.nonce) continue;
      const spent = (await pc.readContract({ address: A.pool, abi: shieldedPoolAbi, functionName: "nullifierUsed", args: [accountNullifier(l.leaseSecret, n.nonce)] })) as boolean;
      if (!spent) found = { n, leafIndex: f.leafIndex };
    }
    return found;
  };
  const all = leaves.filter((e) => e.ciphertext);
  const hinted = hint && leaves[hint.leafIndex]?.ciphertext ? [leaves[hint.leafIndex]] : null;
  // The hint can be up to a minute old: after another reel-in its note is spent, so fall back to a full scan.
  const note = (hinted && (await latestUnspent(hinted))) || (await latestUnspent(all));
  if (!note) throw new Error(copy.reel.errNoNote);

  const p = snap.params;
  const f = snap.paramsFields;
  const closedAfterGrace = snap.market.closedAfterGrace;
  const input: ReelInput = {
    debt: statedDebt(liveDebt), balances: [...note.n.balances], prices: [...snap.market.prices], decimals: [...p.decimals],
    // Liquidation mode: open LT, or low tide LT once the market has been closed past the grace period (or the asset is disabled).
    ltBps: p.enabled.map((e, s) => (!e || closedAfterGrace ? p.ltClosedBps[s] : p.ltOpenBps[s])),
    bonusBps: Array.from({ length: SLOTS }, (_, s) => f[7 + s * 9 + 7] ?? 0n),
    closeFactorBps: f[2], fullCloseTensionWad: f[3], dustUsd: f[4],
  };
  return { leaseId, pc, A, leaseSecret: l.leaseSecret, viewKey: l.viewKey, note, tree, liveDebt, input, epochId: snap.epochId, paramsFields: f, closedAfterGrace };
}

export type ReelPlan = { args: readonly [Record<string, unknown>, Hex]; repay: bigint; seize: bigint; minSeize: bigint; slot: number; usdgFirst: bigint; tensionAfterWad: bigint; provingMs: number };

/** Builds the reel proof in this browser for the chosen asset and repay amount. */
export async function proveReel(st: ReelChainState, slot: number, requested: bigint, prove: ProveFn): Promise<ReelPlan> {
  const q = reelQuote(st.input, slot, requested);
  // Nothing left for a reeler once the Lease's own USDG covers the debt: request 0, as apps/prover does.
  const repayRequested = q.debt1 === 0n ? 0n : requested;
  const next = successor(st.note.n);
  next.balances = [...q.balancesAfterUsdg];
  next.balances[slot] -= q.seize;
  next.debtCeiling = debtCeilingOf(q.debt1 - q.repay);
  const path = st.tree.path(st.note.leafIndex);
  const root = st.tree.root();
  const nullifier = accountNullifier(st.leaseSecret, st.note.n.nonce);
  const seizeSlot = q.debt1 === 0n ? 1 : slot;
  const t0 = performance.now();
  const { proof } = await prove("reel", {
    lease_id: st.leaseId.toString(), root: root.toString(), nullifier: nullifier.toString(),
    remaining_commitment: accountCommitment(next).toString(), debt: st.input.debt.toString(), usdg_repaid_first: q.usdgFirst.toString(),
    repay_requested: repayRequested.toString(), repay: q.repay.toString(), seize_slot: String(seizeSlot), seize: q.seize.toString(),
    emptied: q.emptied, price_epoch: st.epochId.toString(), prices: st.input.prices.map(String), closed_after_grace: st.closedAfterGrace,
    params_hash: paramsHashOf(st.paramsFields).toString(), old: noteWitness(st.note.n), new: noteWitness(next),
    lease_secret: st.leaseSecret.toString(), ...pathWitness(path),
    params: { f: st.paramsFields.map(String) },
  });
  const provingMs = Math.round(performance.now() - t0);
  // What is left still belongs to the owner: the remaining note is encrypted to the Lease view key.
  const e = encrypt(accountFields(next), mul(st.viewKey, G));
  const ciphertext = encodeAbiParameters([{ type: "uint256[2]" }, { type: "uint256[]" }, { type: "uint256" }], [[e.ephemeral.x, e.ephemeral.y], e.data, e.tag]);
  const minSeize = minSeizeOf(q.seize);
  const args = [{
    leaseId: st.leaseId, root, nullifier, remainingCommitment: accountCommitment(next), debt: st.input.debt, usdgFirst: q.usdgFirst, repayRequested,
    repay: q.repay, seizeSlot, seize: q.seize, emptied: q.emptied, priceEpoch: st.epochId, minSeize, ciphertext,
  }, proof] as const;
  return { args, repay: q.repay, seize: q.seize, minSeize, slot, usdgFirst: q.usdgFirst, tensionAfterWad: q.tensionAfterWad, provingMs };
}

export type Wallet = { wc: WalletClient; pc: PublicClient; account: Address; chain: Chain };

/** Connects the injected wallet and puts it on the Atreid chain (switch, or add then switch). */
export async function connectWallet(cfg: ReelCfg): Promise<Wallet> {
  const eth = (window as unknown as { ethereum?: Eth }).ethereum;
  if (!eth) throw new Error(copy.reel.errNoWallet);
  const [account] = (await eth.request({ method: "eth_requestAccounts" })) as Address[];
  if (!account) throw new Error(copy.reel.errNoWallet);
  const chain = chainOf(cfg);
  const want = `0x${cfg.chainId.toString(16)}`;
  if (((await eth.request({ method: "eth_chainId" })) as string).toLowerCase() !== want) {
    try {
      await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: want }] });
    } catch (e) {
      if ((e as { code?: number }).code !== 4902) throw new Error(copy.reel.errWrongChain(chain.name));
      await eth.request({ method: "wallet_addEthereumChain", params: [{ chainId: want, chainName: chain.name, rpcUrls: [cfg.rpcUrl], nativeCurrency: chain.nativeCurrency, blockExplorerUrls: cfg.explorer ? [cfg.explorer] : [] }] });
    }
  }
  return { wc: createWalletClient({ account, chain, transport: custom(eth) }), pc: createPublicClient({ chain, transport: http(cfg.rpcUrl) }) as PublicClient, account, chain };
}

export type SendStep = { step: "approve" | "approved" | "simulate" | "sent"; hash?: Hex };

/** Exact approval of `repay` USDG, an eth_call simulation, then reelIn. Waits for each receipt. */
export async function sendReel(w: Wallet, st: ReelChainState, plan: ReelPlan, on: (s: SendStep) => void): Promise<{ hash: Hex; block: bigint }> {
  const pool = st.A.pool;
  // Before any approval: a proof for a spent note, an old root or a past price epoch would only revert, so check
  // those first and spend nothing on a stale plan.
  const a = plan.args[0] as { nullifier: bigint; root: bigint; priceEpoch: bigint };
  const [spent, known, epoch] = await Promise.all([
    w.pc.readContract({ address: pool, abi: shieldedPoolAbi, functionName: "nullifierUsed", args: [a.nullifier] }) as Promise<boolean>,
    w.pc.readContract({ address: pool, abi: shieldedPoolAbi, functionName: "isKnownRoot", args: [a.root] }) as Promise<boolean>,
    w.pc.readContract({ address: st.A.epochs, abi: priceEpochsAbi, functionName: "current" }) as Promise<bigint>,
  ]);
  if (spent || !known || epoch !== a.priceEpoch) throw new Error(actionsCopy.errors.reelStale);
  if (plan.repay > 0n) {
    const usdg = (await w.pc.readContract({ address: st.A.vault, abi: anchorVaultAbi, functionName: "asset" })) as Address;
    const [bal, allowance] = await Promise.all([
      w.pc.readContract({ address: usdg, abi: erc20Abi, functionName: "balanceOf", args: [w.account] }),
      w.pc.readContract({ address: usdg, abi: erc20Abi, functionName: "allowance", args: [w.account, pool] }),
    ]);
    if (bal < plan.repay) throw new Error(copy.reel.errBalance);
    if (allowance < plan.repay) {
      on({ step: "approve" });
      const est = await w.pc.estimateContractGas({ address: usdg, abi: erc20Abi, functionName: "approve", args: [pool, plan.repay], account: w.account });
      const h = await w.wc.writeContract({ address: usdg, abi: erc20Abi, functionName: "approve", args: [pool, plan.repay], chain: w.chain, account: w.account, gas: gasWithHeadroom(est) });
      const r = await w.pc.waitForTransactionReceipt({ hash: h });
      if (r.status !== "success") throw new Error(copy.reel.errApprove);
      on({ step: "approved", hash: h });
    }
  }
  on({ step: "simulate" });
  const call = { address: pool, abi: shieldedPoolAbi, functionName: "reelIn", args: plan.args as unknown as readonly unknown[], account: w.account } as const;
  await w.pc.simulateContract(call as never);
  const est = await w.pc.estimateContractGas(call as never);
  const hash = await w.wc.writeContract({ ...call, chain: w.chain, gas: gasWithHeadroom(est) } as never);
  on({ step: "sent", hash });
  const r = await w.pc.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw Object.assign(new Error(copy.reel.errReverted), { hash });
  return { hash, block: r.blockNumber };
}

/** Plain words for wallet and contract errors (docs/08 section 2: what happened, then what to do). */
export function reelError(e: unknown): string {
  if (e instanceof BaseError) {
    if (e.walk((x) => x instanceof UserRejectedRequestError || (x as { code?: number }).code === 4001)) return copy.reel.errRejected;
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
    const name = r instanceof ContractFunctionRevertedError ? r.data?.errorName : undefined;
    if (name && name in copy.reel.contractErrors) return copy.reel.contractErrors[name as keyof typeof copy.reel.contractErrors];
    if (name) return copy.reel.errContract(name);
    if (e.walk((x) => (x as Error).name === "ChainMismatchError")) return copy.reel.errWrongChain("the Atreid network");
    return e.shortMessage;
  }
  return e instanceof Error ? e.message.split("\n")[0].slice(0, 200) : copy.reel.errUnknown;
}

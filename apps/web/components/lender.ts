"use client";
// Live lender actions (docs/08 Anchor, docs/18 section 10). Everything runs in the browser from the lender's own wallet:
// exact approvals, public deposits and withdrawals, shielded deposits into a LenderNote and unshielding with a proof.
// The Veil key comes from one signature and stays in this tab's memory. Lender note salts are derived from that key,
// so a note can always be found again from the public deposit list: nothing to back up.
import { createPublicClient, createWalletClient, custom, erc20Abi, http, recoverMessageAddress, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { anchorVaultAbi, shieldedPoolAbi, actionsCopy, type Association } from "@atreid/shared";
import { deriveVeilKeys, lenderCommitment, lenderNullifier, MerkleTree, poseidon2, mod, FR, VEIL_KEY_MESSAGE, type VeilKeys } from "@atreid/veil";
import { gasWithHeadroom, mapError, atreidChain, fetchNoteRows, AtreidRuleError, AtreidTxError, CHAIN_NAMES, type TxPhase } from "@atreid/sdk";
import { workerProver } from "./workerProver";
import { EXPLORERS, usableSet } from "./lenderView";
import { browserWallet, cached, listenWallet, remember, setWallet, walletSnap, assertEpoch } from "./wallet";
export { explorerTx, usableSet } from "./lenderView";
export type { LiveCfg, LenderNote } from "./lenderView";

import type { LiveCfg, LenderNote } from "./lenderView";
export type Session = { wc: WalletClient; pc: PublicClient; account: Address; cfg: LiveCfg; epoch: number };
/** Progress callbacks for a flow: plain steps and transaction phases. */
export type Progress = { step(text: string): void; phase(p: TxPhase): void };

const MAX_NOTES = 64;
const E = actionsCopy.errors;
export const chainName = (id: number) => CHAIN_NAMES[id] ?? `chain ${id}`;

/**
 * Connects the browser wallet and makes sure it is on the Atreid chain (switches, or adds the chain first). Reuses the
 * tab's session while the account and network stay the same. Every client carries the chain, so a wallet that
 * switches network later is refused before it signs.
 */
export async function connect(cfg: LiveCfg): Promise<Session> {
  const eth = browserWallet();
  if (!eth) throw new AtreidRuleError("NoWallet", E.noWallet);
  listenWallet(eth);
  const hit = cached<Session>("session");
  const w = walletSnap();
  if (hit && hit.epoch === w.epoch && hit.cfg.chainId === cfg.chainId && w.chainId === cfg.chainId && w.account?.toLowerCase() === hit.account.toLowerCase()) return hit;
  let account: Address | undefined;
  try {
    [account] = (await eth.request({ method: "eth_requestAccounts" })) as Address[];
  } catch (e) {
    throw mapError(e);
  }
  if (!account) throw new AtreidRuleError("NoAccount", actionsCopy.wallet.noAccount);
  const want = `0x${cfg.chainId.toString(16)}`;
  const have = (await eth.request({ method: "eth_chainId" })) as string;
  if (have.toLowerCase() !== want) {
    try {
      await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: want }] });
    } catch (e) {
      if ((e as { code?: number }).code !== 4902) throw new AtreidRuleError("WrongChain", E.wrongNetwork(chainName(cfg.chainId)));
      await eth.request({
        method: "wallet_addEthereumChain",
        params: [{ chainId: want, chainName: chainName(cfg.chainId), rpcUrls: [cfg.rpcUrl], nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, blockExplorerUrls: EXPLORERS[cfg.chainId] ? [EXPLORERS[cfg.chainId]] : [] }],
      });
    }
    const now = (await eth.request({ method: "eth_chainId" })) as string;
    if (now.toLowerCase() !== want) throw new AtreidRuleError("WrongChain", E.wrongNetwork(chainName(cfg.chainId)));
  }
  const chain = atreidChain(cfg.chainId, cfg.rpcUrl);
  const wc = createWalletClient({ account, chain, transport: custom(eth) });
  const pc = createPublicClient({ chain, transport: http(cfg.rpcUrl) }) as PublicClient;
  setWallet(account, cfg.chainId);
  const epoch = walletSnap().epoch;
  return remember(epoch, "session", { wc, pc, account, cfg, epoch });
}

/** Sends with gas headroom on the session's chain and waits for the receipt. Throws unless it succeeded. */
async function send(s: Session, address: Address, abi: unknown, functionName: string, args: unknown[], p?: Progress): Promise<Hex> {
  let hash: Hex;
  try {
    assertEpoch(s.epoch);
    // Gas with headroom: a vault call one block after the estimate can do more work (interest accrual).
    const est = await s.pc.estimateContractGas({ address, abi: abi as never, functionName: functionName as never, args: args as never, account: s.account });
    p?.phase({ phase: "wallet" });
    hash = await s.wc.writeContract({ address, abi: abi as never, functionName: functionName as never, args: args as never, chain: s.wc.chain, account: s.account, gas: gasWithHeadroom(est) });
  } catch (e) {
    throw mapError(e);
  }
  p?.phase({ phase: "sent", hash });
  let status: "success" | "reverted";
  try {
    status = (await s.pc.waitForTransactionReceipt({ hash })).status;
  } catch {
    throw new AtreidTxError(hash, "Timeout");
  }
  if (status !== "success") throw new AtreidTxError(hash, "Reverted");
  p?.phase({ phase: "confirmed", hash });
  return hash;
}

const usdgOf = (s: Session) => s.pc.readContract({ address: s.cfg.contracts.AnchorVault, abi: anchorVaultAbi, functionName: "asset" }) as Promise<Address>;

/** Wallet USDG, what can be withdrawn now (limited by idle cash), aUSDG shares and their USDG value. */
export async function position(s: Session) {
  const usdg = await usdgOf(s);
  const v = s.cfg.contracts.AnchorVault;
  const [wallet, maxWithdraw, shares] = await Promise.all([
    s.pc.readContract({ address: usdg, abi: erc20Abi, functionName: "balanceOf", args: [s.account] }),
    s.pc.readContract({ address: v, abi: anchorVaultAbi, functionName: "maxWithdraw", args: [s.account] }) as Promise<bigint>,
    s.pc.readContract({ address: v, abi: anchorVaultAbi, functionName: "balanceOf", args: [s.account] }) as Promise<bigint>,
  ]);
  const value = shares === 0n ? 0n : ((await s.pc.readContract({ address: v, abi: anchorVaultAbi, functionName: "convertToAssets", args: [shares] })) as bigint);
  return { wallet, maxWithdraw, shares, value };
}

/** Approves exactly the amount when the allowance is short, and waits for it. Never an unlimited approval. */
export async function approveExact(s: Session, token: Address, spender: Address, amount: bigint, p?: Progress) {
  const allowance = await s.pc.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [s.account, spender] });
  if (allowance >= amount) return;
  p?.step(actionsCopy.anchor.approve);
  await send(s, token, erc20Abi, "approve", [spender, amount], p);
}

export async function deposit(s: Session, amount: bigint, p: Progress): Promise<Hex> {
  await approveExact(s, await usdgOf(s), s.cfg.contracts.AnchorVault, amount, p);
  return send(s, s.cfg.contracts.AnchorVault, anchorVaultAbi, "deposit", [amount, s.account], p);
}

export async function withdraw(s: Session, amount: bigint, p: Progress): Promise<Hex> {
  return send(s, s.cfg.contracts.AnchorVault, anchorVaultAbi, "withdraw", [amount, s.account, s.account], p);
}

/** Withdraws the whole position by shares, so interest that accrues before the transaction lands leaves no dust.
 *  Falls back to an asset withdraw when idle cash can't cover every share. */
export async function withdrawAll(s: Session, p: Progress): Promise<Hex> {
  const v = s.cfg.contracts.AnchorVault;
  const [shares, maxRedeem] = await Promise.all([
    s.pc.readContract({ address: v, abi: anchorVaultAbi, functionName: "balanceOf", args: [s.account] }) as Promise<bigint>,
    s.pc.readContract({ address: v, abi: anchorVaultAbi, functionName: "maxRedeem", args: [s.account] }) as Promise<bigint>,
  ]);
  if (shares === 0n) throw new Error(actionsCopy.anchor.nothingToWithdraw);
  if (maxRedeem >= shares) return send(s, v, anchorVaultAbi, "redeem", [shares, s.account, s.account], p);
  const max = (await s.pc.readContract({ address: v, abi: anchorVaultAbi, functionName: "maxWithdraw", args: [s.account] })) as bigint;
  return send(s, v, anchorVaultAbi, "withdraw", [max, s.account, s.account], p);
}

// ---------- shielded ----------

/** The Veil key for this wallet, from one signature, kept for this tab until the wallet changes. */
export async function veilKeys(s: Session): Promise<VeilKeys> {
  const hit = cached<VeilKeys>("keys");
  if (hit) return hit;
  let sig: Hex;
  try {
    sig = await s.wc.signMessage({ account: s.account, message: VEIL_KEY_MESSAGE });
  } catch (e) {
    throw mapError(e);
  }
  // The key must come back the same in every session. A plain account signs deterministically (RFC 6979) and
  // its 65 byte signature recovers to the account. Smart accounts and passkeys return other or randomized
  // signatures: a key from those could not find its notes again, so refuse them before anything is sent.
  const stable = sig.length === 132 && (await recoverMessageAddress({ message: VEIL_KEY_MESSAGE, signature: sig }).catch(() => null))?.toLowerCase() === s.account.toLowerCase();
  if (!stable) throw new AtreidRuleError("UnstableSignature", E.unstableSignature);
  return remember(s.epoch, "keys", deriveVeilKeys(sig));
}

/** Salt for the i-th LenderNote of this Veil key. Domain 303 keeps it apart from Lease secrets (101, 202). */
export const lenderSalt = (k: VeilKeys, i: number) => mod(poseidon2([k.spendingKey, 303n, BigInt(i)]), FR);

export async function association(after?: number): Promise<Association> {
  const r = await fetch(after === undefined ? "/api/association" : `/api/association?after=${after}`, { cache: "no-store" });
  if (!r.ok) throw new AtreidRuleError("IndexUnavailable", E.indexBehind);
  return (await r.json()) as Association;
}

/** Widest gap between the indexer and the chain head that this browser fills from the chain itself. */
const MAX_TAIL_BLOCKS = 50_000n;
const shieldedDepositEvent = shieldedPoolAbi.find((x) => x.type === "event" && x.name === "ShieldedDeposit")!;

/** Every shielded deposit: all indexed pages, then the blocks the indexer has not read yet, straight from the chain.
 *  With `strict`, refuses when that tail can't be read, so a new note never reuses a salt (two notes with one salt
 *  share a nullifier, and the second could never be withdrawn). */
async function allDeposits(s: Session, first: Association, strict: boolean): Promise<{ commitment: bigint; shares: bigint }[]> {
  const out = first.deposits.map((d) => ({ commitment: BigInt(d.commitment), shares: BigInt(d.shares) }));
  for (let next = first.next ?? null; next !== null; ) {
    const page = await association(next);
    out.push(...page.deposits.map((d) => ({ commitment: BigInt(d.commitment), shares: BigInt(d.shares) })));
    next = page.next ?? null;
  }
  const head = await s.pc.getBlockNumber();
  const from = first.indexedBlock !== undefined ? BigInt(first.indexedBlock) + 1n : undefined;
  if (from === undefined || head + 1n - from > MAX_TAIL_BLOCKS) {
    if (strict) throw new AtreidRuleError("IndexUnavailable", E.indexBehind);
    return out;
  }
  if (from <= head) {
    const logs = await s.pc.getLogs({ address: s.cfg.contracts.ShieldedPool, event: shieldedDepositEvent, fromBlock: from, toBlock: head });
    for (const l of logs) {
      const a = l.args as { shares?: bigint; commitment?: bigint };
      if (a.shares !== undefined && a.commitment !== undefined) out.push({ commitment: a.commitment, shares: a.shares });
    }
  }
  return out;
}

/** This key's notes among the public shielded deposits, with spent ones left out. */
export async function findNotes(s: Session, k: VeilKeys, a: Association, strict = false): Promise<{ notes: LenderNote[]; nextIndex: number }> {
  const salts = Array.from({ length: MAX_NOTES }, (_, i) => lenderSalt(k, i));
  const found: Omit<LenderNote, "assets">[] = [];
  const seen = new Set<bigint>();
  let nextIndex = 0;
  for (const d of await allDeposits(s, a, strict)) {
    const { shares, commitment: c } = d;
    if (seen.has(c)) continue;
    seen.add(c);
    const i = salts.findIndex((salt) => lenderCommitment({ kind: 2, ownerKeyHash: k.ownerKeyHash, shares, salt }) === c);
    if (i >= 0) { found.push({ commitment: c, shares, salt: salts[i], index: i }); nextIndex = Math.max(nextIndex, i + 1); }
  }
  const notes: LenderNote[] = [];
  for (const n of found) {
    const spent = (await s.pc.readContract({ address: s.cfg.contracts.ShieldedPool, abi: shieldedPoolAbi, functionName: "nullifierUsed", args: [lenderNullifier(k.spendingKey, n.salt)] })) as boolean;
    if (spent) continue;
    const assets = (await s.pc.readContract({ address: s.cfg.contracts.AnchorVault, abi: anchorVaultAbi, functionName: "convertToAssets", args: [n.shares] })) as bigint;
    notes.push({ ...n, assets });
  }
  return { notes, nextIndex };
}

export async function shieldDeposit(s: Session, k: VeilKeys, amount: bigint, p: Progress): Promise<Hex> {
  const { nextIndex } = await findNotes(s, k, await association(), true);
  if (nextIndex >= MAX_NOTES) throw new AtreidRuleError("NoteSlots", E.noteSlots);
  await approveExact(s, await usdgOf(s), s.cfg.contracts.ShieldedPool, amount, p);
  return send(s, s.cfg.contracts.ShieldedPool, shieldedPoolAbi, "shieldDeposit", [amount, k.ownerKeyHash, lenderSalt(k, nextIndex), "0x"], p);
}

/** Pays a whole LenderNote to `recipient` with a lender_withdraw proof built in this browser. */
export async function unshield(s: Session, k: VeilKeys, note: LenderNote, recipient: Address, p: Progress): Promise<Hex> {
  const a = await association();
  const u = usableSet(a, note.commitment);
  const set = u.set;
  if (!set) throw new AtreidRuleError("NotYet", u.waitUntil ? E.notYet(`${new Date(u.waitUntil).toISOString().slice(0, 16).replace("T", " ")} UTC`) : E.noSet);
  p.step(actionsCopy.anchor.loadingTree);
  // Every page of the tree: one call stops at 5,000 leaves and the root would be wrong past that.
  const leaves = await fetchNoteRows("", { cache: "no-store" });
  const tree = new MerkleTree();
  for (const l of leaves) tree.insert(BigInt(l.commitment));
  const idx = leaves.findIndex((l) => l.commitment === note.commitment.toString());
  if (idx < 0) throw new AtreidRuleError("NotIndexed", E.notIndexed);
  const assoc = new MerkleTree();
  for (const l of set.leaves) assoc.insert(BigInt(l));
  const ai = set.leaves.indexOf(note.commitment.toString());
  const path = tree.path(idx), q = assoc.path(ai);
  const root = tree.root(), nullifier = lenderNullifier(k.spendingKey, note.salt);
  const str = (x: bigint | number) => x.toString();
  p.phase({ phase: "proving", circuit: "lender_withdraw" });
  let proof: Hex;
  try {
    ({ proof } = await workerProver()("lender_withdraw", {
      root: str(root), nullifier: str(nullifier), recipient: str(BigInt(recipient)), shares: str(note.shares), association_root: set.root,
      owner_secret: str(k.spendingKey), salt: str(note.salt),
      siblings: path.siblings.map(str), indices: path.indices.map((i) => i === 1), assoc_siblings: q.siblings.map(str), assoc_indices: q.indices.map((i) => i === 1),
    }));
  } catch (e) {
    throw new AtreidRuleError("ProofFailed", e instanceof Error ? e.message : String(e));
  }
  return send(s, s.cfg.contracts.ShieldedPool, shieldedPoolAbi, "unshield", [root, nullifier, recipient, note.shares, BigInt(set.root), proof], p);
}

/** Guardian only: publish an association set root. It becomes usable 24 hours later. */
export async function proposeAssociationRoot(s: Session, root: string, p: Progress): Promise<Hex> {
  return send(s, s.cfg.contracts.ShieldedPool, shieldedPoolAbi, "proposeAssociationRoot", [BigInt(root)], p);
}

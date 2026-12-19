// docs/10 section 1. createAtreid() for public reads, VeilAccount for a Lease's private side.
import {
  createPublicClient, http, parseAbiItem, parseEventLogs, encodeAbiParameters,
  type Address, type Chain, type PublicClient, type WalletClient, type Hex, type TransactionReceipt,
} from "viem";
import { writeWithHeadroom } from "./gas.js";
import { atreidChain } from "./net.js";
import { fetchNoteRows } from "./pages.js";
import { shieldedPoolAbi, batchSettlerAbi, riskEngineAbi, creditRegistryAbi, debtUsd, assetValue, thetaProofWad, stormDeskAbi, type StormLevel, LeaseDetailSchema, SystemSchema, type LeaseDetail, type System } from "@atreid/shared";
import {
  type AccountNote, MerkleTree, accountCommitment, accountNullifier, leaseKeyHash, scan, encrypt, mul, G,
  pendingCommitment, pendingNullifier, debtCeilingOf, paramsHashOf, catalogueHash, type Ciphertext, type Point,
} from "@atreid/veil";
import { readSnapshot, readDebt, withInterestBuffer, repayDebtAfter, maxRepayOf, type Addresses, type Snapshot } from "./chain.js";
import { quoteTrade, quoteBorrow, liquidationRisk, actionRisk, healthBand, type TradeQuote, type BorrowQuote } from "./quote.js";
import { decodeAccount, successor, noteWitness, pathWitness, plaintext } from "./notes.js";
import { testStorms, type StormTest } from "./agentlayer/storm.js";
import { onHealthProof, onTrade, onFlow } from "./stats.js";
import { AtreidRuleError, AtreidTxError, mapError } from "./errors.js";

export type ProveFn = (circuit: string, inputs: Record<string, unknown>) => Promise<{ proof: Hex }>;

export type AtreidConfig = { chainId: number; rpcUrl: string; apiUrl: string; addresses: Addresses; proverUrl?: string; prove?: ProveFn };

/** Progress of one write, for UIs: building the proof, waiting for the wallet, sent, confirmed. */
export type TxPhase = { phase: "proving"; circuit: string } | { phase: "wallet" } | { phase: "sent"; hash: Hex } | { phase: "confirmed"; hash: Hex };

export function httpProver(url: string, token?: string): ProveFn {
  return async (circuit, inputs) => {
    const r = await fetch(`${url}/prove/${circuit}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(inputs),
    });
    if (!r.ok) throw new AtreidRuleError("ProofFailed", (await r.json()).error ?? "proof failed");
    return r.json();
  };
}

export type VeilKeys = { leaseId: bigint; signerSecret: bigint; role: 0 | 1; leaseSecret: bigint; viewKey: bigint };
export type Atreid = {
  client: PublicClient;
  system(): Promise<System>;
  lease(id: bigint): Promise<LeaseDetail>;
  snapshot(): Promise<Snapshot>;
  veil: { fromKeys(o: VeilKeys): Promise<VeilAccount> };
};

export function createAtreid(cfg: AtreidConfig): Atreid {
  const client = createPublicClient({ chain: atreidChain(cfg.chainId, cfg.rpcUrl), transport: http(cfg.rpcUrl) }) as PublicClient;
  const prove = cfg.prove ?? (cfg.proverUrl ? httpProver(cfg.proverUrl) : undefined);
  const api = async <T>(path: string, parse: (x: unknown) => T) => parse(await (await fetch(`${cfg.apiUrl}${path}`)).json());
  return {
    client,
    system: (): Promise<System> => api("/api/system", (x) => SystemSchema.parse(x)),
    lease: (id: bigint): Promise<LeaseDetail> => api(`/api/leases/${id}`, (x) => LeaseDetailSchema.parse(x)),
    snapshot: (): Promise<Snapshot> => readSnapshot(client, cfg.addresses),
    veil: {
      /** Operator or owner key (a Grumpkin secret), the Lease secret and the view key. Scans notes. */
      async fromKeys(o: VeilKeys) {
        if (!prove) throw new AtreidRuleError("NoProver", "Pass proverUrl or a prove function to send transactions.");
        const acc = new VeilAccount(cfg, client, prove, o.leaseId, o.signerSecret, o.role, o.leaseSecret, o.viewKey);
        await acc.sync();
        return acc;
      },
    },
  };
}

const tradeLockedEvent = parseAbiItem("event TradeLocked(uint64 indexed batchId, uint8 slotIn, uint8 slotOut, uint256 amountIn, uint256 minOut)");
const noteInsertedEvent = parseAbiItem("event NoteInserted(uint256 indexed leafIndex, uint256 commitment, uint256 root, bytes ciphertext)");

type Pending = { inner: AccountNote; batchId: bigint; slotIn: number; slotOut: number; amountIn: bigint; minOut: bigint; leafIndex: number };

/**
 * A Lease's private side. Every write builds its proof, sends, waits for the receipt and only then moves the local
 * note forward: a reverted or dropped transaction never leaves the account believing a state the chain does not have.
 */
export class VeilAccount {
  private tree = new MerkleTree();
  private note?: { n: AccountNote; leafIndex: number };
  private pending: Pending[] = [];
  private viewPub: Point;
  private chain: Chain;
  /** Block of the newest leaf in the local tree, where a gap fill from chain logs starts. */
  private seenBlock = 0n;
  /** Optional progress listener for UIs. */
  onPhase?: (p: TxPhase) => void;

  constructor(
    private cfg: AtreidConfig, private client: PublicClient, private prove: ProveFn,
    public leaseId: bigint, private signer: bigint, private role: 0 | 1, private leaseSecret: bigint, private viewKey: bigint,
  ) {
    this.viewPub = mul(viewKey, G);
    this.chain = atreidChain(cfg.chainId, cfg.rpcUrl);
  }

  /** Rebuilds the tree from the API (every page) and finds this Lease's latest unspent note. Keys never leave this process. */
  async sync() {
    const events = await fetchNoteRows(this.cfg.apiUrl, { cache: "no-store" });
    const tree = new MerkleTree();
    for (const e of events) tree.insert(BigInt(e.commitment));
    const parsed = events.filter((e) => e.ciphertext).map((e) => {
      const c = e.ciphertext!;
      const ct: Ciphertext = { ephemeral: { x: BigInt(c.ephemeral.x), y: BigInt(c.ephemeral.y) }, data: c.data.map(BigInt), tag: BigInt(c.tag) };
      return { leafIndex: e.leafIndex, commitment: BigInt(e.commitment), ciphertext: ct, blockNumber: BigInt(e.blockNumber) };
    });
    let best: { n: AccountNote; leafIndex: number } | undefined;
    const found = scan(parsed, this.viewKey);
    for (const f of found) {
      const n = decodeAccount(f.plaintext);
      if (!n || n.leaseId !== this.leaseId || accountCommitment(n) !== f.commitment) continue;
      const spent = await this.client.readContract({ address: this.cfg.addresses.pool, abi: shieldedPoolAbi, functionName: "nullifierUsed", args: [accountNullifier(this.leaseSecret, n.nonce)] });
      if (!spent && (!best || n.nonce > best.n.nonce)) best = { n, leafIndex: f.leafIndex };
    }
    // Pending trades: the leaf is the pending commitment and the ciphertext holds the inner note. The trade
    // terms are public in the TradeLocked event of the same block, so a restart can rebuild and claim them.
    const pending: Pending[] = [];
    for (const f of found) {
      const inner = decodeAccount(f.plaintext);
      if (!inner || inner.leaseId !== this.leaseId || accountCommitment(inner) === f.commitment) continue;
      const logs = await this.client.getLogs({ address: this.cfg.addresses.pool, event: tradeLockedEvent, fromBlock: f.blockNumber, toBlock: f.blockNumber });
      for (const l of logs) {
        const p = { inner: accountCommitment(inner), batchId: l.args.batchId!, assetIn: Number(l.args.slotIn), assetOut: Number(l.args.slotOut), amountIn: l.args.amountIn!, minOut: l.args.minOut! };
        if (pendingCommitment(p) !== f.commitment) continue;
        const spent = await this.client.readContract({ address: this.cfg.addresses.pool, abi: shieldedPoolAbi, functionName: "nullifierUsed", args: [pendingNullifier(this.leaseSecret, inner.nonce)] });
        if (!spent) pending.push({ inner, batchId: p.batchId, slotIn: p.assetIn, slotOut: p.assetOut, amountIn: p.amountIn, minOut: p.minOut, leafIndex: f.leafIndex });
      }
    }
    this.tree = tree;
    this.note = best;
    this.pending = pending;
    this.seenBlock = events.length ? BigInt(events[events.length - 1].blockNumber) : 0n;
  }

  /** True when the last claimed fill was a refund (the batch failed for that asset). */
  lastClaimRefunded = false;

  /** True while a trade waits for its batch to settle and be claimed (the Lease has no unspent note then). */
  hasPending() {
    return this.pending.length > 0;
  }

  /** Trades waiting for their batch, public terms only. */
  pendingTrades() {
    return this.pending.map((p) => ({ batchId: p.batchId, slotIn: p.slotIn, slotOut: p.slotOut, amountIn: p.amountIn, minOut: p.minOut }));
  }

  /** True when the Lease has an unspent note to act on. */
  hasNote() {
    return this.note !== undefined;
  }

  private current() {
    if (!this.note) throw new AtreidRuleError("NoNote", "No unspent note found for this Lease. Rescan or fund it first.");
    return this.note;
  }

  private ct(n: AccountNote): Hex {
    const c = encrypt(plaintext(n), this.viewPub);
    return encodeAbiParameters([{ type: "uint256[2]" }, { type: "uint256[]" }, { type: "uint256" }], [[c.ephemeral.x, c.ephemeral.y], c.data, c.tag]);
  }

  private base(old: { n: AccountNote; leafIndex: number }) {
    const root = this.tree.root();
    const path = this.tree.path(old.leafIndex);
    return {
      root, nullifier: accountNullifier(this.leaseSecret, old.n.nonce),
      w: { old: noteWitness(old.n), lease_secret: this.leaseSecret.toString(), ...pathWitness(path), signer_secret: this.signer.toString(), role: String(this.role) },
    };
  }

  async status() {
    const snap = await readSnapshot(this.client, this.cfg.addresses);
    const { debt, creditLine, deadline } = await readDebt(this.client, this.cfg.addresses, this.leaseId);
    // While a trade waits for its batch there is no unspent note: show the locked note (the amount in is on its way).
    const n = this.note?.n ?? this.pending.at(-1)?.inner ?? this.current().n;
    const r = liquidationRisk(snap.params, snap.market, n.balances, debt);
    let valueUsd = 0n;
    n.balances.forEach((b, i) => {
      if (b !== 0n && snap.market.prices[i] !== 0n) valueUsd += assetValue(b, snap.market.prices[i], snap.params.decimals[i]);
    });
    const dUsd = debtUsd(debt, snap.market.prices[0], snap.params.decimals[0]);
    return {
      balances: n.balances, debt, creditLine, deadline, tensionWad: r.tensionWad, band: healthBand(r.tensionWad), stats: n.stats,
      tide: snap.market.sessionOpen ? "high" : "low", valueUsd, equityUsd: valueUsd > dUsd ? valueUsd - dUsd : 0n, pending: this.pending.length,
    };
  }

  async quoteTrade(q: { slotIn: number; slotOut: number; amountIn: bigint; slippageBps?: bigint }): Promise<TradeQuote & { batchId: bigint }> {
    const snap = await readSnapshot(this.client, this.cfg.addresses);
    const batchId = (await this.client.readContract({ address: this.cfg.addresses.settler, abi: batchSettlerAbi, functionName: "currentBatch" })) as bigint;
    const n = this.current().n;
    return { ...quoteTrade(snap.params, snap.market, n.balances, n.debtCeiling, q.slotIn, q.slotOut, q.amountIn, q.slippageBps ?? 50n), batchId };
  }

  async quoteBorrow(amount: bigint): Promise<BorrowQuote> {
    const snap = await readSnapshot(this.client, this.cfg.addresses);
    const { debt, creditLine } = await readDebt(this.client, this.cfg.addresses, this.leaseId);
    return quoteBorrow(snap.params, snap.market, this.current().n.balances, withInterestBuffer(debt), creditLine, amount);
  }

  private async proof(circuit: string, inputs: Record<string, unknown>): Promise<Hex> {
    this.onPhase?.({ phase: "proving", circuit });
    try {
      return (await this.prove(circuit, inputs)).proof;
    } catch (e) {
      throw e instanceof AtreidRuleError ? e : new AtreidRuleError("ProofFailed", e instanceof Error ? e.message : String(e));
    }
  }

  /** Sends and waits for the receipt. Throws unless the transaction succeeded. */
  private async send(wallet: WalletClient, functionName: string, args: unknown[], to?: { address: Address; abi: readonly unknown[] }): Promise<{ hash: Hex; receipt: TransactionReceipt }> {
    let hash: Hex;
    try {
      this.onPhase?.({ phase: "wallet" });
      hash = await writeWithHeadroom(this.client, wallet, { address: to?.address ?? this.cfg.addresses.pool, abi: to?.abi ?? shieldedPoolAbi, functionName, args, chain: this.chain });
    } catch (e) {
      throw mapError(e);
    }
    this.onPhase?.({ phase: "sent", hash });
    let receipt: TransactionReceipt;
    try {
      receipt = await this.client.waitForTransactionReceipt({ hash });
    } catch {
      throw new AtreidTxError(hash, "Timeout");
    }
    if (receipt.status !== "success") throw new AtreidTxError(hash, "Reverted");
    this.onPhase?.({ phase: "confirmed", hash });
    return { hash, receipt };
  }

  /**
   * After a confirmed write: adds the leaves it inserted to the local tree and returns their indices. Leaves other
   * Leases added since the last scan are read from chain logs first, and each root is checked against the event.
   */
  private async adopt(receipt: TransactionReceipt): Promise<number[]> {
    const pool = this.cfg.addresses.pool.toLowerCase();
    const ins = parseEventLogs({ abi: shieldedPoolAbi, eventName: "NoteInserted", logs: receipt.logs })
      .filter((l) => l.address.toLowerCase() === pool)
      .map((l) => ({ leafIndex: Number(l.args.leafIndex), commitment: l.args.commitment, root: l.args.root }))
      .sort((a, b) => a.leafIndex - b.leafIndex);
    if (!ins.length) return [];
    if (ins[0].leafIndex > this.tree.size) await this.fillGap(ins[0].leafIndex, receipt.blockNumber);
    for (const l of ins) {
      if (l.leafIndex < this.tree.size) continue; // already in (a rescan ran)
      if (l.leafIndex !== this.tree.size) {
        await this.resync(ins[ins.length - 1].leafIndex + 1);
        break;
      }
      this.tree.insert(l.commitment);
      if (this.tree.root() !== l.root) {
        await this.resync(ins[ins.length - 1].leafIndex + 1);
        break;
      }
    }
    if (receipt.blockNumber > this.seenBlock) this.seenBlock = receipt.blockNumber;
    return ins.map((l) => l.leafIndex);
  }

  private async fillGap(until: number, toBlock: bigint) {
    if (this.seenBlock > 0n) {
      for (let from = this.seenBlock; from <= toBlock && this.tree.size < until; from += 5_000_000n) {
        const to = from + 4_999_999n < toBlock ? from + 4_999_999n : toBlock;
        const logs = await this.client.getLogs({ address: this.cfg.addresses.pool, event: noteInsertedEvent, fromBlock: from, toBlock: to });
        logs.sort((a, b) => Number(a.args.leafIndex! - b.args.leafIndex!));
        for (const l of logs) if (Number(l.args.leafIndex) === this.tree.size && this.tree.size < until) this.tree.insert(l.args.commitment!);
      }
    }
    if (this.tree.size < until) await this.resync(until);
  }

  /** Rescans until the API has at least `minLeaves` leaves (the indexer can lag a few blocks). */
  private async resync(minLeaves: number) {
    for (let i = 0; i < 10; i++) {
      await this.sync();
      if (this.tree.size >= minLeaves) return;
      await new Promise((r) => setTimeout(r, 3000));
    }
  }

  async trade(wallet: WalletClient, t: { slotIn: number; slotOut: number; amountIn: bigint; slippageBps?: bigint }) {
    const q = await this.quoteTrade(t);
    if (!q.allowed) throw new AtreidRuleError("TradeNotAllowed", q.reason ?? "Trade not allowed.");
    const snap = await readSnapshot(this.client, this.cfg.addresses);
    const old = this.current();
    const inner = successor(old.n);
    inner.balances[t.slotIn] -= t.amountIn;
    inner.stats = onTrade(old.n.stats);
    const pc = pendingCommitment({ inner: accountCommitment(inner), batchId: q.batchId, assetIn: t.slotIn, assetOut: t.slotOut, amountIn: t.amountIn, minOut: q.minOut });
    const b = this.base(old);
    const proof = await this.proof("trade", {
      root: b.root.toString(), nullifier: b.nullifier.toString(), pending_commitment: pc.toString(),
      asset_in: String(t.slotIn), asset_out: String(t.slotOut), amount_in: t.amountIn.toString(), min_out: q.minOut.toString(),
      batch_id: q.batchId.toString(), price_epoch: snap.epochId.toString(), prices: snap.market.prices.map(String),
      session_open: snap.market.sessionOpen, epoch_move_bps: snap.params.epochMoveBps.toString(),
      params_hash: paramsHashOf(snap.paramsFields).toString(), params: { f: snap.paramsFields.map(String) }, inner: noteWitness(inner), ...b.w,
    });
    const { hash: tx, receipt } = await this.send(wallet, "trade", [{
      root: b.root, nullifier: b.nullifier, pendingCommitment: pc, slotIn: t.slotIn, slotOut: t.slotOut, amountIn: t.amountIn,
      minOut: q.minOut, batchId: q.batchId, priceEpoch: snap.epochId, ciphertext: this.ct(inner),
    }, proof]);
    const [leaf] = await this.adopt(receipt);
    this.pending.push({ inner, batchId: q.batchId, slotIn: t.slotIn, slotOut: t.slotOut, amountIn: t.amountIn, minOut: q.minOut, leafIndex: leaf });
    this.note = undefined;
    return { tx, quote: q };
  }

  async claimFills(wallet: WalletClient) {
    const out: Hex[] = [];
    for (const p of [...this.pending]) {
      const slot = p.slotIn === 0 ? p.slotOut : p.slotIn;
      const r = (await this.client.readContract({ address: this.cfg.addresses.settler, abi: batchSettlerAbi, functionName: "result", args: [p.batchId, slot] })) as { settled: boolean; failed: boolean; buyClearingWad: bigint; sellClearingWad: bigint };
      if (!r.settled) continue;
      const clearing = p.slotIn === 0 ? r.buyClearingWad : r.sellClearingWad;
      const next = successor(p.inner);
      if (r.failed) next.balances[p.slotIn] += p.amountIn;
      else next.balances[p.slotOut] += (p.amountIn * clearing) / 10n ** 18n;
      const path = this.tree.path(p.leafIndex);
      const pn = pendingNullifier(this.leaseSecret, p.inner.nonce);
      const root = this.tree.root();
      const proof = await this.proof("claim", {
        root: root.toString(), pending_nullifier_pub: pn.toString(), new_commitment: accountCommitment(next).toString(),
        batch_id: p.batchId.toString(), asset_in: String(p.slotIn), asset_out: String(p.slotOut),
        clearing_wad: (r.failed ? 0n : clearing).toString(), refund: r.failed, inner: noteWitness(p.inner),
        amount_in: p.amountIn.toString(), min_out: p.minOut.toString(), new: noteWitness(next),
        lease_secret: this.leaseSecret.toString(), ...pathWitness(path), signer_secret: this.signer.toString(), role: String(this.role),
      });
      const { hash, receipt } = await this.send(wallet, "claimFill", [root, pn, accountCommitment(next), p.batchId, p.slotIn, p.slotOut, this.ct(next), proof]);
      const [leaf] = await this.adopt(receipt);
      out.push(hash);
      this.lastClaimRefunded = r.failed;
      this.pending = this.pending.filter((x) => x !== p);
      this.note = { n: next, leafIndex: leaf };
    }
    return out;
  }

  private leaseArgs(b: { root: bigint; nullifier: bigint }, next: AccountNote, epoch: bigint) {
    return { leaseId: this.leaseId, root: b.root, nullifier: b.nullifier, newCommitment: accountCommitment(next), priceEpoch: epoch, ciphertext: this.ct(next) };
  }

  /** Sends a note-spending write and moves the local note to `next` once it is confirmed. */
  private async commit(wallet: WalletClient, functionName: string, args: unknown[], next: AccountNote, to?: { address: Address; abi: readonly unknown[] }): Promise<Hex> {
    const { hash, receipt } = await this.send(wallet, functionName, args, to);
    const [leaf] = await this.adopt(receipt);
    this.note = { n: next, leafIndex: leaf };
    return hash;
  }

  async borrow(wallet: WalletClient, amount: bigint) {
    const q = await this.quoteBorrow(amount);
    if (!q.allowed) throw new AtreidRuleError("BorrowNotAllowed", q.reason ?? "Borrow not allowed.");
    const snap = await readSnapshot(this.client, this.cfg.addresses);
    const debtBefore = withInterestBuffer((await readDebt(this.client, this.cfg.addresses, this.leaseId)).debt);
    const old = this.current();
    const next = successor(old.n);
    next.balances[0] += amount;
    next.debtCeiling = debtCeilingOf(debtBefore + amount);
    const b = this.base(old);
    const proof = await this.proof("borrow", {
      lease_id: this.leaseId.toString(), amount: amount.toString(), debt_before: debtBefore.toString(),
      root: b.root.toString(), nullifier: b.nullifier.toString(), new_commitment: accountCommitment(next).toString(),
      price_epoch: snap.epochId.toString(), prices: snap.market.prices.map(String), session_open: snap.market.sessionOpen,
      epoch_move_bps: snap.params.epochMoveBps.toString(), params_hash: paramsHashOf(snap.paramsFields).toString(), params: { f: snap.paramsFields.map(String) },
      new: noteWitness(next), ...b.w,
    });
    return this.commit(wallet, "borrow", [this.leaseArgs(b, next, snap.epochId), amount, debtBefore, proof], next);
  }

  /**
   * Repays `amount` USDG from the note. The whole amount leaves the note (repay circuit); the vault takes up to the
   * live debt and ShieldedPool.repay sends anything above it to the Lease owner address, never to the caller.
   */
  async repay(wallet: WalletClient, amount: bigint) {
    if (amount <= 0n) throw new AtreidRuleError("InvalidAmount", "Amount must be above zero.");
    const old = this.current();
    if (old.n.balances[0] < amount) throw new AtreidRuleError("RepayTooLarge", "Not enough USDG in the note.");
    const { debt } = await readDebt(this.client, this.cfg.addresses, this.leaseId);
    const after = repayDebtAfter(debt, amount);
    const next = successor(old.n);
    next.balances[0] -= amount;
    next.debtCeiling = debtCeilingOf(after);
    const b = this.base(old);
    const proof = await this.proof("repay", {
      lease_id: this.leaseId.toString(), amount: amount.toString(), debt_after: after.toString(),
      root: b.root.toString(), nullifier: b.nullifier.toString(), new_commitment: accountCommitment(next).toString(),
      new: noteWitness(next), ...b.w,
    });
    const snap = await readSnapshot(this.client, this.cfg.addresses);
    return this.commit(wallet, "repay", [this.leaseArgs(b, next, snap.epochId), amount, after, proof], next);
  }

  /**
   * For a "Repay all" button: the live debt and the most one repay should take from the note (the debt plus a 0.01%
   * buffer for interest while the proof is built, capped by the note's USDG). `clearsDebt` is false when the note
   * holds less USDG than that: the repay then lowers the debt but does not clear it.
   */
  async maxRepay(): Promise<{ amount: bigint; debt: bigint; clearsDebt: boolean }> {
    const { debt } = await readDebt(this.client, this.cfg.addresses, this.leaseId);
    return { ...maxRepayOf(this.current().n.balances[0], debt), debt };
  }

  /** Repays as much of the debt as the note's USDG allows (all of it when it can). See `maxRepay`. */
  async repayAll(wallet: WalletClient) {
    const m = await this.maxRepay();
    if (m.debt === 0n) throw new AtreidRuleError("NoDebt", "This Lease has no debt to repay.");
    if (m.amount === 0n) throw new AtreidRuleError("RepayTooLarge", "The note holds no USDG. Fund it first.");
    return { tx: await this.repay(wallet, m.amount), amount: m.amount, clearsDebt: m.clearsDebt };
  }

  /** Everything a health proof needs, and the note it creates. `proveHealth` and `rateStorm` both send it. */
  private async healthStep() {
    const snap = await readSnapshot(this.client, this.cfg.addresses);
    const debt = withInterestBuffer((await readDebt(this.client, this.cfg.addresses, this.leaseId)).debt);
    const old = this.current();
    const r = liquidationRisk(snap.params, snap.market, old.n.balances, debt);
    const band = healthBand(r.tensionWad);
    const day = Math.floor(Date.now() / 86_400_000);
    const dUsd = debtUsd(debt, snap.market.prices[0], snap.params.decimals[0]);
    const eqUsd = r.collateralUsd > dUsd ? r.collateralUsd - dUsd : 0n;
    const closed = snap.sessionState === 2 || snap.market.closedAfterGrace;
    const next = successor(old.n);
    next.debtCeiling = debtCeilingOf(debt);
    next.stats = onHealthProof(old.n.stats, day, eqUsd, band, closed && debt !== 0n);
    const b = this.base(old);
    const proof = await this.proof("health", {
      lease_id: this.leaseId.toString(), root: b.root.toString(), nullifier: b.nullifier.toString(),
      new_commitment: accountCommitment(next).toString(), price_epoch: snap.epochId.toString(), prices: snap.market.prices.map(String),
      session_closed: closed, closed_after_grace: snap.market.closedAfterGrace, debt: debt.toString(), band: String(band),
      day: String(day), epoch_move_bps: snap.params.epochMoveBps.toString(), params_hash: paramsHashOf(snap.paramsFields).toString(), params: { f: snap.paramsFields.map(String) },
      new: noteWitness(next), ...b.w,
    });
    return { snap, next, band, args: [this.leaseArgs(b, next, snap.epochId), debt, band, proof] as const };
  }

  async proveHealth(wallet: WalletClient) {
    const h = await this.healthStep();
    return { tx: await this.commit(wallet, "proveHealth", [...h.args], h.next), band: h.band };
  }

  /** Tests all four storm levels on this machine (docs/20 section 2.3). Nothing is sent; a level that fails stays here. */
  async testStorms(catalogue: readonly (readonly bigint[])[]): Promise<{ limitWad: bigint; tests: StormTest[] }> {
    const snap = await readSnapshot(this.client, this.cfg.addresses);
    const { debt } = await readDebt(this.client, this.cfg.addresses, this.leaseId);
    if (debt === 0n) throw new AtreidRuleError("NoDebt", "This Lease has no debt, so there is nothing to rate.");
    const ceiling = debtCeilingOf(withInterestBuffer(debt));
    return { limitWad: thetaProofWad(snap.params.epochMoveBps), tests: testStorms(snap.params, snap.market.prices, this.current().n.balances, ceiling, catalogue) };
  }

  /** Proves health and one storm level in a single transaction to StormDesk. The caller must have approved its fee. */
  async rateStorm(wallet: WalletClient, desk: Address, level: StormLevel) {
    const read = (functionName: "weekNow" | "catalogue", args: readonly unknown[] = []) => this.client.readContract({ address: desk, abi: stormDeskAbi, functionName, args: args as never });
    const week = (await read("weekNow")) as bigint;
    const [storms] = (await read("catalogue", [week])) as unknown as readonly [readonly (readonly number[])[], unknown, unknown];
    const drops = storms.map((d) => d.map(BigInt));
    const { tests } = await this.testStorms(drops);
    if (!tests.some((t) => t.level === level && t.passes)) throw new AtreidRuleError("StormNotPassed", "This Lease does not pass that level right now.");
    const h = await this.healthStep();
    const proof = await this.proof("storm", {
      lease_id: this.leaseId.toString(), commitment: accountCommitment(h.next).toString(), prices: h.snap.market.prices.map(String),
      epoch_move_bps: h.snap.params.epochMoveBps.toString(), params_hash: paramsHashOf(h.snap.paramsFields).toString(),
      catalogue_hash: catalogueHash(week, drops).toString(), level: String(level), note: noteWitness(h.next), signer_secret: this.signer.toString(),
      role: String(this.role), params: { f: h.snap.paramsFields.map(String) }, week: week.toString(), drops: drops.map((d) => d.map(String)),
    });
    return this.commit(wallet, "rate", [...h.args, level, proof], h.next, { address: desk, abi: stormDeskAbi });
  }

  async usdgAddress(): Promise<Address> {
    return (await this.client.readContract({ address: this.cfg.addresses.risk, abi: riskEngineAbi, functionName: "usdg" })) as Address;
  }

  /** Tier state of this Lease: current tier and any proposal waiting for its delay. */
  async tierState() {
    const A = this.cfg.addresses;
    const tier = Number(await this.client.readContract({ address: A.credit, abi: creditRegistryAbi, functionName: "tierOf", args: [this.leaseId] }));
    const [pendingTier, effectiveAt] = (await this.client.readContract({ address: A.credit, abi: creditRegistryAbi, functionName: "pending", args: [this.leaseId] })) as readonly [number, bigint, number];
    return { tier, pendingTier: Number(pendingTier), effectiveAt };
  }

  /**
   * Proves the note's own stats clear `target` (docs/18 section 9) and proposes the tier. The proof fails if
   * the stats do not qualify, so callers may simply try. Owner or operator.
   */
  async proveTier(wallet: WalletClient, target: number) {
    const snap = await readSnapshot(this.client, this.cfg.addresses);
    const old = this.current();
    const next = successor(old.n);
    const epochDay = Math.floor(Date.now() / 86_400_000);
    const b = this.base(old);
    let proof: Hex;
    try {
      proof = await this.proof("tier", {
        lease_id: this.leaseId.toString(), target_tier: String(target), epoch_day: String(epochDay), root: b.root.toString(),
        nullifier: b.nullifier.toString(), new_commitment: accountCommitment(next).toString(), new: noteWitness(next), ...b.w,
      });
    } catch (e) {
      throw e instanceof AtreidRuleError && e.code === "ProofFailed" ? new AtreidRuleError("TierNotQualified", "The private record does not qualify for that tier yet.") : e;
    }
    return this.commit(wallet, "proveTier", [this.leaseArgs(b, next, snap.epochId), target, epochDay, proof], next);
  }

  /** Anyone: applies a proposed tier once its delay has passed. */
  async applyTier(wallet: WalletClient) {
    return (await this.send(wallet, "applyTier", [this.leaseId], { address: this.cfg.addresses.credit, abi: creditRegistryAbi })).hash;
  }

  /** Adds USDG to the note. The wallet must have approved the pool for `amount` (exact approval). */
  async fund(wallet: WalletClient, amount: bigint) {
    if (amount <= 0n) throw new AtreidRuleError("InvalidAmount", "Amount must be above zero.");
    const snap = await readSnapshot(this.client, this.cfg.addresses);
    const old = this.current();
    const next = successor(old.n);
    next.balances[0] += amount;
    next.stats = onFlow(old.n.stats, assetValue(amount, 10n ** 18n, snap.params.decimals[0]), true);
    const b = this.base(old);
    const proof = await this.proof("fund", {
      amount: amount.toString(), root: b.root.toString(), nullifier: b.nullifier.toString(),
      new_commitment: accountCommitment(next).toString(), params_hash: paramsHashOf(snap.paramsFields).toString(),
      params: { f: snap.paramsFields.map(String) }, new: noteWitness(next), ...b.w,
    });
    return this.commit(wallet, "fund", [amount, b.root, b.nullifier, accountCommitment(next), this.ct(next), proof], next);
  }

  /** Owner only: sends tokens to the owner address registered at open. */
  async withdraw(wallet: WalletClient, slot: number, amount: bigint) {
    if (this.role !== 0) throw new AtreidRuleError("NotOwner", "Only the owner key can withdraw.");
    if (amount <= 0n) throw new AtreidRuleError("InvalidAmount", "Amount must be above zero.");
    const snap = await readSnapshot(this.client, this.cfg.addresses);
    const live = (await readDebt(this.client, this.cfg.addresses, this.leaseId)).debt;
    const debt = live === 0n ? 0n : withInterestBuffer(live);
    const old = this.current();
    if (old.n.balances[slot] < amount) throw new AtreidRuleError("InvalidAmount", "Not enough balance in the note.");
    const next = successor(old.n);
    next.balances[slot] -= amount;
    next.debtCeiling = debtCeilingOf(debt);
    if (debt > 0n) {
      const r = actionRisk(snap.params, snap.market, next.balances, debt);
      if (r.borrowTensionWad > 10n ** 18n || r.tensionWad > thetaProofWad(snap.params.epochMoveBps) || r.equityBps < snap.params.minEquityBps) {
        throw new AtreidRuleError("WithdrawNotAllowed", "Withdraw blocked. Tension would pass the limit. Repay first.");
      }
    }
    const value = snap.market.prices[slot] === 0n ? 0n : assetValue(amount, snap.market.prices[slot], snap.params.decimals[slot]);
    next.stats = onFlow(old.n.stats, value, false);
    const b = this.base(old);
    const { signer_secret, role, ...w } = b.w;
    void role;
    const proof = await this.proof("withdraw", {
      lease_id: this.leaseId.toString(), asset: String(slot), amount: amount.toString(), debt: debt.toString(),
      root: b.root.toString(), nullifier: b.nullifier.toString(), new_commitment: accountCommitment(next).toString(),
      price_epoch: snap.epochId.toString(), prices: snap.market.prices.map(String), session_open: snap.market.sessionOpen,
      epoch_move_bps: snap.params.epochMoveBps.toString(), params_hash: paramsHashOf(snap.paramsFields).toString(),
      params: { f: snap.paramsFields.map(String) }, new: noteWitness(next), ...w, owner_secret: signer_secret,
    });
    return this.commit(wallet, "withdraw", [this.leaseArgs(b, next, snap.epochId), slot, amount, debt, proof], next);
  }

  /** Owner only. `newOperatorKeyHash` 0 means cut. */
  async setOperator(wallet: WalletClient, newOperatorKeyHash: bigint) {
    if (this.role !== 0) throw new AtreidRuleError("NotOwner", "Only the owner key can change or cut the operator.");
    const snap = await readSnapshot(this.client, this.cfg.addresses);
    const old = this.current();
    const next = successor(old.n);
    next.operatorKeyHash = newOperatorKeyHash;
    const b = this.base(old);
    const { signer_secret, role, ...w } = b.w;
    void role;
    const isCut = newOperatorKeyHash === 0n;
    const proof = await this.proof("operator", {
      lease_id: this.leaseId.toString(), is_cut: isCut, root: b.root.toString(), nullifier: b.nullifier.toString(),
      new_commitment: accountCommitment(next).toString(), new: noteWitness(next), ...w, owner_secret: signer_secret,
    });
    return this.commit(wallet, "setOperator", [this.leaseArgs(b, next, snap.epochId), isCut, proof], next);
  }

  /**
   * Owner only. Spends the last note, which must hold nothing, and marks the Lease retired.
   * Withdraw every balance and repay all debt first (docs/08 section 9).
   */
  async retire(wallet: WalletClient) {
    if (this.role !== 0) throw new AtreidRuleError("NotOwner", "Only the owner key can retire a Lease.");
    const old = this.current();
    if (old.n.balances.some((b) => b !== 0n)) throw new AtreidRuleError("NotEmpty", "Withdraw every balance before retiring.");
    const { debt } = await readDebt(this.client, this.cfg.addresses, this.leaseId);
    if (debt !== 0n) throw new AtreidRuleError("HasDebt", "Repay all debt before retiring.");
    const b = this.base(old);
    const { signer_secret, role, ...w } = b.w;
    void role;
    const proof = await this.proof("retire", {
      lease_id: this.leaseId.toString(), root: b.root.toString(), nullifier: b.nullifier.toString(), ...w, owner_secret: signer_secret,
    });
    const { hash, receipt } = await this.send(wallet, "retireLease", [this.leaseId, b.root, b.nullifier, proof]);
    await this.adopt(receipt);
    this.note = undefined;
    return hash;
  }

  /** For callers that only need the Lease key hash (opening flows). */
  static leaseKeyHash = leaseKeyHash;
}

export type { Address };

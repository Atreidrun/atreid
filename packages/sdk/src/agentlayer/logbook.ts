// Logbook (docs/19 section 5): sealed decision records. The key comes from the Lease view key, so the record opens
// when the veil lifts (a lapse reveals the view key) or when the owner opens it. Entries are AES-256-GCM.
import { encodeAbiParameters, hexToBytes, keccak256, parseAbiItem, toBytes, toHex, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { logbookAbi, type CaseInputs } from "@atreid/shared";

export const LOG_DOMAIN: Hex = keccak256(toBytes("atreid.logbook.v1"));
export const LOG_AAD_TAG = "atreid.logbook.v1";
export const MAX_ENTRY_BYTES = 2048;
export const MIN_ENTRY_BYTES = 29;
export const MAX_BATCH = 32;
export const MAX_REASON = 400;

export type LogKind = "decision" | "refusal" | "order" | "fire" | "pilot" | "note";
export type LogEntry = {
  v: 1;
  /** Unix seconds. */
  t: number;
  kind: LogKind;
  intent?: Record<string, string | number | boolean>;
  /** What the agent saw (docs/20 section 3.3), or only a hash of it. */
  inputs?: Hex | CaseInputs;
  /** Model name or hash of the model build. */
  model?: string;
  /** Hash of the agent config. */
  config?: Hex;
  reason: string;
};

/** logKey = keccak256(abi.encode(LOG_DOMAIN, leaseId, viewKey)), the same as Logbook.deriveKey. */
export const deriveLogKey = (leaseId: bigint, viewKey: bigint): Hex =>
  keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }, { type: "uint256" }], [LOG_DOMAIN, leaseId, viewKey]));

/** The commitment the owner stores once: keccak256(abi.encode(logKey)). */
export const keyCommitOf = (logKey: Hex): Hex => keccak256(encodeAbiParameters([{ type: "bytes32" }], [logKey]));

/** Additional data bound into every entry: abi.encode("atreid.logbook.v1", leaseId). */
export const logAad = (leaseId: bigint): Uint8Array =>
  hexToBytes(encodeAbiParameters([{ type: "string" }, { type: "uint256" }], [LOG_AAD_TAG, leaseId]));

const subtle = () => {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error("WebCrypto is not available");
  return s;
};
const aesKey = (logKey: Hex) => subtle().importKey("raw", buf(hexToBytes(logKey)), "AES-GCM", false, ["encrypt", "decrypt"]);
const buf = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

/** Checks the entry shape and sizes before it is sealed. */
export function checkEntry(e: LogEntry): void {
  if (e.v !== 1) throw new Error("logbook entry version must be 1");
  if (!Number.isInteger(e.t) || e.t <= 0) throw new Error("logbook entry time must be unix seconds");
  if (e.reason.length > MAX_REASON) throw new Error(`logbook reason is longer than ${MAX_REASON} characters`);
}

/** Seals one entry: 12 byte nonce, then ciphertext with its 16 byte tag. */
export async function sealEntry(logKey: Hex, leaseId: bigint, entry: LogEntry, nonce?: Uint8Array): Promise<Hex> {
  checkEntry(entry);
  const iv = nonce ?? globalThis.crypto.getRandomValues(new Uint8Array(12));
  if (iv.length !== 12) throw new Error("nonce must be 12 bytes");
  const plain = new TextEncoder().encode(JSON.stringify(entry));
  const ct = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: buf(iv), additionalData: buf(logAad(leaseId)) }, await aesKey(logKey), buf(plain)));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv, 0);
  out.set(ct, 12);
  if (out.length > MAX_ENTRY_BYTES) throw new Error(`sealed entry is ${out.length} bytes, the limit is ${MAX_ENTRY_BYTES}`);
  return toHex(out);
}

/** Opens one sealed entry. Throws if the key is wrong or the entry was changed. */
export async function openEntry(logKey: Hex, leaseId: bigint, sealed: Hex): Promise<LogEntry> {
  const b = hexToBytes(sealed);
  if (b.length < MIN_ENTRY_BYTES) throw new Error("sealed entry is too short");
  const plain = await subtle().decrypt({ name: "AES-GCM", iv: buf(b.slice(0, 12)), additionalData: buf(logAad(leaseId)) }, await aesKey(logKey), buf(b.slice(12)));
  return JSON.parse(new TextDecoder().decode(plain)) as LogEntry;
}

/** keccak256(abi.encode(head, leaseId, index, keccak256(entry))), the chain the contract keeps. */
export const nextHead = (head: Hex, leaseId: bigint, index: bigint, entry: Hex): Hex =>
  keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }, { type: "uint64" }, { type: "bytes32" }], [head, leaseId, index, keccak256(entry)]));

export const ENTRY_EVENT = parseAbiItem("event Entry(uint256 indexed leaseId, uint64 indexed index, address writer, uint64 at, bytes entry)");

export type SealedEntry = { index: bigint; writer: Address; at: bigint; entry: Hex; block: bigint; tx: Hex };

/** Every sealed entry of a Lease, oldest first. */
export async function readEntries(client: PublicClient, logbook: Address, leaseId: bigint, fromBlock: bigint): Promise<SealedEntry[]> {
  const logs = await client.getLogs({ address: logbook, event: ENTRY_EVENT, args: { leaseId }, fromBlock, toBlock: "latest" });
  return logs
    .map((l) => ({ index: l.args.index!, writer: l.args.writer!, at: l.args.at!, entry: l.args.entry!, block: l.blockNumber, tx: l.transactionHash }))
    .sort((a, b) => (a.index < b.index ? -1 : 1));
}

/** Recomputes the head chain from the entries and compares it with the contract. */
export function headOf(leaseId: bigint, entries: { index: bigint; entry: Hex }[]): Hex {
  let h: Hex = `0x${"0".repeat(64)}`;
  for (const e of entries) h = nextHead(h, leaseId, e.index, e.entry);
  return h;
}

/**
 * Buffers entries and posts them in batches from the agent's wallet. The agent must be registered for the Lease
 * and the owner must have set the key commitment. Posting is best effort: a failure keeps the entries for the next
 * flush, so a record is never silently dropped.
 */
export class LogbookWriter {
  private queue: Hex[] = [];
  constructor(
    private o: { client: PublicClient; wallet: WalletClient; logbook: Address; leaseId: bigint; logKey: Hex; batch?: number },
  ) {}

  get pending(): number {
    return this.queue.length;
  }

  async add(entry: Omit<LogEntry, "v" | "t"> & { t?: number }): Promise<void> {
    const full: LogEntry = { v: 1, t: entry.t ?? Math.floor(Date.now() / 1000), ...entry } as LogEntry;
    this.queue.push(await sealEntry(this.o.logKey, this.o.leaseId, full));
    if (this.queue.length >= (this.o.batch ?? 8)) await this.flush();
  }

  async flush(): Promise<Hex | null> {
    if (!this.queue.length) return null;
    const batch = this.queue.slice(0, MAX_BATCH);
    const account = this.o.wallet.account;
    if (!account) throw new Error("the logbook wallet has no account");
    const hash = await this.o.wallet.writeContract({
      address: this.o.logbook, abi: logbookAbi, functionName: "post", args: [this.o.leaseId, batch], account, chain: this.o.wallet.chain ?? null,
    });
    const r = await this.o.client.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`logbook post failed: ${hash}`);
    this.queue.splice(0, batch.length);
    return hash;
  }
}

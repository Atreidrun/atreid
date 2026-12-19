// Logbook entry crypto (docs/19 section 5). AES-256-GCM with WebCrypto, so the same code runs in the browser,
// in Node 24 and in tests. An entry is a 12 byte nonce, the ciphertext and the 16 byte tag. The additional data
// binds each entry to its Lease: abi.encode("atreid.logbook.v1", leaseId).
import { encodeAbiParameters, keccak256, toBytes, toHex, type Hex } from "viem";

export const LOG_TAG = "atreid.logbook.v1";
/** keccak256("atreid.logbook.v1"), the Logbook contract's LOG_DOMAIN. */
export const LOG_DOMAIN: Hex = keccak256(toBytes(LOG_TAG));
export const LOG_MIN_ENTRY = 29;
export const LOG_MAX_ENTRY = 2048;

export type LogKind = "decision" | "refusal" | "order" | "fire" | "pilot" | "note";
/** The plaintext of one entry. `t` is unix seconds; `reason` is at most 400 characters. */
export type LogPlain = { v: 1; t: number; kind: LogKind; intent?: unknown; inputs?: unknown; model?: string; config?: unknown; reason: string };

const HEX32 = /^0x[0-9a-fA-F]{64}$/;
export const isLogKey = (k: string): k is Hex => HEX32.test(k.trim());

/** logKey = keccak256(abi.encode(LOG_DOMAIN, leaseId, viewKey)), what the owner gives the Helm. */
export const deriveLogKey = (leaseId: bigint, viewKey: bigint): Hex =>
  keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }, { type: "uint256" }], [LOG_DOMAIN, leaseId, viewKey]));

/** The commitment the owner posts once: keccak256(abi.encode(logKey)). */
export const logKeyCommit = (logKey: Hex): Hex => keccak256(encodeAbiParameters([{ type: "bytes32" }], [logKey]));

/** Additional data for every entry of a Lease. */
export const logAad = (leaseId: bigint): Uint8Array => toBytes(encodeAbiParameters([{ type: "string" }, { type: "uint256" }], [LOG_TAG, leaseId]));

/** The book head after one more entry: keccak256(abi.encode(head, leaseId, index, keccak256(entry))). */
export const nextLogHead = (head: Hex, leaseId: bigint, index: bigint, entry: Hex): Hex =>
  keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }, { type: "uint64" }, { type: "bytes32" }], [head, leaseId, index, keccak256(entry)]));

const subtle = () => {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error("This browser has no WebCrypto. Open the page over https in a current browser.");
  return s;
};
const buf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const aesKey = (logKey: Hex, use: "encrypt" | "decrypt") => subtle().importKey("raw", buf(toBytes(logKey)), { name: "AES-GCM" }, false, [use]);

/** Encrypts one entry. The nonce must be 12 random bytes (the SDK uses crypto.getRandomValues); fixtures pass a fixed one. */
export async function encryptLogEntry(logKey: Hex, leaseId: bigint, plain: LogPlain, nonce: Uint8Array): Promise<Hex> {
  if (nonce.length !== 12) throw new Error("The nonce must be 12 bytes.");
  const data = new TextEncoder().encode(JSON.stringify(plain));
  const ct = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: buf(nonce), additionalData: buf(logAad(leaseId)), tagLength: 128 }, await aesKey(logKey, "encrypt"), buf(data)));
  const out = new Uint8Array(12 + ct.length);
  out.set(nonce, 0);
  out.set(ct, 12);
  return toHex(out);
}

/** Decrypts one entry. Throws when the key, the Lease or the bytes don't match (the GCM tag fails). */
export async function decryptLogEntry(logKey: Hex, leaseId: bigint, entry: Hex): Promise<LogPlain> {
  if (!isLogKey(logKey)) throw new Error("A log key is 0x followed by 64 hex characters.");
  const bytes = toBytes(entry);
  if (bytes.length < LOG_MIN_ENTRY || bytes.length > LOG_MAX_ENTRY) throw new Error("This entry has the wrong length.");
  const plain = await subtle().decrypt(
    { name: "AES-GCM", iv: buf(bytes.slice(0, 12)), additionalData: buf(logAad(leaseId)), tagLength: 128 },
    await aesKey(logKey, "decrypt"),
    buf(bytes.slice(12)),
  );
  const parsed = JSON.parse(new TextDecoder().decode(plain)) as LogPlain;
  if (parsed === null || typeof parsed !== "object" || typeof parsed.reason !== "string" || typeof parsed.kind !== "string") throw new Error("The entry decrypted but is not a log entry.");
  return parsed;
}

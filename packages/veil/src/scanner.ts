// Finds a key holder's notes in NoteEncrypted events. Decrypted notes stay in memory only.
import { decrypt, type Ciphertext } from "./encryption.js";

export type NoteEvent = { leafIndex: number; commitment: bigint; ciphertext: Ciphertext; blockNumber: bigint };
export type FoundNote = { leafIndex: number; commitment: bigint; plaintext: bigint[]; blockNumber: bigint };

export function scan(events: NoteEvent[], viewKey: bigint): FoundNote[] {
  const out: FoundNote[] = [];
  for (const e of events) {
    const plaintext = decrypt(e.ciphertext, viewKey);
    if (plaintext) out.push({ leafIndex: e.leafIndex, commitment: e.commitment, plaintext, blockNumber: e.blockNumber });
  }
  return out;
}

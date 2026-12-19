// The note list from the API, page by page. /api/ciphertexts returns at most NOTE_PAGE rows per call, starting at the
// leaf index in `from`; one call stops at 5,000 leaves and every root built past that point would be wrong.
import { AtreidRuleError } from "./errors.js";

export const NOTE_PAGE = 5000;

export type NoteRow = {
  leafIndex: number;
  commitment: string;
  ciphertext: { ephemeral: { x: string; y: string }; data: string[]; tag: string } | null;
  blockNumber: string;
};

/** Every leaf of the note tree, in order. Throws when a page is missing a leaf (the indexer is still catching up). */
export async function fetchNoteRows(apiUrl: string, init?: RequestInit, fetchImpl: typeof fetch = fetch): Promise<NoteRow[]> {
  const out: NoteRow[] = [];
  for (;;) {
    const r = await fetchImpl(`${apiUrl}/api/ciphertexts?from=${out.length}`, init);
    if (!r.ok) throw new AtreidRuleError("IndexUnavailable", "The note list could not be loaded. Try again in a minute.");
    const page = (await r.json()) as NoteRow[];
    for (const row of page) {
      if (row.leafIndex !== out.length) throw new AtreidRuleError("IndexGap", "The note list has a gap. The indexer may still be catching up. Try again in a minute.");
      out.push(row);
    }
    if (page.length < NOTE_PAGE) return out;
  }
}

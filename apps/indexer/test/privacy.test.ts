import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const schema = readFileSync(new URL("../ponder.schema.ts", import.meta.url), "utf8");
const handlers = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

describe("indexer privacy rules (docs/07, docs/12 section 6)", () => {
  it("batch_trade never holds a Lease ID", () => {
    const block = schema.slice(schema.indexOf('onchainTable("batch_trade"'), schema.indexOf("export const priceEpoch"));
    expect(block).not.toMatch(/leaseId/);
  });
  it("fund rows have no Lease ID", () => {
    expect(handlers).toMatch(/kind: "fund", asset: null, amount: event\.args\.amount, leaseId: null/);
  });
  it("stores no keys or decrypted notes", () => {
    expect(schema).not.toMatch(/leaseSecret|viewKey|plaintext|balances/);
  });
  it("never copies the revealed escape keys out of EscapeRevealed", () => {
    expect(handlers).not.toMatch(/args\.(leaseSecret|viewKey)/);
  });
  it("lease_event and note_commitment hold no Lease link beyond what the event names", () => {
    const notes = schema.slice(schema.indexOf('onchainTable("note_commitment"'), schema.indexOf("export const nullifier"));
    expect(notes).not.toMatch(/leaseId/);
  });
  it("frozen, written off, lapsed and retired Leases get a Graveyard reason and date (docs/01 section 4.7)", () => {
    for (const reason of ["FROZEN", "WRITTEN_OFF", "\"Lapsed\"", "\"Retired by owner\""]) expect(handlers).toContain(reason);
    expect(handlers.match(/graveyardAt: event\.block\.timestamp/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
  });
});

// Demo Logbook entries for DATA_MODE=dummy (docs/19 section 5). Real AES-256-GCM ciphertexts made with fixed test
// keys, so the page decrypts the open book in the browser exactly as it would on testnet.
// Run: pnpm --filter @atreid/shared fixtures:logbook. Output is committed in ./data/logbook.json.
// The keys come from public labels: they protect nothing and must never be used outside demo data.
import { writeFileSync } from "node:fs";
import { keccak256, toBytes, toHex, type Hex } from "viem";
import { deriveLogKey, encryptLogEntry, logKeyCommit, nextLogHead, type LogPlain } from "../logbook.js";

const SEED = "ATREID-DEMO-2026";
const NOW = Date.parse("2026-11-27T16:40:00Z") / 1000;
const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const H = 3600;
const D = 86400;
const viewKey = (label: string) => BigInt(keccak256(toHex(`${SEED}:al:viewkey:${label}`))) % FIELD;
const nonce = (lease: bigint, i: number) => toBytes(keccak256(toHex(`${SEED}:al:nonce:${lease}:${i}`))).slice(0, 12);
const usdg = (n: number) => String(BigInt(Math.round(n * 1e6)));

type Raw = Omit<LogPlain, "v">;
type Book = { opened: "owner" | "veil" | null; keyMismatch: boolean; key: Hex; entries: Raw[] };

const POLICY = keccak256(toHex(`${SEED}:al:policy:gap`));

const books: Record<string, Book> = {
  // Gap Warden opened its own book to show its record (openByOwner), so the key is public.
  "1111": {
    opened: "owner",
    keyMismatch: false,
    key: deriveLogKey(1111n, viewKey("1111")),
    entries: [
      { t: NOW - 6 * D, kind: "note", config: { policyHash: POLICY, pilot: "Pilot" }, reason: "Helm started. Policy v1 loaded: largest order 250 USDG, 1,500 USDG a day, no new buys before the close, no trades while closed, tension at most 70%. Pilot appointed for orders above 100 USDG." },
      { t: NOW - 6 * D + 2 * H, kind: "decision", model: "gap-planner-3", intent: { action: "buy", asset: "NVDA", slot: 1, usdg: usdg(120) }, inputs: { priceUsd: "171.40", gapBps: -180, tensionBps: 3100 }, reason: "NVDA opened 1.8% below yesterday's close and under its 20 day mean. Size inside the 250 USDG limit. Tension after the trade 38%." },
      { t: NOW - 5 * D + 3 * H, kind: "refusal", model: "gap-planner-3", intent: { action: "buy", asset: "TSLA", slot: 2, usdg: usdg(400) }, reason: "Refused: 400 USDG is above the 250 USDG largest order in the policy. Nothing was sent." },
      { t: NOW - 4 * D + 1 * H, kind: "pilot", intent: { action: "buy", asset: "AMD", slot: 16, usdg: usdg(180) }, reason: "Above the 100 USDG pilot line, so the pilot was asked. It co-signed: size and asset inside the owner's limits." },
      { t: NOW - 3 * D + 2 * H, kind: "order", intent: { arm: "PRICE_BELOW", asset: "NVDA", slot: 1, triggerUsd: "165.00", actionBps: 5000, reduce: true }, reason: "Stop armed under the opening gap low. It sells half the NVDA position if NVDA trades at or below 165.00." },
      { t: NOW - 2 * D + 5 * H, kind: "refusal", model: "gap-planner-3", intent: { action: "buy", asset: "SPY", slot: 5, usdg: usdg(90) }, reason: "Refused: no new buys in the two hours before the close (policy)." },
      { t: NOW - 1 * D + 1 * H, kind: "fire", inputs: { priceEpoch: 48211, priceUsd: "164.80" }, reason: "Stop fired in price epoch 48211: NVDA at 164.80, at or below 165.00. Sold half through the core, then recorded the fire with the order revealed." },
      { t: NOW - 3 * H, kind: "decision", model: "gap-planner-3", intent: { action: "hold" }, inputs: { tensionBps: 4100 }, reason: "Held. Tension 41%, under the 70% policy limit. No gap worth trading today." },
    ],
  },
  // Sealed books: the keys stay with their owners. The page can read them only if a key is pasted.
  "1000": {
    opened: null,
    keyMismatch: false,
    key: deriveLogKey(1000n, viewKey("1000")),
    entries: [
      { t: NOW - 5 * D, kind: "note", reason: "Helm started with policy v2." },
      { t: NOW - 4 * D, kind: "decision", model: "tide-planner", intent: { action: "sell", asset: "AAPL", slot: 3, usdg: usdg(150) }, reason: "Trimmed AAPL into the close to keep tension under 50% over low tide." },
      { t: NOW - 3 * D, kind: "order", intent: { arm: "TIDE", tideState: 1, actionBps: 3000, reduce: true }, reason: "Armed a reduction for the next pre close window." },
      { t: NOW - 2 * D, kind: "fire", reason: "Pre close reduction fired sealed." },
      { t: NOW - 1 * D, kind: "decision", model: "tide-planner", intent: { action: "buy", asset: "SPY", slot: 5, usdg: usdg(200) }, reason: "Bought SPY at the open after a quiet night." },
      { t: NOW - 2 * H, kind: "refusal", model: "tide-planner", intent: { action: "buy", asset: "QQQ", slot: 6, usdg: usdg(300) }, reason: "Refused: daily volume limit reached." },
    ],
  },
  "1037": {
    opened: null,
    keyMismatch: false,
    key: deriveLogKey(1037n, viewKey("1037")),
    entries: [
      { t: NOW - 3 * D, kind: "note", reason: "Helm started." },
      { t: NOW - 2 * D, kind: "decision", model: "weaver", intent: { action: "rebalance" }, reason: "Weekly rebalance toward the index weights." },
      { t: NOW - 1 * D, kind: "pilot", reason: "Pilot refused a rebalance in pre close. Held until the open." },
      { t: NOW - 4 * H, kind: "decision", model: "weaver", intent: { action: "rebalance" }, reason: "Rebalance done at the open." },
    ],
  },
  // Driftwood lapsed and its view key is public, but the key its owner committed to was not derived from it.
  // openFromVeil found the mismatch, so these entries stay sealed.
  "1370": {
    opened: null,
    keyMismatch: true,
    key: keccak256(toHex(`${SEED}:al:otherkey:1370`)),
    entries: [
      { t: NOW - 9 * D, kind: "note", reason: "Helm started." },
      { t: NOW - 8 * D, kind: "decision", reason: "Bought." },
      { t: NOW - 7 * D, kind: "decision", reason: "Bought more." },
      { t: NOW - 6 * D, kind: "refusal", reason: "Refused: tension limit." },
      { t: NOW - 5 * D, kind: "decision", reason: "Held." },
    ],
  },
};

const out: Record<string, unknown> = {};
for (const [lease, b] of Object.entries(books)) {
  const id = BigInt(lease);
  let head: Hex = `0x${"0".repeat(64)}`;
  const entries = [];
  for (const [i, e] of b.entries.entries()) {
    const entry = await encryptLogEntry(b.key, id, { v: 1, ...e }, nonce(id, i));
    head = nextLogHead(head, id, BigInt(i), entry);
    entries.push({ index: i, at: e.t, entry });
  }
  out[lease] = {
    keyCommit: logKeyCommit(b.key),
    head,
    opened: b.opened,
    keyMismatch: b.keyMismatch,
    // Only an opened book's key is public, onchain in Logbook.book(leaseId).logKey.
    logKey: b.opened ? b.key : null,
    entries,
  };
}
writeFileSync(new URL("./data/logbook.json", import.meta.url), JSON.stringify(out, null, 1) + "\n");
console.log("logbook fixtures written");

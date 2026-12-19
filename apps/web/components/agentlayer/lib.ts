// Pure helpers for the agent layer pages, safe on the server and in the browser: status codes, asset masks,
// compartment trees, the EIP-712 Accept message an agent signs, and the Proof Handshake presentation format.
import { recoverTypedDataAddress, toHex, type Address, type Hex } from "viem";
import { decryptLogEntry, LogEntriesSchema, type AgentRow, type AgentStatus, type LogPlain, type OrderLease, type Slip } from "@atreid/shared";

export const ALL_MASK = (1n << 256n) - 1n;
const U64 = (1n << 64n) - 1n;
const U256 = ALL_MASK;

/** AgentRegistry.Status: UNKNOWN, ACTIVE, EXPIRED, CUT. */
export const STATUS: AgentStatus[] = ["unknown", "active", "expired", "cut"];
export const statusFrom = (n: number | bigint): AgentStatus => STATUS[Number(n)] ?? "unknown";

export const isAddr = (s: string): s is Address => /^0x[0-9a-fA-F]{40}$/.test(s.trim());
export const isHex32 = (s: string): s is Hex => /^0x[0-9a-fA-F]{64}$/.test(s.trim());
export const ZERO32: Hex = `0x${"0".repeat(64)}`;
export const ZERO_ADDR: Address = "0x0000000000000000000000000000000000000000";

/** A whole number from decimal or 0x hex text, or null. */
export function parseUint(s: string | number | bigint, max = U256): bigint | null {
  try {
    if (typeof s === "number") return Number.isSafeInteger(s) && s >= 0 && BigInt(s) <= max ? BigInt(s) : null;
    if (typeof s === "bigint") return s >= 0n && s <= max ? s : null;
    const t = s.trim();
    if (!/^(0x[0-9a-fA-F]+|\d+)$/.test(t)) return null;
    const v = BigInt(t);
    return v <= max ? v : null;
  } catch {
    return null;
  }
}

/** Slots whose bit is set, lowest first. */
export function maskSlots(mask: bigint | string): number[] {
  let m = BigInt(mask);
  const out: number[] = [];
  for (let i = 0; m > 0n && i < 256; i++, m >>= 1n) if (m & 1n) out.push(i);
  return out;
}
export const slotsToMask = (slots: number[]): bigint => slots.reduce((m, s) => m | (1n << BigInt(s)), 0n);
export const isSubsetMask = (child: bigint, parent: bigint) => child !== 0n && (child & parent) === child;

/** Asset names for a mask, or "all" for a top agent's full mask. Slots with no listed asset show as "Slot n". */
export function maskNames(mask: bigint | string, assets: { slot: number; ticker: string }[]): string[] | "all" {
  if (BigInt(mask) === ALL_MASK) return "all";
  const by = new Map(assets.map((a) => [a.slot, a.ticker]));
  return maskSlots(mask).map((s) => by.get(s) ?? `Slot ${s}`);
}

export type AgentTree = { top: AgentRow; nodes: AgentRow[] };

/** Top agents with their compartments in depth first order (parents before children, oldest first). */
export function agentTrees(agents: AgentRow[]): AgentTree[] {
  const kids = new Map<string, AgentRow[]>();
  for (const a of agents) {
    if (!a.parent) continue;
    const k = a.parent.toLowerCase();
    kids.set(k, [...(kids.get(k) ?? []), a]);
  }
  for (const list of kids.values()) list.sort((x, y) => x.registeredAt.localeCompare(y.registeredAt));
  const walk = (a: AgentRow, out: AgentRow[], seen: Set<string>) => {
    for (const c of kids.get(a.address.toLowerCase()) ?? []) {
      if (seen.has(c.address.toLowerCase())) continue;
      seen.add(c.address.toLowerCase());
      out.push(c);
      walk(c, out, seen);
    }
    return out;
  };
  return agents.filter((a) => !a.parent).map((top) => ({ top, nodes: walk(top, [], new Set([top.address.toLowerCase()])) }));
}

// ---------- EIP-712 Accept (AgentRegistry, docs/19 section 2) ----------

export const ACCEPT_TYPES = {
  Accept: [
    { name: "owner", type: "address" },
    { name: "agent", type: "address" },
    { name: "leaseId", type: "uint256" },
    { name: "deadline", type: "uint64" },
  ],
} as const;

export type AcceptArgs = { chainId: number; registry: Address; owner: Address; agent: Address; leaseId: bigint; deadline: bigint };

export const acceptTypedData = (a: AcceptArgs) => ({
  domain: { name: "Atreid AgentRegistry", version: "1", chainId: a.chainId, verifyingContract: a.registry },
  types: ACCEPT_TYPES,
  primaryType: "Accept" as const,
  message: { owner: a.owner, agent: a.agent, leaseId: a.leaseId, deadline: a.deadline },
});

/** The same message as eth_signTypedData_v4 JSON, ready to hand to the agent's signer. */
export function acceptJson(a: AcceptArgs): string {
  const td = acceptTypedData(a);
  return JSON.stringify(
    {
      types: {
        EIP712Domain: [
          { name: "name", type: "string" },
          { name: "version", type: "string" },
          { name: "chainId", type: "uint256" },
          { name: "verifyingContract", type: "address" },
        ],
        ...td.types,
      },
      primaryType: td.primaryType,
      domain: td.domain,
      message: { ...td.message, leaseId: td.message.leaseId.toString(), deadline: td.message.deadline.toString() },
    },
    null,
    2,
  );
}

/** Who signed the Accept message, or null for a malformed signature. A contract agent (ERC-1271) never matches here. */
export async function acceptSigner(a: AcceptArgs, signature: string): Promise<Address | null> {
  if (!/^0x[0-9a-fA-F]+$/.test(signature.trim())) return null;
  try {
    return await recoverTypedDataAddress({ ...acceptTypedData(a), signature: signature.trim() as Hex });
  } catch {
    return null;
  }
}

// ---------- Proof Handshake presentations (docs/19 section 4) ----------

export type Presentation = { root: bigint; epoch: bigint; minTier: number; freshAfter: bigint; requireClean: boolean; scope: bigint; nullifier: bigint };
export const PRESENTATION_FIELDS = ["root", "epoch", "minTier", "freshAfter", "requireClean", "scope", "nullifier"] as const;

/** Reads a pasted presentation: the seven public fields and the proof, flat or as { presentation, proof }. */
export function parsePresentation(text: string): { ok: true; p: Presentation; proof: Hex } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "This is not valid JSON." };
  }
  if (!raw || typeof raw !== "object") return { ok: false, error: "Paste a JSON object." };
  const o = raw as Record<string, unknown>;
  const f = (o.presentation && typeof o.presentation === "object" ? o.presentation : o) as Record<string, unknown>;
  const missing = PRESENTATION_FIELDS.filter((k) => f[k] === undefined);
  if (missing.length) return { ok: false, error: `Missing ${missing.join(", ")}.` };
  const root = parseUint(f.root as string);
  const epoch = parseUint(f.epoch as string, U64);
  const minTier = parseUint(f.minTier as string, 255n);
  const freshAfter = parseUint(f.freshAfter as string, U64);
  const scope = parseUint(f.scope as string);
  const nullifier = parseUint(f.nullifier as string);
  const clean = f.requireClean;
  if (root === null) return { ok: false, error: "root must be a whole number." };
  if (epoch === null) return { ok: false, error: "epoch must be a whole number below 2^64." };
  if (minTier === null) return { ok: false, error: "minTier must be a whole number from 0 to 255." };
  if (freshAfter === null) return { ok: false, error: "freshAfter must be a whole number below 2^64." };
  if (typeof clean !== "boolean") return { ok: false, error: "requireClean must be true or false." };
  if (scope === null) return { ok: false, error: "scope must be a whole number." };
  if (nullifier === null) return { ok: false, error: "nullifier must be a whole number." };
  const proof = typeof o.proof === "string" ? o.proof.trim() : "";
  if (!/^0x([0-9a-fA-F]{2})+$/.test(proof)) return { ok: false, error: "proof must be 0x hex bytes." };
  return { ok: true, p: { root, epoch, minTier: Number(minTier), freshAfter, requireClean: clean, scope, nullifier }, proof: proof as Hex };
}

/** The seven public inputs as bytes32, in circuit order (what HandshakeGate passes to the verifier). */
export const presentationInputs = (p: Presentation): Hex[] =>
  [p.root, p.epoch, BigInt(p.minTier), p.freshAfter, p.requireClean ? 1n : 0n, p.scope, p.nullifier].map((v) => toHex(v, { size: 32 }));

// ---------- Logbook (docs/19 section 5) ----------

export type BookRead = { index: number; at: string; plain: LogPlain | null };

/** Fetches a book's entries and decrypts each one in this browser; an entry that fails stays null (sealed). */
export async function readBook(leaseId: string, logKey: Hex, fetcher: typeof fetch = fetch): Promise<BookRead[]> {
  const res = await fetcher(`/api/agent-layer/logbook/${leaseId}`, { cache: "no-store" });
  if (!res.ok) throw new Error("The entries could not be loaded. Try again in a moment.");
  const entries = LogEntriesSchema.parse(await res.json());
  return Promise.all(entries.map(async (e) => ({ index: e.index, at: e.at, plain: await decryptLogEntry(logKey, BigInt(leaseId), e.entry as Hex).catch(() => null) })));
}

// ---------- Standing orders (docs/19 section 6) ----------

/** Armed, fired and cancelled counts per Lease, busiest first. */
export function orderLeases(slips: Slip[]): OrderLease[] {
  const m = new Map<string, OrderLease>();
  for (const s of slips) {
    const r = m.get(s.leaseId) ?? { leaseId: s.leaseId, leaseName: s.leaseName, armed: 0, fired: 0, cancelled: 0 };
    if (s.state === "armed") r.armed++;
    if (s.state === "fired") r.fired++;
    if (s.state === "cancelled") r.cancelled++;
    m.set(s.leaseId, r);
  }
  return [...m.values()].sort((a, b) => b.armed + b.fired - (a.armed + a.fired));
}


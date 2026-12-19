// Machine Treaties (docs/21 section 3): two wallets put up bonds and prove every period, without showing their terms
// or agents, that each agent kept its word.
import { toHex, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { FR, poseidon2 } from "@atreid/veil";
import { agentRegistryAbi, creditRegistryAbi, leaseRegistryAbi, treatyDeskAbi } from "@atreid/shared";
import type { ProveFn } from "../client.js";
import { ROSTER_EPOCH_SECONDS, buildRoster, handshakeKeyHash, rosterLeaf, rosterOf, type HandshakeAddresses } from "./handshake.js";

/** "treaty.party" and "treaty.terms" as field elements (packages/circuits/treaty). */
export const TREATY_PARTY = 0x7472656174792e7061727479n;
export const TREATY_TERMS = 0x7472656174792e7465726d73n;
const U64 = (1n << 64n) - 1n;

/** maxAge: the oldest allowed health proof in seconds, counted at the start of the roster hour. */
export type TreatyTerms = { minTier: number; maxAge: bigint; requireClean: boolean };

/** Key hashes are public, so a guessable salt would show which agent signed. */
export const newTreatySalt = (): bigint => BigInt(toHex(globalThis.crypto.getRandomValues(new Uint8Array(31))));

/** What a side gives its counterparty: it hides the agent and still lets the counterparty check the commitment. */
export const partyTag = (keyHash: bigint, salt: bigint): bigint => poseidon2([TREATY_PARTY, keyHash, salt]);

export function termsCommitment(tag: bigint, t: TreatyTerms): bigint {
  if (tag < 0n || tag >= FR) throw new Error("the party tag must be a field element");
  if (!Number.isInteger(t.minTier) || t.minTier < 0 || t.minTier > 3) throw new Error("a tier is 0 to 3");
  if (t.maxAge <= 0n || t.maxAge > U64) throw new Error("the age of a health proof must be positive");
  return poseidon2([TREATY_TERMS, tag, BigInt(t.minTier), t.maxAge, t.requireClean ? 1n : 0n]);
}

// ---------- what the two sides exchange ----------

/** Goes to the counterparty. It hides the agent. */
export type TreatyCard = { tag: bigint; terms: TreatyTerms };
/** Stays with the side's Helm. */
export type TreatyKey = { agent: Address; salt: bigint; terms: TreatyTerms };

const termsJson = (t: TreatyTerms) => ({ minTier: t.minTier, maxAge: t.maxAge.toString(), requireClean: t.requireClean });
const termsFrom = (j: unknown): TreatyTerms => {
  const t = j as { minTier?: unknown; maxAge?: unknown; requireClean?: unknown } | undefined;
  if (typeof t?.minTier !== "number" || typeof t.maxAge !== "string" || !/^\d{1,20}$/.test(t.maxAge) || typeof t.requireClean !== "boolean") throw new Error("the terms are incomplete");
  return { minTier: t.minTier, maxAge: BigInt(t.maxAge), requireClean: t.requireClean };
};

/** A fresh card and key for one agent. `keyHash` is its handshake key hash from the registry. */
export function newTreatySide(agent: Address, keyHash: bigint, terms: TreatyTerms): { card: string; key: string; commitment: bigint } {
  if (keyHash === 0n) throw new Error("the agent has no handshake key");
  const salt = newTreatySalt();
  const tag = partyTag(keyHash, salt);
  const commitment = termsCommitment(tag, terms);
  return {
    card: JSON.stringify({ treatyCard: 1, tag: tag.toString(), terms: termsJson(terms) }),
    key: JSON.stringify({ treatyKey: 1, agent, salt: salt.toString(), terms: termsJson(terms) }),
    commitment,
  };
}
export function parseTreatyCard(json: string): TreatyCard & { commitment: bigint } {
  const j = JSON.parse(json) as { treatyCard?: number; tag?: string; terms?: unknown };
  if (j.treatyCard !== 1 || !/^\d{1,78}$/.test(j.tag ?? "")) throw new Error("this is not a treaty card");
  const tag = BigInt(j.tag!), terms = termsFrom(j.terms);
  return { tag, terms, commitment: termsCommitment(tag, terms) };
}
export function parseTreatyKey(json: string): TreatyKey {
  const j = JSON.parse(json) as { treatyKey?: number; agent?: string; salt?: string; terms?: unknown };
  if (j.treatyKey !== 1 || !/^0x[0-9a-fA-F]{40}$/.test(j.agent ?? "") || !/^\d{1,78}$/.test(j.salt ?? "")) throw new Error("this is not a treaty key file");
  return { agent: j.agent as Address, salt: BigInt(j.salt!), terms: termsFrom(j.terms) };
}

// ---------- periods ----------

export type TreatyClock = { start: bigint; period: bigint; periods: number };

/** The period a roster hour belongs to, or null when it starts outside the treaty. Same rule as TreatyDesk.comply. */
export function periodOf(c: TreatyClock, epoch: bigint): number | null {
  const at = epoch * ROSTER_EPOCH_SECONDS;
  if (at < c.start) return null;
  const k = (at - c.start) / c.period;
  return k < BigInt(c.periods) ? Number(k) : null;
}

/** When the proof of period `k` must be onchain. */
export const treatyDeadline = (c: TreatyClock, k: number): bigint => c.start + BigInt(k + 1) * c.period + 3600n;

export type TreatyProof = { epoch: bigint; root: bigint; proof: Hex };

/** Proves the terms from the newest roster hour the agent is enrolled in (this hour or the last). */
export async function proveTreaty(o: {
  client: PublicClient; addresses: HandshakeAddresses; agent: Address; secret: bigint; salt: bigint; terms: TreatyTerms; prove: ProveFn; fromBlock: bigint; now?: () => number;
}): Promise<TreatyProof> {
  const { client, addresses: a, terms: t } = o;
  const hour = BigInt(Math.floor((o.now?.() ?? Date.now() / 1000) / Number(ROSTER_EPOCH_SECONDS)));
  const keyHash = handshakeKeyHash(o.secret);
  for (const epoch of [hour, hour - 1n]) {
    const leaves = await rosterOf(client, a.roster, epoch, o.fromBlock);
    const mine = leaves.find((l) => l.agent.toLowerCase() === o.agent.toLowerCase());
    if (!mine) continue;
    const { leaseId } = (await client.readContract({ address: a.registry, abi: agentRegistryAbi, functionName: "agent", args: [o.agent] })) as { leaseId: bigint };
    const at = { blockNumber: mine.block };
    const [lease, tierV, lapsed] = await Promise.all([
      client.readContract({ address: a.leases, abi: leaseRegistryAbi, functionName: "lease", args: [leaseId], ...at }) as Promise<{ lastProof: bigint }>,
      client.readContract({ address: a.credit, abi: creditRegistryAbi, functionName: "tierOf", args: [leaseId], ...at }) as Promise<number>,
      client.readContract({ address: a.credit, abi: creditRegistryAbi, functionName: "lapsedOnRecord", args: [leaseId], ...at }) as Promise<boolean>,
    ]);
    const tier = Number(tierV);
    const lastProof = BigInt(lease.lastProof);
    if (rosterLeaf(keyHash, tier, lastProof, !lapsed, epoch) !== mine.leaf) throw new Error("the roster leaf does not match this secret; was the handshake key changed?");
    // Said here, because a failed proof only says "constraint".
    if (tier < t.minTier) throw new Error(`the treaty asks for tier ${t.minTier}, the Lease has ${tier}`);
    if (lastProof + t.maxAge < epoch * ROSTER_EPOCH_SECONDS) throw new Error("the last health proof is older than the treaty allows");
    if (t.requireClean && lapsed) throw new Error("the treaty allows no lapse on record");
    const tree = buildRoster(leaves);
    const path = tree.path(Number(mine.index));
    const root = tree.root();
    const { proof } = await o.prove("treaty", {
      root: root.toString(), epoch: epoch.toString(), commitment: termsCommitment(partyTag(keyHash, o.salt), t).toString(),
      secret: o.secret.toString(), salt: o.salt.toString(), min_tier: String(t.minTier), max_age: t.maxAge.toString(), require_clean: t.requireClean,
      tier: String(tier), last_proof: lastProof.toString(), clean: !lapsed,
      siblings: path.siblings.map(String), indices: path.indices.map((i) => i === 1),
    });
    return { epoch, root, proof };
  }
  throw new Error("this agent is not enrolled in the roster for this hour or the last; enroll it first");
}

type Side = { commitment: bigint; kept: bigint };
/**
 * Proves the running period of every treaty this key signed, once per period. Safe to call often: it sends nothing when
 * the period is already proven. Returns one line per treaty that needed something.
 */
export async function keepTreaties(o: {
  client: PublicClient; wallet: WalletClient; desk: Address; party: Address; addresses: HandshakeAddresses; secret: bigint; keys: TreatyKey[]; prove: ProveFn; fromBlock: bigint; now?: () => number;
}): Promise<{ id: bigint; ok: boolean; note: string }[]> {
  const out: { id: bigint; ok: boolean; note: string }[] = [];
  if (!o.keys.length) return out;
  const read = (functionName: "treatiesOf" | "treaty", args: unknown[]) => o.client.readContract({ address: o.desk, abi: treatyDeskAbi, functionName, args: args as never });
  const hash = handshakeKeyHash(o.secret);
  const mine = new Map(o.keys.map((k) => [termsCommitment(partyTag(hash, k.salt), k.terms), k]));
  const hour = BigInt(Math.floor((o.now?.() ?? Date.now() / 1000) / Number(ROSTER_EPOCH_SECONDS)));
  for (const id of (await read("treatiesOf", [o.party])) as readonly bigint[]) {
    const t = (await read("treaty", [id])) as unknown as { state: number; start: bigint; period: number; periods: number; a: Side; b: Side };
    if (t.state !== 2) continue;
    const side = mine.has(t.a.commitment) ? 1 : mine.has(t.b.commitment) ? 2 : 0;
    if (!side) continue;
    const s = side === 1 ? t.a : t.b;
    const clock = { start: t.start, period: BigInt(t.period), periods: t.periods };
    const open = (e: bigint) => { const k = periodOf(clock, e); return k !== null && ((s.kept >> BigInt(k)) & 1n) === 0n; };
    if (!open(hour) && !open(hour - 1n)) continue;
    try {
      const key = mine.get(s.commitment)!;
      const p = await proveTreaty({ ...o, agent: key.agent, salt: key.salt, terms: key.terms });
      if (!open(p.epoch)) continue; // the only hour with a proof belongs to a period already proven
      const { request } = await o.client.simulateContract({ address: o.desk, abi: treatyDeskAbi, functionName: "comply", args: [id, side, p.epoch, p.root, p.proof], account: o.wallet.account! });
      const r = await o.client.waitForTransactionReceipt({ hash: await o.wallet.writeContract(request as never) });
      out.push({ id, ok: r.status === "success", note: r.status === "success" ? `period ${periodOf(clock, p.epoch)} proven` : "the proof transaction failed" });
    } catch (e) {
      out.push({ id, ok: false, note: String((e as { shortMessage?: string }).shortMessage ?? (e as Error).message).slice(0, 160) });
    }
  }
  return out;
}

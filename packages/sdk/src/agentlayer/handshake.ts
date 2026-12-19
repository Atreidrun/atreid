// Proof Handshake (docs/19 section 4): an agent shows that its Lease is fresh and in good standing, without
// showing which Lease, to another agent or a service. The roster is a per hour tree built onchain; the proof
// comes from the `handshake` circuit.
import { encodeAbiParameters, keccak256, parseAbiItem, toHex, type Address, type Hex, type PublicClient } from "viem";
import { FR, G, MerkleTree, keyHash, mul, poseidon2 } from "@atreid/veil";
import { agentRegistryAbi, creditRegistryAbi, handshakeGateAbi, handshakeRosterAbi, leaseRegistryAbi } from "@atreid/shared";
import type { ProveFn } from "../client.js";

/** "handshake.leaf" and "handshake.null" as field elements (packages/circuits/handshake). */
export const HS_LEAF = 0x68616e647368616b652e6c656166n;
export const HS_NULL = 0x68616e647368616b652e6e756c6cn;
export const ROSTER_EPOCH_SECONDS = 3600n;

/** The key hash an agent registers: Poseidon2 of the Grumpkin public key, like every Atreid key. */
export const handshakeKeyHash = (secret: bigint): bigint => {
  if (secret <= 0n || secret >= FR) throw new Error("handshake secret must be a nonzero field element");
  return keyHash(mul(secret, G));
};

export const rosterLeaf = (keyHashV: bigint, tier: number, lastProof: bigint, clean: boolean, epoch: bigint): bigint =>
  poseidon2([HS_LEAF, keyHashV, BigInt(tier), lastProof, clean ? 1n : 0n, epoch]);

export const presentationNullifier = (secret: bigint, scope: bigint): bigint => poseidon2([HS_NULL, secret, scope]);

/** The scope a consumer contract uses: keccak256(abi.encode(chainId, consumer, tag)) mod the field. */
export const scopeFor = (chainId: number, consumer: Address, tag: Hex): bigint =>
  BigInt(keccak256(encodeAbiParameters([{ type: "uint256" }, { type: "address" }, { type: "bytes32" }], [BigInt(chainId), consumer, tag]))) % FR;

/** An off chain scope for a service that is not a contract: the hash of its name and the day, mod the field. */
export const serviceScope = (service: string, day: number): bigint =>
  BigInt(keccak256(encodeAbiParameters([{ type: "string" }, { type: "uint256" }], [`atreid.handshake.service:${service}`, BigInt(day)]))) % FR;

export type Terms = { minTier: number; freshAfter: bigint; requireClean: boolean; scope: bigint };
export type Presentation = { root: bigint; epoch: bigint; minTier: number; freshAfter: bigint; requireClean: boolean; scope: bigint; nullifier: bigint };
export type SignedPresentation = { presentation: Presentation; proof: Hex };

export const ENROLLED_EVENT = parseAbiItem("event Enrolled(uint64 indexed epoch, address indexed agent, uint256 index, uint256 leaf, uint256 root)");

export type RosterLeaf = { agent: Address; index: bigint; leaf: bigint; root: bigint; block: bigint };

/** Every enrollment of one epoch, in tree order. */
export async function rosterOf(client: PublicClient, roster: Address, epoch: bigint, fromBlock: bigint): Promise<RosterLeaf[]> {
  const logs = await client.getLogs({ address: roster, event: ENROLLED_EVENT, args: { epoch }, fromBlock, toBlock: "latest" });
  return logs
    .map((l) => ({ agent: l.args.agent!, index: l.args.index!, leaf: l.args.leaf!, root: l.args.root!, block: l.blockNumber }))
    .sort((a, b) => (a.index < b.index ? -1 : 1));
}

/** Rebuilds the tree from the leaves. Throws if the leaves are not contiguous from 0. */
export function buildRoster(leaves: { index: bigint; leaf: bigint }[]): MerkleTree {
  const t = new MerkleTree();
  leaves.forEach((l, i) => {
    if (l.index !== BigInt(i)) throw new Error(`roster leaf ${i} is missing`);
    t.insert(l.leaf);
  });
  return t;
}

export const toPublicInputs = (p: Presentation): Hex[] =>
  [p.root, p.epoch, BigInt(p.minTier), p.freshAfter, p.requireClean ? 1n : 0n, p.scope, p.nullifier].map((v) => toHex(v, { size: 32 }));

export type HandshakeAddresses = { registry: Address; roster: Address; gate: Address; leases: Address; credit: Address };

/**
 * Builds and proves a presentation for `agent` in the newest epoch it is enrolled in (this hour or the last).
 * The leaf values are read at the enrollment block, so they match the leaf exactly.
 */
export async function present(o: {
  client: PublicClient; addresses: HandshakeAddresses; agent: Address; secret: bigint; terms: Terms; prove: ProveFn; fromBlock: bigint;
}): Promise<SignedPresentation> {
  const { client, addresses: a } = o;
  const now = (await client.readContract({ address: a.roster, abi: handshakeRosterAbi, functionName: "epochNow" })) as bigint;
  for (const epoch of [now, now - 1n]) {
    const leaves = await rosterOf(client, a.roster, epoch, o.fromBlock);
    const mine = leaves.find((l) => l.agent.toLowerCase() === o.agent.toLowerCase());
    if (!mine) continue;
    const info = (await client.readContract({ address: a.registry, abi: agentRegistryAbi, functionName: "agent", args: [o.agent] })) as { leaseId: bigint };
    const at = { blockNumber: mine.block };
    const [lease, tier, lapsed] = await Promise.all([
      client.readContract({ address: a.leases, abi: leaseRegistryAbi, functionName: "lease", args: [info.leaseId], ...at }) as Promise<{ lastProof: bigint }>,
      client.readContract({ address: a.credit, abi: creditRegistryAbi, functionName: "tierOf", args: [info.leaseId], ...at }) as Promise<number>,
      client.readContract({ address: a.credit, abi: creditRegistryAbi, functionName: "lapsedOnRecord", args: [info.leaseId], ...at }) as Promise<boolean>,
    ]);
    const kh = handshakeKeyHash(o.secret);
    const leaf = rosterLeaf(kh, Number(tier), BigInt(lease.lastProof), !lapsed, epoch);
    if (leaf !== mine.leaf) throw new Error("the roster leaf does not match this secret; was the handshake key changed?");
    const tree = buildRoster(leaves);
    const path = tree.path(Number(mine.index));
    const p: Presentation = {
      root: tree.root(), epoch, minTier: o.terms.minTier, freshAfter: o.terms.freshAfter, requireClean: o.terms.requireClean,
      scope: o.terms.scope, nullifier: presentationNullifier(o.secret, o.terms.scope),
    };
    const inputs = {
      root: p.root.toString(), epoch: p.epoch.toString(), min_tier: String(p.minTier), fresh_after: p.freshAfter.toString(),
      require_clean: p.requireClean, scope: p.scope.toString(), nullifier: p.nullifier.toString(),
      secret: o.secret.toString(), tier: String(tier), last_proof: BigInt(lease.lastProof).toString(), clean: !lapsed,
      siblings: path.siblings.map(String), indices: path.indices.map((i) => i === 1),
    };
    const { proof } = await o.prove("handshake", inputs);
    return { presentation: p, proof };
  }
  throw new Error("this agent is not enrolled in the roster for this hour or the last; enroll it first");
}

/** Checks a presentation with HandshakeGate.verify (eth_call). */
/** The terms a service asks for. HandshakeGate checks only the proof and the scope, so the service checks these. */
export type HandshakeTerms = { scope: bigint; minTier?: number; freshAfter?: bigint; requireClean?: boolean; maxAgeEpochs?: bigint; nowEpoch?: bigint };

/** True when the presentation asks for at least what the service wants and names the service's scope. */
export function meetsTerms(p: Presentation, want: HandshakeTerms): boolean {
  if (p.scope !== want.scope) return false;
  if (want.minTier !== undefined && p.minTier < want.minTier) return false;
  if (want.freshAfter !== undefined && p.freshAfter < want.freshAfter) return false;
  if (want.requireClean && !p.requireClean) return false;
  if (want.maxAgeEpochs !== undefined && want.nowEpoch !== undefined && p.epoch + want.maxAgeEpochs < want.nowEpoch) return false;
  return true;
}

/** Checks the proof with HandshakeGate.verify, and the terms first when the service passes them. */
export async function verifyPresentation(client: PublicClient, gate: Address, s: SignedPresentation, want?: HandshakeTerms): Promise<boolean> {
  if (want && !meetsTerms(s.presentation, want)) return false;
  try {
    return (await client.readContract({ address: gate, abi: handshakeGateAbi, functionName: "verify", args: [presentationArg(s.presentation), s.proof] })) as boolean;
  } catch {
    return false;
  }
}

export const presentationArg = (p: Presentation) => ({
  root: p.root, epoch: p.epoch, minTier: p.minTier, freshAfter: p.freshAfter, requireClean: p.requireClean, scope: p.scope, nullifier: p.nullifier,
});

/** JSON form for HTTP headers or A2A messages: every number as a decimal string. */
export const encodePresentation = (s: SignedPresentation): string =>
  JSON.stringify({ ...Object.fromEntries(Object.entries(s.presentation).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v])), proof: s.proof });

export function decodePresentation(json: string): SignedPresentation {
  const j = JSON.parse(json) as Record<string, string | number | boolean>;
  const big = (k: string) => BigInt(String(j[k]));
  return {
    presentation: {
      root: big("root"), epoch: big("epoch"), minTier: Number(j.minTier), freshAfter: big("freshAfter"), requireClean: j.requireClean === true || j.requireClean === "true",
      scope: big("scope"), nullifier: big("nullifier"),
    },
    proof: String(j.proof) as Hex,
  };
}

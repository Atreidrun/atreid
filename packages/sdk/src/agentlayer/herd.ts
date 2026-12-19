// Herd Immunity (docs/21 section 4): a sealed manifest of component fingerprints, and a proof that none of them is on
// the current list. Manifests are stated by the owner; nothing here can tell which model really runs.
import { toHex, type Address, type Hex, type PublicClient } from "viem";
import { poseidon2 } from "@atreid/veil";
import { COMPONENT_KINDS, fingerprint, herdGuardAbi, type Component } from "@atreid/shared";
import type { ProveFn } from "../client.js";

/** "herd.leaf", "herd.manifest" and "herd.list" as field elements (packages/circuits/herd, HerdGuard.sol). */
export const HERD_LEAF = 0x686572642e6c656166n;
export const HERD_MANIFEST = 0x686572642e6d616e6966657374n;
export const HERD_LIST = 0x686572642e6c697374n;
export const HERD_PLACES = 8;
export const HERD_MAX_THREATS = 64;

export { COMPONENT_KINDS, fingerprint, type Component };

/** Everything needed to prove or to open a manifest later. It stays with the owner. */
export type Manifest = { agent: Address; fingerprints: bigint[]; blinds: bigint[] };

export function newManifest(agent: Address, components: Component[]): Manifest {
  if (components.length < 1 || components.length > HERD_PLACES) throw new Error(`a manifest has 1 to ${HERD_PLACES} components`);
  const f = components.map(fingerprint);
  if (new Set(f).size !== f.length) throw new Error("a component is listed twice");
  return {
    agent,
    fingerprints: [...f, ...Array<bigint>(HERD_PLACES - f.length).fill(0n)],
    // Fingerprints are guessable, so each place has its own random blind.
    blinds: Array.from({ length: HERD_PLACES }, () => BigInt(toHex(globalThis.crypto.getRandomValues(new Uint8Array(31))))),
  };
}

export const manifestLeaves = (m: Manifest): bigint[] => m.fingerprints.map((f, i) => poseidon2([HERD_LEAF, f, m.blinds[i]!]));
export const manifestCommitment = (m: Manifest): bigint => poseidon2([HERD_MANIFEST, BigInt(m.agent), ...manifestLeaves(m)]);

/** The running hash of a season's list, as HerdGuard keeps it. */
export const listHash = (season: bigint, threats: readonly bigint[]): bigint => threats.reduce((acc, t) => poseidon2([acc, t]), poseidon2([HERD_LIST, season]));

/** Arguments of HerdGuard.report for the place holding `fp`. */
export function openPlace(m: Manifest, fp: bigint): { place: bigint; fingerprint: bigint; blind: bigint; leaves: bigint[] } {
  const i = m.fingerprints.indexOf(fp);
  if (fp === 0n || i < 0) throw new Error("this component is not in the manifest");
  return { place: BigInt(i), fingerprint: fp, blind: m.blinds[i]!, leaves: manifestLeaves(m) };
}

export const manifestToJson = (m: Manifest): string =>
  JSON.stringify({ v: 1, agent: m.agent, fingerprints: m.fingerprints.map(String), blinds: m.blinds.map(String) });
export function manifestFromJson(json: string): Manifest {
  const j = JSON.parse(json) as { v?: number; agent?: string; fingerprints?: string[]; blinds?: string[] };
  if (j.v !== 1 || !j.agent || j.fingerprints?.length !== HERD_PLACES || j.blinds?.length !== HERD_PLACES) throw new Error("this is not a manifest file");
  return { agent: j.agent as Address, fingerprints: j.fingerprints.map(BigInt), blinds: j.blinds.map(BigInt) };
}

/** Witness of the `herd` circuit. Throws before proving when a component is listed; that answer stays on this machine. */
export function herdInputs(m: Manifest, season: bigint, threats: readonly bigint[]) {
  if (!threats.length) throw new Error("the list is empty; there is nothing to prove yet");
  if (threats.length > HERD_MAX_THREATS) throw new Error("the list is longer than the circuit allows");
  if (m.fingerprints.some((f) => f !== 0n && threats.includes(f))) throw new Error("a component of this agent is on the list");
  return {
    agent: BigInt(m.agent).toString(), commitment: manifestCommitment(m).toString(), acc: listHash(season, threats).toString(), count: String(threats.length),
    fingerprints: m.fingerprints.map(String), blinds: m.blinds.map(String), season: season.toString(),
    threats: [...threats, ...Array<bigint>(HERD_MAX_THREATS - threats.length).fill(0n)].map(String),
  };
}

export async function readList(client: PublicClient, guard: Address): Promise<{ season: bigint; threats: readonly bigint[] }> {
  const season = (await client.readContract({ address: guard, abi: herdGuardAbi, functionName: "seasonNow" })) as bigint;
  const threats = (await client.readContract({ address: guard, abi: herdGuardAbi, functionName: "threats", args: [season] })) as readonly bigint[];
  return { season: BigInt(season), threats };
}

/** The proof for HerdGuard.prove(agent, proof) against the list as it is now. */
export async function proveImmunity(o: { client: PublicClient; guard: Address; manifest: Manifest; prove: ProveFn }): Promise<Hex> {
  const { season, threats } = await readList(o.client, o.guard);
  return (await o.prove("herd", herdInputs(o.manifest, season, threats))).proof;
}

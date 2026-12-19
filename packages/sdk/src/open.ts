// Opening a Lease (docs/08 section 9, docs/18 section 7.1). The escape ciphertext carries
// (leaseSecret, viewKey) to the Lantern key, and lease_open proves it is correct.
import { encodeAbiParameters, parseAbiItem, parseEventLogs, type Address, type Chain, type Hex, type PublicClient, type WalletClient } from "viem";
import { shieldedPoolAbi, leaseRegistryAbi, lanternRegistryAbi } from "@atreid/shared";
import {
  type VeilKeys, deriveLeaseKeys, leaseKeyHash, poseidon2, encrypt, accountCommitment, accountFields, mul, G, randomFieldSecret,
} from "@atreid/veil";
import { emptyNote } from "./notes.js";
import type { ProveFn, TxPhase } from "./client.js";
import { AtreidRuleError, AtreidTxError, mapError } from "./errors.js";
import { writeWithHeadroom } from "./gas.js";

const opened = parseAbiItem("event LeaseOpened(uint256 indexed leaseId, address owner, uint256 ownerKeyHash, uint256 leaseKeyHash, uint256 viewKeyHash)");

/** Next unused Lease slot for this owner key: one past every slot already used onchain. */
export async function nextLeaseSlot(c: PublicClient, leases: Address, keys: VeilKeys, fromBlock = 0n): Promise<number> {
  // The RPC limits getLogs to 10M blocks per request: read from the deploy block in steps.
  const head = await c.getBlockNumber();
  const logs = [];
  for (let from = fromBlock; from <= head; from += 5_000_000n) {
    const to = from + 4_999_999n < head ? from + 4_999_999n : head;
    logs.push(...(await c.getLogs({ address: leases, event: opened, fromBlock: from, toBlock: to })));
  }
  const used = new Set(logs.filter((l) => l.args.ownerKeyHash === keys.ownerKeyHash).map((l) => l.args.leaseKeyHash));
  for (let s = 0; s < 256; s++) if (!used.has(leaseKeyHash(deriveLeaseKeys(keys, s).leaseSecret))) return s;
  throw new Error("No Lease slot left for this key.");
}

/**
 * Builds the lease_open proof, sends it and waits for the receipt. The Lease id is part of the proof, so it is read
 * just before proving and checked again before sending: if another Lease opened in between, the proof is rebuilt
 * (up to three times). The returned id comes from the LeaseOpened event of the confirmed transaction.
 */
export async function openLease(o: {
  client: PublicClient; wallet: WalletClient; prove: ProveFn; keys: VeilKeys; operatorKeyHash: bigint;
  addresses: { pool: Address; leases: Address; lantern: Address }; fromBlock?: bigint; chain?: Chain; onPhase?: (p: TxPhase) => void;
}): Promise<{ tx: Hex; leaseId: bigint; slot: number }> {
  if (o.operatorKeyHash === 0n || o.operatorKeyHash === o.keys.ownerKeyHash) throw new AtreidRuleError("BadOperator", "The operator key can't be empty or your own key.");
  const slot = await nextLeaseSlot(o.client, o.addresses.leases, o.keys, o.fromBlock ?? 0n);
  const { leaseSecret, viewKey } = deriveLeaseKeys(o.keys, slot);
  const nextId = () => o.client.readContract({ address: o.addresses.leases, abi: leaseRegistryAbi, functionName: "nextLeaseId" }) as Promise<bigint>;
  const lx = (await o.client.readContract({ address: o.addresses.lantern, abi: lanternRegistryAbi, functionName: "pubX" })) as bigint;
  const ly = (await o.client.readContract({ address: o.addresses.lantern, abi: lanternRegistryAbi, functionName: "pubY" })) as bigint;
  const lkh = leaseKeyHash(leaseSecret);
  const vkh = poseidon2([viewKey]);
  for (let attempt = 0; attempt < 3; attempt++) {
    const leaseId = await nextId();
    const r = randomFieldSecret();
    const esc = encrypt([leaseSecret, viewKey], { x: lx, y: ly }, r);
    const note = emptyNote(leaseId, lkh, o.keys.ownerKeyHash, o.operatorKeyHash, randomFieldSecret());
    const commitment = accountCommitment(note);
    o.onPhase?.({ phase: "proving", circuit: "lease_open" });
    let proof: Hex;
    try {
      ({ proof } = await o.prove("lease_open", {
        lease_id: leaseId.toString(), lease_key_hash_pub: lkh.toString(), owner_key_hash: o.keys.ownerKeyHash.toString(),
        operator_key_hash: o.operatorKeyHash.toString(), view_key_hash: vkh.toString(), lantern_x: lx.toString(), lantern_y: ly.toString(),
        escape: { ephemeral_x: esc.ephemeral.x.toString(), ephemeral_y: esc.ephemeral.y.toString(), data: esc.data.map(String), tag: esc.tag.toString() },
        commitment: commitment.toString(), owner_secret: o.keys.spendingKey.toString(), lease_secret: leaseSecret.toString(),
        view_key: viewKey.toString(), escape_r: r.toString(), salt: note.salt.toString(),
      }));
    } catch (e) {
      throw e instanceof AtreidRuleError ? e : new AtreidRuleError("ProofFailed", e instanceof Error ? e.message : String(e));
    }
    if ((await nextId()) !== leaseId) continue; // another Lease took this id while the proof was built
    const nc = encrypt(accountFields(note), mul(viewKey, G));
    const noteCiphertext = encodeAbiParameters([{ type: "uint256[2]" }, { type: "uint256[]" }, { type: "uint256" }], [[nc.ephemeral.x, nc.ephemeral.y], nc.data, nc.tag]);
    const owner = o.wallet.account!.address;
    let tx: Hex;
    try {
      o.onPhase?.({ phase: "wallet" });
      tx = await writeWithHeadroom(o.client, o.wallet, {
        address: o.addresses.pool, abi: shieldedPoolAbi, functionName: "openLease", chain: o.chain,
        args: [{
          owner, ownerKeyHash: o.keys.ownerKeyHash, operatorKeyHash: o.operatorKeyHash, leaseKeyHash: lkh,
          viewKeyHash: vkh, escape: [esc.ephemeral.x, esc.ephemeral.y, esc.data[0], esc.data[1], esc.tag], commitment, noteCiphertext,
        }, proof],
      });
    } catch (e) {
      throw mapError(e);
    }
    o.onPhase?.({ phase: "sent", hash: tx });
    let receipt;
    try {
      receipt = await o.client.waitForTransactionReceipt({ hash: tx });
    } catch {
      throw new AtreidTxError(tx, "Timeout");
    }
    if (receipt.status !== "success") throw new AtreidTxError(tx, "Reverted");
    const ev = parseEventLogs({ abi: leaseRegistryAbi, eventName: "LeaseOpened", logs: receipt.logs })
      .find((l) => l.address.toLowerCase() === o.addresses.leases.toLowerCase() && l.args.leaseKeyHash === lkh);
    if (!ev) throw new AtreidTxError(tx, "Reverted");
    o.onPhase?.({ phase: "confirmed", hash: tx });
    return { tx, leaseId: ev.args.leaseId, slot };
  }
  throw new AtreidRuleError("LeaseIdMoved", "Other Leases kept opening while the proof was built. Nothing was sent. Try again.");
}

/** For agent builders: a fresh operator key. Its hash goes into the Lease; the key goes into the agent. */
export function newOperatorKey(): { operatorKey: bigint; operatorKeyHash: bigint } {
  const k = randomFieldSecret();
  const P = mul(k, G);
  return { operatorKey: k, operatorKeyHash: poseidon2([P.x, P.y]) };
}

// Standing Orders (docs/19 section 6): reflexes the Helm runs while the brain is offline. The level is sealed
// onchain as a hash until the order fires; when it fires with a reveal, the contract checks the trigger against
// the core price epoch.
import { encodeAbiParameters, keccak256, toHex, type Address, type Hex, type PublicClient } from "viem";
import { priceEpochsAbi, standingOrdersAbi } from "@atreid/shared";

export const OrderKind = { PRICE_BELOW: 0, PRICE_ABOVE: 1, TIDE: 2 } as const;
export const OrderState = { NONE: 0, ARMED: 1, FIRED: 2, CANCELLED: 3 } as const;
export const TideState = { OPEN: 0, PRE_CLOSE: 1, CLOSED: 2 } as const;

export type Order = {
  leaseId: bigint; slot: number; kind: number; triggerWad: bigint; tideState: number; actionBps: number; reduce: boolean; expiresAt: bigint; salt: bigint;
};
export type Slip = { leaseId: bigint; orderHash: Hex; armedAt: bigint; expiresAt: bigint; state: number; firedAt: bigint; epoch: bigint; revealed: boolean };
export type EpochView = { id: bigint; openedAt: bigint; sessionState: number; prices: readonly bigint[] };

/** A random salt so two orders with the same terms never share a hash. */
export const newSalt = (): bigint => BigInt(toHex(globalThis.crypto.getRandomValues(new Uint8Array(31))));

/** The contract's own hash (eth_call), so the domain constant never drifts from the SDK. */
export async function orderHash(client: PublicClient, orders: Address, o: Order): Promise<Hex> {
  return (await client.readContract({ address: orders, abi: standingOrdersAbi, functionName: "orderHash", args: [o] })) as Hex;
}

/** Off chain twin of orderHash for tests and fixtures: keccak256(abi.encode(domain, order)). */
export const orderHashWith = (domain: Hex, o: Order): Hex =>
  keccak256(encodeAbiParameters(
    [{ type: "bytes32" }, { type: "tuple", components: [
      { name: "leaseId", type: "uint256" }, { name: "slot", type: "uint8" }, { name: "kind", type: "uint8" }, { name: "triggerWad", type: "uint128" },
      { name: "tideState", type: "uint8" }, { name: "actionBps", type: "uint16" }, { name: "reduce", type: "bool" }, { name: "expiresAt", type: "uint64" }, { name: "salt", type: "uint256" },
    ] }],
    [domain, o],
  ));

/** Same rule as StandingOrders.fire. */
export function triggered(o: Order, e: EpochView): boolean {
  if (o.kind === OrderKind.TIDE) return e.sessionState === o.tideState;
  const p = e.prices[o.slot] ?? 0n;
  if (o.kind === OrderKind.PRICE_BELOW) return p !== 0n && p <= o.triggerWad;
  if (o.kind === OrderKind.PRICE_ABOVE) return p !== 0n && p >= o.triggerWad;
  return false;
}

/** BatchSettler's batch length in seconds. */
const BATCH_SECONDS = 60n;

/**
 * Silent Unwind (docs/21 section 5): the batch in which every order set off by a price epoch trades. All Helms work it
 * out from the epoch's opening time alone, so stops and dip buys of different agents meet and net in one batch.
 */
export const meetBatch = (openedAt: bigint): bigint => openedAt / BATCH_SECONDS + 3n;
/** Unix second at which that batch starts. */
export const meetsAt = (openedAt: bigint): number => Number(meetBatch(openedAt) * BATCH_SECONDS);

export async function latestEpoch(client: PublicClient, epochs: Address): Promise<EpochView> {
  const id = (await client.readContract({ address: epochs, abi: priceEpochsAbi, functionName: "current" })) as bigint;
  const e = (await client.readContract({ address: epochs, abi: priceEpochsAbi, functionName: "epoch", args: [id] })) as {
    openedAt: bigint; sessionState: number; prices: readonly bigint[];
  };
  return { id, openedAt: BigInt(e.openedAt), sessionState: Number(e.sessionState), prices: e.prices.map(BigInt) };
}

export async function readSlip(client: PublicClient, orders: Address, id: bigint): Promise<Slip> {
  return (await client.readContract({ address: orders, abi: standingOrdersAbi, functionName: "slip", args: [id] })) as Slip;
}

export function validateOrder(o: Omit<Order, "leaseId" | "salt">, nowSec: bigint): void {
  if (o.slot < 0 || o.slot > 31) throw new Error("slot must be 0 to 31");
  if (o.actionBps < 1 || o.actionBps > 10_000) throw new Error("actionBps must be 1 to 10000");
  if (o.kind !== OrderKind.TIDE && o.triggerWad <= 0n) throw new Error("a price order needs a trigger price");
  if (o.kind === OrderKind.TIDE && ![0, 1, 2].includes(o.tideState)) throw new Error("tideState must be OPEN, PRE_CLOSE or CLOSED");
  if (o.expiresAt <= nowSec || o.expiresAt > nowSec + 90n * 86_400n) throw new Error("an order expires within 90 days");
}

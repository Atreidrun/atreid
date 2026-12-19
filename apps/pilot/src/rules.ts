// The reference Pilot's judgment (docs/19 section 9). Rule based and deterministic, so its record can be checked.
// It sees only the intent and public facts: the owner's onchain limits, the registry, the tide, price epochs and
// the Lease's public health band. It never sees the portfolio.
import type { Address } from "viem";
import { agentLayer } from "@atreid/sdk";

type Approval = agentLayer.Approval;
type Policy = agentLayer.Policy;

export type RuleConfig = {
  /** Largest buy it co-signs in the two hours before the close, USDG units. */
  preCloseBuyLimit: bigint;
  /** Largest buy it co-signs at low tide, USDG units. 0 means none. */
  closedBuyLimit: bigint;
  /** A buy is refused after the asset moved more than this between the look back epoch and now. */
  fastMoveBps: bigint;
  /** Co-signs per agent per hour. */
  maxPerHour: number;
  /** Longest validity of an approval, seconds. */
  maxTtl: number;
};

export const DEFAULT_RULES: RuleConfig = { preCloseBuyLimit: 250_000_000n, closedBuyLimit: 0n, fastMoveBps: 500n, maxPerHour: 30, maxTtl: 900 };

export type Facts = {
  now: number;
  me: Address;
  policy: Policy;
  status: agentLayer.AgentStatusName;
  leaseActive: boolean;
  /** The newest public health band of the Lease: 0 Slack, 1 Taut, 2 Strained; null if never proven. */
  band: number | null;
  /** MarketCalendar state now: 0 open, 1 pre close, 2 closed. */
  tide: number;
  priceNow: bigint;
  priceThen: bigint;
  recentForAgent: number;
};

export type Judgment = { ok: true } | { ok: false; reason: string };
const no = (reason: string): Judgment => ({ ok: false, reason });

export function judge(a: Approval, f: Facts, c: RuleConfig = DEFAULT_RULES): Judgment {
  if (f.policy.pilot.toLowerCase() !== f.me.toLowerCase()) return no("this Pilot is not appointed for the agent");
  if (f.status !== "ACTIVE") return no(`the agent is ${f.status.toLowerCase()} in the registry`);
  if (!f.leaseActive) return no("the Lease is not active");
  if (a.deadline <= BigInt(f.now) || a.deadline > BigInt(f.now + c.maxTtl)) return no(`an approval must expire within ${c.maxTtl} seconds`);
  if (a.tideState !== f.tide) return no("the tide in the request is not the tide now");
  // Never sign outside the owner's written limits: that is the one thing a Pilot bond answers for.
  if (f.policy.maxOrderUsdg !== 0n && a.orderUsdg > f.policy.maxOrderUsdg) return no("the order is above the owner's limit");
  if (((f.policy.assetMask >> BigInt(a.slot)) & 1n) === 0n) return no("the asset is outside the owner's list");
  if (f.recentForAgent >= c.maxPerHour) return no("too many co-signs for this agent in the last hour");
  if (!a.buy) return { ok: true };
  if (f.band !== null && f.band > 0) return no("the Lease is not in the Slack band; no new buys until it is");
  if (f.tide === 1 && a.orderUsdg > c.preCloseBuyLimit) return no("buy too large this close to the bell");
  if (f.tide === 2 && a.orderUsdg > c.closedBuyLimit) return no("no new buys at low tide");
  if (f.priceNow === 0n) return no("the asset has no fresh price");
  if (f.priceThen !== 0n) {
    const diff = f.priceNow > f.priceThen ? f.priceNow - f.priceThen : f.priceThen - f.priceNow;
    if (diff * 10_000n > c.fastMoveBps * f.priceThen) return no(`the asset moved more than ${Number(c.fastMoveBps) / 100}% in the last epochs`);
  }
  return { ok: true };
}

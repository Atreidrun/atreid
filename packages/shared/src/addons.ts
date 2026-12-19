// Testnet add-ons (decision 2026-12-11): Decks and Riggers run as separate contracts next to the MVP and
// never change it. Same shapes in dummy and live mode (R10). Amounts are USDG base units (6 decimals) as strings.
import { z } from "zod";
import demoVault from "./fixtures/data/vault.json" with { type: "json" };

const BigStr = z.string().regex(/^-?\d+$/);
const Addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

export const TrancheSideSchema = z.object({
  value: BigStr, // USDG this class can claim now
  shares: BigStr, // internal class shares
  priceWad: BigStr, // USDG per share, WAD scale relative to the first share price
});

export const TranchesSchema = z.object({
  available: z.boolean(), // false where the add-on is not deployed (mainnet)
  chainId: z.number(),
  address: Addr.nullable(),
  seniorRateWad: BigStr, // target senior coupon a year, paid only out of real gains
  minJuniorBps: z.number(), // junior must stay at least this share of the total
  seniorCap: BigStr,
  juniorCap: BigStr,
  senior: TrancheSideSchema,
  junior: TrancheSideSchema,
  juniorRatioBps: z.number(),
  vaultLenderRateWad: BigStr, // the Anchor Vault rate both classes share before the split
  lastSync: z.string().nullable(),
});
export type Decks = z.infer<typeof TranchesSchema>;

export const RiggerLossSchema = z.object({
  state: z.enum(["none", "lapsed", "resolved", "reported", "settled"]),
  maxDebt: BigStr,
  writtenOff: BigStr,
  coveredByFund: BigStr,
  disputeEndsAt: z.string().nullable(),
});

export const RiggerBackingSchema = z.object({
  leaseId: BigStr,
  name: z.string(),
  tier: z.number(),
  band: z.enum(["slack", "taut", "strained", "snapped"]),
  status: z.string(),
  debt: BigStr,
  backing: BigStr, // USDG value of the riggers' stake for this Lease
  riggers: z.number(),
  loss: RiggerLossSchema,
});
export type RiggerBacking = z.infer<typeof RiggerBackingSchema>;

export const RiggersSchema = z.object({
  available: z.boolean(),
  chainId: z.number(),
  address: Addr.nullable(),
  maxBackingPerLease: BigStr,
  exitCooldownSeconds: z.number(),
  disputeSeconds: z.number(),
  reportWindowSeconds: z.number(),
  totalBacking: BigStr,
  leases: z.array(RiggerBackingSchema),
});
export type Riggers = z.infer<typeof RiggersSchema>;

const WAD = 10n ** 18n;
const usd = (n: number) => String(BigInt(Math.round(n * 100)) * 10_000n);

/** Dummy mode data for /decks and /riggers. Lease fields are refreshed from the Line fixtures by the web data layer. */
export const addonFixtures: { tranches: Decks; riggers: Riggers } = {
  tranches: {
    available: true,
    chainId: 4663,
    // No contract exists behind demo data, so there is no address to link to.
    address: null,
    seniorRateWad: String((4n * WAD) / 100n),
    minJuniorBps: 2000,
    seniorCap: usd(4000),
    juniorCap: usd(2000),
    senior: { value: usd(2412.55), shares: "2400000000000000", priceWad: String((10052n * WAD) / 10000n) },
    junior: { value: usd(1018.7), shares: "1000000000000000", priceWad: String((10187n * WAD) / 10000n) },
    juniorRatioBps: 2969,
    // The same Anchor Vault rate the demo vault shows, so /anchor and /decks agree.
    vaultLenderRateWad: demoVault.lenderRateWad,
    lastSync: "2026-12-11T04:40:00.000Z",
  },
  riggers: {
    available: true,
    chainId: 4663,
    address: null,
    maxBackingPerLease: usd(1000),
    exitCooldownSeconds: 7 * 86400,
    disputeSeconds: 2 * 86400,
    reportWindowSeconds: 3 * 86400,
    totalBacking: usd(1340),
    leases: [
      { leaseId: "1000", name: "Tide Keeper", tier: 3, band: "slack", status: "active", debt: usd(751.09), backing: usd(600), riggers: 4, loss: { state: "none", maxDebt: "0", writtenOff: "0", coveredByFund: "0", disputeEndsAt: null } },
      { leaseId: "1037", name: "Index Weaver", tier: 2, band: "slack", status: "active", debt: usd(565.53), backing: usd(450), riggers: 3, loss: { state: "none", maxDebt: "0", writtenOff: "0", coveredByFund: "0", disputeEndsAt: null } },
      { leaseId: "1111", name: "Gap Warden", tier: 1, band: "slack", status: "active", debt: usd(565.92), backing: usd(290), riggers: 2, loss: { state: "none", maxDebt: "0", writtenOff: "0", coveredByFund: "0", disputeEndsAt: null } },
    ],
  },
};

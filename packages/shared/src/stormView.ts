// Storm Market views (docs/20 section 2): the same shape in dummy and live mode (R10).
import { parseAbi } from "viem";
import { z } from "zod";
import { fixtures, DEMO_NOW } from "./fixtures/index.js";
import { agentLayerFixtures } from "./agentLayer.js";
import { REFERENCE_DROPS_BPS, STORM_WEEK_SECONDS, stormWeek } from "./storm.js";

const BigStr = z.string().regex(/^\d+$/);
const Addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

export const StormSchema = z.object({
  index: z.number(), // place in the catalogue; 0 and 1 are the reference storms
  pilot: Addr.nullable(), // null for a reference storm
  dropBps: z.array(z.number()), // by slot, slot 0 is USDG and never falls
  scoreBps: z.number(), // best score so far, 0 until somebody scores it
  pilotScoreBps: z.number(),
});
export type Storm = z.infer<typeof StormSchema>;

export const StormRatingSchema = z.object({
  leaseId: BigStr, leaseName: z.string(), level: z.number(), week: z.number(), provenAt: z.string(),
  lapsed: z.boolean(),
});
export type StormRating = z.infer<typeof StormRatingSchema>;

export const StormViewSchema = z.object({
  available: z.boolean(), chainId: z.number(), address: Addr.nullable(),
  week: z.number(), endsAt: z.string(), finalized: z.boolean(), feeUsdg: BigStr,
  submitted: z.number(), maxSubmissions: z.number(), // for next week
  listed: z.number(), // listed slots, USDG included
  storms: z.array(StormSchema),
  ratings: z.array(StormRatingSchema), // newest first
});
export type StormView = z.infer<typeof StormViewSchema>;

/** A rating counts for 24 hours, only in its own week, and never for a lapsed Lease (docs/20 section 2.9). */
export const STORM_FRESH_MS = 24 * 3_600_000;
export const stormCurrent = (r: StormRating, now: number): boolean =>
  !r.lapsed && now - Date.parse(r.provenAt) < STORM_FRESH_MS && stormWeek(Math.floor(now / 1000)) === r.week;

export const stormDeskAbi = parseAbi([
  "struct LeaseArgs { uint256 leaseId; uint256 root; uint256 nullifier; uint256 newCommitment; uint64 priceEpoch; bytes ciphertext; }",
  "struct Submission { address pilot; uint64 at; uint16[32] dropBps; }",
  "struct Rating { uint8 level; uint64 week; uint64 epoch; uint64 provenAt; uint256 commitment; }",
  "function weekNow() view returns (uint64)",
  "function fee() view returns (uint128)",
  "function catalogueHash(uint64 week) view returns (uint256)",
  "function catalogue(uint64 week) view returns (uint16[32][4] storms, address[4] authors, uint256[4] scores)",
  "function submissions(uint64 week) view returns (Submission[])",
  "function submitted(uint64 week, address pilot) view returns (bool)",
  "function pilotScore(address who) view returns (uint256)",
  "function rating(uint256 leaseId) view returns (Rating)",
  "function credits(address pilot) view returns (uint256)",
  "function submitStorm(uint16[32] dropBps)",
  "function finalize(uint64 week)",
  "function rate(LeaseArgs a, uint256 debt, uint8 band, bytes healthProof, uint8 level, bytes stormProof)",
  "function scoreStorm(uint64 week, uint8 index, uint64 firstEpoch, uint64 laterEpoch)",
  "function withdrawFees()",
  "event Rated(uint256 indexed leaseId, uint64 indexed week, uint8 level, uint64 epoch, uint256 commitment)",
  "error NotActivePilot()", "error BadStorm()", "error AlreadySubmitted()", "error CatalogueFull()", "error NotThisWeek(uint64 week)",
  "error AlreadyFinalized()", "error NotFinalized(uint64 week)", "error AlreadyRated(uint64 week)", "error BadLevel()", "error NoDebt()",
  "error InvalidProof()", "error NoPilotStorm()", "error BadEpoch()", "error NotScorable()", "error NotBetter()", "error NothingToWithdraw()",
]);

// ---------- Demo data ----------

const listed = fixtures.assets.length;
const drops = (f: (ticker: string) => number) => fixtures.assets.slice().sort((a, b) => a.slot - b.slot).map((a) => (a.slot === 0 ? 0 : f(a.ticker)));
const week = stormWeek(Math.floor(Date.parse(DEMO_NOW) / 1000));
const NOW = Date.parse(DEMO_NOW);
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const [a, b] = agentLayerFixtures.pilots.pilots;
const CHIPS: Record<string, number> = { NVDA: 4500, AMD: 4200, MU: 4000, INTC: 3000 };
const CRYPTO: Record<string, number> = { CRCL: 6000, COIN: 5500, MSTR: 6000, HOOD: 4500, NVDA: 2500, TSLA: 3500 };

export const stormFixture: StormView = {
  available: true, chainId: 46630, address: null, week, endsAt: new Date((week + 1) * STORM_WEEK_SECONDS * 1000).toISOString(), finalized: true,
  feeUsdg: "500000", submitted: 2, maxSubmissions: 16, listed,
  storms: [
    { index: 0, pilot: null, dropBps: drops(() => Number(REFERENCE_DROPS_BPS[0])), scoreBps: 0, pilotScoreBps: 0 },
    { index: 1, pilot: null, dropBps: drops(() => Number(REFERENCE_DROPS_BPS[1])), scoreBps: 0, pilotScoreBps: 0 },
    { index: 2, pilot: a!.address, dropBps: drops((t) => CHIPS[t] ?? 1500), scoreBps: 0, pilotScoreBps: 6120 },
    { index: 3, pilot: b!.address, dropBps: drops((t) => CRYPTO[t] ?? 2000), scoreBps: 0, pilotScoreBps: 3875 },
  ],
  ratings: [
    { leaseId: "1111", leaseName: "Gap Warden", level: 3, week, provenAt: ago(2), lapsed: false },
    { leaseId: "1037", leaseName: "Index Weaver", level: 2, week, provenAt: ago(9), lapsed: false },
    { leaseId: "1000", leaseName: "Tide Keeper", level: 1, week: week - 1, provenAt: ago(60), lapsed: false },
  ],
};

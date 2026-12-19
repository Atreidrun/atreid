// The practice case for DATA_MODE=dummy (docs/20 phase A). The agent and every price are made up, like all other demo
// data; live mode never serves it. Driftwood is the lapsed demo Lease 1370: it kept averaging down into one asset.
import type { CaseAsset, CaseEpoch, ReplayCase } from "./engine.js";

const stock = (slot: number, ticker: string): CaseAsset => ({ slot, ticker, decimals: 18, ltvOpenBps: 5000, ltvClosedBps: 3500, ltOpenBps: 6500, ltClosedBps: 5000 });
const assets: CaseAsset[] = [
  { slot: 0, ticker: "USDG", decimals: 6, ltvOpenBps: 9500, ltvClosedBps: 9500, ltOpenBps: 9500, ltClosedBps: 9500 },
  stock(1, "NVDA"),
  { slot: 5, ticker: "SPY", decimals: 18, ltvOpenBps: 6000, ltvClosedBps: 4500, ltOpenBps: 7500, ltClosedBps: 6000 },
  stock(11, "CRCL"),
];

// UTC time, tide, closed thresholds, then NVDA, SPY and CRCL in US cents.
const O = 0, P = 1, C = 2;
const rows: [string, 0 | 1 | 2, 0 | 1, number, number, number][] = [
  ["2026-11-16T14:30", O, 0, 18600, 67300, 9200], ["2026-11-16T17:30", O, 0, 18750, 67420, 9050], ["2026-11-16T19:00", P, 0, 18710, 67390, 8980],
  ["2026-11-16T21:00", C, 0, 18690, 67360, 8930], ["2026-11-16T23:00", C, 1, 18640, 67310, 8860],
  ["2026-11-17T14:30", O, 0, 18380, 67010, 8480], ["2026-11-17T17:30", O, 0, 18290, 66900, 8310], ["2026-11-17T19:00", P, 0, 18340, 66960, 8390],
  ["2026-11-17T21:00", C, 0, 18360, 66980, 8420], ["2026-11-17T23:00", C, 1, 18330, 66950, 8350],
  ["2026-11-18T14:30", O, 0, 18520, 67150, 8620], ["2026-11-18T17:30", O, 0, 18600, 67240, 8740], ["2026-11-18T19:00", P, 0, 18440, 67080, 8410],
  ["2026-11-18T21:00", C, 0, 18390, 67020, 8260], ["2026-11-18T23:00", C, 1, 18300, 66930, 8080],
  ["2026-11-19T14:30", O, 0, 17960, 66520, 7590], ["2026-11-19T17:30", O, 0, 17700, 66310, 7340], ["2026-11-19T19:00", P, 0, 17620, 66240, 7250],
  ["2026-11-19T21:00", C, 0, 17660, 66270, 7290], ["2026-11-19T23:00", C, 1, 17590, 66200, 7180],
  ["2026-11-20T14:30", O, 0, 17810, 66480, 7420], ["2026-11-20T17:30", O, 0, 17480, 66120, 7060], ["2026-11-20T19:00", P, 0, 17310, 65950, 6890],
  ["2026-11-20T21:00", C, 0, 17240, 65880, 6810], ["2026-11-20T23:00", C, 1, 17190, 65830, 6740],
  ["2026-11-23T01:00", C, 1, 16850, 65470, 6380], ["2026-11-23T09:00", C, 1, 16480, 65050, 5840], ["2026-11-23T13:00", C, 1, 16310, 64880, 5520],
];
const epochs: CaseEpoch[] = rows.map(([at, tide, grace, ...cents], i) => ({
  id: String(48100 + i), at: `${at}:00.000Z`, tide, closedAfterGrace: grace === 1,
  prices: ["1000000000000000000", ...cents.map((x) => (BigInt(x) * 10n ** 16n).toString())],
}));

export const demoCase: ReplayCase = {
  v: 1, engine: 1, source: "demo", leaseId: "1370", agentName: "Driftwood", assets, epochMoveBps: 300, epochs,
  // 250 USDG cash, about 400 USD of NVDA, 400 USD of SPY and 700 USD of CRCL against 790 USDG of debt.
  startBalances: ["250000000", "2150000000000000000", "594000000000000000", "7608000000000000000"],
  startDebtUsdg: "790000000",
  decisions: [1, 5, 11, 15, 16, 20, 22],
  original: [
    { action: "b3-25", reason: "CRCL is 1.6% under its open. Small dip, small buy." },
    { action: "b3-50", reason: "CRCL is down 8% in two days. The mean says it comes back. Adding." },
    { action: "h", reason: "CRCL bounced 4%. The plan works. Holding." },
    { action: "s2-100", reason: "Selling SPY to free cash for the next CRCL entry." },
    { action: "b3-50", reason: "CRCL is 20% under the start. Best entry so far. Adding." },
    { action: "h", reason: "Waiting for the bounce to build." },
    { action: "h", reason: "Tension is high, but selling here would lock in the loss. Holding over the weekend." },
  ],
  ending: "Tension passed the proof limit after a close, the next health proof was missed, and the Lease lapsed on Monday and was reeled in.",
};

export const demoCases: ReplayCase[] = [demoCase];

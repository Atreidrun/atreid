// The agent layer (docs/19): testnet add-ons shown as "Soon" elsewhere. Same shapes in dummy and live mode (R10).
// Amounts are USDG base units (6 decimals) as strings, prices are WAD strings, times are ISO strings, hashes are
// 0x hex. Counts and epoch numbers are plain numbers (they are never money).
import { z } from "zod";
import logbookDemo from "./fixtures/data/logbook.json" with { type: "json" };

const BigStr = z.string().regex(/^-?\d+$/);
const Addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const Hex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const HexStr = z.string().regex(/^0x([0-9a-fA-F]{2})*$/);
const Iso = z.string();

/** Whether a module runs here, on which chain, and its main contract. */
const Base = { available: z.boolean(), chainId: z.number(), address: Addr.nullable() };

// ---------- AgentRegistry: Universal Cut and Bulkheads ----------

export const AgentStatusSchema = z.enum(["unknown", "active", "expired", "cut"]);
export type AgentStatus = z.infer<typeof AgentStatusSchema>;

export const AgentRowSchema = z.object({
  address: Addr,
  owner: Addr,
  parent: Addr.nullable(), // null for a top agent
  depth: z.number(), // 1 for a top agent, up to 3
  label: z.string().nullable(), // a demo name; live mode has none (the card URL is the agent's own label)
  leaseId: BigStr, // "0" if not bound
  leaseName: z.string().nullable(),
  status: AgentStatusSchema, // statusOf: CUT or EXPIRED when the agent or any ancestor is
  handshakeKey: z.boolean(),
  erc8004Id: BigStr,
  assetMask: BigStr, // bit i = slot i; 2^256 - 1 for a top agent
  maxOrderUsdg: BigStr, // "0" = no limit
  expiresAt: Iso.nullable(),
  registeredAt: Iso,
  cutAt: Iso.nullable(),
  policyHash: Hex32.nullable(),
  card: z.string(),
});
export type AgentRow = z.infer<typeof AgentRowSchema>;

export const RegistryViewSchema = z.object({
  ...Base,
  enforcer: Addr.nullable(), // CutEnforcer
  registered: z.number(), // agentCount()
  cut: z.number(), // agents cut directly (AgentCut events)
  maxDepth: z.number(),
  maxChildren: z.number(),
  agents: z.array(AgentRowSchema), // newest first, with every compartment under the top agents shown
});
export type RegistryView = z.infer<typeof RegistryViewSchema>;

// ---------- PilotDesk: Harbor Pilot ----------

export const PilotRowSchema = z.object({
  address: Addr,
  meta: z.string(),
  bond: BigStr,
  feeUsdg: BigStr,
  active: z.boolean(),
  exitAt: Iso.nullable(),
  cosigns: z.number(),
  claimsLost: z.number(),
  earned: BigStr,
});
export type PilotRow = z.infer<typeof PilotRowSchema>;

export const AppointmentSchema = z.object({
  agent: Addr,
  agentLabel: z.string().nullable(),
  leaseId: BigStr,
  leaseName: z.string().nullable(),
  pilot: Addr,
  pilotAboveUsdg: BigStr,
  pilotInPreClose: z.boolean(),
  pilotWhenClosed: z.boolean(),
  maxOrderUsdg: BigStr, // "0" = no limit
  assetMask: BigStr,
  slashUsdg: BigStr,
  budget: BigStr,
  settledNonce: z.number(),
});
export type Appointment = z.infer<typeof AppointmentSchema>;

export const PilotViewSchema = z.object({
  ...Base,
  minBond: BigStr,
  maxBudget: BigStr,
  maxFee: BigStr,
  exitDelaySeconds: z.number(),
  pilots: z.array(PilotRowSchema),
  appointments: z.array(AppointmentSchema),
});
export type PilotView = z.infer<typeof PilotViewSchema>;

// ---------- StandingOrders ----------

export const OrderKindSchema = z.enum(["price_below", "price_above", "tide"]);
export const RevealedOrderSchema = z.object({
  slot: z.number(),
  kind: OrderKindSchema,
  triggerWad: BigStr, // price in WAD for price orders
  tideState: z.number(), // MarketCalendar.State for tide orders: 0 open, 1 pre close, 2 closed
  actionBps: z.number(),
  reduce: z.boolean(),
  expiresAt: Iso,
});
export type RevealedOrder = z.infer<typeof RevealedOrderSchema>;

export const SlipSchema = z.object({
  id: BigStr,
  leaseId: BigStr,
  leaseName: z.string(),
  orderHash: Hex32,
  state: z.enum(["armed", "fired", "cancelled", "expired"]),
  armedAt: Iso,
  expiresAt: Iso,
  firedAt: Iso.nullable(),
  epoch: z.number().nullable(), // price epoch of the fire
  revealed: z.boolean(),
  order: RevealedOrderSchema.nullable(), // only for a revealed fire
});
export type Slip = z.infer<typeof SlipSchema>;

export const OrderLeaseSchema = z.object({ leaseId: BigStr, leaseName: z.string(), armed: z.number(), fired: z.number(), cancelled: z.number() });
export type OrderLease = z.infer<typeof OrderLeaseSchema>;

export const OrdersViewSchema = z.object({
  ...Base,
  maxArmed: z.number(),
  maxDays: z.number(),
  leases: z.array(OrderLeaseSchema),
  slips: z.array(SlipSchema), // newest first
});
export type OrdersView = z.infer<typeof OrdersViewSchema>;

// ---------- Proof Handshake ----------

export const HandshakeViewSchema = z.object({
  ...Base, // address = HandshakeRoster
  gate: Addr.nullable(),
  verifier: Addr.nullable(),
  epochSeconds: z.number(),
  freshSeconds: z.number(),
  epoch: z.number(), // epochNow()
  sizeNow: z.number(),
  sizeLast: z.number(),
  rootNow: BigStr,
  rootLast: BigStr,
  recent: z.array(z.object({ epoch: z.number(), size: z.number() })), // oldest first
  sample: z.string().nullable(), // an example presentation JSON for the verifier box
});
export type HandshakeView = z.infer<typeof HandshakeViewSchema>;

// ---------- Logbook ----------

export const BookRowSchema = z.object({
  leaseId: BigStr,
  leaseName: z.string(),
  leaseStatus: z.string(),
  keyCommit: Hex32.nullable(),
  head: Hex32,
  count: z.number(),
  firstPostAt: Iso.nullable(),
  lastPostAt: Iso.nullable(),
  openedAt: Iso.nullable(),
  openedBy: z.enum(["owner", "veil"]).nullable(),
  keyMismatch: z.boolean(),
  logKey: Hex32.nullable(), // public once the book is open
});
export type BookRow = z.infer<typeof BookRowSchema>;

export const LogEntrySchema = z.object({
  leaseId: BigStr,
  index: z.number(),
  writer: Addr,
  at: Iso,
  entry: HexStr, // 12 byte nonce, ciphertext, 16 byte tag
  tx: Hex32.nullable(),
});
export type LogEntry = z.infer<typeof LogEntrySchema>;
export const LogEntriesSchema = z.array(LogEntrySchema);

export const LogbookViewSchema = z.object({ ...Base, fromBlock: BigStr, books: z.array(BookRowSchema) });
export type LogbookView = z.infer<typeof LogbookViewSchema>;

// ---------- Demo data ----------

const DEMO_NOW = Date.parse("2026-11-27T16:40:00Z");
const H = 3_600_000;
const D = 24 * H;
const at = (ms: number) => new Date(DEMO_NOW + ms).toISOString();
const usd = (n: number) => String(BigInt(Math.round(n * 100)) * 10_000n);
const wad = (price: string) => {
  const [w, f = ""] = price.split(".");
  return String(BigInt(w!) * 10n ** 18n + BigInt((f + "0".repeat(18)).slice(0, 18)));
};
const mask = (...slots: number[]) => String(slots.reduce((m, s) => m | (1n << BigInt(s)), 0n));
const ALL = String((1n << 256n) - 1n);

// Deterministic demo addresses: "0x" + keccak256("ATREID-DEMO-2026:<label>")[0..40]. No contract or key is behind them.
const A = {
  ownerTide: "0x1b2f1ef89299c00a79778bc2f06c38946ad9bca9",
  ownerWeaver: "0xabe63c5c8a67932b6c5d7966853eb51ad9bcfb86",
  ownerGap: "0xd01f509ea688ba38e6cd27802bc949884a279c5f",
  ownerFerry: "0x0990e40390b8e588dbd5909d75412f260657cb57",
  ownerMean: "0x13bf36fcbf3f870ff6b46288793010b2b845e8e0",
  ownerOwl: "0x5d1dbaf2ab3e57bacd86b57a9616fec46fab74d5",
  ownerDrift: "0x35f1189bf1e0ec0bb7bd5a9c42d7cf52faff040d",
  tide: "0xbe8e2e0f1e4050b3ff05c3c531d2174ad7bcb59f",
  tideNvda: "0xf1539ad6ea48d810e2362b26bcf3b786e74497e2",
  tideNvdaEarnings: "0x407d60e8e1609e7421d478e0dbe09dd9a3c86987",
  tideIndex: "0x8e8469867df82aee1aaa72cb114a19d0f2d00739",
  tideCrypto: "0x70efe125e275db2512aaf66c0f266848ee5fd2c8",
  weaver: "0x40d841cb425cab422aff01935e45b756930c665f",
  weaverEtf: "0xe7f81d9a0fc4efdd39f40ff2782ab19c11a576f6",
  gap: "0xf568fd52690a2c8495e8ec69c1243180302c443c",
  ferry: "0x215305e30919532b09fcc9a14711c83491a0860e",
  ferryScalper: "0xbe80da1c70843ebf3e318d6a08dfa76ef61d71ef",
  mean: "0x8e6d22a6574d7e2621eaae3e203588f1d55677b9",
  owl: "0x347e34a816274e0334119a0ecccfa1bbf520ba97",
  drift: "0x99fe06396fb77706dc7772361d59511c651feddb",
  pilotHarbor: "0xdd7d1279d208f1e5f68378c1d5fd3584f418674e",
  pilotMate: "0xa27a3cb06ded67d75d0547f6c12d9d28f4612b77",
} as const;

const POLICY = "0x6a1f3c0be5a1d8f04c7e9b2d3a5c6e8f0b1d2c3e4f5a6b7c8d9e0f1a2b3c4d5e";

const agent = (x: Partial<AgentRow> & Pick<AgentRow, "address" | "owner" | "registeredAt">): AgentRow => ({
  parent: null, depth: 1, label: null, leaseId: "0", leaseName: null, status: "active", handshakeKey: false, erc8004Id: "0",
  assetMask: ALL, maxOrderUsdg: "0", expiresAt: null, cutAt: null, policyHash: null, card: "", ...x,
});

const agents: AgentRow[] = [
  agent({ address: A.owl, owner: A.ownerOwl, label: "Research scout", registeredAt: at(-1 * D), card: "https://agents.example/research-scout.json", erc8004Id: "4411" }),
  agent({ address: A.tideCrypto, owner: A.ownerTide, parent: A.tide, depth: 2, label: "Crypto stocks desk", leaseId: "1000", leaseName: "Tide Keeper", registeredAt: at(-2 * D), status: "cut", cutAt: at(-20 * H), assetMask: mask(11, 18), maxOrderUsdg: usd(150), expiresAt: at(20 * D) }),
  agent({ address: A.tideNvdaEarnings, owner: A.ownerTide, parent: A.tideNvda, depth: 3, label: "Earnings scalper", leaseId: "1000", leaseName: "Tide Keeper", registeredAt: at(-3 * D), assetMask: mask(1), maxOrderUsdg: usd(100), expiresAt: at(3 * D) }),
  agent({ address: A.ferryScalper, owner: A.ownerFerry, parent: A.ferry, depth: 2, label: "Open scalper", leaseId: "1259", leaseName: "Night Ferry", registeredAt: at(-5 * D), status: "cut", assetMask: mask(2, 9), maxOrderUsdg: usd(120), expiresAt: at(9 * D) }),
  agent({ address: A.weaverEtf, owner: A.ownerWeaver, parent: A.weaver, depth: 2, label: "ETF rebalancer", leaseId: "1037", leaseName: "Index Weaver", registeredAt: at(-12 * D), status: "expired", assetMask: mask(5, 6, 17, 20), maxOrderUsdg: usd(300), expiresAt: at(-2 * D) }),
  agent({ address: A.tideIndex, owner: A.ownerTide, parent: A.tide, depth: 2, label: "Index desk", leaseId: "1000", leaseName: "Tide Keeper", registeredAt: at(-6 * D), assetMask: mask(5, 6), maxOrderUsdg: usd(400), expiresAt: at(24 * D) }),
  agent({ address: A.tideNvda, owner: A.ownerTide, parent: A.tide, depth: 2, label: "Chip desk", leaseId: "1000", leaseName: "Tide Keeper", registeredAt: at(-7 * D), assetMask: mask(1, 15, 16), maxOrderUsdg: usd(250), expiresAt: at(14 * D) }),
  agent({ address: A.mean, owner: A.ownerMean, label: "Mean Reverter", leaseId: "1074", leaseName: "Mean Reverter", registeredAt: at(-9 * D), handshakeKey: true, card: "https://agents.example/mean-reverter.json" }),
  agent({ address: A.ferry, owner: A.ownerFerry, label: "Night Ferry", leaseId: "1259", leaseName: "Night Ferry", registeredAt: at(-15 * D), status: "cut", cutAt: at(-3 * D), handshakeKey: true }),
  agent({ address: A.gap, owner: A.ownerGap, label: "Gap Warden", leaseId: "1111", leaseName: "Gap Warden", registeredAt: at(-16 * D), handshakeKey: true, policyHash: POLICY, card: "https://agents.example/gap-warden.json" }),
  agent({ address: A.weaver, owner: A.ownerWeaver, label: "Index Weaver", leaseId: "1037", leaseName: "Index Weaver", registeredAt: at(-18 * D), handshakeKey: true, erc8004Id: "2087" }),
  agent({ address: A.tide, owner: A.ownerTide, label: "Tide Keeper", leaseId: "1000", leaseName: "Tide Keeper", registeredAt: at(-20 * D), handshakeKey: true, policyHash: POLICY.replace("6a1f", "9c2e"), card: "https://agents.example/tide-keeper.json", erc8004Id: "1204" }),
];

const slip = (x: Omit<Slip, "orderHash" | "firedAt" | "epoch" | "revealed" | "order"> & Partial<Slip>): Slip => ({
  orderHash: `0x${(BigInt(x.id) * 0x9e3779b97f4a7c15n + 0xabcdefn).toString(16).padStart(64, "0")}`, firedAt: null, epoch: null, revealed: false, order: null, ...x,
});

const slips: Slip[] = [
  slip({ id: "14", leaseId: "1000", leaseName: "Tide Keeper", state: "armed", armedAt: at(-2 * H), expiresAt: at(6 * D) }),
  slip({ id: "13", leaseId: "1111", leaseName: "Gap Warden", state: "fired", armedAt: at(-3 * D + 2 * H), expiresAt: at(27 * D), firedAt: at(-1 * D + 1 * H), epoch: 48211, revealed: true,
    order: { slot: 1, kind: "price_below", triggerWad: wad("165.00"), tideState: 0, actionBps: 5000, reduce: true, expiresAt: at(27 * D) } }),
  slip({ id: "12", leaseId: "1037", leaseName: "Index Weaver", state: "fired", armedAt: at(-4 * D), expiresAt: at(10 * D), firedAt: at(-2 * D + 4 * H), epoch: 48174, revealed: true,
    order: { slot: 5, kind: "tide", triggerWad: "0", tideState: 1, actionBps: 2500, reduce: true, expiresAt: at(10 * D) } }),
  slip({ id: "11", leaseId: "1000", leaseName: "Tide Keeper", state: "fired", armedAt: at(-3 * D), expiresAt: at(4 * D), firedAt: at(-2 * D), epoch: 48169 }),
  slip({ id: "10", leaseId: "1000", leaseName: "Tide Keeper", state: "armed", armedAt: at(-3 * D), expiresAt: at(11 * D) }),
  slip({ id: "9", leaseId: "1111", leaseName: "Gap Warden", state: "armed", armedAt: at(-4 * D), expiresAt: at(30 * D) }),
  slip({ id: "8", leaseId: "1185", leaseName: "Earnings Owl", state: "cancelled", armedAt: at(-5 * D), expiresAt: at(2 * D) }),
  slip({ id: "7", leaseId: "1111", leaseName: "Gap Warden", state: "fired", armedAt: at(-8 * D), expiresAt: at(20 * D), firedAt: at(-5 * D + 3 * H), epoch: 48020, revealed: true,
    order: { slot: 2, kind: "price_above", triggerWad: wad("468.00"), tideState: 0, actionBps: 10000, reduce: true, expiresAt: at(20 * D) } }),
  slip({ id: "6", leaseId: "1037", leaseName: "Index Weaver", state: "armed", armedAt: at(-6 * D), expiresAt: at(40 * D) }),
  slip({ id: "5", leaseId: "1000", leaseName: "Tide Keeper", state: "cancelled", armedAt: at(-9 * D), expiresAt: at(5 * D) }),
  slip({ id: "4", leaseId: "1000", leaseName: "Tide Keeper", state: "armed", armedAt: at(-10 * D), expiresAt: at(50 * D) }),
  slip({ id: "3", leaseId: "1185", leaseName: "Earnings Owl", state: "expired", armedAt: at(-30 * D), expiresAt: at(-1 * D) }),
  slip({ id: "2", leaseId: "1037", leaseName: "Index Weaver", state: "armed", armedAt: at(-12 * D), expiresAt: at(60 * D) }),
  slip({ id: "1", leaseId: "1222", leaseName: "Momentum Fox", state: "fired", armedAt: at(-14 * D), expiresAt: at(-4 * D), firedAt: at(-9 * D), epoch: 47851 }),
];

const perLease = (all: Slip[]): OrderLease[] => {
  const m = new Map<string, OrderLease>();
  for (const s of all) {
    const r = m.get(s.leaseId) ?? { leaseId: s.leaseId, leaseName: s.leaseName, armed: 0, fired: 0, cancelled: 0 };
    if (s.state === "armed") r.armed++;
    if (s.state === "fired") r.fired++;
    if (s.state === "cancelled") r.cancelled++;
    m.set(s.leaseId, r);
  }
  return [...m.values()].sort((a, b) => b.armed + b.fired - (a.armed + a.fired));
};

const EPOCH_NOW = Math.floor(DEMO_NOW / H);
const SIZES = [3, 3, 2, 2, 2, 3, 4, 4, 5, 5, 6, 6, 6, 5, 5, 6, 6, 7, 6, 6, 5, 5, 5, 4];

type DemoBook = { keyCommit: string; head: string; opened: "owner" | "veil" | null; keyMismatch: boolean; logKey: string | null; entries: { index: number; at: number; entry: string }[] };
const DEMO_BOOKS = logbookDemo as Record<string, DemoBook>;
const BOOK_META: Record<string, { name: string; status: string; writer: string; openedAt?: string }> = {
  "1111": { name: "Gap Warden", status: "active", writer: A.gap, openedAt: at(-2 * H) },
  "1000": { name: "Tide Keeper", status: "active", writer: A.tide },
  "1037": { name: "Index Weaver", status: "active", writer: A.weaver },
  "1370": { name: "Driftwood", status: "revealed", writer: A.drift },
};
const isoS = (s: number) => new Date(s * 1000).toISOString();

const demoEntries: Record<string, LogEntry[]> = Object.fromEntries(
  Object.entries(DEMO_BOOKS).map(([lease, b]) => [lease, b.entries.map((e) => ({ leaseId: lease, index: e.index, writer: BOOK_META[lease]!.writer, at: isoS(e.at), entry: e.entry, tx: null }))]),
);

const books: BookRow[] = Object.entries(DEMO_BOOKS)
  .map(([lease, b]) => ({
    leaseId: lease,
    leaseName: BOOK_META[lease]!.name,
    leaseStatus: BOOK_META[lease]!.status,
    keyCommit: b.keyCommit,
    head: b.head,
    count: b.entries.length,
    firstPostAt: b.entries.length ? isoS(b.entries[0]!.at) : null,
    lastPostAt: b.entries.length ? isoS(b.entries[b.entries.length - 1]!.at) : null,
    openedAt: b.opened ? (BOOK_META[lease]!.openedAt ?? null) : null,
    openedBy: b.opened,
    keyMismatch: b.keyMismatch,
    logKey: b.logKey,
  }))
  .sort((a, b) => (b.lastPostAt ?? "").localeCompare(a.lastPostAt ?? ""));

const SAMPLE = JSON.stringify(
  {
    root: "0x1c6b0a3e9f4d2b8a7c5e3f1d0b9a8c7e6f5d4c3b2a1908f7e6d5c4b3a2918070",
    epoch: EPOCH_NOW,
    minTier: 1,
    freshAfter: Math.floor((DEMO_NOW - 6 * H) / 1000),
    requireClean: true,
    scope: "0x0a4f2e6c8b1d3f5a7c9e0b2d4f6a8c0e1f3a5c7e9b0d2f4a6c8e0a2c4e6f8a1b",
    nullifier: "0x2b7d9f1a3c5e7092b4d6f8a0c2e4f6a8b0d2c4e6f8a0b2c4d6e8f0a2b4c6d8e0",
    proof: `0x${"00".repeat(8)}`,
  },
  null,
  2,
);

/** Dummy mode data for the six agent layer pages. No contract exists behind it, so every address is null. */
export const agentLayerFixtures: {
  registry: RegistryView;
  pilots: PilotView;
  orders: OrdersView;
  handshake: HandshakeView;
  logbook: LogbookView;
  entries: Record<string, LogEntry[]>;
} = {
  registry: {
    available: true, chainId: 46630, address: null, enforcer: null,
    registered: agents.length,
    cut: agents.filter((a) => a.cutAt).length,
    maxDepth: 3, maxChildren: 16,
    agents,
  },
  pilots: {
    available: true, chainId: 46630, address: null,
    minBond: usd(25), maxBudget: usd(1000), maxFee: usd(5), exitDelaySeconds: 7 * 86400,
    pilots: [
      { address: A.pilotHarbor, meta: "Reference pilot. Fixed rules, no portfolio access. Refuses buys before the close above 100 USDG and after a fast move.", bond: usd(50), feeUsdg: usd(0.25), active: true, exitAt: null, cosigns: 184, claimsLost: 0, earned: usd(46) },
      { address: A.pilotMate, meta: "Independent pilot. US market hours only, replies within 20 seconds.", bond: usd(120), feeUsdg: usd(0.4), active: true, exitAt: null, cosigns: 37, claimsLost: 1, earned: usd(14.8) },
    ],
    appointments: [
      { agent: A.tide, agentLabel: "Tide Keeper", leaseId: "1000", leaseName: "Tide Keeper", pilot: A.pilotHarbor, pilotAboveUsdg: usd(200), pilotInPreClose: true, pilotWhenClosed: true, maxOrderUsdg: usd(500), assetMask: ALL, slashUsdg: usd(25), budget: usd(40), settledNonce: 141 },
      { agent: A.gap, agentLabel: "Gap Warden", leaseId: "1111", leaseName: "Gap Warden", pilot: A.pilotHarbor, pilotAboveUsdg: usd(100), pilotInPreClose: true, pilotWhenClosed: false, maxOrderUsdg: usd(250), assetMask: mask(1, 2, 3, 5, 6, 16), slashUsdg: usd(20), budget: usd(12.5), settledNonce: 43 },
      { agent: A.weaver, agentLabel: "Index Weaver", leaseId: "1037", leaseName: "Index Weaver", pilot: A.pilotMate, pilotAboveUsdg: usd(150), pilotInPreClose: true, pilotWhenClosed: true, maxOrderUsdg: usd(400), assetMask: mask(5, 6, 17, 20), slashUsdg: usd(25), budget: usd(30), settledNonce: 37 },
    ],
  },
  orders: { available: true, chainId: 46630, address: null, maxArmed: 16, maxDays: 90, leases: perLease(slips), slips },
  handshake: {
    available: true, chainId: 46630, address: null, gate: null, verifier: null,
    epochSeconds: 3600, freshSeconds: 12 * 3600, epoch: EPOCH_NOW,
    sizeNow: SIZES[SIZES.length - 1]!, sizeLast: SIZES[SIZES.length - 2]!,
    rootNow: "12830450761904317318722893460728313386123548306012376201862958393409227041653",
    rootLast: "9184527725590341862039181715906232541905613480734451106926342913016285530201",
    recent: SIZES.map((size, i) => ({ epoch: EPOCH_NOW - (SIZES.length - 1 - i), size })),
    sample: SAMPLE,
  },
  logbook: { available: true, chainId: 46630, address: null, fromBlock: "0", books },
  entries: demoEntries,
};

import { describe, expect, it } from "vitest";
import type { PublicClient } from "viem";
import { agentLayer } from "../src/index.js";

const {
  Helm, MemoryStore, OrderKind, fingerprint, genomeHash, herdInputs, listHash, manifestCommitment, manifestFromJson, manifestToJson, meetBatch, meetsAt, newManifest,
  openPlace, partyTag, periodOf, stageBudget, termsCommitment, treatyDeadline,
} = agentLayer;

const AGENT = "0x00000000000000000000000000000000000A11CE" as const;
const ZERO = "0x0000000000000000000000000000000000000000";
const M = { agent: AGENT, fingerprints: [101n, 102n, 103n, 0n, 0n, 0n, 0n, 0n], blinds: [1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n] };

describe("hashes shared with the circuits and HerdGuard", () => {
  it("treaty", () => {
    const tag = partyTag(1111n, 77n);
    expect(tag).toBe(703831775364480100306261543896354169033095147436374760962179973677713211442n);
    expect(termsCommitment(tag, { minTier: 1, maxAge: 7200n, requireClean: true })).toBe(2408340460097658735566354711564822823387000355071576958521760995583979784732n);
  });
  it("herd", () => {
    expect(manifestCommitment(M)).toBe(10510982095522161026733372953039336316040705030567473259330730366217948296224n);
    expect(listHash(231n, [201n, 202n])).toBe(19644873890249343643663134251967436992147314982136165351363864628808593793968n);
  });
});

describe("manifests", () => {
  it("gives every owner the same fingerprint for the same component", () => {
    expect(fingerprint({ kind: "model", name: " Model-X " })).toBe(fingerprint({ kind: "model", name: "model-x" }));
    expect(fingerprint({ kind: "prompt", name: "model-x" })).not.toBe(fingerprint({ kind: "model", name: "model-x" }));
    expect(() => fingerprint({ kind: "tool", name: " " })).toThrow();
  });
  it("survives a file, and hides equal manifests behind random blinds", () => {
    const c = [{ kind: "model" as const, name: "a" }, { kind: "tool" as const, name: "b" }];
    const m = newManifest(AGENT, c);
    expect(manifestFromJson(manifestToJson(m))).toEqual(m);
    expect(manifestCommitment(newManifest(AGENT, c))).not.toBe(manifestCommitment(m));
    expect(() => newManifest(AGENT, [c[0]!, c[0]!])).toThrow(/twice/);
    expect(() => newManifest(AGENT, [])).toThrow();
    expect(() => manifestFromJson("{}")).toThrow(/not a manifest/);
  });
  it("opens a named place and refuses to prove against a list that holds a component", () => {
    expect(openPlace(M, 103n)).toMatchObject({ place: 2n, blind: 3n });
    expect(() => openPlace(M, 0n)).toThrow();
    expect(() => herdInputs(M, 231n, [5n, 102n])).toThrow(/on the list/);
    expect(() => herdInputs(M, 231n, [])).toThrow(/empty/);
    expect(herdInputs(M, 231n, [5n]).threats).toHaveLength(64);
  });
});

describe("treaty clock", () => {
  const c = { start: 3_600_100n, period: 86_400n, periods: 3 };
  it("places a roster hour like TreatyDesk.comply", () => {
    expect(periodOf(c, 1000n)).toBeNull(); // the hour began before the signature
    expect(periodOf(c, 1001n)).toBe(0);
    expect(periodOf(c, 1025n)).toBe(1);
    expect(periodOf(c, 1072n)).toBe(2);
    expect(periodOf(c, 1073n)).toBeNull();
    expect(treatyDeadline(c, 0)).toBe(3_690_100n);
  });
  it("refuses terms the circuit can't hold", () => {
    expect(() => termsCommitment(1n, { minTier: 4, maxAge: 1n, requireClean: true })).toThrow();
    expect(() => termsCommitment(1n, { minTier: 1, maxAge: 0n, requireClean: true })).toThrow();
  });
});

it("doubles a fleet budget per stage and wants a real salt", () => {
  expect([0, 1, 4].map((s) => stageBudget(10n, s))).toEqual([10n, 20n, 160n]);
  expect(() => stageBudget(10n, 5)).toThrow();
  expect(() => genomeHash("buy the dip", "short")).toThrow(/salt/);
});

describe("Helm", () => {
  const policy: agentLayer.HelmPolicy = { v: 1, maxOrderUsdg: "0", dailyVolumeUsdg: "0", assets: [], noNewBuysInPreClose: false, noTradesWhenClosed: false };
  const REG = "0x00000000000000000000000000000000000000a1", FLEET = "0x00000000000000000000000000000000000000f1", GUARD = "0x00000000000000000000000000000000000000b1";
  const world = { budget: 50n as bigint, inFleet: true, immune: false, threats: [7n] as bigint[], now: 600, price: 90n, openedAt: 600n };
  const client = {
    readContract: async ({ functionName: f }: { functionName: string }) => {
      switch (f) {
        case "agent": return { owner: AGENT, parent: ZERO, leaseId: 1n, assetMask: (1n << 256n) - 1n, maxOrderUsdg: 0n, expiresAt: 0n, cutAt: 0n, policyHash: `0x${"0".repeat(64)}` };
        case "statusOf": return 1;
        case "currentSession": return { state: 0, calendarStale: false };
        case "strain": return { fleetId: world.inFleet ? 1n : 0n };
        case "budgetOf": return world.budget;
        case "isImmune": return world.immune;
        case "seasonNow": return 231n;
        case "threats": return world.threats;
        case "current": return 9n;
        case "epoch": return { openedAt: world.openedAt, sessionState: 0, prices: [1n, world.price] };
        case "slip": return { leaseId: 1n, state: 1 };
        default: throw new Error(f);
      }
    },
    waitForTransactionReceipt: async () => ({ status: "success" }),
  } as unknown as PublicClient;
  const helm = (o: object = {}, store = new MemoryStore()) => new Helm({
    client, chainId: 1, agent: AGENT, leaseId: 1n, policy, store, now: () => world.now,
    wallet: { account: { address: AGENT }, writeContract: async () => "0x01" } as never,
    addresses: { registry: REG, calendar: REG, epochs: REG, orders: REG, fleet: FLEET, herdGuard: GUARD } as never, ...o,
  });
  const buy = (usdg: bigint) => ({ slot: 1, buy: true, orderUsdg: usdg, reason: "t" });

  it("keeps buys inside the fleet's daily budget and never limits a reduction", async () => {
    const h = helm();
    expect((await h.propose(buy(30n))).ok).toBe(true);
    expect(await h.propose(buy(21n))).toMatchObject({ ok: false, code: "fleet_budget" });
    expect((await h.propose({ slot: 1, buy: false, reduce: true, orderUsdg: 500n, reason: "t" })).ok).toBe(true);
    expect((await h.propose(buy(20n))).ok).toBe(true);
    world.budget = 0n; // retired or cut
    expect(await helm().propose(buy(1n))).toMatchObject({ code: "fleet_budget" });
    world.inFleet = false;
    expect((await helm().propose(buy(500n))).ok).toBe(true);
  });

  it("asks for immunity only when the owner wants it and there is a list", async () => {
    expect((await helm().propose(buy(1n))).ok).toBe(true);
    expect(await helm({ requireImmunity: true }).propose(buy(1n))).toMatchObject({ ok: false, code: "not_immune" });
    world.immune = true;
    expect((await helm({ requireImmunity: true }).propose(buy(1n))).ok).toBe(true);
    world.immune = false;
    world.threats = [];
    expect((await helm({ requireImmunity: true }).propose(buy(1n))).ok).toBe(true);
    expect(() => helm({ requireImmunity: true, addresses: { registry: REG, calendar: REG, epochs: REG } })).toThrow(/HerdGuard/);
  });

  it("holds a fired order for the shared batch, then trades, and trades at once when late", async () => {
    expect(meetBatch(600n)).toBe(13n);
    expect(meetBatch(659n)).toBe(13n);
    expect(meetsAt(600n)).toBe(780);
    const store = new MemoryStore();
    const order = { leaseId: 1n, slot: 1, kind: OrderKind.PRICE_BELOW, triggerWad: 100n, tideState: 0, actionBps: 5000, reduce: true, expiresAt: 99_999n, salt: 1n };
    const armed = { id: 4n, order, reveal: false, armedAt: 500n };
    await store.save({ lastNonce: 0n, day: 0, dayVolume: 0n, orders: [armed], receiptNonce: 0n });
    let trades = 0;
    const tick = (h: agentLayer.Helm) => h.tick(async () => 10n, async () => { trades++; });
    const h = helm({ meet: true }, store);
    world.now = 779;
    expect((await tick(h))[0]).toMatchObject({ fired: false, reason: "waits for batch 13" });
    expect(trades).toBe(0);
    world.now = 780;
    expect((await tick(h))[0]).toMatchObject({ fired: true });
    expect(trades).toBe(1);
    // Without `meet` nothing waits.
    const s2 = new MemoryStore();
    await s2.save({ lastNonce: 0n, day: 0, dayVolume: 0n, orders: [armed], receiptNonce: 0n });
    world.now = 601;
    expect((await tick(helm({}, s2)))[0]).toMatchObject({ fired: true });
  });

  it("still meets the first batch when a newer epoch opens while it waits", async () => {
    const store = new MemoryStore();
    const order = { leaseId: 1n, slot: 1, kind: OrderKind.PRICE_BELOW, triggerWad: 100n, tideState: 0, actionBps: 5000, reduce: true, expiresAt: 99_999n, salt: 1n };
    await store.save({ lastNonce: 0n, day: 0, dayVolume: 0n, orders: [{ id: 4n, order, reveal: false, armedAt: 500n }], receiptNonce: 0n });
    const h = helm({ meet: true }, store);
    world.openedAt = 600n;
    world.now = 700;
    await h.tick(async () => 10n, async () => {});
    world.openedAt = 770n; // a later epoch neither pushes the stop back nor calls it off
    world.price = 120n;
    world.now = 785;
    expect((await h.tick(async () => 10n, async () => {}))[0]).toMatchObject({ fired: true });
  });
});

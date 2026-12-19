// Agent layer SDK (docs/19): Logbook sealing, handshake leaves, standing order triggers, policy hashes and the
// Helm's checks against a scripted chain.
import { describe, expect, it } from "vitest";
import { caseInputs, parseCaseInputs } from "@atreid/shared";
import { createWalletClient, http, zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { MerkleTree, poseidon2, rootFromPath } from "@atreid/veil";
import { agentLayer as L } from "../src/index.js";

const LOGKEY = L.deriveLogKey(7n, 123456789n);

describe("logbook", () => {
  const entry: L.LogEntry = { v: 1, t: 1_797_326_100, kind: "decision", intent: { slot: 1, buy: true, orderUsdg: "5000000" }, reason: "momentum after the open" };

  it("seals and opens an entry", async () => {
    const sealed = await L.sealEntry(LOGKEY, 7n, entry);
    expect((sealed.length - 2) / 2).toBeGreaterThanOrEqual(L.MIN_ENTRY_BYTES);
    expect(await L.openEntry(LOGKEY, 7n, sealed)).toEqual(entry);
  });
  it("refuses a wrong key, another Lease and a changed byte", async () => {
    const sealed = await L.sealEntry(LOGKEY, 7n, entry);
    await expect(L.openEntry(L.deriveLogKey(7n, 1n), 7n, sealed)).rejects.toThrow();
    await expect(L.openEntry(LOGKEY, 8n, sealed)).rejects.toThrow();
    const flipped = (sealed.slice(0, -2) + (sealed.endsWith("00") ? "01" : "00")) as Hex;
    await expect(L.openEntry(LOGKEY, 7n, flipped)).rejects.toThrow();
  });
  it("uses a fresh nonce for every entry", async () => {
    expect(await L.sealEntry(LOGKEY, 7n, entry)).not.toBe(await L.sealEntry(LOGKEY, 7n, entry));
  });
  it("refuses a long reason", async () => {
    await expect(L.sealEntry(LOGKEY, 7n, { ...entry, reason: "x".repeat(401) })).rejects.toThrow();
  });
  it("derives a stable key and commitment and chains heads in order", () => {
    expect(L.deriveLogKey(7n, 123456789n)).toBe(LOGKEY);
    expect(L.keyCommitOf(LOGKEY)).toMatch(/^0x[0-9a-f]{64}$/);
    const a = { index: 0n, entry: "0x01" as Hex };
    const b = { index: 1n, entry: "0x02" as Hex };
    expect(L.headOf(7n, [a, b])).not.toBe(L.headOf(7n, [{ ...b, index: 0n }, { ...a, index: 1n }]));
  });
});

describe("proof handshake", () => {
  it("builds the same leaf, path and nullifier as the circuit", () => {
    const secret = 0xbeefcafen;
    const kh = L.handshakeKeyHash(secret);
    const leaf = L.rosterLeaf(kh, 2, 1_797_326_100n, true, 499_257n);
    expect(leaf).toBe(poseidon2([L.HS_LEAF, kh, 2n, 1_797_326_100n, 1n, 499_257n]));
    const t = L.buildRoster([{ index: 0n, leaf: 5n }, { index: 1n, leaf }, { index: 2n, leaf: 9n }]);
    const p = t.path(1);
    expect(rootFromPath(leaf, p.siblings, p.indices)).toBe(t.root());
    expect(L.presentationNullifier(secret, 1n)).not.toBe(L.presentationNullifier(secret, 2n));
  });
  it("refuses a roster with a gap and a zero secret", () => {
    expect(() => L.buildRoster([{ index: 0n, leaf: 1n }, { index: 2n, leaf: 2n }])).toThrow();
    expect(() => L.handshakeKeyHash(0n)).toThrow();
  });
  it("orders public inputs like the circuit and round trips JSON", () => {
    const p: L.Presentation = { root: 1n, epoch: 2n, minTier: 3, freshAfter: 4n, requireClean: true, scope: 5n, nullifier: 6n };
    expect(L.toPublicInputs(p).map((h) => BigInt(h))).toEqual([1n, 2n, 3n, 4n, 1n, 5n, 6n]);
    const sp = { presentation: p, proof: "0xabcd" as Hex };
    expect(L.decodePresentation(L.encodePresentation(sp))).toEqual(sp);
  });
  it("keeps scopes inside the field", () => {
    expect(L.scopeFor(46630, zeroAddress, `0x${"ff".repeat(32)}`) < 21888242871839275222246405745257275088548364400416034343698204186575808495617n).toBe(true);
    expect(L.serviceScope("pilot", 1)).not.toBe(L.serviceScope("pilot", 2));
  });
  it("matches a tree built by veil", () => {
    const t = new MerkleTree();
    t.insert(3n);
    expect(L.buildRoster([{ index: 0n, leaf: 3n }]).root()).toBe(t.root());
  });
});

describe("standing orders", () => {
  const base: L.Order = { leaseId: 1n, slot: 1, kind: L.OrderKind.PRICE_BELOW, triggerWad: 100n, tideState: 0, actionBps: 5000, reduce: true, expiresAt: 10n, salt: 1n };
  const e = (price: bigint, state = 0): L.EpochView => ({ id: 1n, openedAt: 1n, sessionState: state, prices: [1n, price] });
  it("fires below, above and on the tide", () => {
    expect(L.triggered(base, e(100n))).toBe(true);
    expect(L.triggered(base, e(101n))).toBe(false);
    expect(L.triggered(base, e(0n))).toBe(false);
    expect(L.triggered({ ...base, kind: L.OrderKind.PRICE_ABOVE }, e(100n))).toBe(true);
    expect(L.triggered({ ...base, kind: L.OrderKind.PRICE_ABOVE }, e(99n))).toBe(false);
    expect(L.triggered({ ...base, kind: L.OrderKind.TIDE, tideState: 1 }, e(5n, 1))).toBe(true);
    expect(L.triggered({ ...base, kind: L.OrderKind.TIDE, tideState: 1 }, e(5n, 0))).toBe(false);
  });
  it("validates terms", () => {
    const now = 1_000n;
    expect(() => L.validateOrder({ ...base, expiresAt: now + 100n }, now)).not.toThrow();
    expect(() => L.validateOrder({ ...base, expiresAt: now }, now)).toThrow();
    expect(() => L.validateOrder({ ...base, expiresAt: now + 91n * 86_400n }, now)).toThrow();
    expect(() => L.validateOrder({ ...base, actionBps: 0, expiresAt: now + 1n }, now)).toThrow();
    expect(() => L.validateOrder({ ...base, triggerWad: 0n, expiresAt: now + 1n }, now)).toThrow();
  });
  it("hashes the whole order", () => {
    const d = `0x${"11".repeat(32)}` as Hex;
    expect(L.orderHashWith(d, base)).not.toBe(L.orderHashWith(d, { ...base, triggerWad: 101n }));
    expect(L.orderHashWith(d, base)).not.toBe(L.orderHashWith(d, { ...base, salt: 2n }));
  });
});

describe("policy", () => {
  it("hashes the same policy the same way whatever the key order", () => {
    const a: L.HelmPolicy = { v: 1, maxOrderUsdg: "1", dailyVolumeUsdg: "2", assets: [1, 2], noNewBuysInPreClose: true, noTradesWhenClosed: false };
    const b = JSON.parse(JSON.stringify({ noTradesWhenClosed: false, assets: [1, 2], v: 1, dailyVolumeUsdg: "2", noNewBuysInPreClose: true, maxOrderUsdg: "1" })) as L.HelmPolicy;
    expect(L.policyHashOf(a)).toBe(L.policyHashOf(b));
    expect(L.policyHashOf(a)).not.toBe(L.policyHashOf({ ...a, maxOrderUsdg: "3" }));
  });
  it("maps masks to slots and back", () => {
    expect(L.maskSlots(L.slotsMask([0, 3, 31]))).toEqual([0, 3, 31]);
  });
});

// ---------- Helm against a scripted chain ----------

const AGENT = "0x00000000000000000000000000000000000000a1" as Address;
const PARENT = "0x00000000000000000000000000000000000000b2" as Address;
const pilotAcct = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const OTHER_PILOT = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const ZERO32 = `0x${"0".repeat(64)}` as Hex;
const DESK = "0x00000000000000000000000000000000000000d1" as Address;
const REG = "0x00000000000000000000000000000000000000c1" as Address;

type World = {
  status: Record<string, number>;
  agents: Record<string, Partial<L.AgentRecord>>;
  policy: Record<string, Partial<L.Policy>>;
  needsPilot: boolean;
  tide: number;
};
const rec = (over: Partial<L.AgentRecord> = {}): L.AgentRecord => ({
  owner: zeroAddress, parent: zeroAddress, leaseId: 1n, handshakeKeyHash: 0n, erc8004Id: 0n, assetMask: L.ALL_ASSETS, maxOrderUsdg: 0n,
  expiresAt: 0n, registeredAt: 1n, cutAt: 0n, policyHash: ZERO32, card: "", ...over,
});
const pol = (over: Partial<L.Policy> = {}): L.Policy => ({
  pilot: zeroAddress, pilotAboveUsdg: 0n, pilotInPreClose: false, pilotWhenClosed: false, maxOrderUsdg: 0n, assetMask: L.ALL_ASSETS, slashUsdg: 0n, budget: 0n, settledNonce: 0n, ...over,
});
function client(w: World): PublicClient {
  return {
    readContract: async ({ functionName, args }: { functionName: string; args?: unknown[] }) => {
      const a = String(args?.[0] ?? "").toLowerCase();
      switch (functionName) {
        case "statusOf": return w.status[a] ?? 0;
        case "agent": return rec(w.agents[a]);
        case "policy": return pol(w.policy[a]);
        case "needsPilot": return w.needsPilot;
        case "currentSession": return { state: w.tide, calendarStale: false };
        default: throw new Error(`unscripted ${functionName}`);
      }
    },
  } as unknown as PublicClient;
}
const policy: L.HelmPolicy = { v: 1, maxOrderUsdg: "1000000000", dailyVolumeUsdg: "1500000000", assets: [], noNewBuysInPreClose: true, noTradesWhenClosed: true };
const world = (over: Partial<World> = {}): World => ({
  status: { [AGENT.toLowerCase()]: 1, [PARENT.toLowerCase()]: 1 }, agents: {}, policy: {}, needsPilot: false, tide: 0, ...over,
});
const helm = (w: World, pilot?: L.PilotClient) =>
  new L.Helm({
    client: client(w), chainId: 46630, agent: AGENT, leaseId: 1n, policy, pilot, now: () => 1_797_326_100,
    addresses: { registry: REG, calendar: REG, epochs: REG, pilotDesk: DESK },
  });
const buy = (orderUsdg: bigint, slot = 1): L.Intent => ({ slot, buy: true, orderUsdg, reason: "test buy" });

class FakePilot extends L.PilotClient {
  constructor(private signer: typeof pilotAcct | null, private refuse?: string) {
    super("http://pilot.invalid");
  }
  override async cosign(req: L.CosignRequest): Promise<L.CosignReply> {
    if (this.refuse || !this.signer) return { ok: false, reason: this.refuse ?? "no" };
    const w = createWalletClient({ account: this.signer, transport: http("http://127.0.0.1:1") });
    return { ok: true, signature: await L.signApproval(w, req.chainId, DESK, req.approval) };
  }
}

describe("helm", () => {
  it("lets a plain buy through", async () => expect((await helm(world()).propose(buy(100_000_000n))).ok).toBe(true));
  it("refuses an unknown, cut or expired agent", async () => {
    for (const [s, code] of [[0, "unknown_agent"], [3, "cut"], [2, "expired"]] as const) {
      const v = await helm(world({ status: { [AGENT.toLowerCase()]: s } })).propose(buy(1n));
      expect(v.ok ? "ok" : v.code).toBe(code);
    }
  });
  it("refuses a policy the owner did not store", async () => {
    const v = await helm(world({ agents: { [AGENT.toLowerCase()]: { policyHash: `0x${"12".repeat(32)}` } } })).propose(buy(1n));
    expect(v.ok ? "ok" : v.code).toBe("policy_mismatch");
    const ok = await helm(world({ agents: { [AGENT.toLowerCase()]: { policyHash: L.policyHashOf(policy) } } })).propose(buy(1n));
    expect(ok.ok).toBe(true);
  });
  it("holds a compartment to its own scope and its parent's", async () => {
    const w = world({ agents: { [AGENT.toLowerCase()]: { parent: PARENT, assetMask: L.slotsMask([1, 2]), maxOrderUsdg: 50_000_000n }, [PARENT.toLowerCase()]: { assetMask: L.slotsMask([1]) } } });
    const codes = async (i: L.Intent) => { const v = await helm(w).propose(i); return v.ok ? "ok" : v.code; };
    expect(await codes(buy(10_000_000n, 3))).toBe("asset_scope");
    expect(await codes(buy(10_000_000n, 2))).toBe("asset_scope"); // allowed by the compartment, not by its parent
    expect(await codes(buy(60_000_000n, 1))).toBe("order_scope");
    expect(await codes(buy(10_000_000n, 1))).toBe("ok");
  });
  it("applies the order and daily limits to buys, not to reductions", async () => {
    const h = helm(world());
    expect((await h.propose(buy(1_100_000_000n))).ok).toBe(false);
    expect((await h.propose(buy(900_000_000n))).ok).toBe(true);
    const second = await h.propose(buy(900_000_000n));
    expect(second.ok ? "ok" : second.code).toBe("policy_daily");
    expect((await h.propose({ slot: 1, buy: false, reduce: true, orderUsdg: 2_000_000_000n, reason: "cut risk" })).ok).toBe(true);
  });
  it("follows the tide rules", async () => {
    const pre = await helm(world({ tide: 1 })).propose(buy(1n));
    expect(pre.ok ? "ok" : pre.code).toBe("tide_preclose");
    const low = await helm(world({ tide: 2 })).propose(buy(1n));
    expect(low.ok ? "ok" : low.code).toBe("tide_closed");
    expect((await helm(world({ tide: 2 })).propose({ slot: 1, buy: false, reduce: true, orderUsdg: 5n, reason: "de-risk" })).ok).toBe(true);
  });
  it("asks the appointed Pilot and checks its signature", async () => {
    const w = world({ needsPilot: true, policy: { [AGENT.toLowerCase()]: { pilot: pilotAcct.address } } });
    const missing = await helm(w).propose(buy(1n));
    expect(missing.ok ? "ok" : missing.code).toBe("pilot_missing");
    const refused = await helm(w, new FakePilot(pilotAcct, "the asset moved too fast")).propose(buy(1n));
    expect(refused.ok ? "ok" : refused.code).toBe("pilot_refused");
    const wrong = await helm(w, new FakePilot(OTHER_PILOT)).propose(buy(1n));
    expect(wrong.ok ? "ok" : wrong.code).toBe("pilot_bad_signature");
    const h = helm(w, new FakePilot(pilotAcct));
    const ok = await h.propose(buy(1n));
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.approval?.pilot).toBe(pilotAcct.address);
      expect(ok.nonce).toBe(1n);
    }
    const next = await h.propose(buy(1n));
    expect(next.ok && next.nonce).toBe(2n);
  });
  it("uses a parent's Pilot for a compartment", async () => {
    const w = world({ needsPilot: true, agents: { [AGENT.toLowerCase()]: { parent: PARENT } }, policy: { [PARENT.toLowerCase()]: { pilot: pilotAcct.address } } });
    const v = await helm(w, new FakePilot(pilotAcct)).propose(buy(1n));
    expect(v.ok && v.approval?.approval.agent).toBe(PARENT);
  });
  it("never asks a Pilot for a reduction", async () => {
    const w = world({ needsPilot: true, policy: { [AGENT.toLowerCase()]: { pilot: pilotAcct.address } } });
    expect((await helm(w).propose({ slot: 1, buy: false, reduce: true, orderUsdg: 1n, reason: "de-risk" })).ok).toBe(true);
  });
});

describe("handshake terms", () => {
  const p: L.Presentation = { root: 1n, epoch: 100n, minTier: 2, freshAfter: 1_000n, requireClean: true, scope: 7n, nullifier: 9n };
  it("accepts terms at least as strict as asked", () => {
    expect(L.meetsTerms(p, { scope: 7n, minTier: 2, freshAfter: 1_000n, requireClean: true, maxAgeEpochs: 1n, nowEpoch: 101n })).toBe(true);
    expect(L.meetsTerms(p, { scope: 7n, minTier: 1 })).toBe(true);
  });
  it("refuses another scope, a lower tier, staler proofs, no clean record or an old roster", () => {
    expect(L.meetsTerms(p, { scope: 8n })).toBe(false);
    expect(L.meetsTerms(p, { scope: 7n, minTier: 3 })).toBe(false);
    expect(L.meetsTerms(p, { scope: 7n, freshAfter: 1_001n })).toBe(false);
    expect(L.meetsTerms({ ...p, requireClean: false }, { scope: 7n, requireClean: true })).toBe(false);
    expect(L.meetsTerms(p, { scope: 7n, maxAgeEpochs: 1n, nowEpoch: 102n })).toBe(false);
  });
});

// ---------- what the Helm records (docs/20 section 3.3) ----------

describe("case inputs", () => {
  const seen = (epoch: bigint) => caseInputs({ epoch, tide: 0, balances: [250_000_000n, 0n, 5n], debtUsdg: 7n, tensionWad: 9n });
  const setup = () => {
    const rows: L.LogEntry[] = [];
    const logbook = { add: async (e: L.LogEntry) => void rows.push(e), flush: async () => null } as unknown as L.LogbookWriter;
    const h = new L.Helm({ client: client(world()), chainId: 46630, agent: AGENT, leaseId: 1n, policy, logbook, now: () => 1_797_326_100, addresses: { registry: REG, calendar: REG, epochs: REG } });
    return { h, rows };
  };
  it("goes into trades and refusals", async () => {
    const { h, rows } = setup();
    h.observe(seen(5n));
    await h.propose(buy(1n));
    await h.propose(buy(9_000_000_000n));
    expect(rows.map((r) => r.kind)).toEqual(["decision", "refusal"]);
    for (const r of rows) expect(parseCaseInputs(r.inputs)).toEqual({ v: 1, epoch: "5", tide: 0, balances: [[0, "250000000"], [2, "5"]], debtUsdg: "7", tensionWad: "9" });
  });
  it("logs a hold once per epoch, with no intent", async () => {
    const { h, rows } = setup();
    expect(await h.hold("nothing seen yet")).toBe(false);
    h.observe(seen(5n));
    expect([await h.hold("a"), await h.hold("b")]).toEqual([true, false]);
    h.observe(seen(6n));
    expect(await h.hold("c")).toBe(true);
    expect(rows.map((r) => [r.kind, r.intent, r.reason])).toEqual([["decision", undefined, "a"], ["decision", undefined, "c"]]);
  });
  it("logs a borrow before it runs and a failure after it", async () => {
    const { h, rows } = setup();
    h.observe(seen(5n));
    expect(await h.debt({ action: "borrow", usdg: 3n, reason: "room" }, async () => "0xtx")).toBe("0xtx");
    await expect(h.debt({ action: "repay", usdg: 4n, reason: "tight" }, async () => { throw new Error("reverted"); })).rejects.toThrow("reverted");
    expect(rows.map((r) => [r.kind, r.intent?.action])).toEqual([["decision", "borrow"], ["decision", "repay"], ["note", "repay"]]);
  });
  it("never lets a logbook that can't post stop a repay", async () => {
    const down = { add: async () => { throw new Error("rpc down"); }, flush: async () => { throw new Error("rpc down"); } } as unknown as L.LogbookWriter;
    const h = new L.Helm({ client: client(world()), chainId: 46630, agent: AGENT, leaseId: 1n, policy, logbook: down, addresses: { registry: REG, calendar: REG, epochs: REG } });
    expect(await h.debt({ action: "repay", usdg: 1n, reason: "tight" }, async () => "0xtx")).toBe("0xtx");
  });
  it("fits one entry with all 32 slots held and the longest reason", async () => {
    const inputs = caseInputs({ epoch: 10n ** 12n, tide: 2, balances: Array(32).fill(10n ** 24n), debtUsdg: 10n ** 12n, tensionWad: 10n ** 18n });
    const sealed = await L.sealEntry(`0x${"11".repeat(32)}`, 1n, { v: 1, t: 1_797_326_100, kind: "decision", intent: { slot: 31, buy: true, orderUsdg: "1000000000000", reduce: false }, inputs, model: "mean-reverter", reason: "x".repeat(400) });
    expect((sealed.length - 2) / 2).toBeLessThanOrEqual(L.MAX_ENTRY_BYTES);
  });
  it("reads older entries as no inputs", () => expect([parseCaseInputs(undefined), parseCaseInputs("0x12"), parseCaseInputs({ priceUsd: "1" })]).toEqual([null, null, null]));
});

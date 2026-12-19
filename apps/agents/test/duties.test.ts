import { describe, expect, it } from "vitest";
import { agentLayer } from "@atreid/sdk";
import { duties, dutiesFromEnv, isNews, type DutyCtx } from "../src/duties.js";

const AGENT = "0x00000000000000000000000000000000000a11ce" as const;
const terms = { minTier: 1, maxAge: 43_200n, requireClean: true };
const A = (n: number) => `0x${String(n).repeat(40)}` as `0x${string}`;

describe("treaty cards and keys", () => {
  it("a card checks the commitment, hides the agent, and the key rebuilds it", () => {
    const hash = agentLayer.handshakeKeyHash(1234n);
    const s = agentLayer.newTreatySide(AGENT, hash, terms);
    const card = agentLayer.parseTreatyCard(s.card), key = agentLayer.parseTreatyKey(s.key);
    expect(card.commitment).toBe(s.commitment);
    expect(s.card).not.toContain(AGENT.slice(2));
    expect(agentLayer.termsCommitment(agentLayer.partyTag(hash, key.salt), key.terms)).toBe(s.commitment);
    expect(() => agentLayer.parseTreatyCard(s.key)).toThrow();
    expect(() => agentLayer.parseTreatyKey(s.card)).toThrow();
    expect(() => agentLayer.parseTreatyCard(s.card.replace('"minTier":1', '"minTier":9'))).toThrow();
    expect(() => agentLayer.newTreatySide(AGENT, 0n, terms)).toThrow(/handshake key/);
    expect(dutiesFromEnv({ AGENT_TREATY_KEYS: `[${s.key}]` }).keys).toEqual([key]);
  });
});

describe("isNews", () => {
  it("says a refusal once per treaty, and every success or change", () => {
    const r = (id: bigint, ok: boolean, note: string) => isNews({ id, ok, note });
    expect([r(0n, false, "wait"), r(0n, false, "wait"), r(1n, false, "wait"), r(0n, false, "other"), r(0n, true, "proven"), r(0n, true, "proven"), r(0n, false, "wait")])
      .toEqual([true, false, true, true, true, true, true]);
  });
});

describe("duties", () => {
  const manifest = agentLayer.newManifest(AGENT, [{ kind: "model", name: "m" }]);
  const run = async (o: { immune: boolean; threats: bigint[] }) => {
    const logs: object[] = [], sent: string[] = [];
    let proofs = 0;
    const client = {
      readContract: async ({ functionName: f }: { functionName: string }) => (f === "isImmune" ? o.immune : f === "seasonNow" ? 231n : o.threats),
      simulateContract: async ({ functionName }: { functionName: string }) => ({ request: functionName }),
      waitForTransactionReceipt: async () => ({ status: "success" }),
    };
    const wallet = { account: { address: AGENT }, writeContract: async (r: string) => { sent.push(r); return "0x1"; } };
    const go = duties({ client, wallet, addrs: { HerdGuard: A(1) }, core: {}, secret: 1n, prove: async () => { proofs++; return { proof: "0x" }; }, log: (x: object) => logs.push(x), env: { AGENT_MANIFEST: agentLayer.manifestToJson(manifest) } } as unknown as DutyCtx);
    const err = await go.then(() => null, (e: Error) => e.message);
    return { logs, sent, proofs, err };
  };
  it("renews immunity only when the list changed", async () => {
    expect(await run({ immune: false, threats: [5n] })).toMatchObject({ sent: ["prove"], proofs: 1, err: null });
    expect(await run({ immune: true, threats: [5n] })).toMatchObject({ sent: [], proofs: 0 });
    expect(await run({ immune: false, threats: [] })).toMatchObject({ sent: [], proofs: 0 });
  });
  it("sends nothing when one of its own parts is listed", async () => {
    expect(await run({ immune: false, threats: [manifest.fingerprints[0]!] })).toMatchObject({ sent: [], proofs: 0, err: expect.stringContaining("on the list") });
  });
  it("proves a treaty period once, for the side it holds the key of", async () => {
    const secret = 99n, hash = agentLayer.handshakeKeyHash(secret);
    const s = agentLayer.newTreatySide(AGENT, hash, terms);
    const now = 499_300 * 3600 + 100;
    const start = BigInt(499_290 * 3600 - 5);
    const treaty = (kept: bigint, state = 2) => ({ state, start, period: 86_400, periods: 3, a: { commitment: 5n, kept: 0n }, b: { commitment: s.commitment, kept } });
    const go = async (t: object) => {
      const reads: string[] = [];
      const client = { readContract: async ({ functionName: f }: { functionName: string }) => { reads.push(f); return f === "treatiesOf" ? [7n] : t; }, getLogs: async () => { reads.push("roster"); return []; }, getBlockNumber: async () => 1n };
      const out = await agentLayer.keepTreaties({ client, wallet: { account: { address: AGENT } }, desk: A(2), party: AGENT, addresses: { roster: A(3) }, secret, keys: [agentLayer.parseTreatyKey(s.key)], prove: async () => ({ proof: "0x" }), fromBlock: 0n, now: () => now } as never);
      return { out, reads };
    };
    expect((await go(treaty(1n))).out).toEqual([]); // period 0 is proven
    expect((await go(treaty(0n, 5))).out).toEqual([]); // closed
    const due = await go(treaty(0n));
    expect(due.reads).toContain("roster");
    expect(due.out[0]).toMatchObject({ id: 7n, ok: false, note: expect.stringContaining("not enrolled") });
  });
});

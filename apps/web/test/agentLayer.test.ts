import { describe, expect, it } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { keccak256, toHex, type Hex } from "viem";
import { agentLayerFixtures as F, agentLayerCopy, decryptLogEntry, deriveLogKey, encryptLogEntry, logKeyCommit, nextLogHead, menuCopy } from "@atreid/shared";
import { agentLayerConfig, agentLayerMode } from "../components/agentlayer/mode";
import {
  ALL_MASK, acceptJson, acceptSigner, acceptTypedData, agentTrees, isSubsetMask, maskNames, maskSlots, orderLeases, parsePresentation, parseUint,
  presentationInputs, readBook, slotsToMask, statusFrom,
} from "../components/agentlayer/lib";
import { cardFromChain, cardFromRows, cardSoon } from "../components/agentlayer/cardStatus";
import { moreGroups, morePages, ADDON_PAGES } from "../components/ui/NavBar";

const REG = "0x1111111111111111111111111111111111111111";
const ASSETS = [{ slot: 0, ticker: "USDG" }, { slot: 1, ticker: "NVDA" }, { slot: 2, ticker: "TSLA" }, { slot: 5, ticker: "SPY" }];

describe("agent layer mode", () => {
  it("is soon by default and live only with AGENT_LAYER=live and an AgentRegistry address", () => {
    expect(agentLayerMode({})).toBe("soon");
    expect(agentLayerMode({ AGENT_LAYER: "live" })).toBe("soon");
    expect(agentLayerMode({ AGENT_LAYER: "live", ADDONS_JSON: JSON.stringify({ PilotDesk: REG }) })).toBe("soon");
    expect(agentLayerMode({ AGENT_LAYER: "soon", ADDONS_JSON: JSON.stringify({ AgentRegistry: REG }) })).toBe("soon");
    expect(agentLayerMode({ AGENT_LAYER: "live", ADDONS_JSON: JSON.stringify({ AgentRegistry: REG }) })).toBe("live");
  });
  it("reads addresses and the first block from ADDONS_JSON and drops anything malformed", () => {
    const c = agentLayerConfig({ ADDONS_JSON: JSON.stringify({ AgentRegistry: REG, Logbook: "0x12", TrancheVault: REG, AgentLayerFromBlock: 123456 }) });
    expect(c.addresses).toEqual({ AgentRegistry: REG });
    expect(c.fromBlock).toBe(123456n);
    expect(agentLayerConfig({ ADDONS_JSON: JSON.stringify({ AgentLayerFromBlock: "0x10" }) }).fromBlock).toBe(16n);
    expect(agentLayerConfig({ ADDONS_JSON: JSON.stringify({ AgentLayerFromBlock: -5 }) }).fromBlock).toBe(0n);
    expect(agentLayerConfig({ ADDONS_JSON: "not json" })).toEqual({ addresses: {}, fromBlock: 0n });
    expect(agentLayerMode({ AGENT_LAYER: "live", ADDONS_JSON: "[1,2]" })).toBe("soon");
  });
});

describe("agent layer helpers", () => {
  it("maps registry status codes", () => {
    expect([0, 1, 2, 3, 9].map(statusFrom)).toEqual(["unknown", "active", "expired", "cut", "unknown"]);
  });
  it("turns asset masks into slots and names", () => {
    expect(maskSlots(slotsToMask([1, 5]))).toEqual([1, 5]);
    expect(maskNames(slotsToMask([1, 5]), ASSETS)).toEqual(["NVDA", "SPY"]);
    expect(maskNames(slotsToMask([2, 40]), ASSETS)).toEqual(["TSLA", "Slot 40"]);
    expect(maskNames(ALL_MASK, ASSETS)).toBe("all");
    expect(isSubsetMask(slotsToMask([1]), slotsToMask([1, 5]))).toBe(true);
    expect(isSubsetMask(slotsToMask([2]), slotsToMask([1, 5]))).toBe(false);
    expect(isSubsetMask(0n, ALL_MASK)).toBe(false);
  });
  it("parses whole numbers within bounds", () => {
    expect(parseUint("42")).toBe(42n);
    expect(parseUint("0xff")).toBe(255n);
    expect(parseUint("-1")).toBeNull();
    expect(parseUint("1.5")).toBeNull();
    expect(parseUint("256", 255n)).toBeNull();
  });
  it("builds compartment trees depth first under each top agent", () => {
    const trees = agentTrees(F.registry.agents);
    const tide = trees.find((t) => t.top.label === "Tide Keeper")!;
    expect(tide.nodes.map((n) => n.label)).toEqual(["Chip desk", "Earnings scalper", "Index desk", "Crypto stocks desk"]);
    expect(tide.nodes.map((n) => n.depth)).toEqual([2, 3, 2, 2]);
    expect(trees.find((t) => t.top.label === "Gap Warden")!.nodes).toEqual([]);
    // Every compartment in the demo data sits in exactly one tree.
    expect(trees.reduce((n, t) => n + t.nodes.length, 0)).toBe(F.registry.agents.filter((a) => a.parent).length);
  });
  it("counts orders per Lease", () => {
    const rows = orderLeases(F.orders.slips);
    expect(rows.find((r) => r.leaseId === "1000")).toEqual({ leaseId: "1000", leaseName: "Tide Keeper", armed: 3, fired: 1, cancelled: 1 });
    expect(rows.reduce((n, r) => n + r.fired, 0)).toBe(F.orders.slips.filter((s) => s.state === "fired").length);
  });
});

describe("Accept signatures (EIP-712)", () => {
  it("recovers the agent that signed the shown message, and no one else", async () => {
    const agent = privateKeyToAccount(generatePrivateKey());
    const args = { chainId: 46630, registry: REG as Hex, owner: "0x2222222222222222222222222222222222222222" as Hex, agent: agent.address, leaseId: 1000n, deadline: 1_800_000_000n };
    const sig = await agent.signTypedData(acceptTypedData(args));
    expect(await acceptSigner(args, sig)).toBe(agent.address);
    expect(await acceptSigner({ ...args, leaseId: 1001n }, sig)).not.toBe(agent.address);
    expect(await acceptSigner(args, "nonsense")).toBeNull();
    const json = JSON.parse(acceptJson(args));
    expect(json.primaryType).toBe("Accept");
    expect(json.domain).toEqual({ name: "Atreid AgentRegistry", version: "1", chainId: 46630, verifyingContract: REG });
    expect(json.message).toEqual({ owner: args.owner, agent: agent.address, leaseId: "1000", deadline: "1800000000" });
    expect(json.types.EIP712Domain).toHaveLength(4);
  });
});

describe("Proof Handshake presentations", () => {
  it("reads the demo sample and gives seven bytes32 inputs in circuit order", () => {
    const r = parsePresentation(F.handshake.sample!);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.p.epoch).toBe(BigInt(F.handshake.epoch));
    expect(r.p.requireClean).toBe(true);
    const inputs = presentationInputs(r.p);
    expect(inputs).toHaveLength(7);
    expect(inputs.every((x) => /^0x[0-9a-f]{64}$/.test(x))).toBe(true);
    expect(BigInt(inputs[1]!)).toBe(r.p.epoch);
    expect(BigInt(inputs[4]!)).toBe(1n);
  });
  it("accepts the nested form and refuses bad input with a plain reason", () => {
    const flat = JSON.parse(F.handshake.sample!);
    const { proof, ...presentation } = flat;
    expect(parsePresentation(JSON.stringify({ presentation, proof })).ok).toBe(true);
    expect(parsePresentation("{")).toEqual({ ok: false, error: "This is not valid JSON." });
    expect(parsePresentation(JSON.stringify({ ...flat, scope: undefined }))).toEqual({ ok: false, error: "Missing scope." });
    expect(parsePresentation(JSON.stringify({ ...flat, proof: "0x1" }))).toEqual({ ok: false, error: "proof must be 0x hex bytes." });
    expect(parsePresentation(JSON.stringify({ ...flat, requireClean: "yes" }))).toEqual({ ok: false, error: "requireClean must be true or false." });
    expect(parsePresentation(JSON.stringify({ ...flat, epoch: (1n << 64n).toString() })).ok).toBe(false);
  });
});

describe("Logbook decryption", () => {
  const open = F.logbook.books.find((b) => b.logKey)!;
  it("decrypts the open demo book, whose commit and hash chain match", async () => {
    expect(open.leaseId).toBe("1111");
    expect(logKeyCommit(open.logKey as Hex)).toBe(open.keyCommit);
    const entries = F.entries[open.leaseId]!;
    let head: Hex = `0x${"0".repeat(64)}`;
    for (const e of entries) head = nextLogHead(head, BigInt(open.leaseId), BigInt(e.index), e.entry as Hex);
    expect(head).toBe(open.head);
    const plain = await Promise.all(entries.map((e) => decryptLogEntry(open.logKey as Hex, 1111n, e.entry as Hex)));
    expect(plain).toHaveLength(open.count);
    expect(plain.every((p) => p.v === 1 && p.reason.length <= 400)).toBe(true);
    expect(plain.map((p) => p.kind)).toContain("fire");
  });
  it("refuses the wrong Lease, the wrong key and tampered bytes", async () => {
    const e = F.entries["1111"]![0]!.entry as Hex;
    await expect(decryptLogEntry(open.logKey as Hex, 1112n, e)).rejects.toThrow();
    await expect(decryptLogEntry(keccak256(toHex("other")), 1111n, e)).rejects.toThrow();
    const flipped = (e.slice(0, 40) + (e[40] === "0" ? "1" : "0") + e.slice(41)) as Hex;
    await expect(decryptLogEntry(open.logKey as Hex, 1111n, flipped)).rejects.toThrow();
    await expect(decryptLogEntry("0x12" as Hex, 1111n, e)).rejects.toThrow(/64 hex/);
    await expect(decryptLogEntry(open.logKey as Hex, 1000n, F.entries["1000"]![0]!.entry as Hex)).rejects.toThrow();
  });
  it("round trips an entry with a key derived from a view key", async () => {
    const key = deriveLogKey(7n, 123456789n);
    const nonce = new Uint8Array(12).fill(7);
    const plain = { v: 1, t: 1, kind: "note", reason: "hello" } as const;
    const entry = await encryptLogEntry(key, 7n, plain, nonce);
    // 12 byte nonce, the JSON plaintext's length in ciphertext, 16 byte tag.
    expect((entry.length - 2) / 2).toBe(12 + JSON.stringify(plain).length + 16);
    expect((await decryptLogEntry(key, 7n, entry)).reason).toBe("hello");
  });
  it("readBook fetches a book and leaves entries it can't open as sealed", async () => {
    const fake = (async (url: string) => {
      const lease = String(url).split("/").pop()!;
      return new Response(JSON.stringify(F.entries[lease] ?? []), { status: 200 });
    }) as unknown as typeof fetch;
    const rows = await readBook("1111", open.logKey as Hex, fake);
    expect(rows.filter((r) => r.plain)).toHaveLength(8);
    const sealed = await readBook("1000", open.logKey as Hex, fake);
    expect(sealed.length).toBeGreaterThan(0);
    expect(sealed.every((r) => r.plain === null)).toBe(true);
    const failing = (async () => new Response("x", { status: 500 })) as unknown as typeof fetch;
    await expect(readBook("1111", open.logKey as Hex, failing)).rejects.toThrow(/could not be loaded/);
  });
});

describe("agent card status route shapes", () => {
  it("shapes demo rows, with numbers as strings", () => {
    const ferry = F.registry.agents.find((a) => a.label === "Night Ferry")!;
    const r = cardFromRows(ferry.address.toUpperCase().replace("0X", "0x"), F.registry.agents, 46630);
    expect(r.status).toBe("CUT");
    expect(r.owner).toBe(ferry.owner);
    expect(r.leaseId).toBe("1259");
    expect(r.cutAt).toBe(String(Date.parse(ferry.cutAt!) / 1000));
    expect(r.mode).toBe("dummy");
    const unknown = cardFromRows("0x9999999999999999999999999999999999999999", F.registry.agents, 46630);
    expect(unknown).toEqual({ agent: "0x9999999999999999999999999999999999999999", status: "UNKNOWN", owner: null, leaseId: null, parent: null, cutAt: null, expiresAt: null, registry: null, chainId: 46630, mode: "dummy" });
  });
  it("shapes chain reads: status codes, zero parent and zero times", () => {
    const raw = { owner: "0x2222222222222222222222222222222222222222", parent: "0x0000000000000000000000000000000000000000", leaseId: 1000n, expiresAt: 0n, cutAt: 1_795_000_000n };
    const r = cardFromChain("0x3333333333333333333333333333333333333333", 3, raw, REG, 46630);
    expect(r).toEqual({ agent: "0x3333333333333333333333333333333333333333", status: "CUT", owner: raw.owner, leaseId: "1000", parent: null, cutAt: "1795000000", expiresAt: null, registry: REG, chainId: 46630, mode: "live" });
    expect(cardFromChain("0x3333333333333333333333333333333333333333", 1n, { ...raw, cutAt: 0n }, REG, 46630).status).toBe("ACTIVE");
    expect(cardFromChain("0x3333333333333333333333333333333333333333", 0, raw, REG, 46630)).toMatchObject({ status: "UNKNOWN", owner: null, leaseId: null, registry: REG });
    expect(cardSoon("0x3333333333333333333333333333333333333333", 4663)).toMatchObject({ status: "UNKNOWN", mode: "soon", registry: null, chainId: 4663 });
  });
});

describe("grouped menu", () => {
  it("has six groups with every page once, and drops only add-on pages when add-ons don't run", () => {
    expect(moreGroups(true).map((g) => g.title)).toEqual(["Lend", "Agent markets", "Agent layer", "Agent swarm", "Protocol", "About"]);
    const all = morePages(true).map(([h]) => h);
    expect(new Set(all).size).toBe(all.length);
    for (const id of agentLayerCopy.order) expect(all).toContain(agentLayerCopy.modules[id].href);
    const without = morePages(false).map(([h]) => h);
    expect(without.some((h) => ADDON_PAGES.includes(h))).toBe(false);
    for (const id of agentLayerCopy.order) expect(without).toContain(agentLayerCopy.modules[id].href);
    expect(moreGroups(false).map((g) => g.title)).toEqual(["Lend", "Agent layer", "Agent swarm", "Protocol", "About"]);
    expect(menuCopy.groups.find((g) => g.id === "agents")!.items).toHaveLength(6);
  });
});

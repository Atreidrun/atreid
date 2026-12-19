// The Helm (docs/19 section 8): a deterministic runtime between the brain and the operator key. The brain
// proposes; the Helm checks the registry (Cut, expiry), the compartment scope (Bulkheads), the owner's policy, the
// tide and, in dangerous water, a Pilot co-signature; then it lets the trade through and writes the Logbook.
// Prompt text never reaches these checks, so a manipulated brain can only ask, not act.
import { keccak256, toBytes, zeroAddress, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { agentRegistryAbi, herdGuardAbi, marketCalendarAbi, standingOrdersAbi, type CaseInputs } from "@atreid/shared";
import { readAgent, statusName, type AgentRecord } from "./registry.js";
import { approvalSigner, intentHashOf, needsPilot, readPolicy, signReceipt, type Approval, type PilotClient } from "./pilot.js";
import { fleetBudget } from "./fleet.js";
import { readList } from "./herd.js";
import { latestEpoch, meetsAt, newSalt, orderHash, triggered, validateOrder, OrderState, readSlip, TideState, type Order } from "./orders.js";
import type { LogbookWriter, LogEntry } from "./logbook.js";

export type HelmPolicy = {
  v: 1;
  /** Largest single order, USDG units (6 decimals), as a decimal string. "0" means no limit. */
  maxOrderUsdg: string;
  /** Most the agent may trade in one UTC day, USDG units. "0" means no limit. */
  dailyVolumeUsdg: string;
  /** Slots the agent may trade. Empty means every slot its registry scope allows. */
  assets: number[];
  noNewBuysInPreClose: boolean;
  noTradesWhenClosed: boolean;
};

const sortKeys = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])])) : v;
/** Canonical JSON (sorted keys, no spaces): the bytes whose keccak256 the owner stores as policyHash. */
export const canonicalPolicy = (p: HelmPolicy): string => JSON.stringify(sortKeys(p));
export const policyHashOf = (p: HelmPolicy): Hex => keccak256(toBytes(canonicalPolicy(p)));

export type HelmAddresses = { registry: Address; calendar: Address; epochs: Address; pilotDesk?: Address; orders?: Address; fleet?: Address; herdGuard?: Address };

export type Intent = {
  slot: number;
  buy: boolean;
  /** Order size in USDG units. */
  orderUsdg: bigint;
  /** A sale that only lowers risk. Reductions never wait for a Pilot and are allowed when trading is otherwise closed by policy. */
  reduce?: boolean;
  reason: string;
  /** What the agent saw. Defaults to the last `observe`. */
  inputs?: Hex | CaseInputs;
  model?: string;
};

export type RefusalCode =
  | "unknown_agent" | "cut" | "expired" | "asset_scope" | "order_scope" | "policy_order" | "policy_daily" | "policy_assets"
  | "policy_mismatch" | "fleet_budget" | "not_immune" | "tide_closed" | "tide_preclose" | "pilot_refused" | "pilot_bad_signature" | "pilot_missing";

export type Verdict =
  | { ok: true; nonce?: bigint; approval?: { approval: Approval; signature: Hex; pilot: Address } }
  | { ok: false; code: RefusalCode; reason: string };

/** meet: the epoch that set the order off and when its shared batch starts (unix seconds). Once set, the order trades then, whatever later epochs say. */
export type ArmedOrder = { id: bigint; order: Order; reveal: boolean; armedAt: bigint; meet?: { epoch: bigint; at: number }; traded?: boolean };

/** What the Helm keeps between restarts. Agents store it in a file; tests keep it in memory. */
/** lastNonce: the last Pilot approval nonce used; receiptNonce: the last one a receipt covers. */
export type HelmState = { lastNonce: bigint; day: number; dayVolume: bigint; orders: ArmedOrder[]; receiptNonce: bigint; lastHoldEpoch?: string };
export interface HelmStore {
  load(): Promise<HelmState | null>;
  save(s: HelmState): Promise<void>;
}
export class MemoryStore implements HelmStore {
  private s: HelmState | null = null;
  async load() { return this.s; }
  async save(s: HelmState) { this.s = structuredClone(s); }
}

const utcDay = (sec: number) => Math.floor(sec / 86_400);
const isZero = (a: Address) => a.toLowerCase() === zeroAddress;

export class Helm {
  private state: HelmState | null = null;
  private seen: CaseInputs | undefined;
  constructor(
    private o: {
      client: PublicClient;
      /** The agent's own wallet: signs receipts and sends orders and logbook posts. */
      wallet?: WalletClient;
      chainId: number;
      /** The registered agent (a top agent or a compartment) this Helm acts for. */
      agent: Address;
      leaseId: bigint;
      addresses: HelmAddresses;
      policy: HelmPolicy;
      pilot?: PilotClient;
      logbook?: LogbookWriter;
      store?: HelmStore;
      now?: () => number;
      /** Seconds a Pilot approval stays valid. */
      approvalTtl?: number;
      /** Refuse new buys until this agent proved itself against the current list (docs/21 section 4). */
      requireImmunity?: boolean;
      /** Trade fired orders in the shared batch of their price epoch (docs/21 section 5). Costs 2 to 4 minutes. */
      meet?: boolean;
    },
  ) {
    if (o.requireImmunity && !o.addresses.herdGuard) throw new Error("requireImmunity needs the HerdGuard address");
  }

  private now = () => (this.o.now ? this.o.now() : Math.floor(Date.now() / 1000));
  private store = () => (this.o.store ??= new MemoryStore());

  private async st(): Promise<HelmState> {
    if (this.state) return this.state;
    this.state = (await this.store().load()) ?? { lastNonce: 0n, day: utcDay(this.now()), dayVolume: 0n, orders: [], receiptNonce: 0n };
    return this.state;
  }
  private async persist() {
    if (this.state) await this.store().save(this.state);
  }

  /** The tide as the core sees it: a stale calendar counts as closed. */
  async tide(): Promise<number> {
    const s = (await this.o.client.readContract({ address: this.o.addresses.calendar, abi: marketCalendarAbi, functionName: "currentSession" })) as {
      state: number; calendarStale: boolean;
    };
    return s.calendarStale ? TideState.CLOSED : Number(s.state);
  }

  private async chain(agent: Address): Promise<(AgentRecord & { address: Address })[]> {
    const out: (AgentRecord & { address: Address })[] = [];
    let cur = agent;
    for (let depth = 0; depth < 4 && !isZero(cur); depth++) {
      const rec = (await this.o.client.readContract({ address: this.o.addresses.registry, abi: agentRegistryAbi, functionName: "agent", args: [cur] })) as AgentRecord;
      out.push({ ...rec, address: cur });
      cur = rec.parent;
    }
    return out;
  }

  private refuse(code: RefusalCode, reason: string): Verdict {
    return { ok: false, code, reason };
  }

  /** Checks one intent. Writes a Logbook entry for every answer, yes or no. */
  async propose(intent: Intent): Promise<Verdict> {
    const v = await this.check(intent);
    await this.log(v.ok ? "decision" : "refusal", intent, v.ok ? intent.reason : `${v.code}: ${v.reason}`);
    return v;
  }

  private async check(intent: Intent): Promise<Verdict> {
    const p = this.o.policy;
    const s = await this.st();
    const reduce = intent.reduce === true && !intent.buy;

    const me = await readAgent(this.o.client, this.o.addresses.registry, this.o.agent);
    if (me.status === "UNKNOWN") return this.refuse("unknown_agent", "this agent is not in the registry");
    if (me.status === "CUT") return this.refuse("cut", "this agent was cut by its owner");
    if (me.status === "EXPIRED") return this.refuse("expired", "this compartment has expired");
    if (me.policyHash !== `0x${"0".repeat(64)}` && me.policyHash.toLowerCase() !== policyHashOf(p).toLowerCase()) {
      return this.refuse("policy_mismatch", "the policy loaded here is not the one the owner stored onchain");
    }

    // Bulkheads: every compartment up the chain bounds the order.
    const chain = await this.chain(this.o.agent);
    for (const a of chain) {
      if (((a.assetMask >> BigInt(intent.slot)) & 1n) === 0n) return this.refuse("asset_scope", `slot ${intent.slot} is outside the scope of ${a.address}`);
      if (a.maxOrderUsdg !== 0n && intent.orderUsdg > a.maxOrderUsdg) return this.refuse("order_scope", `the order is above the ${a.maxOrderUsdg} USDG units limit of ${a.address}`);
    }

    const max = BigInt(p.maxOrderUsdg);
    if (!reduce && max !== 0n && intent.orderUsdg > max) return this.refuse("policy_order", "the order is above the policy limit");
    if (p.assets.length && !p.assets.includes(intent.slot)) return this.refuse("policy_assets", `slot ${intent.slot} is not in the policy`);
    const today = utcDay(this.now());
    if (s.day !== today) { s.day = today; s.dayVolume = 0n; }
    const daily = BigInt(p.dailyVolumeUsdg);
    if (!reduce && daily !== 0n && s.dayVolume + intent.orderUsdg > daily) return this.refuse("policy_daily", "the order would pass today's volume limit");

    if (!reduce && this.o.addresses.fleet) {
      // A strain is the top agent of its Lease; its compartments share the budget.
      const budget = await fleetBudget(this.o.client, this.o.addresses.fleet, chain[chain.length - 1]!.address);
      if (budget !== null && s.dayVolume + intent.orderUsdg > budget) return this.refuse("fleet_budget", "the order would pass this strain's daily budget in its fleet");
    }
    if (!reduce && this.o.requireImmunity) {
      const guard = this.o.addresses.herdGuard!;
      const immune = (await this.o.client.readContract({ address: guard, abi: herdGuardAbi, functionName: "isImmune", args: [this.o.agent] })) as boolean;
      // Nobody can prove anything against an empty list, so it must not stop the agent.
      if (!immune && (await readList(this.o.client, guard)).threats.length) return this.refuse("not_immune", "this agent has no proof against the current list");
    }

    const tide = await this.tide();
    if (!reduce && tide === TideState.CLOSED && p.noTradesWhenClosed) return this.refuse("tide_closed", "the policy allows no new risk at low tide");
    if (!reduce && intent.buy && tide === TideState.PRE_CLOSE && p.noNewBuysInPreClose) return this.refuse("tide_preclose", "the policy allows no new buys before the close");

    let approval: Extract<Verdict, { ok: true }>["approval"];
    if (!reduce && this.o.addresses.pilotDesk) {
      const desk = this.o.addresses.pilotDesk;
      let holder: Address | null = null;
      for (const a of await this.chain(this.o.agent)) {
        const pol = await readPolicy(this.o.client, desk, a.address);
        if (!isZero(pol.pilot)) { holder = a.address; break; }
      }
      if (holder && (await needsPilot(this.o.client, desk, holder, intent.slot, intent.orderUsdg, tide))) {
        if (!this.o.pilot) return this.refuse("pilot_missing", "a Pilot must co-sign this order and no Pilot service is set");
        const pol = await readPolicy(this.o.client, desk, holder);
        const nonce = (s.lastNonce > pol.settledNonce ? s.lastNonce : pol.settledNonce) + 1n;
        const a: Approval = {
          agent: holder, intentHash: intentHashOf({ agent: holder, slot: intent.slot, buy: intent.buy, orderUsdg: intent.orderUsdg, nonce, reason: intent.reason }),
          slot: intent.slot, buy: intent.buy, orderUsdg: intent.orderUsdg, tideState: tide, nonce, deadline: BigInt(this.now() + (this.o.approvalTtl ?? 300)),
        };
        const reply = await this.o.pilot.cosign({ chainId: this.o.chainId, approval: a, leaseId: this.o.leaseId.toString(), reason: intent.reason.slice(0, 400) });
        if (!reply.ok) return this.refuse("pilot_refused", reply.reason);
        const signer = await approvalSigner(this.o.chainId, desk, a, reply.signature);
        if (signer.toLowerCase() !== pol.pilot.toLowerCase()) return this.refuse("pilot_bad_signature", "the approval is not signed by the appointed Pilot");
        s.lastNonce = nonce;
        approval = { approval: a, signature: reply.signature, pilot: pol.pilot };
      }
    }

    if (!reduce) s.dayVolume += intent.orderUsdg;
    await this.persist();
    return { ok: true, nonce: approval?.approval.nonce, approval };
  }

  /** Proposes, then runs `exec` only on a yes. The outcome goes to the Logbook. */
  async steer<T>(intent: Intent, exec: (v: Extract<Verdict, { ok: true }>) => Promise<T>): Promise<{ verdict: Verdict; result?: T }> {
    const verdict = await this.propose(intent);
    if (!verdict.ok) {
      await this.o.logbook?.flush().catch(() => null);
      return { verdict };
    }
    try {
      const result = await exec(verdict);
      return { verdict, result };
    } catch (e) {
      await this.log("note", intent, `execution failed: ${e instanceof Error ? e.message : String(e)}`);
      throw e;
    } finally {
      await this.o.logbook?.flush().catch(() => null);
    }
  }

  /** Sets what the agent sees now (docs/20 section 3.3). Every entry until the next call carries it. */
  observe(inputs: CaseInputs): void {
    this.seen = inputs;
  }

  /** Logs a decision to do nothing, at most once per price epoch. No intent means hold. Returns whether it was written. */
  async hold(reason: string, model?: string): Promise<boolean> {
    if (!this.o.logbook || !this.seen) return false;
    const s = await this.st();
    if (s.lastHoldEpoch === this.seen.epoch) return false;
    s.lastHoldEpoch = this.seen.epoch; // first, so a failed post (the entry stays queued) is not logged twice
    await this.persist();
    await this.o.logbook.add({ kind: "decision", inputs: this.seen, model, reason: reason.slice(0, 400) });
    return true;
  }

  /** Logs a borrow or a repay, then runs it. These change no holdings the Helm rules on, so nothing is
   *  checked here, and a logbook that can't post never stops a repay. */
  async debt<T>(i: { action: "borrow" | "repay"; usdg: bigint; reason: string; model?: string }, exec: () => Promise<T>): Promise<T> {
    const entry = { intent: { action: i.action, usdg: i.usdg.toString() }, inputs: this.seen, model: i.model };
    await this.o.logbook?.add({ kind: "decision", ...entry, reason: i.reason.slice(0, 400) }).catch(() => undefined);
    try {
      return await exec();
    } catch (e) {
      await this.o.logbook?.add({ kind: "note", ...entry, reason: `execution failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 400) }).catch(() => undefined);
      throw e;
    } finally {
      await this.o.logbook?.flush().catch(() => null);
    }
  }

  private async log(kind: LogEntry["kind"], intent: Intent | null, reason: string) {
    if (!this.o.logbook) return;
    await this.o.logbook.add({
      kind,
      intent: intent ? { slot: intent.slot, buy: intent.buy, orderUsdg: intent.orderUsdg.toString(), reduce: intent.reduce === true } : undefined,
      inputs: intent?.inputs ?? this.seen, model: intent?.model, reason: reason.slice(0, 400),
    });
  }

  // ---------- standing orders ----------

  /**
   * Arms an order once, however often the Helm restarts. The caller derives `salt` from a secret and the order's text,
   * so the hash is the same each time and the chain says whether it was armed, fired or cancelled before.
   */
  async ensure(order: Omit<Order, "leaseId" | "salt">, salt: bigint, reveal = true): Promise<"armed" | "restored" | "held" | "closed"> {
    const ordersAddr = this.o.addresses.orders;
    if (!ordersAddr) throw new Error("standing orders need the StandingOrders address");
    const full: Order = { ...order, leaseId: this.o.leaseId, salt };
    const h = (await orderHash(this.o.client, ordersAddr, full)).toLowerCase();
    const ids = (await this.o.client.readContract({ address: ordersAddr, abi: standingOrdersAbi, functionName: "slipsOf", args: [this.o.leaseId] })) as readonly bigint[];
    const s = await this.st();
    for (const id of [...ids].reverse()) {
      const slip = await readSlip(this.o.client, ordersAddr, id);
      if (slip.orderHash.toLowerCase() !== h) continue;
      if (Number(slip.state) !== OrderState.ARMED || slip.expiresAt <= BigInt(this.now())) return "closed";
      if (s.orders.some((a) => a.id === id)) return "held";
      s.orders.push({ id, order: full, reveal, armedAt: slip.armedAt });
      await this.persist();
      return "restored";
    }
    await this.arm(order, reveal, salt);
    return "armed";
  }

  /** Arms a standing order onchain (only its hash) and keeps the order here and, sealed, in the Logbook. */
  async arm(order: Omit<Order, "leaseId" | "salt">, reveal = true, salt = newSalt()): Promise<ArmedOrder> {
    const ordersAddr = this.o.addresses.orders;
    const wallet = this.o.wallet;
    if (!ordersAddr || !wallet?.account) throw new Error("standing orders need the StandingOrders address and the agent wallet");
    validateOrder(order, BigInt(this.now()));
    const full: Order = { ...order, leaseId: this.o.leaseId, salt };
    const h = await orderHash(this.o.client, ordersAddr, full);
    const { result: id, request } = await this.o.client.simulateContract({
      address: ordersAddr, abi: standingOrdersAbi, functionName: "arm", args: [this.o.leaseId, h, full.expiresAt], account: wallet.account,
    });
    const hash = await wallet.writeContract({ ...request, account: wallet.account, chain: wallet.chain ?? null } as never);
    const r = await this.o.client.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`arm failed: ${hash}`);
    const armed: ArmedOrder = { id: id as bigint, order: full, reveal, armedAt: BigInt(this.now()) };
    const s = await this.st();
    s.orders.push(armed);
    await this.persist();
    await this.o.logbook?.add({
      kind: "order",
      intent: { id: armed.id.toString(), slot: full.slot, kind: full.kind, triggerWad: full.triggerWad.toString(), tideState: full.tideState, actionBps: full.actionBps, reduce: full.reduce, expiresAt: full.expiresAt.toString(), reveal },
      reason: `standing order ${armed.id} armed`,
    });
    await this.o.logbook?.flush().catch(() => null);
    return armed;
  }

  /**
   * Checks every armed order against the newest price epoch and tide. A triggered order is sized by `size`,
   * passes the same checks as any intent (reductions skip the Pilot), is executed by `exec`, and is recorded
   * onchain with `fire` (revealed and checked by the contract) or `fireSealed`.
   */
  async tick(size: (o: Order) => Promise<bigint>, exec: (i: Intent, v: Extract<Verdict, { ok: true }>) => Promise<unknown>): Promise<{ id: bigint; fired: boolean; reason: string }[]> {
    const ordersAddr = this.o.addresses.orders;
    const wallet = this.o.wallet;
    if (!ordersAddr || !wallet?.account) return [];
    const s = await this.st();
    const e = await latestEpoch(this.o.client, this.o.addresses.epochs);
    const out: { id: bigint; fired: boolean; reason: string }[] = [];
    const keep: ArmedOrder[] = [];
    for (const a of s.orders) {
      const nowS = BigInt(this.now());
      if (a.order.expiresAt <= nowS) { out.push({ id: a.id, fired: false, reason: "expired" }); continue; }
      if (!a.meet) {
        if (e.openedAt < a.armedAt || !triggered(a.order, e)) { keep.push(a); continue; }
        const at = meetsAt(e.openedAt);
        // An order that would expire while it waits trades at once.
        if (this.o.meet && BigInt(at) < a.order.expiresAt) a.meet = { epoch: e.id, at };
      }
      if (a.meet && this.now() < a.meet.at) { keep.push(a); out.push({ id: a.id, fired: false, reason: `waits for batch ${a.meet.at / 60}` }); continue; }
      const epoch = a.meet?.epoch ?? e.id;
      const orderUsdg = a.traded ? 0n : await size(a.order);
      if (!a.traded && orderUsdg <= 0n) { keep.push(a); out.push({ id: a.id, fired: false, reason: "nothing to trade" }); continue; }
      const intent: Intent = { slot: a.order.slot, buy: !a.order.reduce, reduce: a.order.reduce, orderUsdg, reason: `standing order ${a.id} fired in epoch ${epoch}` };
      if (!a.traded) {
        const { verdict } = await this.steer(intent, (v) => exec(intent, v));
        if (!verdict.ok) { keep.push(a); out.push({ id: a.id, fired: false, reason: verdict.reason }); continue; }
        // Kept before the record is sent: if that fails, the next tick must not trade a second time.
        a.traded = true;
        a.meet ??= { epoch, at: this.now() };
        await this.persist();
      }
      const args = a.reveal ? { functionName: "fire" as const, args: [a.id, a.order, epoch] as const } : { functionName: "fireSealed" as const, args: [a.id] as const };
      const hash = await wallet.writeContract({ address: ordersAddr, abi: standingOrdersAbi, ...args, account: wallet.account, chain: wallet.chain ?? null } as never);
      await this.o.client.waitForTransactionReceipt({ hash });
      await this.o.logbook?.add({ kind: "fire", intent: { id: a.id.toString(), epoch: epoch.toString(), reveal: a.reveal }, reason: `standing order ${a.id} fired` });
      out.push({ id: a.id, fired: true, reason: hash });
    }
    s.orders = keep;
    await this.persist();
    await this.o.logbook?.flush().catch(() => null);
    return out;
  }

  /** Signs a receipt for every co-sign so far, so the Pilot can settle its fee from the owner's budget. */
  async receipt(validFor = 86_400): Promise<boolean> {
    const desk = this.o.addresses.pilotDesk;
    const s = await this.st();
    if (!desk || !this.o.pilot || !this.o.wallet || s.lastNonce <= s.receiptNonce) return false;
    let holder: Address | null = null;
    let pol: Awaited<ReturnType<typeof readPolicy>> | null = null;
    for (const a of await this.chain(this.o.agent)) {
      const p = await readPolicy(this.o.client, desk, a.address);
      if (!isZero(p.pilot)) { holder = a.address; pol = p; break; }
    }
    if (!holder || !pol || s.lastNonce <= pol.settledNonce) return false;
    const r = { agent: holder, pilot: pol.pilot, toNonce: s.lastNonce, deadline: BigInt(this.now() + validFor) };
    const ok = await this.o.pilot.receipt(r, await signReceipt(this.o.wallet, this.o.chainId, desk, r));
    if (ok) { s.receiptNonce = s.lastNonce; await this.persist(); }
    return ok;
  }

  /** Standing orders this Helm holds and has not fired, cancelled or seen expire. */
  async armed(): Promise<ArmedOrder[]> {
    return [...(await this.st()).orders];
  }

  /** For status pages: the registry view of this agent. */
  async status(): Promise<string> {
    const st = await this.o.client.readContract({ address: this.o.addresses.registry, abi: agentRegistryAbi, functionName: "statusOf", args: [this.o.agent] });
    return statusName(Number(st));
  }
}

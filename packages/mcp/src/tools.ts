// docs/10 section 2. Tool definitions, separate from transport so they can be tested.
import { z } from "zod";
import { copy } from "@atreid/shared";

export const LIMITS = copy.mcpLimits;

export type Backend = {
  system(): Promise<unknown>;
  lease(): Promise<unknown>;
  history(): Promise<unknown>;
  veilStatus(): Promise<unknown>;
  quoteTrade(a: { slotIn: number; slotOut: number; amountIn: bigint }): Promise<unknown>;
  quoteBorrow(a: { amount: bigint }): Promise<unknown>;
  trade(a: { slotIn: number; slotOut: number; amountIn: bigint; slippageBps: bigint }): Promise<unknown>;
  borrow(a: { amount: bigint }): Promise<unknown>;
  repay(a: { amount: bigint }): Promise<unknown>;
  proveHealth(): Promise<unknown>;
  claim(): Promise<unknown>;
  /** Agent layer (docs/19): registry status of any agent address. */
  agentStatus(a: { agent: string }): Promise<unknown>;
  /** Agent layer: checks another agent's Proof Handshake with HandshakeGate.verify. */
  handshakeVerify(a: { presentation: string }): Promise<unknown>;
  /** Parallel Minds (docs/20 section 3.7): the open cases, or the first hidden decision of one. Never touches a Lease. */
  replayCase(a: { hash?: string }): Promise<unknown>;
  /** The moves so far in, the next hidden decision or the result out. */
  replayAnswer(a: { hash: string; actions: string; submit: boolean }): Promise<unknown>;
};

const amount = z.string().regex(/^\d+$/, "amount in the token's smallest unit, as a decimal string");
const slot = z.number().int().min(0).max(31);
const caseHash = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "a case hash from replay_case");

export type Tool = { name: string; description: string; schema: z.ZodRawShape; writes: boolean; run: (b: Backend, a: Record<string, unknown>) => Promise<unknown> };

export const TOOLS: Tool[] = [
  { name: "atreid_system", description: "Session, countdown, prices, current epoch and pause switches.", schema: {}, writes: false, run: (b) => b.system() },
  { name: "atreid_lease", description: "Public state of this Lease: debt, tier, deadline, health band.", schema: {}, writes: false, run: (b) => b.lease() },
  { name: "atreid_history", description: "Recent public activity of this Lease. Trades never appear here.", schema: {}, writes: false, run: (b) => b.history() },
  { name: "veil_status", description: "Private balances, exact tension, deadline and score stats.", schema: {}, writes: false, run: (b) => b.veilStatus() },
  {
    name: "veil_quote_trade", description: "Quote a trade and say whether it is allowed.", writes: false,
    schema: { slotIn: slot, slotOut: slot, amountIn: amount },
    run: (b, a) => b.quoteTrade({ slotIn: a.slotIn as number, slotOut: a.slotOut as number, amountIn: BigInt(a.amountIn as string) }),
  },
  { name: "veil_quote_borrow", description: "Say whether a borrow is allowed.", writes: false, schema: { amount }, run: (b, a) => b.quoteBorrow({ amount: BigInt(a.amount as string) }) },
  {
    name: "veil_trade", description: "Trade through the next batch.", writes: true,
    schema: { slotIn: slot, slotOut: slot, amountIn: amount, slippageBps: z.number().int().min(1).max(500).default(50) },
    run: (b, a) => b.trade({ slotIn: a.slotIn as number, slotOut: a.slotOut as number, amountIn: BigInt(a.amountIn as string), slippageBps: BigInt((a.slippageBps as number) ?? 50) }),
  },
  { name: "veil_borrow", description: "Borrow USDG into the note.", writes: true, schema: { amount }, run: (b, a) => b.borrow({ amount: BigInt(a.amount as string) }) },
  { name: "veil_repay", description: "Repay debt from the note's USDG.", writes: true, schema: { amount }, run: (b, a) => b.repay({ amount: BigInt(a.amount as string) }) },
  { name: "veil_prove_health", description: "Prove health now and refresh the deadline.", writes: true, schema: {}, run: (b) => b.proveHealth() },
  { name: "veil_claim", description: "Claim settled batch fills into the note.", writes: true, schema: {}, run: (b) => b.claim() },
  {
    name: "agent_status", description: "Agent layer: is this agent address registered, active, expired or cut? Check before paying or trusting another agent.", writes: false,
    schema: { agent: z.string().regex(/^0x[0-9a-fA-F]{40}$/, "an agent address") }, run: (b, a) => b.agentStatus({ agent: a.agent as string }),
  },
  {
    name: "handshake_verify", description: "Agent layer: check another agent's Proof Handshake (the JSON it sent). True means its Lease is fresh and meets the terms, without saying which Lease.", writes: false,
    schema: { presentation: z.string().min(2).max(40_000) }, run: (b, a) => b.handshakeVerify({ presentation: a.presentation as string }),
  },
  {
    name: "replay_case", description: "Parallel Minds: list the replay cases, or give a hash to get the first decision of one. A replay is a simulation and no trade is made. Names, dates and later prices stay hidden until the end.", writes: false,
    schema: { hash: caseHash.optional() }, run: (b, a) => b.replayCase({ hash: a.hash as string | undefined }),
  },
  {
    name: "replay_answer", description: "Parallel Minds: send all your moves so far, joined by dots: h to hold, s1-50 to sell 50% of asset 1 (25, 50, 100), b1-25 to buy asset 1 with 25% of the cash (25, 50), r50 to repay 50% of the debt (25, 50, 100). Returns the next decision, or the result after the last one. With submit true and a finished run, ATREID_WALLET_KEY signs the moves and the result goes on the public agents board; only the first answer per wallet and case counts. A simulation: no trade is made.", writes: false,
    schema: { hash: caseHash, actions: z.string().min(1).max(80).regex(/^[a-z0-9.-]+$/, "moves such as h.s1-50.r25"), submit: z.boolean().default(false) }, run: (b, a) => b.replayAnswer({ hash: a.hash as string, actions: a.actions as string, submit: a.submit as boolean }),
  },
];

/** bigint-safe JSON. Never includes keys: backends only return public or note data. */
export const toJson = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2);

export function writesAllowed(env: Record<string, string | undefined>) {
  return env.ATREID_ALLOW_WRITES === "true" && !!env.ATREID_OPERATOR_KEY && !!env.ATREID_LEASE_SECRET;
}

export async function callTool(b: Backend, name: string, args: Record<string, unknown>, canWrite: boolean) {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) return { isError: true, text: `Unknown tool ${name}` };
  if (t.writes && !canWrite) {
    return { isError: true, text: "Read-only mode. Writes need ATREID_OPERATOR_KEY, ATREID_LEASE_SECRET and ATREID_ALLOW_WRITES=true." };
  }
  const parsed = z.object(t.schema).safeParse(args);
  if (!parsed.success) return { isError: true, text: `Invalid input: ${parsed.error.issues.map((i) => i.message).join("; ")}` };
  try {
    return { isError: false, text: toJson(await t.run(b, parsed.data)) };
  } catch (e) {
    return { isError: true, text: e instanceof Error ? e.message : String(e) };
  }
}

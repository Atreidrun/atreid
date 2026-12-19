// Proving service for agents and keepers (docs/18 section 12). Run it yourself: callers send witness
// data here only when they pass their own proverUrl (docs/10 SDK rule 6). Nothing is logged except
// circuit name, duration and outcome.
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { CIRCUITS, prove, type CircuitName } from "./circuits.js";
import { planReel } from "./reelPlan.js";

const app = new Hono();
const token = process.env.PROVER_TOKEN;
let lastOk = 0;
let queue = 0;

app.get("/health", (c) => c.json({ ok: true, queue, lastOk }));

app.post("/prove/:circuit", async (c) => {
  if (token && c.req.header("authorization") !== `Bearer ${token}`) return c.json({ error: "unauthorized" }, 401);
  const name = c.req.param("circuit") as CircuitName;
  if (!CIRCUITS.includes(name)) return c.json({ error: "unknown circuit" }, 404);
  queue++;
  try {
    const inputs = await c.req.json();
    const r = await prove(name, inputs);
    lastOk = Date.now();
    console.log(JSON.stringify({ circuit: name, millis: r.millis, ok: true }));
    return c.json(r);
  } catch (e) {
    console.log(JSON.stringify({ circuit: name, ok: false }));
    // The error text can echo witness values, so it is not returned.
    return c.json({ error: "proof failed: the inputs do not satisfy the circuit" }, 422);
  } finally {
    queue--;
  }
});

// Reel plan for the keeper bot. Uses only public data (the reveal put the keys onchain).
app.get("/plan/reel/:leaseId", async (c) => {
  if (token && c.req.header("authorization") !== `Bearer ${token}`) return c.json({ error: "unauthorized" }, 401);
  const rpcUrl = process.env.RPC_URL;
  const apiUrl = process.env.API_URL;
  const addresses = process.env.CONTRACTS_JSON;
  if (!rpcUrl || !apiUrl || !addresses) return c.json({ error: "RPC_URL, API_URL and CONTRACTS_JSON are required" }, 503);
  try {
    const plan = await planReel({ rpcUrl, apiUrl, addresses: JSON.parse(addresses) }, BigInt(c.req.param("leaseId")));
    if (!plan) return c.json({ error: "nothing to reel" }, 404);
    return new Response(JSON.stringify(plan, (_, v) => (typeof v === "bigint" ? v.toString() : v)), { headers: { "content-type": "application/json" } });
  } catch {
    return c.json({ error: "plan failed" }, 422);
  }
});

serve({ fetch: app.fetch, port: Number(process.env.PORT ?? 8080) });

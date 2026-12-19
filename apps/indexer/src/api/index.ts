// Ponder 0.18 needs an API entry. The web app reads the indexer tables directly (DATABASE_SCHEMA), so this
// only adds a /service route; Ponder itself serves /health and /ready.
import { Hono } from "hono";

const app = new Hono();
app.get("/service", (c) => c.json({ ok: true, service: "atreid-indexer" }));

export default app;

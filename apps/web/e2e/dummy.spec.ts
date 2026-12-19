// Dummy mode on Vercel staging: every route renders, no demo or testnet note shows (decision 2026-12-16),
// no banned words or dashes reach the page, and the API returns valid shapes.
import { test, expect } from "@playwright/test";
import * as S from "@atreid/shared";

const ROUTES = [
  "/", "/line", "/line?view=table", "/line?view=cards", "/agent/1000", "/agent/1000?demoOwner=Tide%20Keeper", "/agent/1370", "/anchor", "/tension",
  "/reel-ins", "/reel-ins?tab=lapsed", "/reel-ins?tab=feed", "/reel-ins/1370", "/build", "/build/1000", "/batches", "/privacy",
  "/wrecks", "/roadmap", "/docs", "/docs/sdk", "/docs/addons", "/risk", "/terms", "/status", "/decks", "/riggers",
  "/lend", "/bonds", "/knot", "/currents", "/ebb", "/lantern", "/crew",
  "/tension?class=crypto", "/tension?class=meme", "/tension/WETH", "/tension/cbBTC", "/tension/NVDA", "/tension/SPY", "/tension/GLD", "/dock",
  "/cut", "/pilot", "/tripline", "/hail", "/log", "/holds", "/docs/agent-layer",
  `/log/replay/${S.caseHash(S.demoCase)}`,
];
const BANNED = [/guaranteed/i, /risk-free/i, /safe yield/i, /can't lose/i, /\binsured\b/i, /\banonymous\b/i, /untraceable/i, /fully private/i, /—/, /–/];

for (const r of ROUTES) {
  test(`renders ${r}`, async ({ page }) => {
    const res = await page.goto(r);
    expect(res?.status()).toBe(200);
    await expect(page.getByTestId("demo-ribbon")).toHaveCount(0);
    const text = await page.locator("body").innerText();
    expect(text, `${r} names a demo or testnet`).not.toMatch(/demo data|testnet/i);
    for (const b of BANNED) expect(text, `${r} contains ${b}`).not.toMatch(b);
  });
}

test("tide pill shows the early close countdown at the demo time", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Low tide in 1h 20m")).toBeVisible();
});

test("privacy page states the limits", async ({ page }) => {
  await page.goto("/privacy");
  await expect(page.getByText("Lantern members are operated by the Atreid team until Veil v2 opens them to independent operators.").first()).toBeVisible();
  await expect(page.getByText(/A lapsed Lease loses its privacy/)).toBeVisible();
});

test("demo actions open the dialog and send nothing", async ({ page }) => {
  await page.goto("/build/1000");
  await page.getByRole("button", { name: "Borrow" }).click();
  await expect(page.getByRole("heading", { name: "This would send a transaction" })).toBeVisible();
});

test("demo proof shows progress", async ({ page }) => {
  await page.goto("/build/1000");
  await page.getByRole("button", { name: "Prove health now" }).click();
  await expect(page.getByText(/Proof preview: confirmed/)).toBeVisible({ timeout: 6_000 });
});

test("the Line has the docs/08 table view and a card view", async ({ page }) => {
  await page.goto("/line");
  // On phones the header row is hidden and each row stacks into a card, so look for the header in the DOM.
  await expect(page.locator("th", { hasText: "Proof age" })).toBeAttached();
  await page.getByRole("navigation", { name: "Line view" }).getByRole("link", { name: "Cards" }).click();
  await expect(page).toHaveURL(/view=cards/);
  await expect(page.getByText("Credit used").first()).toBeVisible();
});

const AGENT_LAYER: [string, string][] = [["Cut", "/cut"], ["Pilot", "/pilot"], ["Tripline", "/tripline"], ["Hail", "/hail"], ["Log", "/log"], ["Holds", "/holds"]];

test("the roadmap lists only what comes next, with the agent layer first under Soon; the live add-ons are on the home page", async ({ page }) => {
  const live = ["Decks", "Riggers", "Currents", "Knot", "Lantern", "Bonds", "Crew", "Ebb"];
  await page.goto("/roadmap");
  await expect(page.getByText("Coming later")).toHaveCount(0);
  await expect(page.getByText("Live, add-on")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Outside audit" })).toBeVisible();
  // docs/19 section 10: the six agent layer modules come first under "Soon", each with the Soon mark, then "Next".
  const soon = page.getByTestId("roadmap-soon");
  await expect(soon.getByRole("heading", { name: "Soon: the agent layer" })).toBeVisible();
  await expect(soon.getByRole("article")).toHaveCount(6);
  for (const [name] of AGENT_LAYER) {
    const card = soon.getByRole("article", { name });
    await expect(card.getByText("Soon", { exact: true })).toBeVisible();
    await expect(card.getByRole("link", { name: `Open ${name}`, exact: true })).toBeVisible();
  }
  const before = await page.evaluate(() => {
    const s = document.getElementById("soon-h")!;
    const n = document.getElementById("next-h")!;
    return Boolean(s.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(before).toBe(true);
  await expect(page.getByRole("heading", { name: "Next", exact: true })).toBeVisible();
  for (const t of live) await expect(page.getByRole("link", { name: `Open ${t}`, exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "See what runs today" }).click();
  await expect(page).toHaveURL(/\/#addons$/);
  for (const t of live) await expect(page.locator("#addons").getByRole("link", { name: `Open ${t}`, exact: true })).toBeVisible();
});

test("roadmap Soon cards open their pages", async ({ page }) => {
  for (const [name, href] of AGENT_LAYER) {
    await page.goto("/roadmap");
    await page.getByTestId("roadmap-soon").getByRole("link", { name: `Open ${name}`, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  }
});

// The agent layer (docs/19): every page explains the module with the Soon mark and its limits, in every mode.
for (const [name, href] of AGENT_LAYER) {
  test(`${href} shows the Soon mark, how it works and its limits`, async ({ page }) => {
    await page.goto(href);
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(page.getByTestId("al-mark")).toHaveText("Soon");
    await expect(page.getByRole("heading", { name: "The problem" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "How it works" })).toBeVisible();
    await expect(page.locator(".al-steps li").first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "What runs onchain" })).toBeVisible();
    const limits = page.getByTestId("al-limits");
    expect(await limits.locator("li").count()).toBeGreaterThanOrEqual(2);
    await expect(page.getByRole("link", { name: "Agent layer docs" })).toHaveAttribute("href", "/docs/agent-layer");
    // The data sits below the explanation, under its own heading, with no testnet or demo wording.
    await expect(page.locator(".al-data-h .eyebrow").first()).toHaveText("Activity");
    await expect(page.locator("main")).not.toContainText(/testnet|demo data|example data/i);
  });
}

test("the Log decrypts the open demo book in the browser and refuses a wrong key", async ({ page }) => {
  await page.goto("/log");
  await page.getByRole("button", { name: "Read entries, Gap Warden" }).click();
  // The entries load from the API, then decrypt here; allow for a busy server.
  await expect(page.getByText("8 entries decrypted in this browser.")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/Stop fired in price epoch 48211/)).toBeVisible();
  await expect(page.getByText(/Refused: 400 USDG is above the 250 USDG largest order/)).toBeVisible();
  // A sealed book with someone else's key stays sealed.
  await page.getByLabel("Lease", { exact: true }).first().selectOption("1000");
  await page.getByLabel("Log key").first().fill(`0x${"ab".repeat(32)}`);
  await page.getByRole("button", { name: "Read entries", exact: true }).click();
  await expect(page.getByText("These entries do not decrypt with this key.")).toBeVisible({ timeout: 15_000 });
});

test("agent layer demo actions show the call and send nothing", async ({ page }) => {
  await page.goto("/cut");
  await page.getByRole("button", { name: "Look up an agent" }).click();
  await page.getByLabel("Agent address").fill("0x215305e30919532b09fcc9a14711c83491a0860e");
  await page.getByRole("button", { name: "Check status" }).click();
  await expect(page.locator(".al-result").getByText("Cut", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Register an agent" }).click();
  await page.getByLabel("Agent address").fill("0x1234567890123456789012345678901234567890");
  await expect(page.getByText("What the agent signs (EIP-712)")).toBeVisible();
  await expect(page.locator("pre.al-code")).toContainText('"primaryType": "Accept"');
  await page.locator(".card").getByRole("button", { name: "Register", exact: true }).click();
  await expect(page.getByRole("heading", { name: "This would send a transaction" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto("/hail");
  await page.getByRole("button", { name: "Fill in the example" }).click();
  await page.getByRole("button", { name: "Check", exact: true }).click();
  await expect(page.getByText(/The fields parse\./)).toBeVisible();
  await page.goto("/cut");
  await expect(page.getByTestId("card-route")).toContainText("/api/agents/<address>");
});

test("the grouped More menu opens, fits the window, links work and Escape closes it", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop menu");
  for (const width of [1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/line");
    const btn = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "More", exact: true });
    await expect(btn).toHaveAttribute("aria-expanded", "false");
    await btn.click();
    await expect(btn).toHaveAttribute("aria-expanded", "true");
    const menu = page.locator("#moremenu");
    for (const g of ["Lend", "Agent markets", "Agent layer", "Agent swarm", "Protocol", "About"]) await expect(menu.getByRole("group", { name: g })).toBeVisible();
    const box = (await menu.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    const agents = menu.getByRole("group", { name: "Agent layer" });
    await expect(agents.getByRole("link")).toHaveCount(6);
    await expect(agents.getByText("Soon", { exact: true })).toHaveCount(6);
    // Keyboard: Escape closes and focus returns to the button.
    await agents.getByRole("link", { name: /Cut/ }).focus();
    await page.keyboard.press("Escape");
    await expect(btn).toHaveAttribute("aria-expanded", "false");
    await expect(btn).toBeFocused();
  }
  const btn = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "More", exact: true });
  for (const [name, href] of [["Hail", "/hail"], ["Dock", "/dock"], ["Privacy", "/privacy"], ["Bonds", "/bonds"]]) {
    await btn.click();
    await page.locator("#moremenu").getByRole("link", { name: new RegExp(`^${name}`) }).click();
    await expect(page).toHaveURL(new RegExp(`${href.replace("/", "\\/")}$`));
    await expect(btn).toHaveAttribute("aria-expanded", "false");
  }
});

test("the command palette lists the agent layer pages", async ({ page, isMobile }) => {
  test.skip(isMobile, "keyboard shortcut");
  await page.goto("/");
  await page.getByRole("button", { name: "Search pages, agents and actions" }).click();
  await page.getByRole("combobox").fill("tripline");
  await expect(page.getByRole("option", { name: /Tripline/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/tripline$/);
});

test("the mobile sheet shows the menu groups with headings", async ({ page, isMobile }) => {
  test.skip(!isMobile, "mobile only");
  await page.goto("/");
  await page.getByRole("button", { name: "Open menu" }).click();
  const sheet = page.getByRole("navigation", { name: "Menu" });
  for (const g of ["Lend", "Agent markets", "Agent layer", "Agent swarm", "Protocol", "About"]) await expect(sheet.getByRole("heading", { name: new RegExp(`^${g}`) })).toBeVisible();
  await expect(sheet.getByRole("heading", { name: /^Agent layer/ })).toContainText("Soon");
  await sheet.getByRole("link", { name: "Log", exact: true }).click();
  await expect(page).toHaveURL(/\/log$/);
  await expect(page.getByTestId("al-mark")).toHaveText("Soon");
});

test("privacy lists the agent layer limits", async ({ page }) => {
  await page.goto("/privacy");
  const sec = page.getByRole("region", { name: "Agent layer limits" });
  await expect(sec.getByRole("heading", { name: "Agent layer limits" })).toBeVisible();
  await expect(sec.locator("li")).toHaveCount(11);
  await expect(sec).toContainText("The roster shows which agents enrolled, not which one presented.");
  await expect(sec).toContainText("A Cut is permanent for that agent address.");
});

test("agent card status route", async ({ request }) => {
  const cut = await (await request.get("/api/agents/0x215305e30919532b09fcc9a14711c83491a0860e")).json();
  expect(cut).toMatchObject({ status: "CUT", leaseId: "1259", mode: "dummy" });
  const r = await request.get("/api/agents/0x9999999999999999999999999999999999999999");
  expect(r.headers()["cache-control"]).toBe("public, max-age=15");
  expect(await r.json()).toMatchObject({ status: "UNKNOWN", owner: null, leaseId: null });
  expect((await request.get("/api/agents/0x12")).status()).toBe(400);
  expect((await request.get("/api/agent-layer/logbook/12x")).status()).toBe(400);
});

test("the lender hub shows coverage, a stress test and every way to lend", async ({ page }) => {
  await page.goto("/lend");
  await expect(page.getByRole("heading", { name: "Gap stress test" })).toBeVisible();
  await expect(page.locator("th", { hasText: "Lenders lose" })).toBeAttached();
  for (const o of ["Anchor Vault", "Senior tranche", "Bonds", "Knot line", "Currents", "Ebb pool", "Lantern"]) {
    await expect(page.locator("#main").getByRole("link", { name: o, exact: true })).toBeVisible();
  }
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download CSV" }).click();
  expect((await download).suggestedFilename()).toMatch(/^atreid-lender-\d{4}-\d{2}-\d{2}\.csv$/);
});

test("add-on demo actions open the dialog and send nothing", async ({ page }) => {
  for (const [route, label] of [["/bonds", "Buy units"], ["/knot", "Borrow"], ["/currents", "Rebalance now"], ["/lantern", "Stake"], ["/crew", "Buy certificates"]] as const) {
    await page.goto(route);
    await page.locator(".card").getByRole("button", { name: label, exact: true }).last().click();
    await expect(page.getByRole("heading", { name: "This would send a transaction" })).toBeVisible();
    await page.keyboard.press("Escape");
  }
});

test("unknown lease is a 404", async ({ page }) => {
  expect((await page.goto("/agent/999999"))?.status()).toBe(404);
});

const API: [string, { parse: (x: unknown) => unknown }][] = [
  ["/api/system", S.SystemSchema], ["/api/prices", S.PricesSchema], ["/api/assets", S.AssetsSchema], ["/api/vault", S.VaultSchema],
  ["/api/vault/history?range=7d", S.VaultHistorySchema], ["/api/line", S.LineSchema], ["/api/leases/1000", S.LeaseDetailSchema],
  ["/api/batches", S.BatchesSchema], ["/api/epochs", S.EpochsSchema], ["/api/reel-ins", S.ReelInsSchema],
  ["/api/reel-ins/candidates", S.CandidatesSchema], ["/api/graveyard", S.LineSchema], ["/api/health", S.HealthSchema], ["/api/association", S.AssociationSchema],
  ["/api/agent-layer/logbook/1111", S.LogEntriesSchema],
];
for (const [path, schema] of API) {
  test(`api ${path}`, async ({ request }) => {
    const r = await request.get(path);
    expect(r.ok()).toBe(true);
    schema.parse(await r.json());
  });
}

test("api activity never lists trades", async ({ request }) => {
  const acts = (await (await request.get("/api/leases/1000/activity")).json()) as { kind: string }[];
  expect(acts.some((a) => a.kind === "trade")).toBe(false);
});

test("metadata validation", async ({ request }) => {
  expect((await request.post("/api/metadata", { data: { name: "x", tagline: "", url: null } })).status()).toBe(400);
  expect((await request.post("/api/metadata", { data: { name: "Good Name", tagline: "ok", url: "https://example.com" } })).ok()).toBe(true);
});

// One project only: POST /api/metadata is rate limited to 10 a minute per address, shared by both projects.
test("metadata logo validation", async ({ request }, info) => {
  test.skip(info.project.name !== "desktop", "runs once");
  // Agent logos: raster data URLs only, never SVG (scripts) or remote links, 64 KB at most.
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  expect((await request.post("/api/metadata", { data: { name: "Good Name", tagline: "ok", url: null, logo: png } })).ok()).toBe(true);
  expect((await request.post("/api/metadata", { data: { name: "Good Name", tagline: "ok", url: null, logo: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" } })).status()).toBe(400);
  expect((await request.post("/api/metadata", { data: { name: "Good Name", tagline: "ok", url: null, logo: "https://example.com/logo.png" } })).status()).toBe(400);
  expect((await request.post("/api/metadata", { data: { name: "Good Name", tagline: "ok", url: null, logo: `data:image/png;base64,${"A".repeat(70000)}` } })).status()).toBe(400);
});

test("no Home item: the logo opens the landing page", async ({ page, isMobile }) => {
  await page.goto("/line");
  await expect(page.getByRole("link", { name: "Home", exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Atreid, back to the landing page" }).first().click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("section.hero canvas")).toBeVisible();
  if (isMobile) return;
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "The Line" })).toBeVisible();
});

test("mobile menu reaches every route", async ({ page, isMobile }) => {
  test.skip(!isMobile, "mobile only");
  await page.goto("/");
  await page.getByRole("button", { name: "Open menu" }).click();
  const sheet = page.getByRole("navigation", { name: "Menu" });
  await expect(sheet.getByRole("link", { name: "Bench" })).toBeVisible();
  await sheet.getByRole("link", { name: "Anchor" }).click();
  await expect(page).toHaveURL(/\/anchor$/);
});

test("agent page offers sharing and a share card", async ({ page, request }) => {
  await page.goto("/agent/1000");
  await expect(page.getByRole("button", { name: "Share on X" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy link" })).toBeVisible();
  const og = await page.locator('meta[property="og:image"]').getAttribute("content");
  expect(og).toContain("/api/og/agent/1000");
  const img = await request.get("/api/og/agent/1000");
  expect(img.headers()["content-type"]).toContain("image/png");
  expect((await request.get("/opengraph-image")).headers()["content-type"]).toContain("image/png");
});

// Markets and the asset terminal (decision 2026-12-14): every Robinhood Chain token opens a terminal, only
// verified assets back credit, and memecoins wait in the listing queue.
test("markets open an asset terminal with chart, ticket and tabs", async ({ page }) => {
  await page.goto("/tension");
  const markets = page.locator("#markets");
  await expect(markets.getByText("Snapshot of mainnet block", { exact: false })).toBeVisible();
  await markets.getByRole("link", { name: "WETH" }).first().click();
  await expect(page).toHaveURL(/\/tension\/WETH$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("WETH");
  await expect(page.getByText("Backs credit").first()).toBeVisible();
  await expect(page.locator("#weekend")).toContainText("30 minutes");
  // Chart with timeframes, the market list with logos by address, and the order ticket.
  await expect(page.locator("#chart canvas").first()).toBeVisible();
  await page.locator("#chart").getByRole("button", { name: "1h" }).click();
  await expect(page.locator("#chart").getByRole("button", { name: "1h" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".term-watch img[src='/tokens/nvda.png']").first()).toBeAttached();
  const sim = page.locator("#ticket");
  await expect(sim.getByText("Allowed", { exact: true })).toBeVisible();
  await expect(sim.getByText("You receive, estimated")).toBeVisible();
  await sim.getByLabel("Amount in USD").fill("5000");
  await expect(sim.getByText("Not allowed")).toBeVisible();
  await expect(sim.getByText("Above this asset's exposure cap per Lease.")).toBeVisible();
  await sim.getByLabel("Amount in USD").fill("250");
  await sim.getByText("Instruction for your agent").click();
  await expect(sim.locator("pre")).toContainText('"tool": "veil_trade"');
  await expect(sim.locator("pre")).toContainText('"slotOut": 21');
  // Detail tabs: trades by default, then pools and credit limits.
  await expect(page.locator("#details table.tape tbody tr").first()).toBeVisible();
  await page.getByRole("tab", { name: "Credit limits" }).click();
  await expect(page.locator("#details")).toContainText("Exposure cap per Lease");
});

test("a memecoin opens a terminal without credit and links to the queue", async ({ page }) => {
  await page.goto("/tension?class=meme");
  const first = page.locator("#markets tbody tr").first().getByRole("link");
  await first.click();
  await expect(page).toHaveURL(/\/tension\/0x[0-9a-f]{40}$/);
  await expect(page.locator("#meme-note")).toContainText("none has an official price feed");
  await expect(page.locator("#ticket .tk-go")).toHaveCount(0);
  await expect(page.locator("#ticket")).toContainText("Atreid agents can't hold this token");
  await expect(page.getByText("In the queue").first()).toBeVisible();
  await page.locator("#ticket").getByRole("link", { name: "Dock" }).click();
  await expect(page).toHaveURL(/\/dock$/);
  await expect(page.locator("#rules li")).toHaveCount(4);
  await expect(page.locator("#memes tbody tr").first()).toBeVisible();
});

// Links inside the terminal tabs only appear once a tab opens, so a crawl of the page alone misses them.
test("every link in the terminal tabs opens a page", async ({ page, request }) => {
  for (const slug of ["NVDA", "WETH"]) {
    await page.goto(`/tension/${slug}`);
    const hrefs = new Set<string>();
    for (const tab of await page.getByRole("tab").all()) {
      await tab.click();
      for (const h of await page.locator("[role=tabpanel]:visible a[href^=\"/\"]").evaluateAll((as) => as.map((x) => x.getAttribute("href")!))) hrefs.add(h.split("#")[0] || "/");
    }
    expect(hrefs.size).toBeGreaterThan(0);
    for (const h of hrefs) expect((await request.get(h)).status(), h).toBeLessThan(400);
  }
});

test("the market API refuses bad input with 4xx", async ({ request }) => {
  expect((await request.get("/api/market/NVDA?tf=1h")).status()).toBe(200);
  for (const u of ["/api/market/NVDA?tf=2h", "/api/market/NVDA?pool=nothex", "/api/market/NVDA/quote?side=hold&usd=1", "/api/market/NVDA/quote?side=buy&usd=-5", "/api/market/NVDA/quote?side=buy&usd=abc"]) {
    expect((await request.get(u)).status(), u).toBe(400);
  }
  expect((await request.get("/api/market/NOPE")).status()).toBe(404);
});

test("an unknown asset is a 404", async ({ page }) => {
  const res = await page.goto("/tension/NOPE");
  expect(res?.status()).toBe(404);
});

// Replays (docs/20 phase A): one practice case, played from the Log, with nothing given away before the end.
test("a replay plays from the Log to the result and the share link", async ({ page }) => {
  const hash = S.caseHash(S.demoCase);
  await page.goto("/log");
  await page.getByRole("link", { name: "Play", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Decision 1 of 7" })).toBeVisible();
  // The site search lists every agent on every page, so look at the game itself and at what the API sends it.
  const seen = (await page.locator(".page").innerHTML()) + (await (await page.request.get(`/api/replay/cases/${hash}`)).text());
  for (const w of ["Driftwood", "CRCL", "2026"]) expect(seen, `the first decision gives away ${w}`).not.toContain(w);
  const chip = (name: string) => page.locator(".rp-move").getByRole("button", { name, exact: true });
  await chip("Sell").click();
  await chip("C").click();
  await chip("50%").click();
  await page.getByRole("button", { name: "Confirm: Sell 50% of C" }).click();
  await expect(page.getByRole("heading", { name: "Decision 2 of 7" })).toBeVisible();
  await chip("Repay").click();
  await page.getByRole("button", { name: "Confirm: Repay 50% of the debt" }).click();
  for (let d = 3; d <= 7; d++) {
    await expect(page.getByRole("heading", { name: `Decision ${d} of 7` })).toBeVisible();
    await page.getByRole("button", { name: "Confirm: Hold" }).click();
  }
  await expect(page.getByRole("heading", { name: "You kept the Lease" })).toBeVisible();
  await expect(page.getByText("This was Driftwood, Lease 1370")).toBeVisible();
  await expect(page.getByTestId("replay-result")).toContainText("Replay. Not a real trade.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  // The chart stays in its frame (it once drew over the cards below), and the table fits a phone.
  const box = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
  expect((await box(".rp-plot svg")).height).toBeLessThanOrEqual((await box(".rp-frame")).height + 1);
  await expect(page.getByTestId("replay-board").locator("tbody tr")).toHaveCount(3);
  for (const t of await page.locator(".rp-table").all()) expect(await t.evaluate((x) => x.scrollWidth - x.parentElement!.clientWidth)).toBeLessThanOrEqual(0);
  expect(await page.locator(".rp-storm a").getAttribute("href")).toMatch(/^\/pilot\?storm=[\d:,]+#storms$/);
  const card = await page.getByRole("link", { name: "Share card" }).getAttribute("href");
  expect((await page.request.get(card!)).headers()["content-type"]).toContain("image/png");
  await page.goto(`/log/replay/${hash}?a=s3-50.r50.h.h.h.h.h`);
  await expect(page.getByTestId("replay-challenge")).toContainText("they kept the Lease");
  await page.goto(`/log/replay/${hash}?a=nonsense`);
  await expect(page.getByTestId("replay-challenge")).toHaveCount(0);
});

test("the replay API refuses bad moves and unknown cases", async ({ request }) => {
  const url = `/api/replay/cases/${S.caseHash(S.demoCase)}`;
  expect(S.ReplayCasesSchema.parse(await (await request.get("/api/replay/cases")).json())).toHaveLength(1);
  expect(S.ReplayAnswerSchema.parse(await (await request.get(url)).json()).done).toBe(false);
  for (const data of [{ actions: "s9-50" }, { actions: 1 }, {}, { actions: "h", extra: 1 }]) expect((await request.post(`${url}/answers`, { data })).status()).toBe(400);
  expect((await request.post(`/api/replay/cases/0x${"0".repeat(64)}/answers`, { data: { actions: "h" } })).status()).toBe(404);
});

test("a replay board opens for reading and takes nothing in demo mode", async ({ request }) => {
  const url = `/api/replay/cases/${S.caseHash(S.demoCase)}/board`;
  expect(S.ReplayBoardSchema.parse(await (await request.get(url)).json()).people).toHaveLength(3);
  expect((await request.post(url, { data: { actions: "h" } })).status()).toBe(400);
  const data = { actions: "s3-100.h.h.h.h.h.h", board: "people", wallet: `0x${"1".repeat(40)}`, signature: `0x${"0".repeat(130)}` };
  expect((await request.post(url, { data })).status()).toBe(503);
});

// Storm Market (docs/20 section 2): the demo Leases are tested in the browser with the real math.
test("storms: four storms, a tested Lease, and a form filled from a replay", async ({ page }) => {
  await page.goto("/pilot?storm=1:1400,5:380,11:4022#storms");
  await expect(page.locator("#storms")).toContainText("Storm board");
  await page.getByRole("button", { name: "Test all levels" }).click();
  await expect(page.getByTestId("storm-levels")).toContainText("Worst tension");
  await expect(page.locator("#storms")).toContainText("Filled with the largest falls from the replay");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

// docs/21: fleets, treaties, herd immunity and shared batches. Everything here is worked out in the browser; nothing is sent.
const SWARM: [string, string, string][] = [["Fleet", "/holds#fleet", "Evolving Fleet"], ["Treaties", "/hail#treaties", "Machine Treaties"], ["Immunity", "/cut#immunity", "Herd Immunity"], ["Unwind", "/tripline#unwind", "Silent Unwind"]];
const AGENT = "0x1234567890123456789012345678901234567890";
for (const [name, href, title] of SWARM) {
  test(`${href} shows ${title} and fits the window`, async ({ page }) => {
    await page.goto(href);
    const s = page.locator(`#${href.split("#")[1]}`);
    await expect(s.getByRole("heading", { level: 2, name: title })).toBeVisible();
    await expect(s.locator("table tbody tr").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), name).toBeLessThanOrEqual(0);
  });
}

test("a strain can be added only after its strategy file was saved", async ({ page }) => {
  await page.goto("/holds#fleet");
  const s = page.locator("#fleet");
  await s.getByRole("button", { name: "Add strain" }).click();
  await s.getByLabel("Fleet ID").fill("1");
  await s.getByLabel("Strain agent").fill(AGENT);
  await s.getByLabel("Strategy").fill("Buy the open, sell the close");
  await expect(s.getByRole("button", { name: "Add the strain" })).toBeDisabled();
  const [file] = await Promise.all([page.waitForEvent("download"), s.getByRole("button", { name: "Save the strategy file" }).click()]);
  expect(file.suggestedFilename()).toContain("strain-");
  await s.getByRole("button", { name: "Add the strain" }).click();
  await expect(page.getByRole("heading", { name: "This would send a transaction" })).toBeVisible();
});

test("a treaty card hides the agent, and cards that don't match an offer are refused", async ({ page }) => {
  await page.goto("/hail#treaties");
  const s = page.locator("#treaties");
  await s.getByLabel("Your agent address").fill(AGENT);
  await s.getByRole("button", { name: "Make the card" }).click();
  const card = await s.getByTestId("treaty-card").locator("pre").innerText({ timeout: 20_000 });
  expect(JSON.parse(card)).toMatchObject({ treatyCard: 1, terms: { minTier: 0, maxAge: "43200", requireClean: true } });
  expect(card.toLowerCase()).not.toContain(AGENT.slice(2));
  await s.getByRole("button", { name: "3. Sign" }).click();
  await s.getByLabel("Treaty ID").fill("3");
  await s.getByLabel("Your card").fill(card);
  await s.getByLabel("Their card").fill(card);
  await s.getByRole("button", { name: "Check the offer" }).click();
  await expect(s.getByText("The cards do not match this offer. Do not sign it.")).toBeVisible();
});

test("herd immunity: check a component, seal a manifest, then open it from the file", async ({ page }) => {
  await page.goto("/cut#immunity");
  const s = page.locator("#immunity");
  await s.getByRole("button", { name: "Fill in the example" }).click();
  await s.getByRole("button", { name: "Check", exact: true }).click();
  await expect(s.getByText("On the list. 3 owners reported it.")).toBeVisible();
  await s.getByLabel("Agent to protect").fill(AGENT);
  await s.getByLabel("Name and version").nth(1).fill("my-model 1");
  await s.getByRole("button", { name: "Build the manifest" }).click();
  const save = s.getByTestId("herd-manifest").getByRole("button", { name: "Save the manifest file" });
  await expect(save).toBeVisible({ timeout: 20_000 });
  await expect(s.getByRole("button", { name: "Seal the manifest" })).toBeDisabled();
  const [file] = await Promise.all([page.waitForEvent("download"), save.click()]);
  const path = await file.path();
  await expect(s.getByRole("button", { name: "Seal the manifest" })).toBeEnabled();
  await s.getByRole("button", { name: "Report", exact: true }).click();
  await s.getByLabel("Manifest file").setInputFiles(path);
  await expect(s.getByLabel("The part that failed")).toContainText("Model: my-model 1");
  await s.getByRole("button", { name: "Report this part" }).click();
  await expect(page.getByRole("heading", { name: "This would send a transaction" })).toBeVisible();
});

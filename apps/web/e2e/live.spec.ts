// Live mode against a deployed site (docs/12 section 6): testnet staging, or the mainnet site after go-live
// (EXPECT_CHAIN=4663). Read-only checks only; write flows run through the SDK from the agents job, because they need
// funded keys and real proofs.
import { test, expect } from "@playwright/test";

test.skip(process.env.EXPECT_MODE !== "live", "live suite runs only against a live staging deploy");

test("no demo ribbon in live mode", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("demo-ribbon")).toHaveCount(0);
});

// EXPECT_CHAIN picks the network: 46630 (testnet, the default) or 4663 (mainnet, after go-live).
const chain = Number(process.env.EXPECT_CHAIN ?? 46630);

test("system reads the expected chain", async ({ request }) => {
  const s = await (await request.get("/api/system")).json();
  expect(s.dataMode).toBe("live");
  expect(s.chainId).toBe(chain);
});

test("status page is green", async ({ page }) => {
  await page.goto("/status");
  await expect(page.getByTestId("status-overall")).toContainText("All systems working");
});

// Add-ons (decision 2026-12-14): every add-on runs on mainnet and testnet, and each page reads its own contract.
const ADDON_ROUTES = ["/decks", "/riggers", "/bonds", "/knot", "/currents", "/ebb", "/lantern", "/crew"];
for (const route of ADDON_ROUTES) {
  test(`add-on ${route} matches the chain`, async ({ page }) => {
    await page.goto(route);
    const main = page.locator("#main");
    const contract = main.locator('a[href*="/address/0x"]').first();
    await expect(contract).toBeVisible();
    await expect(main.getByText("This add-on is not deployed on this network", { exact: false })).toHaveCount(0);
    if (chain === 4663) await expect(contract).toHaveAttribute("href", /robinhoodchain\.blockscout\.com/);
  });
}

// Agent layer (docs/19): read from its contracts on testnet (AGENT_LAYER=live), marked "Soon" on any other network.
const AGENT_LAYER_ROUTES = ["/cut", "/pilot", "/tripline", "/hail", "/log", "/holds"];
for (const route of AGENT_LAYER_ROUTES) {
  test(`agent layer ${route} opens with the right mark`, async ({ page }) => {
    const res = await page.goto(route);
    expect(res?.status()).toBe(200);
    await expect(page.getByTestId("al-mark").first()).toHaveText(chain === 46630 ? "Live" : "Soon");
  });
}

test("storms are read from StormDesk on testnet", async ({ page }) => {
  test.skip(chain !== 46630, "StormDesk is on testnet only");
  await page.goto("/pilot#storms");
  const s = page.locator("#storms");
  await expect(s).toContainText("This week's storms");
  await expect(s).toContainText("Storm board");
  expect((await page.request.get("/circuits/storm.json")).status()).toBe(200);
});

test("fleets, treaties and the herd list are read from their contracts on testnet", async ({ page }) => {
  test.skip(chain !== 46630, "docs/21 is on testnet only");
  for (const [route, id] of [["/holds", "fleet"], ["/hail", "treaties"], ["/cut", "immunity"], ["/tripline", "unwind"]]) {
    await page.goto(route!);
    await expect(page.locator(`#${id}`)).toBeVisible();
    await expect(page.locator(`#${id}`)).not.toContainText("Not live on this network yet");
  }
  for (const c of ["treaty", "herd"]) expect((await page.request.get(`/circuits/${c}.json`)).status()).toBe(200);
});

test("agent card status route reads the registry", async ({ request }) => {
  const res = await request.get("/api/agents/0x0000000000000000000000000000000000000001");
  expect(res.status()).toBe(200);
  const j = await res.json();
  expect(j.mode).toBe(chain === 46630 ? "live" : "soon");
  expect(j.status).toBe("UNKNOWN");
});

test("lender hub reads live data", async ({ page }) => {
  await page.goto("/lend");
  const main = page.locator("#main");
  await expect(main.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(main.getByRole("link", { name: /Currents|Bonds|Knot/ }).first()).toBeVisible();
});

// Markets read Robinhood Chain mainnet in live mode (MARKET_RPC_URL): Chainlink prices, quoter exits and pool swaps.
test("asset terminal reads mainnet", async ({ page }) => {
  await page.goto("/tension/WETH");
  await expect(page.getByText("Mainnet live").first()).toBeVisible();
  await expect(page.locator("#ticket")).toContainText("Quoted live by the Uniswap quoter");
  await expect(page.locator("#chart canvas").first()).toBeVisible();
  await expect(page.locator("#chart .tc-src")).not.toContainText("Demo");
  await expect(page.locator("#details table.tape tbody tr").first()).toBeVisible();
  await expect(page.locator("#details")).not.toContainText("demo");
  const api = await page.request.get("/api/market/WETH?tf=1h");
  const j = await api.json();
  expect(j.mode).toBe("live");
  expect(j.chart.bars.length).toBeGreaterThan(10);
});

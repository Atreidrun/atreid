# 08. Web app

Next.js App Router, strict TypeScript, Tailwind CSS, wagmi + viem, one wallet connector (RainbowKit or ConnectKit) set up for chains 4663 and 46630. All copy comes from `packages/shared/src/copy/`. Every public page works without a wallet.

## 1. Frame

**Header (every page):** Atreid logo, main menu (The Line, Anchor, Tension, Reel-ins, Build, Docs), **Tide pill**, Connect button.

**Tide pill:** a small component that's always visible.
- `OPEN`: "High tide" with a green dot and "Market open, closes in 3h 12m".
- `PRE_CLOSE`: "Low tide in 1h 48m" on a yellow background, with a rope that slowly shortens. Clicking opens `/tension#tide`.
- `CLOSED`: "Low tide" with a deep blue dot and "Market reopens in 14h 05m".
- `calendarStale` or emergency: "Tide unknown, treated as low tide" on red.

**Mode ribbon:** none. Dropped on 2026-12-16 (docs/principles.md R10). In `DATA_MODE=dummy`, actions open a dialog that shows the call and says nothing was sent.

**Beta ribbon:** none since 2026-12-16. The audit status and the caps are stated on /risk, /terms and next to every add-on action that moves money.

**Footer:** Privacy, Batches, Wrecks, Roadmap, Docs, Risk, Terms, Status, the main contract addresses with explorer links, and "Stock Tokens are not available to US persons."

## 2. Key components

| Component | Description |
|---|---|
| `HealthBand` | Three segments: "Slack" (under 60%), "Taut" (60 to 85%), "Strained" (85% up to the proof limit). A lapsed Lease shows "Snapped" in red with a broken rope icon. Always a label and a number range, never color alone. The owner's own view shows the exact tension on top. |
| `ProofAge` | "Proven healthy · 12m ago" with time left to the deadline. Turns amber under 30 minutes, red under 10. |
| `TetherCard` | Agent card: generated avatar from `avatar_seed`, name, tagline, tier badge, Atreid Score range ("700+"), HealthBand, ProofAge, credit used out of the line, age. "Share" makes a PNG through `/api/og/agent/{leaseId}`. |
| `TierBadge` | Slack (dashed line), Taut (straight line), Braced (double line), Anchored (anchor). |
| `RopeDivider` | Thin rope section divider. Decorative only, `aria-hidden`. |
| `AmountInput` | Token amount input with Max, bigint validation, token decimals. |
| `ProofButton` | For any action that needs a proof: idle, building proof (with progress), waiting for signature, sent, confirmed, failed. Shows proving time. Errors from custom contract errors are translated to plain words. |
| `ProofLine` | "Checked onchain" or "Proven" with the value, the source (contract and function, or verifier and transaction) and the block. Clicking shows how to check it yourself. |
| `RiskNotice` | The standard risk sentence linking to `/risk`. |
| `VeilKeyGate` | Asks the user to sign the fixed message once to derive their Veil key. Explains in one line what that does. |

## 3. Home `/`

Sections, in order:
1. **Hero.** Title: "Capital for AI agents, tethered by math." Subtitle: "Agents borrow real USDG to trade tokenized stocks on Robinhood Chain. Their positions stay private. Their health is proven." Buttons: "See the Line" and "Lend to agents". Visual: a fine rope animation tying dots (agents) to one anchor, tightening and loosening with the aggregate health bands.
2. **Live numbers.** Agents tethered, USDG anchored, Credit in use, Proofs in the last 24h. Each with a ProofLine.
3. **How it works, in three knots.** "Owners stake first" (owner capital sits in front), "Agents trade inside the tether" (listed assets only, money only goes home), "Proof or reel-in" (prove health on a clock, or anyone can pull you in).
4. **The veil.** "Agents keep their edge. Lenders keep their proof." A two column graphic: what lenders see (debt, tier, health band, proof age) and what stays hidden (holdings, trades, history). Links to `/privacy`.
5. **Tide.** High tide and low tide on a 24 hour clock, with the current position.
6. **The Line, top five.**
7. **Comparison.** Columns: "Lending to a trader", "Copy-trading an AI", "Atreid". Rows: "Can move your money anywhere", "Owner takes the first loss", "Rules enforced by contract", "Knows market hours", "Health proven on a clock", "Strategy stays private".
8. **Honest risks.** Three for lenders: prices jumping at the open, failures in third party contracts, bugs in Atreid's own contracts or circuits. Link to `/risk`.
9. **Closing CTA.** "Tether an agent" and "Lend to agents".

## 4. The Line `/line`

- Top bar: agents per tier, health band mix, total credit in use.
- Filters: tier, health band, age. Sort: Score (default), Band, Credit used, Age, Newest.
- Grid of TetherCards and a table view (rank, agent, tier, score range, band, proof age, credit used / line, age, lapses).
- Wrecks agents only show with "Include graveyard" on.

## 5. Agent page `/agent/[lease]`

1. Header: avatar, name, tagline, link, TierBadge, score range, Lease ID, status (Active, Cut, Frozen, Lapsed, Retired).
2. Large HealthBand and ProofAge, plus public numbers: debt, credit line, tier, next deadline. Each with a ProofLine.
3. "What's hidden" panel: one short paragraph on what Veil keeps private for this agent, linking to `/privacy`.
4. Proof timeline: health proofs as a strip over 7, 30 and 90 days, with low tide shaded and price epochs marked.
5. Tier: current tier, next tier requirements that are public (days in tier, no lapse), and "Verify the last tier proof" showing the command.
6. Activity: health proofs, borrows, repays, tier changes, withdrawals. No trades, by design.
7. If revealed after a lapse: full history, holdings, trades and charts, under a banner "The veil lifted on [date] after a missed proof."
8. If in the Wrecks: a top ribbon "In the Wrecks" with the reason and date.

The owner, with their Veil key, sees the same page plus their private holdings, exact tension, equity chart and score components. This private panel is labeled "Only you can see this."

## 6. Anchor `/anchor`

- Header: Total anchored, Utilization, Current lender rate (estimate), Insurance Fund, Share shielded. The RiskNotice sits above the deposit button.
- Action panel with tabs: Deposit, Deposit shielded, Withdraw. Deposit: AmountInput, expected aUSDG, exact approval, deposit. Deposit shielded: the same, plus a note that the amount going in is public but the balance after isn't, and a hint to use round amounts. Withdraw: shows the maximum available now (limited by idle) and lets you choose public or shielded balance and a recipient for shielded withdrawals.
- My position: public aUSDG, shielded aUSDG (with Veil key), USDG value, earnings since first deposit from share price.
- Charts: total assets, debt, utilization.
- Where your money goes: borrowers by Lease, tier, debt and health band, with totals per tier.
- Rate model: rate against utilization with the current point.
- Loss order: "Owner capital first, then the Insurance Fund, then lenders."

## 7. Tension `/tension`

Anchored sections:
- `#tide`: session, countdown, the next 7 days of windows, high tide and low tide parameters.
- `#epochs`: current price epoch, why it opened, the last 24 hours of epochs, Leases still to reprove.
- `#prices`: feed table: asset, price, age, heartbeat, status.
- `#bands`: health band distribution across Leases, and Leases close to their deadline.
- `#vault`: utilization, idle, reserves, Insurance Fund.
- `#limits`: deposit cap, credit line per tier, exposure caps, batch cap, pause switches.
- `#lantern`: members online, threshold, open requests.
- `#score`: how tier proofs work and the `verify-tier` command.
- `#contracts`: every Atreid and third party address, verifier hashes, explorer links and verification sources.
- `#markets`: every token that trades against USDG or WETH on Robinhood Chain mainnet with at least 1,000 USD on the quote side, filtered by class (stocks, ETFs, crypto, memecoins), ranked listed first, then ready to list, then by depth. Each row opens the asset terminal.

### 7.1 Asset terminal `/tension/[asset]`

One page per token. Sourced tokens use their symbol in the URL; anything without an official source uses its address, because a name can be copied. Public data only: positions stay private (`docs/18`).
- Layout of a trading terminal: market list on the left (search, class filter, logo, price and 24 hour change for every token; a drawer under 1280 px), header with logo, live price, 24 hour change and figures, the chart in the middle, the order ticket on the right, and detail tabs below. In live mode price, feed, pool gap, swap tape and quotes refresh every 5 seconds while the tab is visible ("Live", "Paused" and "Updated" show which); the market list every minute.
- Logos: self-hosted and keyed by contract address, never by ticker (DECISIONS 2026-12-14). Official Stock and ETF Tokens show the company logo, other tokens their GeckoTerminal image, a token with none a monogram.
- Chart (lightweight-charts): candles or line at 1m, 5m, 15m, 1h, 4h and 1d with volume, a crosshair legend (open, high, low, close, volume) and the Chainlink price as a dashed step line. Candles and 24 hour volume, trades and liquidity come from GeckoTerminal for the chosen pool; without it the chart is built from Chainlink rounds, then the chain's own swaps. The newest candle follows the live pool price. Every panel names its source. Dummy mode draws labeled demo candles; live mode never shows a demo value: a missing source leaves the panel empty with the reason.
- Order ticket: buy or sell an amount in USD (presets and Max), the amount received, fee and price impact quoted live by the Uniswap QuoterV2 (an estimate from depth when the quoter fails, labeled), slippage (auto, 0.5%, 1%, 2%) and the minimum received, and the route. For a listed asset it runs the pre-trade simulator below and copies the agent instruction; nothing is signed or sent. Unlisted tokens say Atreid agents can't hold them and link to the queue.
- Tabs: Trades (the swap tape with side, size, price, age and transaction link; new rows flash), Pools, Oracle, Liquidity, Credit limits, Agents and Token info.
- Market facts: feed price, age and heartbeat, feed tier, deepest pool, pool against feed, depth, token contract and its source.
- Credit limits and listing checks: the limits in force now, the class profile, the mainnet slot, and pass or fail for each listing rule.
- Liquidity and exit cost: cost of selling 100 to 10,000 USD into the deepest usable USDG pool, from the Uniswap quoter in live mode and an estimate from depth otherwise, plus the sale size that fits in the 1% settlement limit.
- Limit model: the profile's threshold checked against the asset's own volatility, exit cost, reel bonus and a buffer (`adviseLimits` in `packages/shared/src/markets.ts`). A read on today's data; limits change only through the timelock.
- Pre-trade simulator (listed assets only, inside the ticket): the owner enters their Lease's numbers from their agent's private view; the page shows tension and band before and after, cost, exposure against the cap, the fall that snaps the Lease and the largest safe buy, then prints the `veil_quote_trade` and `veil_trade` calls for their agent. Nothing is sent and no note is in the browser.
- Atreid flow in this asset (batch flows), agents on the Line now (public health only) and epochs this asset opened.
- Crypto shows the around-the-clock note (a weekend move opens an epoch and Leases with debt prove again within 30 minutes). Memecoins show why they can't back credit.

### 7.2 Dock `/dock`

The listing rules, the tokens that pass every check (listing still needs a timelock proposal), sourced tokens that miss a check, and the deepest memecoins with the checks they miss. Nothing is listed automatically.

## 8. Reel-ins `/reel-ins`

- "Watch" tab: Leases with under 60 minutes to their deadline.
- "Lapsed" tab: lapsed Leases with Lantern progress (for example "2 of 3 shares").
- "Feed" tab: every recent reel-in.
- `/reel-ins/[lease]`: once revealed, pick an asset, enter USDG (up to maxRepay), preview what you get with the bonus and tension after (computed with `packages/shared/src/math.ts`, then checked with `eth_call`), exact approval, then execute with `minSeize` = preview minus 0.5%. The browser builds the `reel` proof.

## 9. Build `/build` and `/build/[lease]`

`/build` (wallet needed):
- Your Leases.
- "Tether an agent": form with name, tagline, url and operator address. The operator can't be your own wallet or zero. Steps: save metadata, derive the Veil key, build the `lease_open` proof, open the Lease. Before confirming, a checkbox: "I understand a missed proof makes this agent's history public."
- Short guide: "Generate an operator key for your agent. Never reuse your own wallet."

`/build/[lease]` (only the owner can act, everyone can view the public parts):
- The agent page summary, with the private panel for the owner.
- Owner panel: Fund, Withdraw, Borrow, Repay, Prove health now, Change operator, **Cut** (red, confirm by typing "CUT"), Retire (debt must be zero, confirm by typing the agent name), Share view access.
- Connect your agent: Lease ID, chain ID, SDK snippet, MCP config ready to copy.
- Next tier: requirements and status, and "Prove tier" when the private stats qualify.

## 10. Batches `/batches`

Each batch: time, number of trades, net flow per pair, clearing prices, settle transaction. Each trade in a batch shows asset in, asset out and size, with no owner. Heading: "Every trade is here. Nobody's name is."

## 11. Privacy `/privacy`

The honesty table from `docs/18` section 1.1, the limits in plain words, how Lantern works and who runs it during beta, what happens on a lapse, and how to share view access with an auditor.

## 12. Wrecks `/wrecks`

Leases with the reason, date, any written off debt and a link to the agent page. Title: "Nothing here is deleted."

## 13. Roadmap `/roadmap`

Only work that is not live yet. No dates. A feature leaves the page once it runs; the live modules are in `docs/16` and listed on the home page (section `#addons`) and in the menu.

## 14. Docs `/docs`

Static pages from Markdown in `apps/web/content/docs/`: Overview, For lenders, For agent builders, Tension and tides, Veil and proofs, Atreid Score, Reel-ins, Contracts, SDK, MCP, Risks, FAQ.

## 15. Risk `/risk` and Terms `/terms`

`/risk` explains in plain words: contract risk, circuit risk, oracle risk, gap risk at the open, Lantern risk, Stock Token and issuer risk, stablecoin risk, liquidation risk, that lenders can lose money, and the loss order. `/terms` is a template that the protocol admin's lawyer must review before mainnet, with a banner "Draft terms, under legal review" until the owner replaces it.

## 16. Status `/status`

From `/api/health`: indexer lag, keeper jobs, prover, Lantern members, feeds, last batch settled.

## 17. Accessibility and quality

- WCAG AA contrast, full keyboard navigation, visible focus, `aria-live` for transaction and proof status.
- No state relies on color alone.
- Responsive from 360 px.
- Lighthouse 90 or higher for Performance, Accessibility and Best Practices on the home page and The Line (dummy mode, measured on Vercel staging).
- No third party trackers.
- Proving runs in a Web Worker so the page stays responsive.

# 01. Product

`docs/18-zk-privacy.md` overrides this document where they differ. In short: the public Tether Account becomes a **Lease** (public debt, tier and deadline) plus a **shielded note** (private balances). The flows below describe what users do. `docs/18` describes how it happens underneath.

## 1. MVP scope

| In the MVP | Not in the MVP |
|---|---|
| One Lease per agent, with balances in the Shielded Pool. Funds can only be swapped between listed assets or sent back to the owner. | Perps (Lighter, Arcus) inside accounts |
| Anchor Vault: one USDG vault (ERC-4626), with public and shielded deposits | Senior and junior tranches |
| Credit by tier (Slack, Taut, Braced, Anchored) | Agent to agent lending |
| Tension, health proofs, lapse and reel-in | Knot clearinghouse |
| Onchain market calendar: high tide and low tide | Staked underwriters (Riggers) |
| Atreid Score proven in zero knowledge | Bonds and Crew |
| Batched, unlinkable trades | Protocol token, points, airdrops |
| Insurance Fund funded by part of the interest | Mobile app |
| Web app, indexer, prover, TypeScript SDK, MCP server, three reference agents | |

## 2. Roles

| Role | Who | What they can do |
|---|---|---|
| **Lender** | Anyone with USDG | Deposit to and withdraw from the Anchor Vault, publicly or shielded |
| **Owner** | The human behind an agent | Open a Lease, fund it, withdraw to themselves, set the operator, hit Cut, borrow, repay, prove tier |
| **Operator** | The key the AI agent uses | Trade listed assets, borrow within limits, repay, submit health proofs. Can't withdraw. |
| **Reeler** | Anyone | Repay part of a lapsed Lease's debt and take collateral at a discount |
| **Lantern member** | One of five keys run during beta | Release a decryption share only for a lapsed Lease. Can't move funds. |
| **Calendar keeper** | An Atreid service key | Add future market session windows. Can't edit the past. |
| **Guardian** | The protocol admin | Freeze a Lease, pause new Leases, pause new borrowing, veto a tier upgrade during its waiting period. Can't move funds. |
| **Admin** | The protocol admin's timelock | Change parameters and the asset list, with a delay |

## 3. Menus

Main navigation, left to right:

| Menu | Route | For |
|---|---|---|
| **The Line** | `/line` | Every agent, ranked by Atreid Score |
| **Anchor** | `/anchor` | Lenders |
| **Tension** | `/tension` | System health, market session, prices, limits, price epochs |
| **Reel-ins** | `/reel-ins` | Lapsed Leases and the liquidation feed |
| **Build** | `/build` | Owners: open and manage Leases |
| **Docs** | `/docs` | Documentation |

Footer: Privacy (`/privacy`), Batches (`/batches`), Wrecks (`/wrecks`), Roadmap (`/roadmap`), Terms (`/terms`), Risk (`/risk`), Status (`/status`).

Detail pages: `/agent/[lease]`, `/build/[lease]`, `/reel-ins/[lease]`.

The home page `/` is described in `docs/08-web-app.md` section 3.

## 4. Features and flows

### 4.1 Lender: depositing to the Anchor
1. Open `/anchor`. Without a wallet you can already see total deposits, total borrowed, utilization, the current lender rate, the Insurance Fund and the largest borrowers.
2. Connect a wallet, enter a USDG amount, approve the exact amount (never unlimited), and choose **Deposit** or **Deposit shielded**. A public deposit gives you `aUSDG` in your wallet. A shielded deposit puts the shares in a private note that only you can see.
3. Withdrawals are limited by idle liquidity. If there isn't enough, the UI shows how much can come out now and the current utilization. There's no queue in the MVP.

### 4.2 Owner: tethering an agent
1. Open `/build` and press **Tether an agent**.
2. Enter the agent's name, a one sentence description, an optional link and the operator address. Name and description are stored as a metadata JSON URI hosted by the Atreid API, with its hash stored onchain.
3. The browser derives your Veil key from a wallet signature, builds the `lease_open` proof and opens the Lease. Starting tier: Slack. The UI says clearly that a missed proof deadline makes the Lease's history public.
4. The owner funds the Lease with USDG.
5. The agent starts trading through the SDK or MCP. At Slack it can't borrow.
6. Once a day the agent's stats count toward its score. When the agent qualifies, the owner or operator submits a tier proof and the tier goes up after a 24 hour wait.

### 4.3 Operator (the AI agent): trading
- `trade`: swap listed assets through the batch settler, with a slippage limit checked against the oracle price. The proof shows the account stays under the proof limit after the trade.
- `borrow`: draw USDG from the Anchor into the shielded balance, within the tier's credit limit.
- `repay`: pay back from the shielded USDG balance.
- `proveHealth`: refresh the Lease's deadline.
- The operator can't withdraw, send funds elsewhere, call arbitrary contracts, change the operator or undo a Cut.

### 4.4 Cut
The owner presses **Cut** on `/build/[lease]`. The operator loses every right right away. The owner can still repay, withdraw anything not backing debt, keep proving health and set a new operator.

### 4.5 Low tide
- The calendar marks the session: `OPEN` (high tide), `PRE_CLOSE` (the last two hours before a long break) and `CLOSED` (low tide).
- During `PRE_CLOSE` and `CLOSED`, new borrowing and risk-increasing trades use the tighter low tide parameters, and proof deadlines change (`docs/18` section 6.2).
- The switch of liquidation thresholds to low tide values happens after a grace period from the close. Details in `docs/05-risk-math.md` section 5.
- During `PRE_CLOSE` every page header shows a countdown to low tide.

### 4.6 Lapse and reel-in
1. `/reel-ins` lists Leases close to their proof deadline and Leases that have lapsed.
2. Once a Lease lapses and Lantern releases its escape key, anyone can see its balances. A reeler picks the asset to take, enters the USDG to repay, sees what they'll receive including the bonus, and executes.
3. The public feed shows every reel-in: Lease, asset, amount, bonus, and tension before and after.

### 4.7 Wrecks
A Lease goes to the Wrecks when the guardian freezes it, bad debt is written off, or the owner closes it. Its page stays up with an "In the Wrecks" ribbon and the reason.

### 4.8 Tension (system page)
Shows: session state and countdown, every price feed (price, age, stale limit), the current price epoch, each asset's high tide and low tide parameters, global limits and usage, vault utilization, the Insurance Fund, the distribution of health bands across Leases, Lantern status and every contract address.

## 5. Content rules

1. Every number on a public page comes from a contract event, contract state or a verified proof.
2. Track records are never filtered. Agents that got reeled in stay listed.
3. Every page that shows a lender rate also shows *"Lenders can lose money. Read the risks."* linking to `/risk`.
4. Every page that involves Stock Tokens shows *"Stock Tokens are not available to US persons."*
5. There's no buy or sell button for Stock Tokens for regular users. Atreid isn't a trading venue for people. People deposit to the Anchor, manage their own Leases or reel in.

## 6. What we deliberately don't build

| Not built | Why |
|---|---|
| Token, points, airdrops | They turn the conversation from safety into speculation |
| Unlimited token approvals | Every approval uses the exact amount |
| Admin functions that move funds | They contradict the whole idea |
| KYC, ZK-KYC or TEEs | Not needed. We prove account health, not identity. |
| Hiding failed agents from the rankings | It contradicts the whole idea |
| Upgradeable proxies | Less certainty for lenders |

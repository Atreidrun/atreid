# 05. Risk math

This is the source of truth for every formula. There are three implementations and they must agree bit for bit:
- Solidity: `contracts/src/libraries/AtreidMath.sol` (vault, reel-in, settlement checks)
- Noir: `packages/circuits/lib/risk.nr` (every proof that checks risk)
- TypeScript: `packages/shared/src/math.ts` (UI, SDK, agents)

All three are tested against the same vectors in `packages/shared/test-vectors/math.json`: at least 200 cases, edge cases included.

Rounding: multiply then divide with OpenZeppelin `Math.mulDiv` (and the same integer behavior in Noir and TypeScript). Collateral values round down. Debt rounds up.

## 1. Asset value

For asset `a` with balance `b` (smallest token unit), decimals `d` and price `p` (WAD per whole token):
```
value(a) = mulDiv(b, p, 10**d)              // WAD USD, rounded down
```
If the price is stale:
- in Mode.ACTION: `value = 0`
- in Mode.LIQUIDATION: `value = last non-zero price × (BPS - staleHaircutBps) / BPS`. With no price at all: 0.

Debt in USD: `debtUsd = mulDiv(debtUsdg, priceUSDG, 10**dUSDG)`, rounded up, with `priceUSDG = 1e18` when there's no feed.

## 2. Capacity and tension

Which parameters apply depends on mode and session (section 5):
```
collateralUsd     = Σ value(a)
borrowCapacityUsd = Σ value(a) × ltv(a) / BPS
liqCapacityUsd    = Σ value(a) × lt(a)  / BPS
tensionWad        = debtUsd == 0 ? 0 : (liqCapacityUsd == 0 ? max : mulDiv(debtUsd, WAD, liqCapacityUsd, Up))
borrowTensionWad  = debtUsd == 0 ? 0 : (borrowCapacityUsd == 0 ? max : mulDiv(debtUsd, WAD, borrowCapacityUsd, Up))
equityBps         = collateralUsd == 0 ? 0 : (collateralUsd <= debtUsd ? 0 : (collateralUsd - debtUsd) × BPS / collateralUsd)
```
For assets with `enabled = false`: `ltv = 0`, `lt = ltClosed`.

The UI shows tension as a percentage (`tensionWad / 1e16`), capped at "999%+". With Veil, the exact tension is only shown to the owner and operator. Everyone else sees the health band (`docs/18` section 6.3).

### Action rules (checked inside the circuits)
- **Borrow** passes when (Mode.ACTION): `borrowTensionWad <= WAD`, `equityBps >= minEquityBps`, and `tensionWad <= θ_proof`.
- **Trade** passes when (Mode.ACTION, after the trade, at the worst price allowed by `minOutWad`): `debtUsd == 0`, or `borrowTensionWad <= WAD` and `tensionWad <= θ_proof`, or the trade lowers tension and leaves it under `θ_proof`. That last case lets an agent reduce risk while it's above its borrowing limit.
- **Health proof** passes when (Mode.LIQUIDATION): `tensionWad <= θ_proof`.
- **Reelable:** a Lease can be reeled in once it has lapsed and its escape key is revealed (`docs/18` section 7).

`θ_proof = (1 - Δ) × 0.95`, where Δ is `epochMoveBps`. Details in `docs/18` section 6.

## 3. Interest

Base annual rate (WAD) with utilization `U = totalDebt / (idle + totalDebt)`, and `U = 0` if the denominator is 0:
```
U <= kink : base + slope1 × U
U >  kink : base + slope1 × kink + slope2 × (U - kink)
```
Rate for tier `t` = base rate + `premiumBps[t] × 1e14` (bps to WAD).

`accrue()` when `dt = now - lastAccrual > 0`:
```
for each tier t:
  rate_t          = rate for tier t (WAD per year)
  factorRay       = RAY + rate_t × dt × 1e9 / SECONDS_PER_YEAR      // WAD to RAY: ×1e9
  debtBefore_t    = tierScaledTotal[t] × tierIndexRay[t] / RAY
  tierIndexRay[t] = tierIndexRay[t] × factorRay / RAY
  interest_t      = tierScaledTotal[t] × tierIndexRay[t] / RAY - debtBefore_t
interest         = Σ interest_t
reservesAccrued += interest × reserveFactorBps / BPS
lastAccrual      = now
```
Interest compounds on each `accrue` call and is linear within one interval. `accrue` runs at the start of every state-changing vault function. Views compute the current index without writing.

Lender rate shown in the UI = `weightedAverageRate × U × (1 - reserveFactor)`, where the weighted average uses debt per tier. It's labeled "Current rate, changes with usage".

## 4. Reel-in

For a lapsed Lease whose escape key is revealed, the reeler picks an asset `a` (not USDG unless USDG is the only collateral left) and a `repayAmount` in USDG. Inside the `reel` circuit, with tension computed in Mode.LIQUIDATION:
```
maxRepay = tensionWad >= fullCloseTensionWad || debtUsd <= dustUsd
           ? debtUsdg
           : debtUsdg × closeFactorBps / BPS
repay    = min(repayAmount, maxRepay)
seizeUsd = repayUsd × (BPS + reelBonusBps(a)) / BPS
seize    = mulDiv(seizeUsd, 10**d(a), price(a))           // rounded down
if seize > balance(a): seize = balance(a); repay = seize × price / (1 + bonus), rounded up
```
A lapsed Lease can be reeled in even if its tension is below 1. In that case `maxRepay` uses the close factor, and the bonus is the penalty for missing the deadline.

Assets with a stale price can't be picked (`StalePrice`). Before any non-USDG asset is taken, the Lease's own USDG repays debt first in the same transaction, with no bonus. If the whole debt is then paid, the transaction stops there, and the reeler neither pays nor receives anything.

The parameter check `(BPS + bonus) × lt < BPS²` makes sure every partial reel-in lowers tension.

## 5. Sessions and parameters

| Session | Mode.ACTION uses | Mode.LIQUIDATION uses |
|---|---|---|
| `OPEN` | `ltvOpen`, `ltOpen` | `ltOpen` |
| `PRE_CLOSE` | `ltvClosed`, `ltClosed` | `ltOpen` |
| `CLOSED`, `now < closedSince + liquidationGraceSeconds` | `ltvClosed`, `ltClosed` | `ltOpen` |
| `CLOSED`, after the grace period | `ltvClosed`, `ltClosed` | `ltClosed` |
| `calendarStale` | as `CLOSED` after grace | as `CLOSED` after grace |

In plain terms: from two hours before the close, an agent can't add risk beyond low tide parameters, and it gets until two hours after the close to pull in before the liquidation threshold tightens too. The session state is a public input to every risk proof.

## 6. Starting parameters

### 6.1 Global
| Parameter | Value |
|---|---|
| `minEquityBps` | 3000 |
| `maxSlippageBps` | 100 |
| `closeFactorBps` | 5000 |
| `fullCloseTensionWad` | 1.05e18 |
| `dustUsd` | 10e18 |
| `liquidationGraceSeconds` | 7200 |
| `staleHaircutBps` | 2000 |
| `preCloseSeconds` | 7200 |
| `epochMoveBps` (Δ) | 300 |

### 6.2 Per asset (same starting values for every MVP Stock Token)
| Parameter | Single stocks | Index ETFs (SPY, QQQ) |
|---|---|---|
| `ltvOpenBps` | 5000 | 6000 |
| `ltvClosedBps` | 3500 | 4500 |
| `ltOpenBps` | 6500 | 7500 |
| `ltClosedBps` | 5000 | 6000 |
| `reelBonusBps` | 800 | 500 |
| `maxExposureUsd` | per the mainnet caps in `docs/18` section 13 | same |

Check against `(BPS + bonus) × lt < BPS²`: 10800 × 6500 = 70.2M < 100M. Passes.

Crypto that trades 24/7 (added 2026-12-14; WETH and cbBTC on mainnet): one profile for every session, because the asset keeps trading while the stock market is closed.

| Parameter | Crypto (24/7) |
|---|---|
| `ltvOpenBps` and `ltvClosedBps` | 3500 |
| `ltOpenBps` and `ltClosedBps` | 5000 |
| `reelBonusBps` | 1000 |
| `maxExposureUsd` | 1,000 USD per Lease, below the 2,500 USD cap in `docs/18` section 13 |
| Feed heartbeat (open and closed) | 90,000 s (Chainlink 86,400 s plus margin) |

Check: 11000 × 5000 = 55M < 100M. Passes. The open limits sit below a single stock's (lt 5000 against 6500) because a crypto asset has no closed hours in which `ltClosed` protects the Line, and weekend liquidity is thinner, hence the larger bonus.

Side effect on every Lease (`docs/18` section 6.2): a new price epoch opens when any listed asset moves Δ. With a 24/7 asset listed, a weekend crypto move opens an epoch, and every Lease with debt must prove health again within `epochGrace` (30 minutes), stock only Leases too. Agents must keep their prover running around the clock or lapse. Lenders get fresher proofs.

### 6.3 Tiers
| Tier | Name | Credit line (dummy and testnet) | Annual premium |
|---|---|---|---|
| 0 | Slack | 0 | 0 |
| 1 | Taut | 1,000 USDG | 400 bps |
| 2 | Braced | 5,000 USDG | 250 bps |
| 3 | Anchored | 25,000 USDG | 150 bps |

Mainnet limits are in `docs/18` section 13.

### 6.4 Rate model
`base = 0.02e18`, `slope1 = 0.08e18`, `kink = 0.80e18`, `slope2 = 1.00e18`, `reserveFactorBps = 1000`.

## 7. Worked example (must be a test vector)

A Lease holds 10 NVDA (18 decimals, price 180 USD) and 500 USDG (6 decimals), owes 900 USDG, session `OPEN`.
- NVDA value = 1800e18, USDG value = 500e18, collateral = 2300e18
- borrowCapacity = 1800 × 0.50 + 500 × 0.95 = 900 + 475 = 1375e18
- liqCapacity = 1800 × 0.65 + 500 × 0.95 = 1170 + 475 = 1645e18
- tension = 900 / 1645 = 0.547112...e18 (rounded up)
- borrowTension = 900 / 1375 = 0.654545...e18
- equity = (2300 - 900) / 2300 = 6086 bps
- θ_proof = 0.97 × 0.95 = 0.9215, so a health proof passes

The session moves to `CLOSED` past the grace period and NVDA drops to 120 USD:
- NVDA value = 1200e18, liqCapacity = 1200 × 0.50 + 475 = 1075e18
- tension = 900 / 1075 = 0.8372e18. Still provable, but the drop opened new price epochs, so the agent must reprove within the grace window.

NVDA drops to 95 USD:
- liqCapacity = 950 × 0.50 + 475 = 950e18, tension = 0.9474e18, above θ_proof. The agent can't prove health without repaying or adding capital. If it does neither before the deadline, the Lease lapses.

After the lapse, NVDA is at 85 USD:
- liqCapacity = 850 × 0.50 + 475 = 900e18, tension = 1.0e18
- The Lease's 500 USDG repays first: debt drops to 400, USDG collateral to 0, liqCapacity = 425e18, tension = 0.941e18. The reeler can then repay up to the close factor (200 USDG) and take NVDA with an 8% bonus.

# 04. Contract specification

Every contract uses the latest stable Solidity 0.8.x, OpenZeppelin v5, `SafeERC20` for every transfer, `ReentrancyGuard` on every external function that changes state and moves tokens, and custom errors instead of revert strings. Nothing is upgradeable. Units and formulas live in `docs/05-risk-math.md`, and this document refers to them by function name.

The Veil contracts (`ShieldedPool`, `LeaseRegistry`, `BatchSettler`, `PriceEpochs`, `LanternRegistry` and the generated verifiers) are specified in `docs/18-zk-privacy.md`. They replace the public `TetherAccount` and `AccountFactory` from earlier drafts. In this document, "account" means a Lease, and calls that used to come from an account now come from `ShieldedPool` on behalf of a Lease.

## 0. Scales and constants

| Name | Value | Meaning |
|---|---|---|
| `WAD` | `1e18` | Price and USD value scale. 1 USD = `1e18`. |
| `RAY` | `1e27` | Interest index scale |
| `BPS` | `10_000` | Basis points |
| `SECONDS_PER_YEAR` | `31_536_000` | For annual rates |
| `MAX_ASSETS` | `32` | USDG plus up to 31 listed Stock Tokens, matching the note's fixed slots (`SLOTS` in `contracts/src/libraries/Slots.sol`, `note.nr` and `notes.ts`) |

## 1. AtreidConfig

Holds roles and pause switches. Inherits `AccessControl`.

**Roles:** `DEFAULT_ADMIN_ROLE`, `GUARDIAN_ROLE`, `CALENDAR_ROLE`, `KEEPER_ROLE`.

**State:**
```
bool public pausedNewLeases;
bool public pausedNewBorrows;
bool public pausedDeposits;
```

**Functions:**
| Function | Who | Effect |
|---|---|---|
| `pause(uint8 flag)` | guardian or admin | Turns one switch on. `flag`: 0 new Leases, 1 new borrows, 2 vault deposits |
| `unpause(uint8 flag)` | admin only | Turns it off |

**Events:** `Paused(uint8 flag, address by)`, `Unpaused(uint8 flag, address by)`.

Other contracts store the `AtreidConfig` address as `immutable` and check roles with `config.hasRole`.

## 2. MarketCalendar

Stores regular session windows as `(openTs, closeTs)` pairs in Unix seconds, UTC.

**State:**
```
struct Window { uint64 openTs; uint64 closeTs; }
Window[] public windows;          // ascending, no overlap
bool public emergencyClosed;
uint64 public emergencyClosedSince;
uint32 public preCloseSeconds;    // admin, default 7200
```

**Functions:**
| Function | Who | Rules |
|---|---|---|
| `addWindows(Window[] calldata ws)` | `CALENDAR_ROLE` | Each window: `openTs < closeTs`, `closeTs - openTs <= 12 hours`, `openTs > windows[last].closeTs`, and `openTs > block.timestamp + 1 hour`. Append only. There's no function to edit or delete a window. |
| `setEmergencyClosed(bool v)` | guardian turns on, admin turns off | While on, the session is always `CLOSED` and `emergencyClosedSince = block.timestamp` |
| `setPreCloseSeconds(uint32 s)` | admin | `1800 <= s <= 14400` |
| `sessionAt(uint64 t) view returns (Session memory)` | anyone | See below |
| `currentSession() view` | anyone | `sessionAt(block.timestamp)` |

```
enum State { OPEN, PRE_CLOSE, CLOSED }
struct Session {
  State state;
  uint64 windowClose;   // when OPEN or PRE_CLOSE
  uint64 nextOpen;      // 0 if unknown
  uint64 closedSince;   // when CLOSED: the last close, or emergencyClosedSince
  bool calendarStale;   // true if t is past the last window's closeTs
}
```

`sessionAt` rules (binary search over `windows`):
1. If `emergencyClosed`: `CLOSED`, `closedSince = emergencyClosedSince`.
2. If `t` falls inside a window `[openTs, closeTs)`: `OPEN`, unless `closeTs - t <= preCloseSeconds`, then `PRE_CLOSE`.
3. Otherwise `CLOSED`. `closedSince` is the `closeTs` of the last window with `closeTs <= t`, or `0` if none.
4. If `t >= windows[last].closeTs` or `windows` is empty: `CLOSED`, `calendarStale = true`.

**Events:** `WindowsAdded(uint256 fromIndex, uint256 count)`, `EmergencyClosed(bool on)`, `PreCloseSecondsSet(uint32 s)`.

## 3. OracleRouter

**Per asset state:**
```
struct FeedConfig {
  address feed;               // AggregatorV3Interface, 0 for USDG without a feed
  uint8 multiplierMode;       // 0 NONE, 1 APPLY
  bytes4 multiplierSelector;  // view function on the token that returns the multiplier
  uint8 multiplierDecimals;
  uint32 heartbeatOpen;       // seconds
  uint32 heartbeatClosed;     // seconds
  bool set;
}
mapping(address asset => FeedConfig) public feeds;
address public immutable usdg;
```

**Functions:**
| Function | Who | Effect |
|---|---|---|
| `setFeed(address asset, FeedConfig cfg)` | admin | Checks that `feed` has code and `latestRoundData` can be called, heartbeats > 0, `heartbeatClosed >= heartbeatOpen` |
| `getPrice(address asset) view returns (uint256 priceWad, bool stale, uint64 updatedAt)` | anyone | Price of one whole token in USD, WAD scale |

`getPrice` rules:
1. If `asset == usdg` and `feed == 0`: `(1e18, false, block.timestamp)`.
2. Call `latestRoundData` inside `try/catch`. On failure, `answer <= 0` or `updatedAt == 0`: `stale = true`, `priceWad = 0`.
3. Normalize: `priceWad = uint256(answer) * 1e18 / 10**feedDecimals`.
4. If `multiplierMode == APPLY`: `staticcall(multiplierSelector)` on the token, `priceWad = priceWad * multiplier / 10**multiplierDecimals`. Failure means `stale = true`.
5. `heartbeat` is `heartbeatOpen` when the session is `OPEN` or `PRE_CLOSE`, and `heartbeatClosed` when `CLOSED`. `stale = block.timestamp - updatedAt > heartbeat`.

The session is read from `MarketCalendar` (an `immutable` address).

**Events:** `FeedSet(address asset, address feed, uint8 multiplierMode, uint32 heartbeatOpen, uint32 heartbeatClosed)`.

## 4. CreditRegistry

**Tiers:** `0 SLACK`, `1 TAUT`, `2 BRACED`, `3 ANCHORED`.

**State:**
```
struct TierConfig { uint128 creditLineUsdg; uint32 premiumBps; }  // in USDG units (USDG decimals)
TierConfig[4] public tiers;
uint8 public maxReachableTier;                           // admin; beta value in docs/18 section 13
mapping(uint256 leaseId => uint8) public tierOf;
struct Pending { uint8 tier; uint64 effectiveAt; uint32 epochDay; }
mapping(uint256 leaseId => Pending) public pending;
uint32 public tierDelay;                                 // default 86400
address public immutable shieldedPool;
```

**Functions:**
| Function | Who | Rules |
|---|---|---|
| `proposeTierFromProof(uint256 leaseId, uint8 tier, uint32 epochDay)` | `ShieldedPool` only, after a valid `tier` proof | `tier == tierOf + 1`, `tier <= maxReachableTier`, Lease has no lapse on record. Sets `pending` with `effectiveAt = now + tierDelay`. |
| `downgrade(uint256 leaseId, uint8 tier)` | `ShieldedPool` (on lapse or reel-in) or guardian | Only lowers. Takes effect at once. |
| `applyTier(uint256 leaseId)` | anyone | If `pending.effectiveAt != 0 && now >= effectiveAt`: apply and clear |
| `vetoTier(uint256 leaseId)` | guardian | Clears pending |
| `setTier(uint8 t, TierConfig c)` | admin | `tiers[0].creditLineUsdg` must be 0. `premiumBps <= 2000`. Credit lines rise with tier. |
| `setTierDelay(uint32 d)` | admin | `3600 <= d <= 7 days` |
| `setMaxReachableTier(uint8 t)` | admin | `t <= 3` |

**Events:** `TierProposed(uint256 leaseId, uint8 from, uint8 to, uint64 effectiveAt, uint32 epochDay)`, `TierApplied(uint256 leaseId, uint8 from, uint8 to)`, `TierVetoed(uint256 leaseId, uint8 to)`, `TierDowngraded(uint256 leaseId, uint8 from, uint8 to)`, `TierConfigSet(uint8 tier, uint128 creditLine, uint32 premiumBps)`.

## 5. RiskEngine

Read and validate only. Holds no funds. Its parameters are public inputs to the Veil circuits, so the circuits and this contract always agree on the numbers.

**State:**
```
struct AssetParams {
  bool enabled;
  uint8 slot;                // fixed note slot, 0 = USDG, 1..31 = stocks (docs/18 section 4)
  uint8 decimals;            // copied from the token when listed
  uint16 ltvOpenBps;  uint16 ltvClosedBps;
  uint16 ltOpenBps;   uint16 ltClosedBps;
  uint16 reelBonusBps;
  uint24 poolFee;            // Uniswap asset/USDG pool fee in use
  uint128 maxExposureUsd;    // cap on this asset's value per Lease, WAD
}
address[] public assets;     // USDG is always index 0
mapping(address => AssetParams) public params;

struct GlobalParams {
  uint16 minEquityBps;            // default 3000
  uint16 maxSlippageBps;          // default 100
  uint16 closeFactorBps;          // default 5000
  uint64 fullCloseTensionWad;     // default 1.05e18
  uint128 dustUsd;                // default 10e18
  uint32 liquidationGraceSeconds; // default 7200
  uint16 staleHaircutBps;         // default 2000
}
GlobalParams public g;
```

**Admin functions:** `listAsset(address asset, AssetParams p)`, `updateAsset(address asset, AssetParams p)`, `setGlobal(GlobalParams p)`. Checks: `ltvClosed <= ltvOpen < ltOpen < BPS`, `ltvClosed < ltClosed <= ltOpen`, `ltv <= lt - 500`, `reelBonusBps <= 1500`, `(BPS + reelBonusBps) * ltOpen < BPS * BPS` (so a reel-in improves tension), `assets.length <= MAX_ASSETS`. USDG is listed with `ltv = lt = 9500` and bonus 0, and can't be disabled. Disabling an asset (`enabled = false`) gives it zero borrowing value but keeps it in liquidation capacity under closed parameters, and reelers can still take it.

**View functions (formulas in `docs/05`):**
```
function paramsHash() view returns (bytes32)    // Poseidon2 hash of every parameter the circuits use
function sessionParams(State s) view returns (...)  // ltv and lt per slot for the given session
```

`paramsHash` is a public input to every risk-checking proof. Layout: 7 global fields, then `MAX_ASSETS` slots of 9 fields (asset, enabled, decimals, ltvOpen, ltvClosed, ltOpen, ltClosed, reelBonus, maxExposureUsd). It is hashed in two levels, Poseidon2(7 globals, then Poseidon2 of each slot's 9 fields), and each slot hash is stored, so a listing or update hashes one slot and keeps every admin transaction well under 16,777,216 gas. Empty slots hash 9 zeros. If a parameter changes, old proofs stop verifying, and agents simply reprove.

## 6. AnchorVault

`ERC4626` over USDG, name `Atreid Anchor USDG`, symbol `aUSDG`, `_decimalsOffset() = 6`.

**State:**
```
struct RateModel { uint64 baseWad; uint64 slope1Wad; uint64 slope2Wad; uint64 kinkWad; } // annual
RateModel public rate;
uint16 public reserveFactorBps;              // default 1000
uint256 public depositCap;                   // USDG units
uint256 public perLenderCap;                 // USDG units, applies to public deposits and per shielded deposit
uint256 public reservesAccrued;              // USDG owed to the InsuranceFund, not yet skimmed
uint64 public lastAccrual;
uint256[4] public tierIndexRay;              // start at RAY
uint256[4] public tierScaledTotal;
mapping(uint256 leaseId => uint256) public scaledDebt;
mapping(uint256 leaseId => uint8) public debtTier;
address public immutable shieldedPool;
address public immutable insuranceFund;
```

**Functions:**
| Function | Who | Rules |
|---|---|---|
| ERC-4626 `deposit`, `mint`, `withdraw`, `redeem` | anyone | `accrue()` first. `maxDeposit` is 0 when `pausedDeposits`, otherwise `depositCap - totalAssets` (never negative). `maxWithdraw` is limited by `idle()`. |
| `totalAssets()` | view | `idle + totalDebt() - reservesAccrued`, where `idle = USDG.balanceOf(this)` |
| `idle()` | view | `USDG.balanceOf(this) - reservesAccrued` (never negative) |
| `totalDebt()` | view | Sum of `tierScaledTotal[t] * currentIndex(t) / RAY` |
| `debtOf(uint256 leaseId)` | view | `scaledDebt * currentIndex(debtTier) / RAY`, rounded up |
| `accrue()` | anyone | Formula in `docs/05` section 3 |
| `borrow(uint256 leaseId, uint256 amount)` | `ShieldedPool` only | `accrue`, `syncTier(leaseId)`, add debt, send USDG to the pool. `amount <= idle()` |
| `repay(uint256 leaseId, uint256 amount) returns (uint256 repaid)` | `ShieldedPool` only | `accrue`, `syncTier`, `repaid = min(amount, debtOf)`, pull USDG from the pool |
| `syncTier(uint256 leaseId)` | anyone | If `debtTier != registry.tierOf(leaseId)`: move the debt to the new tier's pool without changing the amount |
| `writeOff(uint256 leaseId)` | `ShieldedPool` only, after a reel-in leaves only dust | Clear the debt. Ask `InsuranceFund.cover(min(debt, fundBalance))`. Whatever is left is a lender loss. |
| `skimReserves()` | anyone | Send `min(reservesAccrued, USDG.balanceOf)` to the InsuranceFund |
| `setRateModel`, `setReserveFactor`, `setDepositCap`, `setPerLenderCap` | admin | `reserveFactorBps <= 3000`, `kinkWad <= 0.95e18`, max rate at 100% utilization <= 200% a year |

**Events:** `Accrued(uint256 interest, uint256 toReserves, uint256[4] indices)`, `Borrowed(uint256 leaseId, uint256 amount, uint8 tier)`, `Repaid(uint256 leaseId, uint256 amount)`, `TierSynced(uint256 leaseId, uint8 from, uint8 to)`, `WrittenOff(uint256 leaseId, uint256 debt, uint256 coveredByFund, uint256 lenderLoss)`, `ReservesSkimmed(uint256 amount)`, plus the standard ERC-4626 events.

## 7. InsuranceFund

Holds USDG. Anyone can add to it with a plain transfer. The only way out:
```
function cover(uint256 amount) external returns (uint256 paid)  // AnchorVault only
```
`paid = min(amount, balance)`, sent to the vault. There's no other withdrawal function, admin included.

**Events:** `Covered(uint256 requested, uint256 paid)`.

## 8. ShieldedPool, LeaseRegistry, BatchSettler, PriceEpochs, LanternRegistry

Specified in `docs/18-zk-privacy.md` sections 4 to 10. The rules from the old public account carry over in this form:

- Funds can only leave the pool to the vault (repay), to the adapter (batch swap, inside the same transaction), to the Lease's registered owner address (withdraw), to a reeler (reel-in), or to a lender's chosen address (unshield).
- An operator can't withdraw, change the operator, or act after a Cut.
- A frozen Lease can only repay, prove health and, with zero debt, withdraw.
- Retiring a Lease needs zero debt and sends every balance to the owner.

## 9. UniswapV3Adapter

```
function swapExactIn(address tokenIn, address tokenOut, uint24 fee, uint256 amountIn, uint256 minOut, address recipient) returns (uint256 out)
```
Only `BatchSettler` can call it. Pull `amountIn` from the caller, `forceApprove(router, amountIn)`, call `exactInputSingle` with `recipient`, `deadline = block.timestamp`, `sqrtPriceLimitX96 = 0`, then `forceApprove(router, 0)`. `fee` must equal `risk.params(asset).poolFee` for the non-USDG asset in the pair. The router interface (SwapRouter or SwapRouter02, whose structs differ) comes from the real deployment on the chain and goes in `DECISIONS.md`. If Uniswap v3 isn't there but v4 is, build a `UniswapV4Adapter` with the same function interface and record the decision.

## 10. Errors (minimum list)

`NotOwner`, `NotOperator`, `NotPool`, `NotSettler`, `NotGuardian`, `NotAdmin`, `NotCalendar`, `NotKeeper`, `Paused(uint8 flag)`, `LeaseFrozen`, `LeaseRetired`, `LeaseLapsed`, `LeaseNotLapsed`, `AssetNotListed(address)`, `AssetDisabled(address)`, `PairNotAllowed(address,address)`, `StalePrice(address)`, `SlippageTooHigh(uint256 got, uint256 minValue)`, `InvalidProof(bytes32 circuit)`, `UnknownRoot(bytes32)`, `NullifierUsed(bytes32)`, `ParamsMismatch`, `EpochMismatch(uint64)`, `CreditLineExceeded(uint256 debt, uint256 line)`, `TierTooLow`, `BatchOpen(uint64)`, `BatchClosed(uint64)`, `BatchCapExceeded`, `EscapeNotRevealed`, `BadDecryptionShare`, `RepayTooLarge(uint256 max)`, `SeizeTooSmall(uint256 got, uint256 min)`, `InsufficientLiquidity(uint256 idle)`, `HasDebt`, `NotBadDebt`, `InvalidParams`, `CalendarOrder`.

## 11. Invariants that must be tested (see `docs/12`)

| Code | Invariant |
|---|---|
| I1 | No sequence of operator calls moves tokens out of the pool to any address other than the vault, the adapter (temporarily, inside one settle), the Lease owner, a reeler who repaid, or an unshielding lender. |
| I2 | `vault.totalAssets() >= 0` and `idle() + totalDebt() >= reservesAccrued` in every state. |
| I3 | The sum of `debtOf` across all Leases equals `totalDebt()` within `number of Leases` wei. |
| I4 | After a successful `borrow`, the proven tension is `<= θ_proof` and `debt <= creditLine`. |
| I5 | A successful reel-in never raises a Lease's tension unless the whole debt is paid. |
| I6 | A cut operator can't trade or borrow. |
| I7 | Admin, guardian, keeper, calendar keeper and Lantern members can't reduce pool or vault balances, except through the documented paths (writeOff moves no tokens). |
| I8 | `InsuranceFund` only ever sends tokens to the vault. |
| I9 | Every settled batch respects the oracle slippage limit. |
| I10 | Rounding always favors the vault: debt rounds up, shares round per ERC-4626. |
| I11 | For every asset, the pool's token balance is at least the sum of all unspent notes plus pending batch amounts (`docs/18` section 14). |

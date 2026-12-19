// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {OracleRouter} from "../OracleRouter.sol";
import {MarketCalendar} from "../MarketCalendar.sol";
import {AtreidConfig} from "../AtreidConfig.sol";

/// Testnet add-on ("Perps", shown as Tide Hedge). Perpetual long and short positions on listed Stock Tokens,
/// priced by the same OracleRouter as the core, with a USDG pool of liquidity providers on the other side.
/// Its main use is a hedge an owner opens before low tide and holds through the market close.
///
/// Prices: positions open, close and get liquidated only while the market session is open (OPEN or PRE_CLOSE),
/// the calendar is current and the feed is fresh. While the market is closed the oracle price is the last
/// close, so nobody may trade against it: positions are held through low tide and marked at the first fresh
/// price after the open. Provider deposits and withdrawals that need a price follow the same rule.
///
/// Solvency: each position's profit is capped at profitCapBps of its margin, and that cap is reserved out of
/// the pool when the position opens. Providers can never withdraw reserved USDG, so the pool can always pay
/// every open position its largest possible profit. A position's loss is limited to its margin; a gap through
/// zero equity is the pool's gain, never a debt.
///
/// Costs: an open and a close fee (to the pool), a spread around the oracle price, and a carry fee on the
/// entry notional by time held (to the pool). There is no funding rate between longs and shorts.
///
/// Provider shares are internal and priced on the pool's value with a virtual offset. Withdrawals value the
/// pool as if traders' open gains were paid and their open losses were not; deposits as if open losses were
/// collected up to the margins held. Both choices favor the providers who stay.
///
/// There is no owner, no admin function and no upgrade path. USDG can only go to a trader (their equity), a
/// liquidator (a capped fee) or a provider (their share of the pool). It does not change any core contract.
contract TideHedge is ReentrancyGuard {
    using SafeERC20 for IERC20;
    using SafeCast for uint256;

    uint256 internal constant WAD = 1e18;
    uint256 internal constant BPS = 10_000;
    uint256 internal constant YEAR = 365 days;
    /// USD at 18 decimals to USDG at 6.
    uint256 internal constant TO_USDG = 1e12;
    uint256 internal constant VIRTUAL_SHARES = 1e6;
    uint256 internal constant VIRTUAL_ASSETS = 1;
    uint256 public constant MIN_NOTIONAL = 1e6; // 1 USDG
    uint256 public constant MAX_ASSETS = 8;

    struct Params {
        uint8 maxLeverage; // notional at most this many times the margin after fees
        uint16 feeBps; // open and close fee on notional
        uint16 spreadBps; // against the trader around the oracle price
        uint16 carryBps; // yearly carry on entry notional
        uint16 maintBps; // equity under this share of notional can be liquidated
        uint16 liqFeeBps; // liquidator fee on notional, capped by the equity left
        uint32 profitCapBps; // most profit per position, in basis points of its margin
        uint16 maxOiBps; // open interest per asset and side, in basis points of the pool
        uint256 lpCap; // most USDG the pool may hold, 6 decimals
    }

    struct Position {
        uint256 size; // asset units, 18 decimals
        uint256 entryNotional; // USD, 18 decimals
        uint256 margin; // USDG after the open fee
        uint256 reserve; // USDG reserved for this position's capped profit
        uint64 openedAt;
        bool long;
    }

    struct Side {
        uint256 size;
        uint256 entryNotional; // USD, 18 decimals
    }

    OracleRouter public immutable oracle;
    MarketCalendar public immutable calendar;
    AtreidConfig public immutable config;
    IERC20 public immutable usdg;

    uint8 public immutable maxLeverage;
    uint16 public immutable feeBps;
    uint16 public immutable spreadBps;
    uint16 public immutable carryBps;
    uint16 public immutable maintBps;
    uint16 public immutable liqFeeBps;
    uint32 public immutable profitCapBps;
    uint16 public immutable maxOiBps;
    uint256 public immutable lpCap;

    address[] internal _assets;
    mapping(address asset => bool) public listed;
    mapping(address trader => mapping(address asset => Position)) internal _pos;
    mapping(address asset => Side) public longs;
    mapping(address asset => Side) public shorts;

    /// Margins held for open positions; not pool money.
    uint256 public totalMargin;
    /// USDG set aside for the capped profit of open positions.
    uint256 public totalReserved;
    uint256 public totalLpShares;
    mapping(address provider => uint256) internal _lpShares;

    event Opened(
        address indexed trader,
        address indexed asset,
        bool long,
        uint256 size,
        uint256 entryPrice,
        uint256 margin,
        uint256 fee
    );
    event MarginAdded(address indexed trader, address indexed asset, uint256 amount);
    event Closed(
        address indexed trader,
        address indexed asset,
        uint256 exitPrice,
        int256 pnl,
        uint256 carry,
        uint256 fee,
        uint256 payout
    );
    event Liquidated(
        address indexed trader,
        address indexed asset,
        address indexed liquidator,
        uint256 exitPrice,
        int256 equity,
        uint256 fee
    );
    event LpDeposited(address indexed provider, uint256 assets, uint256 shares);
    event LpWithdrawn(address indexed provider, uint256 assets, uint256 shares, address receiver);

    error InvalidParams();
    error ZeroAmount();
    error NotListed(address asset);
    error MarketClosed();
    error PriceStale(address asset);
    error PositionExists();
    error NoPosition();
    error NotionalTooSmall(uint256 notional);
    error FeeAboveMargin();
    error OverLeverage(uint256 notional, uint256 maxNotional);
    error PoolTooSmall(uint256 free, uint256 needed);
    error OpenInterestCap(uint256 after_, uint256 cap);
    error NotLiquidatable(int256 equity, uint256 maintenance);
    error LpCapExceeded(uint256 value, uint256 cap);
    error ZeroShares();
    error ZeroAssets();
    error ZeroReceiver();
    error InsufficientShares(uint256 have, uint256 want);
    error InsufficientFree(uint256 free);
    error Paused();

    constructor(OracleRouter oracle_, address[] memory assets_, Params memory p) {
        if (address(oracle_) == address(0)) revert InvalidParams();
        if (assets_.length == 0 || assets_.length > MAX_ASSETS) revert InvalidParams();
        if (p.maxLeverage == 0 || p.maxLeverage > 10 || p.feeBps > 100 || p.spreadBps > 100 || p.carryBps > 5000) {
            revert InvalidParams();
        }
        // Maintenance must sit under the initial margin, and the liquidator fee inside the maintenance band.
        if (p.maintBps < 100 || uint256(p.maintBps) * p.maxLeverage >= BPS || p.liqFeeBps > p.maintBps) {
            revert InvalidParams();
        }
        if (p.profitCapBps == 0 || p.profitCapBps > 100_000 || p.maxOiBps == 0 || p.maxOiBps > BPS || p.lpCap == 0) {
            revert InvalidParams();
        }
        oracle = oracle_;
        calendar = oracle_.calendar();
        config = oracle_.config();
        usdg = IERC20(oracle_.usdg());
        for (uint256 i; i < assets_.length; ++i) {
            address a = assets_[i];
            if (a == address(0) || a == address(usdg) || listed[a]) revert InvalidParams();
            oracle_.getPrice(a); // reverts when the asset has no feed in the core oracle
            listed[a] = true;
            _assets.push(a);
        }
        maxLeverage = p.maxLeverage;
        feeBps = p.feeBps;
        spreadBps = p.spreadBps;
        carryBps = p.carryBps;
        maintBps = p.maintBps;
        liqFeeBps = p.liqFeeBps;
        profitCapBps = p.profitCapBps;
        maxOiBps = p.maxOiBps;
        lpCap = p.lpCap;
    }

    // ---------- traders ----------

    /// Opens a position. `margin` is pulled in full; the open fee comes out of it.
    function open(address asset, bool long, uint256 margin, uint256 size) external nonReentrant {
        if (config.pausedNewBorrows()) revert Paused();
        if (!listed[asset]) revert NotListed(asset);
        if (margin == 0 || size == 0) revert ZeroAmount();
        Position storage pos = _pos[msg.sender][asset];
        if (pos.size != 0) revert PositionExists();

        uint256 p = _freshPrice(asset);
        uint256 entry = long ? Math.mulDiv(p, BPS + spreadBps, BPS) : Math.mulDiv(p, BPS - spreadBps, BPS);
        uint256 notional = Math.mulDiv(size, entry, WAD);
        uint256 notionalU = notional / TO_USDG;
        if (notionalU < MIN_NOTIONAL) revert NotionalTooSmall(notionalU);
        uint256 fee = Math.mulDiv(notionalU, feeBps, BPS, Math.Rounding.Ceil);
        if (fee >= margin) revert FeeAboveMargin();
        uint256 net = margin - fee;
        if (notionalU > net * maxLeverage) revert OverLeverage(notionalU, net * maxLeverage);
        uint256 reserve = Math.mulDiv(net, profitCapBps, BPS);

        // Pool after this open: it gains the fee and reserves the position's largest profit.
        uint256 poolAfter = _poolAssets() + fee;
        uint256 free = poolAfter > totalReserved ? poolAfter - totalReserved : 0;
        if (free < reserve) revert PoolTooSmall(free, reserve);
        Side storage side = long ? longs[asset] : shorts[asset];
        uint256 oiAfter = side.entryNotional + notional;
        uint256 oiCap = Math.mulDiv(poolAfter * TO_USDG, maxOiBps, BPS);
        if (oiAfter > oiCap) revert OpenInterestCap(oiAfter, oiCap);

        usdg.safeTransferFrom(msg.sender, address(this), margin);
        totalMargin += net;
        totalReserved += reserve;
        side.size += size;
        side.entryNotional += notional;
        _pos[msg.sender][asset] = Position(size, notional, net, reserve, uint64(block.timestamp), long);
        emit Opened(msg.sender, asset, long, size, entry, net, fee);
    }

    /// Adds margin to an open position at any time, market open or not. It lowers liquidation risk; the profit
    /// cap stays where it was set at open.
    function addMargin(address asset, uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        Position storage pos = _pos[msg.sender][asset];
        if (pos.size == 0) revert NoPosition();
        usdg.safeTransferFrom(msg.sender, address(this), amount);
        pos.margin += amount;
        totalMargin += amount;
        emit MarginAdded(msg.sender, asset, amount);
    }

    /// Closes the caller's position at the fresh oracle price and pays out its equity, if any.
    function close(address asset) external nonReentrant returns (uint256 payout) {
        Position memory pos = _pos[msg.sender][asset];
        if (pos.size == 0) revert NoPosition();
        uint256 p = _freshPrice(asset);
        (int256 pnl, uint256 carry, uint256 fee, int256 equity,, uint256 exit) = _value(pos, p);
        payout = equity > 0 ? uint256(equity) : 0;
        _remove(msg.sender, asset, pos);
        if (payout != 0) usdg.safeTransfer(msg.sender, payout);
        emit Closed(msg.sender, asset, exit, pnl, carry, fee, payout);
    }

    /// Anyone, while the price is fresh, once a position's equity is under its maintenance margin. The
    /// liquidator gets a fee capped by the equity left; the rest of the equity stays in the pool.
    function liquidate(address trader, address asset) external nonReentrant returns (uint256 fee) {
        Position memory pos = _pos[trader][asset];
        if (pos.size == 0) revert NoPosition();
        uint256 p = _freshPrice(asset);
        (,,, int256 equity, uint256 maint, uint256 exit) = _value(pos, p);
        if (equity >= maint.toInt256()) revert NotLiquidatable(equity, maint);
        if (equity > 0) {
            uint256 baseU = Math.min(Math.mulDiv(pos.size, exit, WAD), pos.entryNotional) / TO_USDG;
            fee = Math.min(uint256(equity), Math.mulDiv(baseU, liqFeeBps, BPS));
        }
        _remove(trader, asset, pos);
        if (fee != 0) usdg.safeTransfer(msg.sender, fee);
        emit Liquidated(trader, asset, msg.sender, exit, equity, fee);
    }

    // ---------- providers ----------

    function deposit(uint256 assets) external nonReentrant returns (uint256 shares) {
        if (config.pausedDeposits()) revert Paused();
        if (assets == 0) revert ZeroAmount();
        uint256 value = _lpValue(true, true);
        if (value + assets > lpCap) revert LpCapExceeded(value + assets, lpCap);
        shares = Math.mulDiv(assets, totalLpShares + VIRTUAL_SHARES, value + VIRTUAL_ASSETS);
        if (shares == 0) revert ZeroShares();
        usdg.safeTransferFrom(msg.sender, address(this), assets);
        totalLpShares += shares;
        _lpShares[msg.sender] += shares;
        emit LpDeposited(msg.sender, assets, shares);
    }

    /// Pays the shares' value, which can never touch margins or reserved USDG.
    function withdraw(uint256 shares, address receiver) external nonReentrant returns (uint256 assets) {
        if (shares == 0) revert ZeroAmount();
        if (receiver == address(0)) revert ZeroReceiver();
        uint256 have = _lpShares[msg.sender];
        if (shares > have) revert InsufficientShares(have, shares);
        uint256 value = _lpValue(false, true);
        assets = Math.mulDiv(shares, value + VIRTUAL_ASSETS, totalLpShares + VIRTUAL_SHARES);
        if (assets == 0) revert ZeroAssets();
        uint256 free = freeLiquidity();
        if (assets > free) revert InsufficientFree(free);
        _lpShares[msg.sender] = have - shares;
        totalLpShares -= shares;
        usdg.safeTransfer(receiver, assets);
        emit LpWithdrawn(msg.sender, assets, shares, receiver);
    }

    // ---------- views ----------

    function assets() external view returns (address[] memory) {
        return _assets;
    }

    function position(address trader, address asset) external view returns (Position memory) {
        return _pos[trader][asset];
    }

    /// A position's value at the oracle price now, fresh or not (for display): equity, maintenance margin,
    /// whether it could be liquidated if the price were fresh, and whether the price is fresh.
    function positionValue(address trader, address asset)
        external
        view
        returns (int256 pnl, uint256 carry, int256 equity, uint256 maintenance, bool underMaintenance, bool fresh)
    {
        Position memory pos = _pos[trader][asset];
        if (pos.size == 0) return (0, 0, 0, 0, false, false);
        (uint256 p, bool ok) = _priceView(asset);
        uint256 fee;
        (pnl, carry, fee, equity, maintenance,) = _value(pos, p);
        underMaintenance = equity < maintenance.toInt256();
        fresh = ok && tradable();
    }

    /// USDG in the pool, without trader margins.
    function poolAssets() external view returns (uint256) {
        return _poolAssets();
    }

    /// Pool USDG not reserved for open positions: the most providers can take out now.
    function freeLiquidity() public view returns (uint256) {
        uint256 a = _poolAssets();
        return a > totalReserved ? a - totalReserved : 0;
    }

    function lpSharesOf(address provider) external view returns (uint256) {
        return _lpShares[provider];
    }

    /// A provider's value at the withdrawal valuation, using the oracle price even when it is not fresh.
    function lpBalanceOf(address provider) external view returns (uint256) {
        return Math.mulDiv(_lpShares[provider], _lpValue(false, false) + VIRTUAL_ASSETS, totalLpShares + VIRTUAL_SHARES);
    }

    /// Pool value at the withdrawal valuation (display; uses the oracle price even when it is not fresh).
    function lpValue() external view returns (uint256) {
        return _lpValue(false, false);
    }

    /// True while positions may open, close or be liquidated (price freshness is checked per asset).
    function tradable() public view returns (bool) {
        MarketCalendar.Session memory s = calendar.currentSession();
        return !s.calendarStale && s.state != MarketCalendar.State.CLOSED && !calendar.emergencyClosed();
    }

    // ---------- internal ----------

    function _poolAssets() internal view returns (uint256) {
        return usdg.balanceOf(address(this)) - totalMargin;
    }

    function _freshPrice(address asset) internal view returns (uint256 p) {
        if (!tradable()) revert MarketClosed();
        bool stale;
        (p, stale,) = oracle.getPrice(asset);
        if (stale || p == 0) revert PriceStale(asset);
    }

    function _priceView(address asset) internal view returns (uint256 p, bool fresh) {
        bool stale;
        (p, stale,) = oracle.getPrice(asset);
        fresh = !stale && p != 0;
    }

    /// Value of a position at oracle price p: capped pnl, carry and close fee (USDG), equity, maintenance
    /// margin and the exit price after the spread.
    function _value(Position memory pos, uint256 p)
        internal
        view
        returns (int256 pnl, uint256 carry, uint256 fee, int256 equity, uint256 maint, uint256 exit)
    {
        exit = pos.long ? Math.mulDiv(p, BPS - spreadBps, BPS) : Math.mulDiv(p, BPS + spreadBps, BPS);
        uint256 exitNotional = Math.mulDiv(pos.size, exit, WAD);
        // Gains round down and losses round up, both in the pool's favor.
        if (pos.long == (exitNotional >= pos.entryNotional)) {
            uint256 gain = (pos.long ? exitNotional - pos.entryNotional : pos.entryNotional - exitNotional) / TO_USDG;
            pnl = Math.min(gain, pos.reserve).toInt256();
        } else {
            uint256 loss = pos.long ? pos.entryNotional - exitNotional : exitNotional - pos.entryNotional;
            pnl = -Math.ceilDiv(loss, TO_USDG).toInt256();
        }
        uint256 held = block.timestamp - pos.openedAt;
        carry = Math.mulDiv(pos.entryNotional / TO_USDG, uint256(carryBps) * held, YEAR * BPS, Math.Rounding.Ceil);
        uint256 exitU = exitNotional / TO_USDG;
        fee = Math.mulDiv(exitU, feeBps, BPS, Math.Rounding.Ceil);
        // Maintenance on the smaller of entry and exit notional: a position in profit (whose gain is capped)
        // never becomes liquidatable just because a large move raised its notional; only carry or a loss can
        // push it under.
        uint256 baseU = Math.min(exitNotional, pos.entryNotional) / TO_USDG;
        maint = Math.mulDiv(baseU, maintBps, BPS, Math.Rounding.Ceil);
        equity = pos.margin.toInt256() + pnl - carry.toInt256() - fee.toInt256();
    }

    function _remove(address trader, address asset, Position memory pos) internal {
        Side storage side = pos.long ? longs[asset] : shorts[asset];
        side.size -= pos.size;
        side.entryNotional -= pos.entryNotional;
        totalMargin -= pos.margin;
        totalReserved -= pos.reserve;
        delete _pos[trader][asset];
    }

    /// Pool value for providers. Needs a price only for assets with open interest; with `strict`, those
    /// prices must be fresh, so deposits and withdrawals that depend on them wait for the market to open.
    function _lpValue(bool forDeposit, bool strict) internal view returns (uint256) {
        uint256 base = _poolAssets();
        int256 net; // traders' open pnl in USD, 18 decimals, before caps and fees
        for (uint256 i; i < _assets.length; ++i) {
            address a = _assets[i];
            Side memory l = longs[a];
            Side memory s = shorts[a];
            if (l.size == 0 && s.size == 0) continue;
            uint256 p;
            if (strict) {
                p = _freshPrice(a);
            } else {
                (p,) = _priceView(a);
            }
            net += Math.mulDiv(l.size, p, WAD).toInt256() - l.entryNotional.toInt256();
            net += s.entryNotional.toInt256() - Math.mulDiv(s.size, p, WAD).toInt256();
        }
        if (net > 0) {
            uint256 owed = Math.ceilDiv(uint256(net), TO_USDG);
            if (forDeposit) return base;
            return base > owed ? base - owed : 0;
        }
        if (!forDeposit) return base;
        return base + Math.min(uint256(-net) / TO_USDG, totalMargin);
    }
}

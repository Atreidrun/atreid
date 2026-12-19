// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {AddonBase} from "./AddonBase.t.sol";
import {TideHedge} from "../../src/addons/TideHedge.sol";
import {OracleRouter} from "../../src/OracleRouter.sol";
import {Errors} from "../../src/libraries/Errors.sol";
import {MockERC20} from "../mocks/Mocks.sol";

contract TideHedgeTest is AddonBase {
    TideHedge th;
    address lp = makeAddr("lp");
    address lp2 = makeAddr("lp2");
    address trader = makeAddr("trader");
    address trader2 = makeAddr("trader2");
    address liquidator = makeAddr("liquidator");

    function _params() internal pure returns (TideHedge.Params memory p) {
        p = TideHedge.Params({
            maxLeverage: 5,
            feeBps: 10,
            spreadBps: 10,
            carryBps: 1000,
            maintBps: 500,
            liqFeeBps: 100,
            profitCapBps: 30_000,
            maxOiBps: 5000,
            lpCap: 100_000e6
        });
    }

    function setUp() public override {
        super.setUp();
        address[] memory a = new address[](1);
        a[0] = address(nvda);
        th = new TideHedge(oracle, a, _params());
    }

    function _price(uint256 usd8) internal {
        nvdaFeed.set(int256(usd8), vm.getBlockTimestamp());
    }

    function _lp(address who, uint256 amt) internal returns (uint256 shares) {
        _mintApprove(who, address(th), amt);
        vm.prank(who);
        shares = th.deposit(amt);
    }

    function _open(address who, bool long, uint256 margin, uint256 size) internal {
        _mintApprove(who, address(th), margin);
        vm.prank(who);
        th.open(address(nvda), long, margin, size);
    }

    function _close(address who) internal returns (uint256 payout) {
        vm.prank(who);
        payout = th.close(address(nvda));
    }

    function _checkSolvent() internal view {
        assertGe(th.poolAssets(), th.totalReserved(), "reserved above pool");
        assertEq(usdg.balanceOf(address(th)), th.poolAssets() + th.totalMargin(), "balance split");
    }

    /// Market open with 1,000 USDG of liquidity and NVDA at 180.
    function _ready() internal {
        _openMarket(5);
        _price(180e8);
        _lp(lp, 1_000e6);
    }

    // ---------- constructor ----------

    function test_constructorRejects() public {
        address[] memory a = new address[](1);
        a[0] = address(new MockERC20("X", "X", 18));
        vm.expectRevert(abi.encodeWithSelector(Errors.AssetNotListed.selector, a[0]));
        new TideHedge(oracle, a, _params());
        a[0] = address(nvda);
        TideHedge.Params memory p = _params();
        p.maxLeverage = 11;
        vm.expectRevert(TideHedge.InvalidParams.selector);
        new TideHedge(oracle, a, p);
        p = _params();
        p.maintBps = 2000; // 20% x 5 = 100%: maintenance would equal the initial margin
        vm.expectRevert(TideHedge.InvalidParams.selector);
        new TideHedge(oracle, a, p);
        p = _params();
        p.liqFeeBps = 600;
        vm.expectRevert(TideHedge.InvalidParams.selector);
        new TideHedge(oracle, a, p);
        address[] memory none = new address[](0);
        vm.expectRevert(TideHedge.InvalidParams.selector);
        new TideHedge(oracle, none, _params());
        vm.expectRevert(TideHedge.InvalidParams.selector);
        new TideHedge(OracleRouter(address(0)), a, _params());
    }

    // ---------- providers ----------

    function test_providersMoveFreelyWithNoOpenInterest() public {
        // The calendar has no windows yet (closed), but nothing needs a price.
        uint256 s = _lp(lp, 500e6);
        assertEq(s, 500e6 * 1e6);
        vm.prank(lp);
        assertEq(th.withdraw(s / 2, lp), 250e6);
        assertEq(th.freeLiquidity(), 250e6);
    }

    function test_reservedLiquidityCannotBeWithdrawn() public {
        _ready();
        _open(trader, true, 100e6, 2.5e18);
        uint256 free = th.freeLiquidity();
        assertEq(free, th.poolAssets() - th.totalReserved());
        uint256 shares = th.lpSharesOf(lp);
        vm.expectRevert(abi.encodeWithSelector(TideHedge.InsufficientFree.selector, free));
        vm.prank(lp);
        th.withdraw(shares, lp);
        _checkSolvent();
    }

    function test_providerValueFollowsOpenPnl() public {
        _ready();
        _open(trader, true, 100e6, 2.5e18);
        uint256 v0 = th.lpValue();
        _price(200e8); // trader gains about 50 USDG
        uint256 v1 = th.lpValue();
        assertApproxEqAbs(v0 - v1, 50e6, 1e6);
        // A new provider pays at the deposit valuation, which ignores the trader's gain: never less than fair.
        _lp(lp2, 100e6);
        assertLe(th.lpBalanceOf(lp2), 100e6);
    }

    function test_providerMovesWaitForTheMarketWhenPositionsAreOpen() public {
        _ready();
        _open(trader, false, 100e6, 1e18);
        vm.warp(vm.getBlockTimestamp() + 7 hours); // past the window close: low tide
        assertFalse(th.tradable());
        _mintApprove(lp2, address(th), 10e6);
        vm.expectRevert(TideHedge.MarketClosed.selector);
        vm.prank(lp2);
        th.deposit(10e6);
        vm.expectRevert(TideHedge.MarketClosed.selector);
        vm.prank(lp);
        th.withdraw(1e6, lp);
    }

    // ---------- traders ----------

    function test_openLongChargesFeeAndReserves() public {
        _ready();
        uint256 pool0 = th.poolAssets();
        _open(trader, true, 100e6, 2.5e18);
        TideHedge.Position memory p = th.position(trader, address(nvda));
        // entry 180 x 1.001 = 180.18; notional 450.45; fee 0.45045
        assertEq(p.entryNotional, 450.45e18);
        assertEq(p.margin, 100e6 - 450_450);
        assertEq(p.reserve, (100e6 - 450_450) * 3);
        assertEq(th.poolAssets() - pool0, 450_450);
        assertEq(th.totalReserved(), p.reserve);
        (uint256 ls, uint256 ln) = th.longs(address(nvda));
        assertEq(ls, 2.5e18);
        assertEq(ln, 450.45e18);
        _checkSolvent();
    }

    function test_openRules() public {
        _ready();
        _mintApprove(trader, address(th), 1_000e6);
        vm.startPrank(trader);
        vm.expectRevert(abi.encodeWithSelector(TideHedge.NotListed.selector, address(usdg)));
        th.open(address(usdg), true, 10e6, 1e18);
        vm.expectRevert(TideHedge.ZeroAmount.selector);
        th.open(address(nvda), true, 0, 1e18);
        vm.expectRevert(abi.encodeWithSelector(TideHedge.NotionalTooSmall.selector, 900_900));
        th.open(address(nvda), true, 10e6, 0.005e18);
        // 10x on 5x max
        vm.expectRevert();
        th.open(address(nvda), true, 100e6, 5.6e18);
        vm.stopPrank();
        _open(trader, true, 100e6, 1e18);
        _mintApprove(trader, address(th), 100e6);
        vm.expectRevert(TideHedge.PositionExists.selector);
        vm.prank(trader);
        th.open(address(nvda), false, 100e6, 1e18);
        vm.prank(guardian);
        config.pause(1);
        _mintApprove(trader2, address(th), 100e6);
        vm.expectRevert(TideHedge.Paused.selector);
        vm.prank(trader2);
        th.open(address(nvda), true, 100e6, 1e18);
    }

    function test_openInterestAndPoolLimits() public {
        _openMarket(5);
        _price(180e8);
        _lp(lp, 100e6);
        // Reserve 3x margin: a 50 USDG margin needs about 150 free.
        _mintApprove(trader, address(th), 50e6);
        vm.expectRevert();
        vm.prank(trader);
        th.open(address(nvda), true, 50e6, 0.2e18);
        // Open interest cap: half the pool per side (about 50 USD here).
        _mintApprove(trader2, address(th), 20e6);
        vm.expectRevert();
        vm.prank(trader2);
        th.open(address(nvda), true, 20e6, 0.3e18);
        _open(trader2, true, 20e6, 0.25e18);
        _checkSolvent();
    }

    function test_closeWithGainPaysEquity() public {
        _ready();
        _open(trader, true, 100e6, 2.5e18);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        _price(200e8);
        (int256 pnl, uint256 carry, int256 equity,,,) = th.positionValue(trader, address(nvda));
        // exit 200 x 0.999 = 199.8; 2.5 x 199.8 = 499.5; gain 49.05
        assertEq(pnl, 49.05e6);
        assertGt(carry, 0);
        uint256 payout = _close(trader);
        assertEq(int256(payout), equity);
        assertEq(th.totalReserved(), 0);
        assertEq(th.totalMargin(), 0);
        _checkSolvent();
    }

    function test_gainIsCappedAtTheReserve() public {
        _ready();
        _open(trader, true, 100e6, 2.5e18);
        TideHedge.Position memory p = th.position(trader, address(nvda));
        _price(600e8);
        (int256 pnl,,,,,) = th.positionValue(trader, address(nvda));
        assertEq(pnl, int256(p.reserve));
        uint256 pool0 = th.poolAssets();
        uint256 payout = _close(trader);
        assertLe(payout, p.margin + p.reserve);
        assertGe(pool0 + p.margin, payout); // paid from margin plus reserved pool money
        _checkSolvent();
    }

    function test_closeWithLossFeedsThePool() public {
        _ready();
        _open(trader, false, 100e6, 2.5e18);
        uint256 pool0 = th.poolAssets();
        _price(190e8); // short loses about 25
        uint256 payout = _close(trader);
        assertLt(payout, 80e6);
        assertGt(th.poolAssets(), pool0 + 20e6);
        _checkSolvent();
    }

    function test_holdThroughLowTideThenCloseAtTheGap() public {
        uint64 firstOpen = _openMarket(5);
        _price(180e8);
        _lp(lp, 1_000e6);
        // Pre-close hedge: short 2 NVDA before the weekend.
        vm.warp(firstOpen + 5 hours);
        _price(180e8);
        _open(trader, false, 100e6, 2e18);
        vm.warp(firstOpen + 7 hours); // closed
        vm.expectRevert(TideHedge.MarketClosed.selector);
        vm.prank(trader);
        th.close(address(nvda));
        vm.expectRevert(TideHedge.MarketClosed.selector);
        th.liquidate(trader, address(nvda));
        // Reopen with an 8% gap down.
        vm.warp(firstOpen + 1 days + 1);
        _price(165.6e8);
        uint256 payout = _close(trader);
        assertGt(payout, 125e6); // about 100 margin + 28.8 gain, less costs
        _checkSolvent();
    }

    function test_stalePriceBlocksTrading() public {
        _ready();
        vm.warp(vm.getBlockTimestamp() + 3601); // still open, feed older than its 1 hour heartbeat
        _mintApprove(trader, address(th), 100e6);
        vm.expectRevert(abi.encodeWithSelector(TideHedge.PriceStale.selector, address(nvda)));
        vm.prank(trader);
        th.open(address(nvda), true, 100e6, 1e18);
    }

    function test_liquidationOfALosingPosition() public {
        _ready();
        _open(trader, true, 100e6, 2.7e18); // about 4.9x
        vm.expectRevert();
        th.liquidate(trader, address(nvda));
        _price(150e8); // -16.7%
        (,, int256 equity, uint256 maint, bool under,) = th.positionValue(trader, address(nvda));
        assertTrue(under);
        uint256 pool0 = th.poolAssets();
        vm.prank(liquidator);
        uint256 fee = th.liquidate(trader, address(nvda));
        assertEq(usdg.balanceOf(liquidator), fee);
        assertLe(fee, uint256(equity > 0 ? equity : int256(0)));
        assertLt(fee, maint);
        // The pool keeps the rest of the margin.
        assertGt(th.poolAssets(), pool0);
        TideHedge.Position memory p = th.position(trader, address(nvda));
        assertEq(p.size, 0);
        _checkSolvent();
    }

    function test_aWinningPositionIsNeverLiquidatedForItsSize() public {
        _ready();
        _open(trader, true, 100e6, 2.5e18);
        _price(3_600e8); // 20x: notional far above the capped gain
        (int256 pnl,, int256 equity,, bool under,) = th.positionValue(trader, address(nvda));
        assertGt(pnl, 0);
        assertGt(equity, 0);
        assertFalse(under);
        vm.expectRevert();
        th.liquidate(trader, address(nvda));
    }

    function test_carryEventuallyMakesAnIdlePositionLiquidatable() public {
        // A pool with a 50% yearly carry, so the test needs months, not years, of market windows.
        TideHedge.Params memory p = _params();
        p.carryBps = 5000;
        address[] memory a = new address[](1);
        a[0] = address(nvda);
        TideHedge t2 = new TideHedge(oracle, a, p);
        _openMarket(150);
        _price(180e8);
        _mintApprove(lp, address(t2), 1_000e6);
        vm.prank(lp);
        t2.deposit(1_000e6);
        _mintApprove(trader, address(t2), 100e6);
        vm.prank(trader);
        t2.open(address(nvda), true, 100e6, 2.7e18);
        vm.warp(vm.getBlockTimestamp() + 140 days);
        _price(180e8);
        (int256 pnl,,,, bool under,) = t2.positionValue(trader, address(nvda));
        assertLe(pnl, 0);
        assertTrue(under);
        t2.liquidate(trader, address(nvda));
        assertGe(t2.poolAssets(), t2.totalReserved());
    }

    function test_addMarginWhileClosed() public {
        _ready();
        _open(trader, true, 100e6, 2.5e18);
        vm.warp(vm.getBlockTimestamp() + 7 hours);
        _mintApprove(trader, address(th), 50e6);
        vm.prank(trader);
        th.addMargin(address(nvda), 50e6);
        assertEq(th.position(trader, address(nvda)).margin, 100e6 - 450_450 + 50e6);
        vm.expectRevert(TideHedge.NoPosition.selector);
        vm.prank(trader2);
        th.addMargin(address(nvda), 1);
        _checkSolvent();
    }

    /// Random opens, price moves, closes and liquidations never leave the pool short of what it reserved.
    function testFuzz_solvency(uint64 m1, uint64 m2, uint32 px, uint32 px2, bool l1, bool l2, uint32 wait) public {
        _ready();
        uint256 a = bound(m1, 5e6, 80e6);
        uint256 b = bound(m2, 5e6, 80e6);
        // Size about 3x the margin at 180.
        _open(trader, l1, a, a * 3e12 / 180);
        _open(trader2, l2, b, b * 2e12 / 180);
        _checkSolvent();
        vm.warp(vm.getBlockTimestamp() + bound(wait, 0, 5 hours));
        _price(bound(px, 50e8, 600e8));
        try th.liquidate(trader, address(nvda)) {} catch {}
        _checkSolvent();
        if (th.position(trader, address(nvda)).size != 0) _close(trader);
        _checkSolvent();
        _price(bound(px2, 50e8, 600e8));
        try th.liquidate(trader2, address(nvda)) {} catch {}
        if (th.position(trader2, address(nvda)).size != 0) _close(trader2);
        _checkSolvent();
        assertEq(th.totalReserved(), 0);
        assertEq(th.totalMargin(), 0);
        // With no position open, providers can take out the whole pool.
        uint256 all = th.lpSharesOf(lp);
        vm.prank(lp);
        th.withdraw(all, lp);
        assertLe(usdg.balanceOf(address(th)), 2);
    }
}

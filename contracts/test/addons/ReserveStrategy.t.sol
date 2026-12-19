// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ReserveStrategy} from "../../src/addons/ReserveStrategy.sol";
import {MockERC20} from "../mocks/Mocks.sol";

/// The reserve strategy behind Yield routing on mainnet: yield comes only out of a funded reserve, stops when it
/// runs out, and principal always comes back.
contract ReserveStrategyTest is Test {
    MockERC20 usdg;
    ReserveStrategy s;
    address alice = address(0xA11CE);
    address funder = address(0xF00D);

    function setUp() public {
        usdg = new MockERC20("Global Dollar", "USDG", 6);
        s = new ReserveStrategy(IERC20(address(usdg)), 0.04e18);
    }

    function _give(address who, uint256 amt) internal {
        usdg.mint(who, amt);
        vm.prank(who);
        usdg.approve(address(s), amt);
    }

    function test_rateIsBounded() public {
        vm.expectRevert(bytes("rate"));
        new ReserveStrategy(IERC20(address(usdg)), 0.2e18 + 1);
        assertEq(s.name(), "Atreid Reserve Strategy");
        assertEq(s.symbol(), "aRSV");
    }

    function test_noReserveNoYield() public {
        _give(alice, 1_000e6);
        vm.prank(alice);
        s.deposit(1_000e6, alice);
        vm.warp(block.timestamp + 365 days);
        assertEq(s.totalAssets(), 1_000e6);
        assertEq(s.currentRateWad(), 0);
        uint256 shares = s.balanceOf(alice);
        vm.prank(alice);
        uint256 out = s.redeem(shares, alice, alice);
        assertEq(out, 1_000e6);
    }

    function test_yieldStreamsFromTheReserveAndStopsWhenItRunsOut() public {
        _give(alice, 1_000e6);
        vm.prank(alice);
        s.deposit(1_000e6, alice);
        _give(funder, 20e6);
        vm.prank(funder);
        s.fundYield(20e6);
        assertEq(s.currentRateWad(), 0.04e18);
        // Half a year at 4% on 1,000: 20 USDG, the whole reserve.
        vm.warp(block.timestamp + 365 days / 2);
        assertApproxEqAbs(s.totalAssets(), 1_020e6, 1);
        // A year later the reserve is spent: no more yield.
        vm.warp(block.timestamp + 365 days);
        assertEq(s.totalAssets(), 1_020e6);
        assertEq(s.currentRateWad(), 0);
        uint256 shares = s.balanceOf(alice);
        vm.prank(alice);
        uint256 out = s.redeem(shares, alice, alice);
        assertApproxEqAbs(out, 1_020e6, 1);
        assertEq(usdg.balanceOf(funder), 0);
    }

    function test_theReserveIsNotWithdrawable() public {
        _give(funder, 50e6);
        vm.prank(funder);
        s.fundYield(50e6);
        // The funder holds no shares, so nothing can come back to them.
        assertEq(s.balanceOf(funder), 0);
        assertEq(s.maxWithdraw(funder), 0);
        assertEq(s.totalAssets(), 0);
    }
}

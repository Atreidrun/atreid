// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Base} from "./Base.t.sol";
import {Errors} from "../../src/libraries/Errors.sol";

contract VaultTest is Base {
    function test_depositAndCaps() public {
        _lend(1_000e6);
        assertEq(vault.totalAssets(), 1_000e6);
        assertEq(vault.maxDeposit(lender), 100_000e6);
        vm.prank(guardian);
        config.pause(2);
        assertEq(vault.maxDeposit(lender), 0);
    }

    function test_borrowNeedsCreditLine() public {
        _lend(10_000e6);
        vm.prank(pool);
        vm.expectRevert(abi.encodeWithSelector(Errors.CreditLineExceeded.selector, 1e6, 0));
        vault.borrow(1, 1e6);

        _setTier(1, 1);
        vm.prank(pool);
        vault.borrow(1, 900e6);
        assertEq(vault.debtOf(1), 900e6);
        assertEq(usdg.balanceOf(pool), 900e6);
    }

    function test_interestAccruesAndRoundsUp() public {
        _lend(10_000e6);
        _setTier(1, 1);
        vm.prank(pool);
        vault.borrow(1, 900e6);
        vm.warp(block.timestamp + 365 days);
        vault.accrue();
        uint256 d = vault.debtOf(1);
        assertGt(d, 900e6);
        assertGt(vault.reservesAccrued(), 0);
        // Lender value grows by interest minus reserves.
        assertGt(vault.totalAssets(), 10_000e6);
    }

    function test_repayCapsAtDebt() public {
        _lend(10_000e6);
        _setTier(1, 1);
        vm.prank(pool);
        vault.borrow(1, 500e6);
        usdg.mint(pool, 1_000e6);
        vm.prank(pool);
        uint256 repaid = vault.repay(1, 10_000e6);
        assertEq(repaid, 500e6);
        assertEq(vault.debtOf(1), 0);
        assertEq(vault.totalDebt(), 0);
    }

    function test_writeOffUsesFundThenLoss() public {
        _lend(10_000e6);
        _setTier(1, 1);
        vm.prank(pool);
        vault.borrow(1, 800e6);
        usdg.mint(address(fund), 300e6);
        uint256 before = vault.totalAssets();
        vm.prank(pool);
        vault.writeOff(1);
        assertEq(usdg.balanceOf(address(fund)), 0);
        assertEq(vault.debtOf(1), 0);
        assertEq(vault.totalAssets(), before - 500e6);
    }

    function test_onlyPool() public {
        vm.expectRevert(Errors.NotPool.selector);
        vault.borrow(1, 1);
        vm.expectRevert(Errors.NotPool.selector);
        vault.writeOff(1);
    }

    function test_withdrawLimitedByIdle() public {
        _lend(1_000e6);
        _setTier(1, 1);
        vm.prank(pool);
        vault.borrow(1, 900e6);
        assertEq(vault.maxWithdraw(lender), 100e6);
    }

    function test_insuranceFundOnlyPaysVault() public {
        usdg.mint(address(fund), 1e6);
        vm.expectRevert(Errors.NotPool.selector);
        fund.cover(1e6);
    }

    function testFuzz_borrowRepayRoundTrip(uint256 amt, uint32 dt) public {
        amt = bound(amt, 1, 1_000e6);
        _lend(100_000e6);
        _setTier(1, 1);
        vm.prank(pool);
        vault.borrow(1, amt);
        vm.warp(block.timestamp + uint256(dt) % 30 days);
        uint256 d = vault.debtOf(1);
        assertGe(d, amt); // I10: debt never rounds below principal
        usdg.mint(pool, d);
        vm.prank(pool);
        vault.repay(1, d);
        assertEq(vault.debtOf(1), 0);
    }
}

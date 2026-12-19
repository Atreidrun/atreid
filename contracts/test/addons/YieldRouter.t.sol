// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {AddonBase} from "./AddonBase.t.sol";
import {YieldRouter} from "../../src/addons/YieldRouter.sol";
import {AnchorVault} from "../../src/AnchorVault.sol";
import {ReserveStrategy} from "../../src/addons/ReserveStrategy.sol";
import {MockERC20} from "../mocks/Mocks.sol";

contract YieldRouterTest is AddonBase {
    YieldRouter yr;
    ReserveStrategy strat;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address sponsor = makeAddr("sponsor");

    uint256 constant LOW = 0.5e18;
    uint256 constant HIGH = 0.8e18;

    function setUp() public override {
        super.setUp();
        strat = new ReserveStrategy(IERC20(address(usdg)), 0.04e18);
        yr = new YieldRouter(vault, IERC4626(address(strat)), config, 5000, LOW, HIGH, 5_000e6);
    }

    function _deposit(address who, uint256 amt) internal returns (uint256 shares) {
        _mintApprove(who, address(yr), amt);
        vm.prank(who);
        shares = yr.deposit(amt);
    }

    function test_constructorRejectsBadParams() public {
        IERC4626 s = IERC4626(address(strat));
        vm.expectRevert(YieldRouter.InvalidParams.selector);
        new YieldRouter(AnchorVault(address(0)), s, config, 5000, LOW, HIGH, 1);
        ReserveStrategy other = new ReserveStrategy(IERC20(address(new MockERC20("X", "X", 6))), 0);
        vm.expectRevert(YieldRouter.InvalidParams.selector);
        new YieldRouter(vault, IERC4626(address(other)), config, 5000, LOW, HIGH, 1);
        vm.expectRevert(YieldRouter.InvalidParams.selector);
        new YieldRouter(vault, s, config, 5001, LOW, HIGH, 1);
        vm.expectRevert(YieldRouter.InvalidParams.selector);
        new YieldRouter(vault, s, config, 5000, HIGH, LOW, 1);
        vm.expectRevert(YieldRouter.InvalidParams.selector);
        new YieldRouter(vault, s, config, 5000, LOW, 1e18, 1);
        vm.expectRevert(YieldRouter.InvalidParams.selector);
        new YieldRouter(vault, s, config, 5000, LOW, HIGH, 0);
    }

    function test_depositGoesToTheAnchorFirst() public {
        uint256 shares = _deposit(alice, 1_000e6);
        assertApproxEqAbs(shares, 1_000e6 * 1e6, 1e6);
        assertApproxEqAbs(yr.anchorValue(), 1_000e6, 1); // the vault may round its shares down
        assertEq(yr.strategyValue(), 0);
        assertApproxEqAbs(yr.balanceOf(alice), 1_000e6, 1);
    }

    function test_rebalanceRoutesIdleWhileUtilizationIsLow() public {
        _deposit(alice, 1_000e6);
        assertEq(yr.mode(), 1);
        (uint256 toS, uint256 toV) = yr.rebalance();
        assertEq(toV, 0);
        assertApproxEqAbs(toS, 500e6, 1); // half the router
        assertApproxEqAbs(yr.strategyValue(), 500e6, 1);
        assertEq(yr.mode(), 0);
        // Value is unchanged by the move.
        assertApproxEqAbs(yr.totalValue(), 1_000e6, 2);
    }

    function test_moveOutNeverPushesUtilizationPastTheMiddle() public {
        _deposit(alice, 2_000e6);
        // Vault: 2,000 (lender) + 2,000 (router). Borrow 1,980: utilization 49.5%, under the 50% low mark.
        // Half the router (1,000) would push it to 66%, so the move stops near 954.
        _vaultBorrow(_leaseAt(makeAddr("o2"), 3), 1_980e6);
        uint256 u0 = vault.utilizationWad();
        assertLt(u0, LOW);
        yr.rebalance();
        // The middle of the band is 65%: debt / assets must stay at or under it.
        assertLe(vault.utilizationWad(), 0.65e18 + 1e12);
        assertGt(yr.strategyValue(), 0);
        assertLt(yr.strategyValue(), 1_000e6);
    }

    function test_rebalanceBringsMoneyBackWhenAgentsNeedIt() public {
        _deposit(alice, 1_000e6);
        yr.rebalance();
        uint256 inS = yr.strategyValue();
        // Agents borrow most of the vault (2,500 after the move): utilization goes to 84%.
        _vaultBorrow(_leaseAt(makeAddr("o3"), 3), 2_100e6);
        assertGt(vault.utilizationWad(), HIGH);
        assertEq(yr.mode(), 2);
        uint256 idleBefore = vault.idle();
        (uint256 toS, uint256 toV) = yr.rebalance();
        assertEq(toS, 0);
        assertApproxEqAbs(toV, inS, 1);
        assertEq(yr.strategyValue(), 0);
        assertApproxEqAbs(vault.idle(), idleBefore + toV, 1);
    }

    function test_withdrawTakesStrategyFirstThenVault() public {
        _deposit(alice, 1_000e6);
        yr.rebalance();
        uint256 s = yr.sharesOf(alice);
        vm.prank(alice);
        uint256 got = yr.withdraw(s / 4, alice);
        assertApproxEqAbs(got, 250e6, 2);
        assertApproxEqAbs(yr.strategyValue(), 250e6, 2);
        uint256 rest = yr.sharesOf(alice);
        vm.prank(alice);
        yr.withdraw(rest, alice);
        assertApproxEqAbs(usdg.balanceOf(alice), 1_000e6, 3);
        assertEq(yr.totalShares(), 0);
    }

    function test_withdrawWaitsForVaultLiquidity() public {
        _deposit(alice, 1_000e6);
        // Agents borrow everything idle in the vault.
        _vaultBorrow(_leaseAt(makeAddr("o5"), 3), 2_900e6);
        uint256 s = yr.sharesOf(alice);
        uint256 liquid = yr.liquidNow();
        vm.expectRevert(abi.encodeWithSelector(YieldRouter.InsufficientLiquidity.selector, liquid));
        vm.prank(alice);
        yr.withdraw(s, alice);
    }

    function test_strategyYieldAccruesToHolders() public {
        _deposit(alice, 1_000e6);
        yr.rebalance();
        _mintApprove(sponsor, address(strat), 100e6);
        vm.prank(sponsor);
        strat.fundYield(100e6);
        vm.warp(vm.getBlockTimestamp() + 365 days);
        // 4% a year on the 500 in the strategy, from the funded reserve.
        assertApproxEqAbs(yr.strategyValue(), 520e6, 2);
        _deposit(bob, 1_000e6);
        // Bob's shares are priced on today's value, so he does not take Alice's yield.
        assertApproxEqAbs(yr.balanceOf(bob), 1_000e6, 2);
        assertGt(yr.balanceOf(alice), 1_019e6);
    }

    function test_depositRules() public {
        vm.expectRevert(YieldRouter.ZeroAmount.selector);
        yr.deposit(0);
        _mintApprove(alice, address(yr), 5_001e6);
        vm.expectRevert(abi.encodeWithSelector(YieldRouter.VaultDepositLimit.selector, 2_500e6));
        vm.prank(alice);
        yr.deposit(2_501e6);
        _deposit(alice, 2_500e6);
        _deposit(alice, 2_500e6);
        _mintApprove(bob, address(yr), 10e6);
        vm.expectRevert();
        vm.prank(bob);
        yr.deposit(10e6);
        vm.prank(guardian);
        config.pause(2);
        vm.expectRevert(YieldRouter.DepositsPaused.selector);
        vm.prank(bob);
        yr.deposit(1e6);
    }

    function test_withdrawRules() public {
        _deposit(alice, 100e6);
        vm.expectRevert(YieldRouter.ZeroAmount.selector);
        yr.withdraw(0, alice);
        vm.expectRevert(YieldRouter.ZeroReceiver.selector);
        vm.prank(alice);
        yr.withdraw(1, address(0));
        vm.expectRevert(abi.encodeWithSelector(YieldRouter.InsufficientShares.selector, 0, 1));
        vm.prank(bob);
        yr.withdraw(1, bob);
    }

    function testFuzz_depositWithdrawRoundTrip(uint64 a, uint64 b, bool route) public {
        uint256 x = bound(a, 1e6, 2_500e6);
        uint256 y = bound(b, 1e6, 2_500e6);
        _deposit(alice, x);
        if (route) yr.rebalance();
        _deposit(bob, y);
        if (route) yr.rebalance();
        uint256 sa = yr.sharesOf(alice);
        uint256 sb = yr.sharesOf(bob);
        vm.prank(alice);
        uint256 ga = yr.withdraw(sa, alice);
        vm.prank(bob);
        uint256 gb = yr.withdraw(sb, bob);
        // Nobody gets more than they put in without yield, and rounding loses at most a few base units.
        assertLe(ga, x);
        assertLe(gb, y);
        assertApproxEqAbs(ga, x, 4);
        assertApproxEqAbs(gb, y, 4);
    }
}

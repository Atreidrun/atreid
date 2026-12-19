// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {AddonBase} from "./AddonBase.t.sol";
import {LanternStake} from "../../src/addons/LanternStake.sol";
import {LeaseRegistry} from "../../src/veil/LeaseRegistry.sol";

contract LanternStakeTest is AddonBase {
    LanternStake ls;
    address s1 = makeAddr("staker1");
    address s2 = makeAddr("staker2");
    address reporter = makeAddr("reporter");
    uint256 lease;

    function setUp() public override {
        super.setUp();
        ls = new LanternStake(leases, 10_000e6);
        lease = _leaseAt(owner, 1);
    }

    function _stake(address who, uint8 m, uint256 amt) internal returns (uint256 units) {
        _mintApprove(who, address(ls), amt);
        vm.prank(who);
        units = ls.stake(m, amt);
    }

    function _member(uint8 i) internal view returns (address a) {
        (a,,) = lantern.members(i);
    }

    function test_constructorWiresTheDeployment() public view {
        assertEq(address(ls.lantern()), address(lantern));
        assertEq(ls.insuranceFund(), address(fund));
        assertEq(address(ls.usdg()), address(usdg));
        assertEq(ls.memberAccount(2), _member(2));
    }

    function test_constructorRejects() public {
        vm.expectRevert(LanternStake.InvalidParams.selector);
        new LanternStake(LeaseRegistry(address(0)), 1);
        vm.expectRevert(LanternStake.InvalidParams.selector);
        new LanternStake(leases, 0);
    }

    function test_stakeAndRewardRaiseUnitValue() public {
        uint256 u1 = _stake(s1, 0, 1_000e6);
        assertEq(u1, 1_000e6 * 1e6);
        _stake(s2, 0, 500e6);
        _mintApprove(reporter, address(ls), 150e6);
        vm.prank(reporter);
        ls.reward(0, 150e6);
        assertApproxEqAbs(ls.valueOf(0, s1), 1_100e6, 1);
        assertApproxEqAbs(ls.valueOf(0, s2), 550e6, 1);
        LanternStake.Pool memory p = ls.pool(0);
        assertEq(p.stakers, 2);
        assertEq(p.rewarded, 150e6);
        assertEq(ls.totalStaked(), 1_650e6);
    }

    function test_stakeRules() public {
        vm.expectRevert(LanternStake.BadMember.selector);
        ls.stake(5, 1);
        vm.expectRevert(LanternStake.ZeroAmount.selector);
        ls.stake(0, 0);
        _mintApprove(s1, address(ls), 10_001e6);
        vm.expectRevert(abi.encodeWithSelector(LanternStake.StakeCapExceeded.selector, 10_001e6, 10_000e6));
        vm.prank(s1);
        ls.stake(1, 10_001e6);
        vm.expectRevert(LanternStake.ZeroUnits.selector);
        ls.reward(3, 1);
        vm.prank(guardian);
        config.pause(2);
        vm.expectRevert(LanternStake.DepositsPaused.selector);
        vm.prank(s1);
        ls.stake(1, 1e6);
    }

    function test_exitAfterCooldown() public {
        uint256 u = _stake(s1, 1, 800e6);
        vm.expectRevert(LanternStake.NoExitRequest.selector);
        vm.prank(s1);
        ls.exit(1);
        vm.prank(s1);
        ls.requestExit(1, u / 2);
        (, uint64 readyAt) = ls.exitRequest(1, s1);
        vm.expectRevert(abi.encodeWithSelector(LanternStake.ExitNotReady.selector, readyAt));
        vm.prank(s1);
        ls.exit(1);
        vm.warp(readyAt);
        vm.prank(s1);
        assertApproxEqAbs(ls.exit(1), 400e6, 1);
        assertEq(ls.unitsOf(1, s1), u - u / 2);
        vm.expectRevert(abi.encodeWithSelector(LanternStake.InsufficientUnits.selector, u - u / 2, u));
        vm.prank(s1);
        ls.requestExit(1, u);
    }

    function test_missedShareIsSlashedToTheInsuranceFund() public {
        _stake(s1, 3, 1_000e6);
        _stake(s2, 4, 1_000e6);
        vm.expectRevert(LanternStake.NotRequested.selector);
        ls.noteRequest(lease);
        _lapse(lease);
        assertTrue(lantern.requested(lease));
        vm.expectRevert(LanternStake.NotNoted.selector);
        ls.slashLate(lease, 3);
        ls.noteRequest(lease);
        uint64 seen = ls.requestSeenAt(lease);
        assertEq(seen, vm.getBlockTimestamp());
        // A second note does not move the window.
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        ls.noteRequest(lease);
        assertEq(ls.requestSeenAt(lease), seen);

        // Member 4 posts its share in time; member 3 does not.
        vm.prank(_member(4));
        lantern.submitShare(lease, 4, 1, 2, hex"00");

        vm.expectRevert(abi.encodeWithSelector(LanternStake.WindowOpen.selector, seen + 1 days));
        ls.slashLate(lease, 3);
        vm.warp(uint256(seen) + 1 days + 1);
        assertTrue(ls.canSlash(lease, 3));
        assertFalse(ls.canSlash(lease, 4));
        vm.expectRevert(LanternStake.SharePosted.selector);
        ls.slashLate(lease, 4);

        uint256 fund0 = usdg.balanceOf(address(fund));
        vm.prank(reporter);
        uint256 amount = ls.slashLate(lease, 3);
        assertEq(amount, 100e6);
        assertEq(usdg.balanceOf(reporter), 10e6);
        assertEq(usdg.balanceOf(address(fund)) - fund0, 90e6);
        assertApproxEqAbs(ls.valueOf(3, s1), 900e6, 1);
        LanternStake.Pool memory p = ls.pool(3);
        assertEq(p.faults, 1);
        assertEq(p.slashed, 100e6);
        vm.expectRevert(LanternStake.AlreadySlashed.selector);
        ls.slashLate(lease, 3);
        assertFalse(ls.canSlash(lease, 3));
    }

    function test_queuedExitStaysSlashable() public {
        uint256 u = _stake(s1, 2, 1_000e6);
        vm.prank(s1);
        ls.requestExit(2, u);
        _lapse(lease);
        ls.noteRequest(lease);
        vm.warp(vm.getBlockTimestamp() + 1 days + 1);
        ls.slashLate(lease, 2);
        (, uint64 readyAt) = ls.exitRequest(2, s1);
        vm.warp(readyAt);
        vm.prank(s1);
        assertApproxEqAbs(ls.exit(2), 900e6, 1);
        assertEq(ls.pool(2).assets, 0);
        assertEq(ls.pool(2).stakers, 0);
    }

    function test_emptyPoolHasNothingToSlash() public {
        _lapse(lease);
        ls.noteRequest(lease);
        vm.warp(vm.getBlockTimestamp() + 1 days + 1);
        vm.expectRevert(LanternStake.NothingToSlash.selector);
        ls.slashLate(lease, 0);
    }

    function testFuzz_unitsNeverOverpay(uint64 a, uint64 b, uint64 r, bool slash) public {
        uint256 x = bound(a, 1e6, 4_000e6);
        uint256 y = bound(b, 1e6, 4_000e6);
        uint256 u1 = _stake(s1, 0, x);
        uint256 u2 = _stake(s2, 0, y);
        uint256 rw = bound(r, 0, 1_000e6);
        if (rw != 0) {
            _mintApprove(reporter, address(ls), rw);
            vm.prank(reporter);
            ls.reward(0, rw);
        }
        if (slash) {
            _lapse(lease);
            ls.noteRequest(lease);
            vm.warp(vm.getBlockTimestamp() + 1 days + 1);
            ls.slashLate(lease, 0);
        }
        vm.prank(s1);
        ls.requestExit(0, u1);
        vm.prank(s2);
        ls.requestExit(0, u2);
        vm.warp(vm.getBlockTimestamp() + 14 days);
        vm.prank(s1);
        ls.exit(0);
        vm.prank(s2);
        ls.exit(0);
        // Everything staked or paid in left to stakers, the fund or the reporter. What stays is the virtual
        // offset's part: about (value x 1e6 / units), a fraction of a cent here.
        assertLe(usdg.balanceOf(address(ls)), (x + y + rw) * 1e6 / (u1 + u2) + 2);
        assertEq(usdg.balanceOf(address(ls)), ls.pool(0).assets);
    }
}

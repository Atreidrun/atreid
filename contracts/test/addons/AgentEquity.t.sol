// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {AddonBase} from "./AddonBase.t.sol";
import {AgentEquity} from "../../src/addons/AgentEquity.sol";
import {CreditRegistry} from "../../src/CreditRegistry.sol";

contract AgentEquityTest is AddonBase {
    AgentEquity ae;
    address issuer = makeAddr("issuer");
    address h1 = makeAddr("holder1");
    address h2 = makeAddr("holder2");
    address stranger = makeAddr("stranger");
    uint256 lease;

    function setUp() public override {
        super.setUp();
        ae = new AgentEquity(leases, credit, 2, 5_000e6);
        lease = _leaseAt(issuer, 2);
    }

    function _open(uint256 cap) internal returns (uint256 id) {
        vm.prank(issuer);
        id = ae.open(lease, cap, 2000, 90 days);
    }

    function _buy(address who, uint256 id, uint256 amt) internal {
        _mintApprove(who, address(ae), amt);
        vm.prank(who);
        ae.buy(id, amt);
    }

    function _distribute(uint256 id, uint256 amt) internal {
        _mintApprove(issuer, address(ae), amt);
        vm.prank(issuer);
        ae.distribute(id, amt);
    }

    function _claim(address who, uint256 id) internal returns (uint256) {
        vm.prank(who);
        return ae.claim(id);
    }

    function test_constructorRejects() public {
        vm.expectRevert(AgentEquity.InvalidParams.selector);
        new AgentEquity(leases, CreditRegistry(makeAddr("x")), 2, 1);
        vm.expectRevert(AgentEquity.InvalidParams.selector);
        new AgentEquity(leases, credit, 4, 1);
        vm.expectRevert(AgentEquity.InvalidParams.selector);
        new AgentEquity(leases, credit, 2, 0);
    }

    function test_openRules() public {
        vm.expectRevert(AgentEquity.NotIssuer.selector);
        vm.prank(stranger);
        ae.open(lease, 1_000e6, 2000, 90 days);
        uint256 taut = _leaseAt(stranger, 1);
        vm.expectRevert(abi.encodeWithSelector(AgentEquity.LeaseNotEligible.selector, taut));
        vm.prank(stranger);
        ae.open(taut, 1_000e6, 2000, 90 days);
        vm.startPrank(issuer);
        vm.expectRevert(abi.encodeWithSelector(AgentEquity.RaiseTooLarge.selector, 5_001e6, 5_000e6));
        ae.open(lease, 5_001e6, 2000, 90 days);
        vm.expectRevert(AgentEquity.InvalidParams.selector);
        ae.open(lease, 1_000e6, 0, 90 days);
        vm.expectRevert(AgentEquity.InvalidParams.selector);
        ae.open(lease, 1_000e6, 5001, 90 days);
        vm.expectRevert(AgentEquity.InvalidParams.selector);
        ae.open(lease, 1_000e6, 2000, 29 days);
        vm.stopPrank();
        uint256 id = _open(1_000e6);
        vm.expectRevert(abi.encodeWithSelector(AgentEquity.OpenRoundExists.selector, id));
        vm.prank(issuer);
        ae.open(lease, 1_000e6, 2000, 90 days);
    }

    function test_saleGoLiveAndExactPayouts() public {
        uint256 id = _open(1_000e6);
        _buy(h1, id, 600e6);
        _buy(h2, id, 150e6);
        vm.expectRevert(abi.encodeWithSelector(AgentEquity.SaleOpen.selector, uint64(vm.getBlockTimestamp() + 7 days)));
        vm.prank(stranger);
        ae.goLive(id);
        vm.prank(issuer);
        ae.goLive(id);
        assertEq(usdg.balanceOf(issuer), 750e6);
        AgentEquity.Round memory r = ae.round(id);
        assertEq(uint8(r.state), uint8(AgentEquity.State.LIVE));
        assertEq(r.endsAt, vm.getBlockTimestamp() + 90 days);

        _distribute(id, 75e6);
        assertEq(ae.pending(id, h1), 60e6);
        assertEq(ae.pending(id, h2), 15e6);
        assertEq(_claim(h1, id), 60e6);
        _distribute(id, 30e6);
        assertEq(_claim(h1, id), 24e6);
        assertEq(_claim(h2, id), 21e6);
        assertEq(ae.paidBackBps(id), 1400); // 105 of 750
        vm.expectRevert(AgentEquity.NothingToClaim.selector);
        vm.prank(h1);
        ae.claim(id);
        assertEq(usdg.balanceOf(address(ae)), 0);
    }

    function test_buyRules() public {
        uint256 id = _open(1_000e6);
        _mintApprove(issuer, address(ae), 1e6);
        vm.expectRevert(AgentEquity.IssuerCannotBuy.selector);
        vm.prank(issuer);
        ae.buy(id, 1e6);
        _buy(h1, id, 1_000e6);
        _mintApprove(h2, address(ae), 1);
        vm.expectRevert(abi.encodeWithSelector(AgentEquity.AboveCap.selector, 0));
        vm.prank(h2);
        ae.buy(id, 1);
        vm.warp(vm.getBlockTimestamp() + 7 days);
        vm.expectRevert(AgentEquity.SaleClosed.selector);
        vm.prank(h2);
        ae.buy(id, 1);
        // Anyone may start it once the window is over.
        vm.prank(stranger);
        ae.goLive(id);
    }

    function test_cancelAndRefund() public {
        uint256 id = _open(1_000e6);
        _buy(h1, id, 400e6);
        vm.expectRevert(AgentEquity.NotIssuer.selector);
        vm.prank(stranger);
        ae.cancel(id);
        vm.prank(issuer);
        ae.cancel(id);
        assertEq(ae.pending(id, h1), 400e6);
        vm.prank(h1);
        assertEq(ae.refund(id), 400e6);
        assertEq(usdg.balanceOf(address(ae)), 0);
        (, bool exists) = ae.openRoundOf(lease);
        assertFalse(exists);
        _open(500e6);
    }

    function test_lapseBlocksGoLiveAndLetsAnyoneCancel() public {
        uint256 id = _open(1_000e6);
        _buy(h1, id, 400e6);
        _lapse(lease);
        vm.expectRevert(abi.encodeWithSelector(AgentEquity.LeaseNotEligible.selector, lease));
        vm.prank(issuer);
        ae.goLive(id);
        vm.prank(stranger);
        ae.cancel(id);
        vm.prank(h1);
        ae.refund(id);
    }

    function test_newRoundAfterThePledgePeriod() public {
        uint256 id = _open(1_000e6);
        _buy(h1, id, 100e6);
        vm.prank(issuer);
        ae.goLive(id);
        vm.expectRevert(abi.encodeWithSelector(AgentEquity.OpenRoundExists.selector, id));
        vm.prank(issuer);
        ae.open(lease, 1_000e6, 2000, 90 days);
        vm.warp(ae.round(id).endsAt);
        _fresh(lease);
        uint256 id2 = _open(1_000e6);
        assertEq(id2, 1);
        // Payouts to the old round still work after its pledge period.
        _distribute(id, 10e6);
        assertEq(_claim(h1, id), 10e6);
    }

    function testFuzz_payoutsSplitProRata(uint64 a, uint64 b, uint64 d1, uint64 d2) public {
        uint256 x = bound(a, 1, 2_500e6);
        uint256 y = bound(b, 1, 2_500e6);
        uint256 id = _open(5_000e6);
        _buy(h1, id, x);
        _buy(h2, id, y);
        vm.prank(issuer);
        ae.goLive(id);
        uint256 p1 = bound(d1, 1, 1_000e6);
        uint256 p2 = bound(d2, 1, 1_000e6);
        _distribute(id, p1);
        uint256 g1 = ae.pending(id, h1);
        _distribute(id, p2);
        g1 = ae.pending(id, h1);
        uint256 g2 = ae.pending(id, h2);
        assertLe(g1 + g2, p1 + p2);
        // Rounding keeps at most a couple of base units in the contract.
        assertLe(p1 + p2 - (g1 + g2), 2);
        if (g1 != 0) _claim(h1, id);
        if (g2 != 0) _claim(h2, id);
        assertLe(usdg.balanceOf(address(ae)), 2);
    }
}

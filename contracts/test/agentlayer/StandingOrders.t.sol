// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {AgentLayerBase} from "./AgentLayerBase.t.sol";
import {AgentRegistry} from "../../src/agentlayer/AgentRegistry.sol";
import {StandingOrders} from "../../src/agentlayer/StandingOrders.sol";
import {LeaseRegistry} from "../../src/veil/LeaseRegistry.sol";
import {PriceEpochs} from "../../src/veil/PriceEpochs.sol";
import {MarketCalendar} from "../../src/MarketCalendar.sol";

contract StandingOrdersTest is AgentLayerBase {
    StandingOrders so;
    address alice = makeAddr("alice");
    uint256 leaseId;
    address agentA;
    uint256 salt = 1;
    /// USDG is slot 0; NVDA, the first listed Stock Token, slot 1.
    uint8 constant NVDA_SLOT = 1;

    event Armed(uint256 indexed id, uint256 indexed leaseId, uint64 expiresAt);
    event Cancelled(uint256 indexed id);
    event Fired(uint256 indexed id, uint256 indexed leaseId, uint64 epoch, bool revealed);
    event Revealed(uint256 indexed id, StandingOrders.Order order);

    function setUp() public override {
        super.setUp();
        so = new StandingOrders(leases, reg, epochs);
        leaseId = _openFor(alice);
        agentA = _register(alice, AGENT_PK, leaseId, 0);
    }

    function _now() internal view returns (uint64) {
        return uint64(vm.getBlockTimestamp());
    }

    function _order(StandingOrders.Kind kind, uint128 trigger, uint8 tide)
        internal
        returns (StandingOrders.Order memory o)
    {
        o = StandingOrders.Order(leaseId, NVDA_SLOT, kind, trigger, tide, 5000, true, _now() + 30 days, salt++);
    }

    function _arm(address who, StandingOrders.Order memory o, uint64 expiresAt) internal returns (uint256 id) {
        bytes32 h = so.orderHash(o);
        vm.prank(who);
        id = so.arm(o.leaseId, h, expiresAt);
    }

    /// Moves the NVDA price and opens a new price epoch.
    function _epochAt(int256 price8) internal returns (uint64) {
        vm.warp(vm.getBlockTimestamp() + 1);
        nvdaFeed.set(price8, vm.getBlockTimestamp());
        assertTrue(epochs.poke());
        return epochs.current();
    }

    function test_constructorChecks() public {
        vm.expectRevert(StandingOrders.InvalidParams.selector);
        new StandingOrders(LeaseRegistry(address(0)), reg, epochs);
        vm.expectRevert(StandingOrders.InvalidParams.selector);
        new StandingOrders(leases, reg, PriceEpochs(makeAddr("other")));
        AgentRegistry otherReg = new AgentRegistry(LeaseRegistry(makeAddr("x")));
        vm.expectRevert(StandingOrders.InvalidParams.selector);
        new StandingOrders(leases, otherReg, epochs);
    }

    function test_orderHash() public {
        StandingOrders.Order memory o = _order(StandingOrders.Kind.PRICE_BELOW, 1e18, 0);
        assertEq(so.ORDER_DOMAIN(), keccak256("atreid.orders.v1"));
        assertEq(so.orderHash(o), keccak256(abi.encode(keccak256("atreid.orders.v1"), o)));
    }

    function test_armByOwnerAndAgent() public {
        StandingOrders.Order memory o = _order(StandingOrders.Kind.PRICE_BELOW, 160e18, 0);
        uint64 exp = _now() + 1 days;
        vm.expectEmit(address(so));
        emit Armed(0, leaseId, exp);
        uint256 id = _arm(alice, o, exp);
        assertEq(id, 0);
        uint256 id2 = _arm(agentA, _order(StandingOrders.Kind.PRICE_ABOVE, 1, 0), exp);
        assertEq(id2, 1);

        StandingOrders.Slip memory s = so.slip(0);
        assertEq(s.leaseId, leaseId);
        assertEq(s.orderHash, so.orderHash(o));
        assertEq(s.armedAt, _now());
        assertEq(s.expiresAt, exp);
        assertEq(uint8(s.state), uint8(StandingOrders.State.ARMED));
        assertEq(s.firedAt, 0);
        assertFalse(s.revealed);
        assertEq(so.slipCount(), 2);
        assertEq(so.slipsOf(leaseId).length, 2);
        assertEq(so.armedCount(leaseId), 2);
    }

    function test_armRejects() public {
        bytes32 h = keccak256("h");
        vm.startPrank(alice);
        vm.expectRevert(StandingOrders.ZeroHash.selector);
        so.arm(leaseId, bytes32(0), _now() + 1 days);
        vm.expectRevert(StandingOrders.BadExpiry.selector);
        so.arm(leaseId, h, _now());
        vm.expectRevert(StandingOrders.BadExpiry.selector);
        so.arm(leaseId, h, _now() + 90 days + 1);
        so.arm(leaseId, h, _now() + 90 days);
        vm.stopPrank();
        vm.expectRevert(abi.encodeWithSelector(StandingOrders.UnknownSlip.selector, 5));
        so.slip(5);
    }

    function test_writers() public {
        bytes32 h = keccak256("h");
        uint64 exp = _now() + 1 days;
        vm.prank(stranger);
        vm.expectRevert(StandingOrders.NotWriter.selector);
        so.arm(leaseId, h, exp);

        // An unbound agent cannot write to "Lease 0", nor to this Lease.
        (address unbound,) = _newAgent(alice, 0, 0);
        vm.prank(unbound);
        vm.expectRevert(StandingOrders.NotWriter.selector);
        so.arm(0, h, exp);
        vm.prank(unbound);
        vm.expectRevert(StandingOrders.NotWriter.selector);
        so.arm(leaseId, h, exp);

        // An agent of another Lease.
        uint256 other = _openFor(alice);
        (address otherAgent,) = _newAgent(alice, other, 0);
        vm.prank(otherAgent);
        vm.expectRevert(StandingOrders.NotWriter.selector);
        so.arm(leaseId, h, exp);

        // A compartment writes while active, not once expired.
        address child = _addCompartment(alice, agentA, CHILD_PK, 0x1, 10e6, _now() + 1 hours);
        vm.prank(child);
        uint256 id = so.arm(leaseId, h, exp);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        vm.prank(child);
        vm.expectRevert(StandingOrders.NotWriter.selector);
        so.cancel(id);

        // A cut agent.
        vm.prank(alice);
        reg.cut(agentA);
        vm.prank(agentA);
        vm.expectRevert(StandingOrders.NotWriter.selector);
        so.fireSealed(id);
        vm.prank(alice);
        so.cancel(id);
    }

    function test_armedLimitCountsOnlyLiveOrders() public {
        bytes32 h = keccak256("h");
        uint64 shortExp = _now() + 1 hours;
        vm.startPrank(alice);
        for (uint256 i; i < 15; ++i) {
            so.arm(leaseId, h, _now() + 10 days);
        }
        uint256 last = so.arm(leaseId, h, shortExp);
        assertEq(so.armedCount(leaseId), 16);
        vm.expectRevert(StandingOrders.TooManyArmed.selector);
        so.arm(leaseId, h, _now() + 1 days);

        // Cancelling frees a place.
        so.cancel(0);
        assertEq(so.armedCount(leaseId), 15);
        so.arm(leaseId, h, _now() + 1 days);
        vm.expectRevert(StandingOrders.TooManyArmed.selector);
        so.arm(leaseId, h, _now() + 1 days);

        // An expired order is not counted.
        vm.warp(shortExp);
        assertEq(so.armedCount(leaseId), 15);
        so.arm(leaseId, h, _now() + 1 days);
        assertEq(so.armedCount(leaseId), 16);
        vm.stopPrank();
        // The expired slip keeps its state.
        assertEq(uint8(so.slip(last).state), uint8(StandingOrders.State.ARMED));
        // Another Lease has its own count.
        uint256 other = _openFor(alice);
        vm.prank(alice);
        so.arm(other, h, _now() + 1 days);
        assertEq(so.armedCount(other), 1);
    }

    function test_cancel() public {
        uint256 id = _arm(alice, _order(StandingOrders.Kind.PRICE_BELOW, 1, 0), _now() + 1 days);
        vm.prank(stranger);
        vm.expectRevert(StandingOrders.NotWriter.selector);
        so.cancel(id);
        vm.expectEmit(address(so));
        emit Cancelled(id);
        vm.prank(agentA);
        so.cancel(id);
        assertEq(uint8(so.slip(id).state), uint8(StandingOrders.State.CANCELLED));
        assertEq(so.armedCount(leaseId), 0);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(StandingOrders.NotArmed.selector, StandingOrders.State.CANCELLED));
        so.cancel(id);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(StandingOrders.UnknownSlip.selector, 9));
        so.cancel(9);
    }

    function test_firePriceBelow() public {
        StandingOrders.Order memory o = _order(StandingOrders.Kind.PRICE_BELOW, 160e18, 0);
        uint256 id = _arm(agentA, o, _now() + 1 days);
        uint64 up = _epochAt(200e8);
        vm.prank(agentA);
        vm.expectRevert(StandingOrders.NotTriggered.selector);
        so.fire(id, o, up);

        uint64 down = _epochAt(150e8);
        vm.expectEmit(address(so));
        emit Fired(id, leaseId, down, true);
        vm.expectEmit(address(so));
        emit Revealed(id, o);
        vm.prank(agentA);
        so.fire(id, o, down);
        StandingOrders.Slip memory s = so.slip(id);
        assertEq(uint8(s.state), uint8(StandingOrders.State.FIRED));
        assertTrue(s.revealed);
        assertEq(s.epoch, down);
        assertEq(s.firedAt, _now());
        assertEq(so.armedCount(leaseId), 0);

        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(StandingOrders.NotArmed.selector, StandingOrders.State.FIRED));
        so.fire(id, o, down);
    }

    function test_fireAtTheTriggerItself() public {
        StandingOrders.Order memory below = _order(StandingOrders.Kind.PRICE_BELOW, 150e18, 0);
        StandingOrders.Order memory above = _order(StandingOrders.Kind.PRICE_ABOVE, 150e18, 0);
        uint256 id1 = _arm(alice, below, _now() + 1 days);
        uint256 id2 = _arm(alice, above, _now() + 1 days);
        uint64 e = _epochAt(150e8);
        vm.startPrank(alice);
        so.fire(id1, below, e);
        so.fire(id2, above, e);
        vm.stopPrank();
    }

    function test_firePriceAbove() public {
        StandingOrders.Order memory o = _order(StandingOrders.Kind.PRICE_ABOVE, 190e18, 0);
        uint256 id = _arm(alice, o, _now() + 1 days);
        uint64 down = _epochAt(150e8);
        vm.prank(alice);
        vm.expectRevert(StandingOrders.NotTriggered.selector);
        so.fire(id, o, down);
        uint64 up = _epochAt(200e8);
        vm.prank(alice);
        so.fire(id, o, up);
        assertEq(uint8(so.slip(id).state), uint8(StandingOrders.State.FIRED));
    }

    function test_fireTide() public {
        StandingOrders.Order memory open = _order(StandingOrders.Kind.TIDE, 0, uint8(MarketCalendar.State.OPEN));
        StandingOrders.Order memory pre = _order(StandingOrders.Kind.TIDE, 0, uint8(MarketCalendar.State.PRE_CLOSE));
        uint256 idOpen = _arm(alice, open, _now() + 3 days);
        uint256 idPre = _arm(alice, pre, _now() + 3 days);

        uint64 firstOpen = _openMarket(2); // warps 1 hour into the first window
        assertTrue(epochs.poke());
        uint64 eOpen = epochs.current();
        assertEq(epochs.epoch(eOpen).sessionState, uint8(MarketCalendar.State.OPEN));
        vm.prank(alice);
        vm.expectRevert(StandingOrders.NotTriggered.selector);
        so.fire(idPre, pre, eOpen);
        vm.prank(alice);
        so.fire(idOpen, open, eOpen);

        // Pre close starts preCloseSeconds before the window closes.
        vm.warp(uint256(firstOpen) + 6.5 hours - 1 hours);
        assertTrue(epochs.poke());
        uint64 ePre = epochs.current();
        assertEq(epochs.epoch(ePre).sessionState, uint8(MarketCalendar.State.PRE_CLOSE));
        vm.prank(alice);
        so.fire(idPre, pre, ePre);
        assertTrue(so.slip(idPre).revealed);
    }

    function test_fireChecks() public {
        vm.warp(vm.getBlockTimestamp() + 10); // arm after epoch 0 opened
        StandingOrders.Order memory o = _order(StandingOrders.Kind.PRICE_BELOW, 160e18, 0);
        uint64 exp = _now() + 1 days;
        uint256 id = _arm(alice, o, exp);
        uint64 e = _epochAt(150e8);

        // Another order.
        StandingOrders.Order memory wrong = StandingOrders.Order(
            o.leaseId, o.slot, o.kind, o.triggerWad, o.tideState, o.actionBps, o.reduce, o.expiresAt, o.salt + 1000
        );
        vm.startPrank(alice);
        vm.expectRevert(StandingOrders.HashMismatch.selector);
        so.fire(id, wrong, e);
        // An epoch that does not exist.
        vm.expectRevert(abi.encodeWithSelector(StandingOrders.UnknownEpoch.selector, e + 1));
        so.fire(id, o, e + 1);
        // An epoch opened before the order was armed.
        uint64 openedAt0 = epochs.epoch(0).openedAt;
        vm.expectRevert(abi.encodeWithSelector(StandingOrders.EpochOutsideWindow.selector, openedAt0));
        so.fire(id, o, 0);
        vm.stopPrank();
        vm.prank(stranger);
        vm.expectRevert(StandingOrders.NotWriter.selector);
        so.fire(id, o, e);

        // An epoch opened at or after the expiry.
        vm.warp(exp);
        uint64 late = _epochAt(140e8);
        uint64 lateAt = epochs.epoch(late).openedAt;
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(StandingOrders.EpochOutsideWindow.selector, lateAt));
        so.fire(id, o, late);
        // The trigger held in time; recording it late is allowed, as the spec reads.
        vm.prank(alice);
        so.fire(id, o, e);
    }

    function test_fireLeaseMismatch() public {
        // Armed on this Lease with the hash of an order for another Lease.
        StandingOrders.Order memory o = _order(StandingOrders.Kind.PRICE_BELOW, 160e18, 0);
        o.leaseId = leaseId + 7;
        bytes32 h = so.orderHash(o);
        vm.prank(alice);
        uint256 id = so.arm(leaseId, h, _now() + 1 days);
        uint64 e = _epochAt(150e8);
        vm.prank(alice);
        vm.expectRevert(StandingOrders.LeaseMismatch.selector);
        so.fire(id, o, e);
    }

    function test_firePriceRulesOnStaleAndBadSlots() public {
        // A stale price is 0 and never triggers, even a PRICE_ABOVE at 0.
        StandingOrders.Order memory above0 = _order(StandingOrders.Kind.PRICE_ABOVE, 0, 0);
        StandingOrders.Order memory below = _order(StandingOrders.Kind.PRICE_BELOW, 1000e18, 0);
        StandingOrders.Order memory unlisted = _order(StandingOrders.Kind.PRICE_BELOW, 1000e18, 0);
        unlisted.slot = 5;
        StandingOrders.Order memory bad = _order(StandingOrders.Kind.PRICE_BELOW, 1000e18, 0);
        bad.slot = 32;
        uint256 id1 = _arm(alice, above0, _now() + 10 days);
        uint256 id2 = _arm(alice, below, _now() + 10 days);
        uint256 id3 = _arm(alice, unlisted, _now() + 10 days);
        uint256 id4 = _arm(alice, bad, _now() + 10 days);
        vm.warp(vm.getBlockTimestamp() + 4 days); // the closed heartbeat is 3 days
        assertTrue(epochs.poke());
        uint64 e = epochs.current();
        assertEq(epochs.epoch(e).prices[NVDA_SLOT], 0);
        assertEq(epochs.epoch(e).prices[0], 1e18); // USDG is never stale
        vm.startPrank(alice);
        vm.expectRevert(StandingOrders.NotTriggered.selector);
        so.fire(id1, above0, e);
        vm.expectRevert(StandingOrders.NotTriggered.selector);
        so.fire(id2, below, e);
        vm.expectRevert(StandingOrders.NotTriggered.selector);
        so.fire(id3, unlisted, e);
        vm.expectRevert(abi.encodeWithSelector(StandingOrders.BadSlot.selector, 32));
        so.fire(id4, bad, e);
        vm.stopPrank();
    }

    function test_fireSealed() public {
        uint256 id = _arm(agentA, _order(StandingOrders.Kind.PRICE_BELOW, 1, 0), _now() + 1 days);
        vm.prank(stranger);
        vm.expectRevert(StandingOrders.NotWriter.selector);
        so.fireSealed(id);
        uint64 cur = epochs.current();
        vm.expectEmit(address(so));
        emit Fired(id, leaseId, cur, false);
        vm.prank(agentA);
        so.fireSealed(id);
        StandingOrders.Slip memory s = so.slip(id);
        assertEq(uint8(s.state), uint8(StandingOrders.State.FIRED));
        assertFalse(s.revealed);
        assertEq(s.epoch, cur);
        assertEq(s.firedAt, _now());
        assertEq(so.armedCount(leaseId), 0);
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(StandingOrders.NotArmed.selector, StandingOrders.State.FIRED));
        so.fireSealed(id);
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(StandingOrders.NotArmed.selector, StandingOrders.State.FIRED));
        so.cancel(id);
    }
}

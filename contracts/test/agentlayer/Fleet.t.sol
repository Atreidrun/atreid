// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AgentLayerBase} from "./AgentLayerBase.t.sol";
import {PiVerifier} from "./HandshakeGate.t.sol";
import {AgentRegistry} from "../../src/agentlayer/AgentRegistry.sol";
import {Fleet} from "../../src/agentlayer/Fleet.sol";
import {PilotDesk} from "../../src/agentlayer/PilotDesk.sol";
import {StormDesk} from "../../src/agentlayer/StormDesk.sol";
import {LeaseRegistry} from "../../src/veil/LeaseRegistry.sol";

contract FleetTest is AgentLayerBase {
    StormDesk desk;
    Fleet fleet;
    address alice = makeAddr("alice");
    bytes32 constant GENE = keccak256("genome");
    uint128 constant SEED = 10e6;

    function setUp() public override {
        super.setUp();
        PilotDesk pilots = new PilotDesk(IERC20(address(usdg)), reg, 25e6, 1000e6);
        desk = new StormDesk(pool, risk, epochs, pilots, new PiVerifier(), IERC20(address(usdg)), 0.5e6);
        fleet = new Fleet(reg, desk);
        _toWeek(desk.weekNow() + 1);
    }

    function _toWeek(uint64 w) internal {
        vm.warp(uint256(w) * 7 days);
    }

    function _agent(address who) internal returns (address a, uint256 leaseId) {
        leaseId = _leaseAt(who, 0);
        (a,) = _newAgent(who, leaseId, 0);
    }

    function _launch(uint128 ceiling) internal returns (uint256 id) {
        vm.prank(alice);
        id = fleet.launch(SEED, ceiling);
    }

    function _add(uint256 id, address parent) internal returns (address a, uint256 leaseId) {
        (a, leaseId) = _agent(alice);
        vm.prank(alice);
        fleet.addStrain(id, a, parent, GENE);
    }

    /// What StormDesk would answer after `rate`; the real path is tested in StormDesk.t.sol.
    function _rated(uint256 leaseId, uint8 level) internal {
        StormDesk.Rating memory r = StormDesk.Rating(level, desk.weekNow(), 1, uint64(vm.getBlockTimestamp()), 1);
        vm.mockCall(address(desk), abi.encodeCall(StormDesk.rating, (leaseId)), abi.encode(r));
    }

    function _pass(address a, uint256 leaseId, uint8 level) internal {
        _rated(leaseId, level);
        fleet.record(a);
        _toWeek(desk.weekNow() + 1);
    }

    function test_constructorWantsOneCore() public {
        vm.expectRevert(Fleet.InvalidParams.selector);
        new Fleet(AgentRegistry(address(0)), desk);
        vm.expectRevert(Fleet.InvalidParams.selector);
        new Fleet(reg, StormDesk(address(0)));
        AgentRegistry other = new AgentRegistry(LeaseRegistry(makeAddr("otherLeases")));
        vm.expectRevert(Fleet.InvalidParams.selector);
        new Fleet(other, desk);
    }

    function test_launchChecks() public {
        vm.expectRevert(Fleet.InvalidParams.selector);
        fleet.launch(0, 1);
        vm.expectRevert(Fleet.InvalidParams.selector);
        fleet.launch(2, 1);
        uint256 id = _launch(100e6);
        assertEq(id, 1);
        assertEq(fleet.fleetCount(), 1);
        assertEq(fleet.fleet(1).owner, alice);
        vm.expectRevert(abi.encodeWithSelector(Fleet.UnknownFleet.selector, 0));
        fleet.fleet(0);
    }

    function test_onlyOwnLeaseAgentsJoinOnce() public {
        uint256 id = _launch(100e6);
        (address a, uint256 leaseId) = _add(id, address(0));
        assertEq(fleet.budgetOf(a), SEED);
        assertEq(fleet.strain(a).generation, 1);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Fleet.AlreadyInFleet.selector, a));
        fleet.addStrain(id, a, address(0), GENE);

        (address b,) = _agent(stranger);
        vm.expectRevert(Fleet.NotOwner.selector);
        fleet.addStrain(id, b, address(0), GENE);
        vm.prank(alice);
        vm.expectRevert(Fleet.NotOwner.selector);
        fleet.addStrain(id, b, address(0), GENE);

        (address noLease,) = _newAgent(alice, 0, 0);
        vm.prank(alice);
        vm.expectRevert(Fleet.NotLeaseAgent.selector);
        fleet.addStrain(id, noLease, address(0), GENE);

        // A second agent on the same Lease would count one rating twice.
        (address twin,) = _newAgent(alice, leaseId, 0);
        vm.prank(alice);
        vm.expectRevert(Fleet.NotLeaseAgent.selector);
        fleet.addStrain(id, twin, address(0), GENE);

        address child = _addCompartment(alice, a, CHILD_PK, 1, 1, uint64(vm.getBlockTimestamp() + 1 days));
        vm.prank(alice);
        vm.expectRevert(Fleet.NotLeaseAgent.selector);
        fleet.addStrain(id, child, address(0), GENE);

        (address c,) = _agent(alice);
        vm.prank(alice);
        vm.expectRevert(Fleet.InvalidParams.selector);
        fleet.addStrain(id, c, address(0), bytes32(0));
    }

    function test_twoWeeksInARowRaiseOneStage() public {
        uint256 id = _launch(100e6);
        (address a, uint256 l) = _add(id, address(0));
        vm.expectRevert(Fleet.NotRatedThisWeek.selector);
        fleet.record(a);
        _rated(l, 1);
        fleet.record(a);
        assertEq(fleet.strain(a).passes, 1);
        uint64 w = desk.weekNow();
        vm.expectRevert(abi.encodeWithSelector(Fleet.AlreadyRecorded.selector, w));
        fleet.record(a);
        _toWeek(w + 1);
        // Last week's rating is not this week's.
        vm.expectRevert(Fleet.NotRatedThisWeek.selector);
        fleet.record(a);
        _pass(a, l, 1);
        assertEq(fleet.stageOf(a), 1);
        assertEq(fleet.budgetOf(a), 2 * SEED);
        assertEq(fleet.fleet(id).allotted, 2 * SEED);
        // Level 1 only keeps stage 1; level 2 counts toward stage 2.
        _pass(a, l, 1);
        assertEq(fleet.strain(a).passes, 0);
        _pass(a, l, 2);
        _pass(a, l, 2);
        assertEq(fleet.budgetOf(a), 4 * SEED);
        _rated(l, 1);
        vm.expectRevert(abi.encodeWithSelector(Fleet.LevelTooLow.selector, 1, 2));
        fleet.record(a);
    }

    function test_passesMustBeConsecutive() public {
        (address a, uint256 l) = _add(_launch(100e6), address(0));
        _pass(a, l, 1);
        _toWeek(desk.weekNow() + 1); // one week skipped
        _pass(a, l, 1);
        assertEq(fleet.stageOf(a), 0);
        assertEq(fleet.strain(a).passes, 1);
        _pass(a, l, 1);
        assertEq(fleet.stageOf(a), 1);
    }

    function test_silenceShrinksTheBudgetWithoutACall() public {
        uint256 id = _launch(1000e6);
        (address a, uint256 l) = _add(id, address(0));
        for (uint8 i; i < 4; ++i) {
            _pass(a, l, i < 2 ? 1 : 2);
        }
        uint64 last = fleet.strain(a).lastWeek;
        assertEq(fleet.stageOf(a), 2);
        _toWeek(last + 2);
        assertEq(fleet.stageOf(a), 2);
        _toWeek(last + 3); // two full weeks missed
        assertEq(fleet.budgetOf(a), 2 * SEED);
        _toWeek(last + 5);
        assertEq(fleet.budgetOf(a), SEED);
        assertEq(fleet.fleet(id).allotted, 4 * SEED);
        fleet.settle(a);
        assertEq(fleet.fleet(id).allotted, SEED);
        assertEq(fleet.budgetOf(a), SEED);
        _toWeek(last + 500);
        fleet.settle(a);
        assertEq(fleet.fleet(id).allotted, SEED);
    }

    function test_ceilingHoldsAndTheProofWaits() public {
        uint256 id = _launch(25e6);
        (address a, uint256 l) = _add(id, address(0));
        (address b,) = _add(id, address(0));
        _pass(a, l, 1);
        _pass(a, l, 1);
        assertEq(fleet.stageOf(a), 0, "10 + 10 + 10 is over 25");
        (address c,) = _agent(alice);
        vm.prank(alice);
        vm.expectRevert(Fleet.OverCeiling.selector);
        fleet.addStrain(id, c, address(0), GENE);
        vm.prank(alice);
        fleet.retire(b);
        _pass(a, l, 1);
        assertEq(fleet.stageOf(a), 1);
        assertEq(fleet.fleet(id).allotted, 20e6);
    }

    function test_childrenNeedAProvenParent() public {
        uint256 id = _launch(100e6);
        (address a, uint256 l) = _add(id, address(0));
        (address b,) = _agent(alice);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Fleet.ParentNotProven.selector, a));
        fleet.addStrain(id, b, a, GENE);
        _pass(a, l, 1);
        _pass(a, l, 1);
        vm.prank(alice);
        fleet.addStrain(id, b, a, GENE);
        assertEq(fleet.strain(b).generation, 2);
        assertEq(fleet.membersOf(id).length, 2);
        // Not across fleets.
        uint256 id2 = _launch(100e6);
        (address c,) = _agent(alice);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Fleet.ParentNotProven.selector, a));
        fleet.addStrain(id2, c, a, GENE);
    }

    function test_retire() public {
        uint256 id = _launch(100e6);
        (address a, uint256 l) = _add(id, address(0));
        vm.prank(stranger);
        vm.expectRevert(Fleet.StillAlive.selector);
        fleet.retire(a);
        vm.prank(alice);
        reg.cut(a);
        assertEq(fleet.budgetOf(a), 0, "a cut strain has no budget at once");
        _rated(l, 1);
        vm.expectRevert(Fleet.Retired.selector);
        fleet.record(a);
        vm.prank(stranger);
        fleet.retire(a);
        assertEq(fleet.fleet(id).allotted, 0);
        vm.prank(alice);
        vm.expectRevert(Fleet.Retired.selector);
        fleet.retire(a);
        vm.expectRevert(abi.encodeWithSelector(Fleet.UnknownStrain.selector, stranger));
        fleet.retire(stranger);
    }

    function test_aLapsedLeaseEndsTheStrain() public {
        (address a, uint256 l) = _add(_launch(100e6), address(0));
        _lapseTiered(l);
        assertEq(fleet.budgetOf(a), 0);
        vm.prank(stranger);
        fleet.retire(a);
    }

    /// Whatever happens, living budgets fit under the ceiling.
    function testFuzz_budgetsStayUnderTheCeiling(uint256 seed, uint128 ceiling) public {
        ceiling = uint128(bound(ceiling, 3 * SEED, 40 * SEED));
        uint256 id = _launch(ceiling);
        address[3] memory a;
        uint256[3] memory l;
        for (uint256 i; i < 3; ++i) {
            (a[i], l[i]) = _add(id, address(0));
        }
        for (uint256 step; step < 24; ++step) {
            for (uint256 i; i < 3; ++i) {
                uint256 r = uint256(keccak256(abi.encode(seed, step, i)));
                if (r % 32 == 0) {
                    vm.prank(alice);
                    try fleet.retire(a[i]) {} catch {}
                } else if (r % 32 == 1) {
                    fleet.settle(a[i]);
                } else if (r % 32 > 3) {
                    _rated(l[i], uint8((r >> 8) % 4) + 1);
                    try fleet.record(a[i]) {} catch {}
                }
            }
            uint256 sum;
            for (uint256 i; i < 3; ++i) {
                sum += fleet.budgetOf(a[i]);
            }
            assertLe(sum, fleet.fleet(id).allotted);
            assertLe(fleet.fleet(id).allotted, ceiling);
            uint256 skip = uint256(keccak256(abi.encode(seed, step))) % 8 == 0 ? 3 : 0;
            _toWeek(desk.weekNow() + 1 + uint64(skip));
        }
    }
}

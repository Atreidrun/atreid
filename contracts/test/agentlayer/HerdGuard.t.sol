// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {AgentLayerBase} from "./AgentLayerBase.t.sol";
import {PiVerifier, RevertingVerifier} from "./HandshakeGate.t.sol";
import {AgentRegistry} from "../../src/agentlayer/AgentRegistry.sol";
import {HerdGuard} from "../../src/agentlayer/HerdGuard.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";

contract HerdGuardTest is AgentLayerBase {
    PiVerifier pv;
    HerdGuard guard;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");
    uint256 constant BAD = 103;

    function setUp() public override {
        super.setUp();
        pv = new PiVerifier();
        guard = new HerdGuard(reg, pv);
        vm.warp((uint256(guard.seasonNow()) + 1) * 90 days + 1 days);
    }

    function _leaves(uint256 fp) internal view returns (uint256[8] memory l) {
        uint256[8] memory f = [uint256(101), 102, fp, 0, 0, 0, 0, 0];
        for (uint256 i; i < 8; ++i) {
            l[i] = guard.leafOf(f[i], i + 1);
        }
    }

    function _sealed(address who, uint256 fp) internal returns (address a) {
        uint256 leaseId = _leaseAt(who, 0);
        (a,) = _newAgent(who, leaseId, 0);
        uint256 c = guard.manifestOf(a, _leaves(fp));
        vm.prank(who);
        guard.seal(a, c);
    }

    function _cutAndReport(address who, uint256 fp) internal returns (address a) {
        a = _sealed(who, fp);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.prank(who);
        reg.cut(a);
        uint256[8] memory l = _leaves(fp);
        vm.prank(who);
        guard.report(a, 2, fp, 3, l);
    }

    function test_constructorChecks() public {
        vm.expectRevert(HerdGuard.InvalidParams.selector);
        new HerdGuard(AgentRegistry(address(0)), pv);
        vm.expectRevert(HerdGuard.InvalidParams.selector);
        new HerdGuard(reg, IVerifier(address(0)));
    }

    /// The same numbers as packages/circuits/herd and packages/sdk/test.
    function test_crossVectors() public {
        assertEq(
            guard.manifestOf(address(0xa11ce), _leaves(103)),
            10510982095522161026733372953039336316040705030567473259330730366217948296224
        );
        vm.warp(uint256(231) * 90 days + 1 days);
        _cutAndReport(alice, 201);
        _cutAndReport(bob, 201);
        _cutAndReport(alice, 202);
        _cutAndReport(bob, 202);
        assertEq(guard.accOf(231), 19644873890249343643663134251967436992147314982136165351363864628808593793968);
    }

    function test_sealChecks() public {
        (address a,) = _newAgent(alice, 0, 0);
        uint256 field = guard.FIELD();
        vm.expectRevert(HerdGuard.NotOwner.selector);
        guard.seal(a, 1);
        vm.startPrank(alice);
        vm.expectRevert(HerdGuard.InvalidParams.selector);
        guard.seal(a, 0);
        vm.expectRevert(HerdGuard.InvalidParams.selector);
        guard.seal(a, field);
        guard.seal(a, 5);
        reg.cut(a);
        vm.expectRevert(HerdGuard.NotActive.selector);
        guard.seal(a, 6);
        vm.stopPrank();
        assertEq(guard.manifest(a).commitment, 5);
    }

    function test_twoOwnersListAComponent() public {
        uint64 s = guard.seasonNow();
        uint256 empty = guard.accOf(s);
        _cutAndReport(alice, BAD);
        assertEq(guard.threats(s).length, 0);
        _cutAndReport(bob, BAD);
        assertEq(guard.threats(s).length, 1);
        assertEq(guard.threats(s)[0], BAD);
        assertNotEq(guard.accOf(s), empty);
        // A third report changes nothing.
        _cutAndReport(carol, BAD);
        assertEq(guard.threats(s).length, 1);
        assertEq(guard.reports(s, BAD), 3);
    }

    function test_oneOwnerCountsOnce() public {
        _cutAndReport(alice, BAD);
        address a = _sealed(alice, BAD);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.prank(alice);
        reg.cut(a);
        uint256[8] memory l = _leaves(BAD);
        vm.prank(alice);
        vm.expectRevert(HerdGuard.AlreadyReported.selector);
        guard.report(a, 2, BAD, 3, l);
    }

    function test_reportChecks() public {
        uint256[8] memory l = _leaves(BAD);
        uint256[8] memory other = _leaves(999);
        address a = _sealed(alice, BAD);
        vm.expectRevert(HerdGuard.NotOwner.selector);
        guard.report(a, 2, BAD, 3, l);
        vm.startPrank(alice);
        vm.expectRevert(HerdGuard.NotCut.selector);
        guard.report(a, 2, BAD, 3, l);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        reg.cut(a);
        vm.expectRevert(HerdGuard.WrongOpening.selector);
        guard.report(a, 1, BAD, 3, l);
        vm.expectRevert(HerdGuard.WrongOpening.selector);
        guard.report(a, 2, BAD + 1, 3, l);
        vm.expectRevert(HerdGuard.WrongOpening.selector);
        guard.report(a, 8, BAD, 3, l);
        vm.expectRevert(HerdGuard.WrongOpening.selector);
        guard.report(a, 3, 0, 4, l); // an empty place is no component
        vm.expectRevert(HerdGuard.WrongOpening.selector);
        guard.report(a, 2, 999, 3, other); // not the manifest that was sealed
        guard.report(a, 2, BAD, 3, l);
        vm.expectRevert(HerdGuard.AlreadyReported.selector);
        guard.report(a, 0, 101, 1, l);
        vm.stopPrank();
    }

    function test_aManifestSealedJustBeforeTheCutIsRefused() public {
        address a = _sealed(alice, BAD);
        vm.warp(vm.getBlockTimestamp() + 1 days - 1);
        vm.prank(alice);
        reg.cut(a);
        uint256[8] memory l = _leaves(BAD);
        vm.prank(alice);
        vm.expectRevert(HerdGuard.SealedTooLate.selector);
        guard.report(a, 2, BAD, 3, l);
    }

    function test_reportsNeedALeaseAndAManifest() public {
        uint256[8] memory l = _leaves(BAD);
        (address a,) = _newAgent(alice, 0, 0);
        uint256 leaseId = _leaseAt(alice, 0);
        (address b,) = _newAgent(alice, leaseId, 0);
        vm.startPrank(alice);
        reg.cut(a);
        vm.expectRevert(HerdGuard.NoLease.selector);
        guard.report(a, 2, BAD, 3, l);
        reg.cut(b);
        vm.expectRevert(HerdGuard.NotSealed.selector);
        guard.report(b, 2, BAD, 3, l);
        vm.stopPrank();
    }

    function test_immunityLastsUntilTheListGrows() public {
        address a = _sealed(carol, 500);
        vm.expectRevert(HerdGuard.EmptyList.selector);
        guard.prove(a, "good");
        _cutAndReport(alice, BAD);
        _cutAndReport(bob, BAD);
        uint64 s = guard.seasonNow();
        assertFalse(guard.isImmune(a));
        vm.expectRevert(HerdGuard.InvalidProof.selector);
        guard.prove(a, "bad");
        pv.expect(guard.publicInputs(a, guard.manifest(a).commitment, guard.accOf(s), 1));
        vm.prank(stranger);
        guard.prove(a, "good");
        assertTrue(guard.isImmune(a));
        _cutAndReport(alice, 777);
        assertTrue(guard.isImmune(a));
        _cutAndReport(bob, 777);
        assertFalse(guard.isImmune(a), "a new entry makes the proof out of date");
    }

    function test_aNewManifestOrACutDropsTheProof() public {
        address a = _sealed(carol, 500);
        _cutAndReport(alice, BAD);
        _cutAndReport(bob, BAD);
        guard.prove(a, "good");
        vm.prank(carol);
        guard.seal(a, 42);
        assertFalse(guard.isImmune(a));
        guard.prove(a, "good");
        assertTrue(guard.isImmune(a));
        vm.prank(carol);
        reg.cut(a);
        assertFalse(guard.isImmune(a));
        vm.expectRevert(HerdGuard.NotActive.selector);
        guard.prove(a, "good");
        (address none,) = _newAgent(carol, 0, 0);
        vm.expectRevert(HerdGuard.NotSealed.selector);
        guard.prove(none, "good");
    }

    function test_everySeasonStartsEmpty() public {
        address a = _sealed(carol, 500);
        _cutAndReport(alice, BAD);
        _cutAndReport(bob, BAD);
        guard.prove(a, "good");
        vm.warp((uint256(guard.seasonNow()) + 1) * 90 days);
        assertEq(guard.threats(guard.seasonNow()).length, 0);
        assertFalse(guard.isImmune(a));
    }

    function test_aRevertingVerifierIsARefusal() public {
        guard = new HerdGuard(reg, new RevertingVerifier());
        address a = _sealed(carol, 500);
        _cutAndReport(alice, BAD);
        _cutAndReport(bob, BAD);
        vm.expectRevert(HerdGuard.InvalidProof.selector);
        guard.prove(a, "good");
    }
}

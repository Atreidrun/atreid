// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {AgentLayerBase} from "./AgentLayerBase.t.sol";
import {AgentRegistry} from "../../src/agentlayer/AgentRegistry.sol";
import {HandshakeRoster} from "../../src/agentlayer/HandshakeRoster.sol";
import {CreditRegistry} from "../../src/CreditRegistry.sol";
import {LeaseRegistry} from "../../src/veil/LeaseRegistry.sol";
import {MerkleTree} from "../../src/libraries/MerkleTree.sol";
import {Poseidon2} from "../../src/libraries/Poseidon2.sol";
import {IPoseidon2} from "poseidon2-evm/IPoseidon2.sol";

/// Shared by the roster and gate suites: a roster on the core, Leases with handshake agents, and the tree rebuilt
/// off chain with the same hasher.
abstract contract RosterBase is AgentLayerBase {
    HandshakeRoster roster;

    function setUp() public virtual override {
        super.setUp();
        roster = new HandshakeRoster(reg, leases, credit, hasher);
    }

    /// A Lease owned by `who` at tier `t` with a top agent holding handshake key `keyHash`.
    function _hsAgent(address who, uint8 t, uint256 keyHash) internal returns (address a, uint256 leaseId) {
        leaseId = _leaseAt(who, t);
        (a,) = _newAgent(who, leaseId, keyHash);
    }

    /// Raising one Lease's tier waits days, so the others go stale: one hour later, records a health proof for
    /// each.
    function _freshAll(uint256[] memory ids) internal {
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        for (uint256 i; i < ids.length; ++i) {
            _fresh(ids[i]);
        }
    }

    function _ids(uint256 a, uint256 b) internal pure returns (uint256[] memory ids) {
        ids = new uint256[](2);
        ids[0] = a;
        ids[1] = b;
    }

    function _expectedLeaf(uint256 keyHash, uint256 tier, uint256 lastProof, uint256 clean, uint256 epoch)
        internal
        pure
        returns (uint256)
    {
        uint256[] memory xs = new uint256[](6);
        xs[0] = 0x68616e647368616b652e6c656166; // "handshake.leaf"
        xs[1] = keyHash;
        xs[2] = tier;
        xs[3] = lastProof;
        xs[4] = clean;
        xs[5] = epoch;
        return Poseidon2.hash(xs);
    }

    /// Root of a depth 32 tree holding `leaves` from index 0, empty leaves 0, hashed with the deployed hasher.
    function _rootOf(uint256[] memory leaves) internal view returns (uint256) {
        uint256[] memory layer = leaves;
        for (uint256 level; level < MerkleTree.DEPTH; ++level) {
            uint256 n = (layer.length + 1) / 2;
            if (n == 0) n = 1;
            uint256[] memory next = new uint256[](n);
            for (uint256 i; i < n; ++i) {
                uint256 l = 2 * i < layer.length ? layer[2 * i] : MerkleTree.zero(level);
                uint256 r = 2 * i + 1 < layer.length ? layer[2 * i + 1] : MerkleTree.zero(level);
                next[i] = hasher.hash_2(l, r);
            }
            layer = next;
        }
        return layer[0];
    }
}

contract HandshakeRosterTest is RosterBase {
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    event Enrolled(uint64 indexed epoch, address indexed agent, uint256 index, uint256 leaf, uint256 root);

    function test_constructorChecks() public {
        vm.expectRevert(HandshakeRoster.InvalidParams.selector);
        new HandshakeRoster(AgentRegistry(address(0)), leases, credit, hasher);
        vm.expectRevert(HandshakeRoster.InvalidParams.selector);
        new HandshakeRoster(reg, leases, credit, IPoseidon2(address(0)));
        // The registry must read the same LeaseRegistry, and the Leases the same CreditRegistry.
        AgentRegistry other = new AgentRegistry(LeaseRegistry(makeAddr("otherLeases")));
        vm.expectRevert(HandshakeRoster.InvalidParams.selector);
        new HandshakeRoster(other, leases, credit, hasher);
        vm.expectRevert(HandshakeRoster.InvalidParams.selector);
        new HandshakeRoster(reg, leases, CreditRegistry(makeAddr("otherCredit")), hasher);
    }

    function test_constants() public view {
        assertEq(roster.EPOCH(), 1 hours);
        assertEq(roster.FRESH(), 12 hours);
        assertEq(roster.HS_LEAF(), uint256(bytes32(bytes("handshake.leaf"))) >> (18 * 8));
        assertEq(roster.epochNow(), vm.getBlockTimestamp() / 1 hours);
    }

    function test_enrollAndRebuildTheTreeOffChain() public {
        (address a1, uint256 l1) = _hsAgent(alice, 2, 1111);
        (address a2, uint256 l2) = _hsAgent(bob, 1, 2222);
        (address a3, uint256 l3) = _hsAgent(makeAddr("carol"), 0, 3333);
        uint256[] memory ids = new uint256[](3);
        ids[0] = l1;
        ids[1] = l2;
        ids[2] = l3;
        _freshAll(ids);
        uint64 e = roster.epochNow();
        assertEq(roster.rootOf(e), 0);
        assertEq(roster.sizeOf(e), 0);

        uint256[] memory leaves = new uint256[](3);
        leaves[0] = _expectedLeaf(1111, 2, leases.lease(l1).lastProof, 1, e);
        leaves[1] = _expectedLeaf(2222, 1, leases.lease(l2).lastProof, 1, e);
        leaves[2] = _expectedLeaf(3333, 0, leases.lease(l3).lastProof, 1, e);
        assertEq(roster.leafOf(1111, 2, leases.lease(l1).lastProof, true, e), leaves[0]);

        uint256[] memory one = new uint256[](1);
        one[0] = leaves[0];
        uint256 root1 = _rootOf(one);
        vm.expectEmit(address(roster));
        emit Enrolled(e, a1, 0, leaves[0], root1);
        (uint256 idx, uint256 root) = roster.enroll(a1);
        assertEq(idx, 0);
        assertEq(root, root1);

        vm.prank(stranger); // anyone may enroll
        roster.enroll(a2);
        (idx, root) = roster.enroll(a3);
        assertEq(idx, 2);
        assertEq(root, _rootOf(leaves));
        assertEq(roster.rootOf(e), _rootOf(leaves));
        assertEq(roster.sizeOf(e), 3);
        assertTrue(roster.enrolled(e, a1) && roster.enrolled(e, a2) && roster.enrolled(e, a3));
        assertTrue(roster.isKnownRoot(e, root1)); // earlier roots stay known
        assertTrue(roster.isKnownRoot(e, root));
        assertFalse(roster.isKnownRoot(e + 1, root));
        assertFalse(roster.isKnownRoot(e, root + 1));
        // The empty tree's root is never known, not even for an epoch with leaves.
        assertFalse(roster.isKnownRoot(e, MerkleTree.zero(MerkleTree.DEPTH)));
        assertFalse(roster.isKnownRoot(e + 1, MerkleTree.zero(MerkleTree.DEPTH)));
    }

    function test_oneTreePerEpoch() public {
        (address a1, uint256 l1) = _hsAgent(alice, 1, 1111);
        (address a2, uint256 l2) = _hsAgent(bob, 1, 2222);
        _freshAll(_ids(l1, l2));
        uint64 e = roster.epochNow();
        roster.enroll(a1);
        roster.enroll(a2);
        uint256 rootE = roster.rootOf(e);

        vm.expectRevert(abi.encodeWithSelector(HandshakeRoster.AlreadyEnrolled.selector, e));
        roster.enroll(a1);

        vm.warp(vm.getBlockTimestamp() + 1 hours);
        uint64 e2 = roster.epochNow();
        assertEq(e2, e + 1);
        assertFalse(roster.enrolled(e2, a1));
        (uint256 idx, uint256 root2) = roster.enroll(a1);
        assertEq(idx, 0);
        assertEq(roster.sizeOf(e2), 1);
        assertEq(roster.sizeOf(e), 2);
        assertEq(roster.rootOf(e), rootE); // the old tree is frozen
        assertTrue(root2 != rootE);
        // The new leaf commits to the new epoch.
        uint256 lp = leases.lease(reg.agent(a1).leaseId).lastProof;
        uint256[] memory one = new uint256[](1);
        one[0] = _expectedLeaf(1111, 1, lp, 1, e2);
        assertEq(root2, _rootOf(one));
        assertFalse(roster.isKnownRoot(e2, rootE));
    }

    function test_leafCarriesALapseOnRecord() public {
        (address a1, uint256 l1) = _hsAgent(alice, 1, 1111);
        // A lapse on record with the Lease active again (the pool can mark it).
        vm.prank(address(pool));
        credit.downgrade(l1, 0, true);
        assertTrue(credit.lapsedOnRecord(l1));
        uint64 e = roster.epochNow();
        roster.enroll(a1);
        uint256[] memory one = new uint256[](1);
        one[0] = _expectedLeaf(1111, 0, leases.lease(l1).lastProof, 0, e);
        assertEq(roster.rootOf(e), _rootOf(one));
    }

    function test_enrollRejects() public {
        // Unknown agent.
        vm.expectRevert(abi.encodeWithSelector(HandshakeRoster.AgentNotActive.selector, stranger));
        roster.enroll(stranger);

        // No Lease.
        (address noLease,) = _newAgent(alice, 0, 0);
        vm.expectRevert(HandshakeRoster.NoLease.selector);
        roster.enroll(noLease);

        // No handshake key.
        uint256 l1 = _leaseAt(alice, 1);
        (address noKey,) = _newAgent(alice, l1, 0);
        vm.expectRevert(HandshakeRoster.NoHandshakeKey.selector);
        roster.enroll(noKey);

        // A compartment is not a top agent.
        address top = _register(alice, AGENT_PK, l1, 1111);
        address child = _addCompartment(alice, top, CHILD_PK, 0x1, 10e6, uint64(vm.getBlockTimestamp() + 1 days));
        vm.expectRevert(HandshakeRoster.NotTopAgent.selector);
        roster.enroll(child);

        // Cut.
        (address cutA,) = _newAgent(alice, l1, 4444);
        vm.prank(alice);
        reg.cut(cutA);
        vm.expectRevert(abi.encodeWithSelector(HandshakeRoster.AgentNotActive.selector, cutA));
        roster.enroll(cutA);
    }

    function test_enrollNeedsAnActiveFreshLease() public {
        (address a1, uint256 l1) = _hsAgent(alice, 1, 1111);
        // Frozen.
        _freeze(l1);
        vm.expectRevert(abi.encodeWithSelector(HandshakeRoster.LeaseNotActive.selector, l1));
        roster.enroll(a1);
        vm.prank(guardian);
        leases.setFrozen(l1, false);

        // Fresh up to exactly FRESH after the last proof, not a second later.
        uint64 last = leases.lease(l1).lastProof;
        vm.warp(uint256(last) + 12 hours);
        roster.enroll(a1);
        vm.warp(uint256(last) + 12 hours + 1 hours);
        vm.expectRevert(abi.encodeWithSelector(HandshakeRoster.ProofNotFresh.selector, last));
        roster.enroll(a1);
        _fresh(l1);
        roster.enroll(a1);

        // Lapsed.
        (address a2, uint256 l2) = _hsAgent(bob, 1, 2222);
        _lapse(l2);
        vm.expectRevert(abi.encodeWithSelector(HandshakeRoster.LeaseNotActive.selector, l2));
        roster.enroll(a2);
    }
}

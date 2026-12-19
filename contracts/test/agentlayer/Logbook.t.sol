// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {AgentLayerBase} from "./AgentLayerBase.t.sol";
import {AgentRegistry} from "../../src/agentlayer/AgentRegistry.sol";
import {Logbook} from "../../src/agentlayer/Logbook.sol";
import {LeaseRegistry} from "../../src/veil/LeaseRegistry.sol";

contract LogbookTest is AgentLayerBase {
    Logbook lb;
    address alice = makeAddr("alice");
    uint256 leaseId;
    bytes32 logKey;
    bytes32 commit;
    address agentA;

    event KeyCommitSet(uint256 indexed leaseId, bytes32 commit);
    event Entry(uint256 indexed leaseId, uint64 indexed index, address writer, uint64 at, bytes entry);
    event Opened(uint256 indexed leaseId, bytes32 logKey, bool byOwner);
    event KeyMismatch(uint256 indexed leaseId);

    function setUp() public override {
        super.setUp();
        lb = new Logbook(leases, reg);
        leaseId = _openRevealable(alice, VIEW_KEY);
        logKey = lb.deriveKey(leaseId, VIEW_KEY);
        commit = keccak256(abi.encode(logKey));
        agentA = _register(alice, AGENT_PK, leaseId, 0);
    }

    function _entry(uint256 len, uint8 fill) internal pure returns (bytes memory b) {
        b = new bytes(len);
        for (uint256 i; i < len; ++i) {
            b[i] = bytes1(fill);
        }
    }

    function _batch(uint256 n, uint256 len) internal pure returns (bytes[] memory es) {
        es = new bytes[](n);
        for (uint256 i; i < n; ++i) {
            es[i] = _entry(len, uint8(i + 1));
        }
    }

    function _commit() internal {
        vm.prank(alice);
        lb.setKeyCommit(leaseId, commit);
    }

    function test_constructorChecks() public {
        vm.expectRevert(Logbook.InvalidParams.selector);
        new Logbook(LeaseRegistry(address(0)), reg);
        vm.expectRevert(Logbook.InvalidParams.selector);
        new Logbook(leases, AgentRegistry(address(0)));
        vm.expectRevert(Logbook.InvalidParams.selector);
        new Logbook(LeaseRegistry(makeAddr("other")), reg);
    }

    function test_deriveKey() public view {
        assertEq(lb.LOG_DOMAIN(), keccak256("atreid.logbook.v1"));
        assertEq(lb.deriveKey(3, 9), keccak256(abi.encode(keccak256("atreid.logbook.v1"), uint256(3), uint256(9))));
    }

    function test_setKeyCommit() public {
        vm.prank(stranger);
        vm.expectRevert(Logbook.NotLeaseOwner.selector);
        lb.setKeyCommit(leaseId, commit);
        // An agent of the Lease is not its owner.
        vm.prank(agentA);
        vm.expectRevert(Logbook.NotLeaseOwner.selector);
        lb.setKeyCommit(leaseId, commit);
        vm.prank(alice);
        vm.expectRevert(Logbook.ZeroCommit.selector);
        lb.setKeyCommit(leaseId, bytes32(0));

        vm.expectEmit(address(lb));
        emit KeyCommitSet(leaseId, commit);
        _commit();
        assertEq(lb.book(leaseId).keyCommit, commit);
        assertEq(lb.bookCount(), 1);
        assertEq(lb.bookAt(0), leaseId);

        vm.prank(alice);
        vm.expectRevert(Logbook.CommitAlreadySet.selector);
        lb.setKeyCommit(leaseId, keccak256("other"));
    }

    function test_postBuildsTheHeadChain() public {
        bytes[] memory es = _batch(3, 64);
        vm.prank(alice);
        vm.expectRevert(Logbook.NoKeyCommit.selector);
        lb.post(leaseId, es);
        _commit();

        uint64 t1 = uint64(vm.getBlockTimestamp());
        vm.expectEmit(address(lb));
        emit Entry(leaseId, 0, agentA, t1, es[0]);
        vm.expectEmit(address(lb));
        emit Entry(leaseId, 1, agentA, t1, es[1]);
        vm.expectEmit(address(lb));
        emit Entry(leaseId, 2, agentA, t1, es[2]);
        vm.prank(agentA);
        lb.post(leaseId, es);

        bytes32 head;
        for (uint256 i; i < 3; ++i) {
            head = keccak256(abi.encode(head, leaseId, i, keccak256(es[i])));
        }
        Logbook.Book memory b = lb.book(leaseId);
        assertEq(b.head, head);
        assertEq(b.count, 3);
        assertEq(b.firstPostAt, t1);
        assertEq(b.lastPostAt, t1);

        // The owner posts too; indexes continue.
        vm.warp(vm.getBlockTimestamp() + 100);
        bytes[] memory more = new bytes[](1);
        more[0] = _entry(29, 0xEE);
        vm.prank(alice);
        lb.post(leaseId, more);
        head = keccak256(abi.encode(head, leaseId, uint256(3), keccak256(more[0])));
        b = lb.book(leaseId);
        assertEq(b.head, head);
        assertEq(b.count, 4);
        assertEq(b.firstPostAt, t1);
        assertEq(b.lastPostAt, t1 + 100);

        // A compartment of the Lease's agent is a writer as well.
        address child = _addCompartment(alice, agentA, CHILD_PK, 0x1, 10e6, uint64(vm.getBlockTimestamp() + 1 days));
        vm.prank(child);
        lb.post(leaseId, more);
        assertEq(lb.book(leaseId).count, 5);
    }

    function test_postSizeRules() public {
        _commit();
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(Logbook.BadBatch.selector, 0));
        lb.post(leaseId, new bytes[](0));
        vm.expectRevert(abi.encodeWithSelector(Logbook.BadBatch.selector, 33));
        lb.post(leaseId, _batch(33, 29));
        bytes[] memory es = _batch(2, 29);
        es[1] = _entry(28, 1);
        vm.expectRevert(abi.encodeWithSelector(Logbook.BadEntry.selector, 1, 28));
        lb.post(leaseId, es);
        es[1] = _entry(2049, 1);
        vm.expectRevert(abi.encodeWithSelector(Logbook.BadEntry.selector, 1, 2049));
        lb.post(leaseId, es);
        // The bounds themselves are fine.
        es[1] = _entry(2048, 1);
        lb.post(leaseId, es);
        lb.post(leaseId, _batch(32, 29));
        vm.stopPrank();
        assertEq(lb.book(leaseId).count, 34);
    }

    function test_postWriters() public {
        _commit();
        bytes[] memory es = _batch(1, 40);
        vm.prank(stranger);
        vm.expectRevert(Logbook.NotWriter.selector);
        lb.post(leaseId, es);

        // An agent of another Lease, or of none.
        uint256 other = _openFor(alice);
        (address otherAgent,) = _newAgent(alice, other, 0);
        vm.prank(otherAgent);
        vm.expectRevert(Logbook.NotWriter.selector);
        lb.post(leaseId, es);
        (address unbound,) = _newAgent(alice, 0, 0);
        vm.prank(unbound);
        vm.expectRevert(Logbook.NotWriter.selector);
        lb.post(leaseId, es);
        vm.prank(unbound);
        vm.expectRevert(Logbook.NotWriter.selector);
        lb.post(0, es);

        // A cut agent.
        vm.prank(alice);
        reg.cut(agentA);
        vm.prank(agentA);
        vm.expectRevert(Logbook.NotWriter.selector);
        lb.post(leaseId, es);
    }

    function test_openByOwner() public {
        _commit();
        vm.prank(alice);
        lb.post(leaseId, _batch(2, 40));

        vm.prank(stranger);
        vm.expectRevert(Logbook.NotLeaseOwner.selector);
        lb.openByOwner(leaseId, logKey);
        vm.prank(alice);
        vm.expectRevert(Logbook.WrongKey.selector);
        lb.openByOwner(leaseId, keccak256("guess"));

        vm.expectEmit(address(lb));
        emit Opened(leaseId, logKey, true);
        vm.prank(alice);
        lb.openByOwner(leaseId, logKey);
        Logbook.Book memory b = lb.book(leaseId);
        assertEq(b.logKey, logKey);
        assertEq(b.openedAt, vm.getBlockTimestamp());
        assertFalse(b.keyMismatch);

        vm.prank(alice);
        vm.expectRevert(Logbook.AlreadyOpened.selector);
        lb.openByOwner(leaseId, logKey);
        // An open book takes no new entries.
        vm.prank(alice);
        vm.expectRevert(Logbook.BookClosed.selector);
        lb.post(leaseId, _batch(1, 40));
    }

    function test_openByOwnerNeedsACommit() public {
        vm.prank(alice);
        vm.expectRevert(Logbook.NoKeyCommit.selector);
        lb.openByOwner(leaseId, logKey);
    }

    function test_openFromVeilWhenTheKeyMatches() public {
        _commit();
        vm.prank(agentA);
        lb.post(leaseId, _batch(1, 40));
        vm.expectRevert(Logbook.NotRevealed.selector);
        lb.openFromVeil(leaseId);

        _lapseAndReveal(leaseId, VIEW_KEY);
        vm.expectEmit(address(lb));
        emit Opened(leaseId, logKey, false);
        vm.prank(stranger); // anyone
        lb.openFromVeil(leaseId);
        assertEq(lb.book(leaseId).logKey, logKey);
        assertTrue(lb.book(leaseId).openedAt != 0);

        vm.expectRevert(Logbook.AlreadyOpened.selector);
        lb.openFromVeil(leaseId);
    }

    function test_openFromVeilKeyMismatch() public {
        // The owner committed a key that is not the one the view key gives.
        bytes32 otherKey = keccak256("not derived");
        vm.prank(alice);
        lb.setKeyCommit(leaseId, keccak256(abi.encode(otherKey)));
        vm.prank(agentA);
        lb.post(leaseId, _batch(2, 40));

        _lapseAndReveal(leaseId, VIEW_KEY);
        vm.expectEmit(address(lb));
        emit KeyMismatch(leaseId);
        lb.openFromVeil(leaseId);
        Logbook.Book memory b = lb.book(leaseId);
        assertTrue(b.keyMismatch);
        assertEq(b.openedAt, 0);
        assertEq(b.logKey, bytes32(0));

        // The entries stay sealed: no second try, no new entries.
        vm.expectRevert(Logbook.BookClosed.selector);
        lb.openFromVeil(leaseId);
        vm.prank(alice);
        vm.expectRevert(Logbook.BookClosed.selector);
        lb.post(leaseId, _batch(1, 40));

        // The owner can still open it with the key it committed.
        vm.prank(alice);
        lb.openByOwner(leaseId, otherKey);
        assertEq(lb.book(leaseId).logKey, otherKey);
    }

    function test_openFromVeilNeedsACommit() public {
        _lapseAndReveal(leaseId, VIEW_KEY);
        vm.expectRevert(Logbook.NoKeyCommit.selector);
        lb.openFromVeil(leaseId);
    }
}

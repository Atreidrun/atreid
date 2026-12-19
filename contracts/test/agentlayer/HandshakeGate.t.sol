// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {RosterBase} from "./HandshakeRoster.t.sol";
import {HandshakeGate} from "../../src/agentlayer/HandshakeGate.sol";
import {HandshakeRoster} from "../../src/agentlayer/HandshakeRoster.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";

/// Accepts the proof "good", and when `want` is set only the public inputs whose hash it is.
contract PiVerifier is IVerifier {
    bytes32 public want;

    function expect(bytes32[] calldata pi) external {
        want = keccak256(abi.encode(pi));
    }

    function verify(bytes calldata proof, bytes32[] calldata pi) external view returns (bool) {
        return keccak256(proof) == keccak256("good") && (want == bytes32(0) || keccak256(abi.encode(pi)) == want);
    }
}

/// A bb verifier reverts on a malformed proof instead of returning false.
contract RevertingVerifier is IVerifier {
    error SumcheckFailed();

    function verify(bytes calldata, bytes32[] calldata) external pure returns (bool) {
        revert SumcheckFailed();
    }
}

/// Stands in for a consumer contract that calls the gate itself.
contract Consumer {
    HandshakeGate public immutable gate;

    constructor(HandshakeGate g) {
        gate = g;
    }

    function use(HandshakeGate.Presentation calldata p, bytes calldata proof, bytes32 tag) external {
        gate.consume(p, proof, tag);
    }
}

contract HandshakeGateTest is RosterBase {
    PiVerifier pv;
    HandshakeGate gate;
    Consumer consumer;
    uint64 e;
    uint256 root;
    bytes constant GOOD = "good";
    uint256 constant FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617;

    event Consumed(address indexed consumer, uint256 indexed scope, uint256 nullifier);

    function setUp() public override {
        super.setUp();
        pv = new PiVerifier();
        gate = new HandshakeGate(pv, roster);
        consumer = new Consumer(gate);
        (address a1, uint256 l1) = _hsAgent(makeAddr("alice"), 2, 1111);
        (address a2, uint256 l2) = _hsAgent(makeAddr("bob"), 1, 2222);
        _freshAll(_ids(l1, l2));
        roster.enroll(a1);
        roster.enroll(a2);
        e = roster.epochNow();
        root = roster.rootOf(e);
    }

    function _p(uint256 scope, uint256 nullifier) internal view returns (HandshakeGate.Presentation memory p) {
        p = HandshakeGate.Presentation(root, e, 1, uint64(vm.getBlockTimestamp() - 1 hours), true, scope, nullifier);
    }

    function test_constructorRejectsZero() public {
        vm.expectRevert(HandshakeGate.InvalidParams.selector);
        new HandshakeGate(IVerifier(address(0)), roster);
        vm.expectRevert(HandshakeGate.InvalidParams.selector);
        new HandshakeGate(pv, HandshakeRoster(address(0)));
    }

    function test_scopeFor() public view {
        bytes32 tag = "daily";
        uint256 want = uint256(keccak256(abi.encode(block.chainid, address(consumer), tag))) % FIELD;
        assertEq(gate.scopeFor(address(consumer), tag), want);
        assertTrue(gate.scopeFor(address(consumer), tag) != gate.scopeFor(address(this), tag));
        assertTrue(gate.scopeFor(address(consumer), tag) != gate.scopeFor(address(consumer), "other"));
        assertEq(gate.FIELD(), FIELD);
    }

    /// root, epoch, minTier, freshAfter, requireClean, scope, nullifier, each a bytes32, in circuit order.
    function test_publicInputOrder() public {
        HandshakeGate.Presentation memory p = HandshakeGate.Presentation(root, e, 2, 1_800_000_123, true, 0xabc, 0xdef);
        bytes32[] memory pi = new bytes32[](7);
        pi[0] = bytes32(root);
        pi[1] = bytes32(uint256(e));
        pi[2] = bytes32(uint256(2));
        pi[3] = bytes32(uint256(1_800_000_123));
        pi[4] = bytes32(uint256(1));
        pi[5] = bytes32(uint256(0xabc));
        pi[6] = bytes32(uint256(0xdef));
        bytes32[] memory got = gate.publicInputs(p);
        assertEq(got.length, 7);
        for (uint256 i; i < 7; ++i) {
            assertEq(got[i], pi[i]);
        }
        pv.expect(pi);
        assertTrue(gate.verify(p, GOOD));
        p.requireClean = false; // changes input 4
        assertFalse(gate.verify(p, GOOD));
        pi[4] = bytes32(0);
        pv.expect(pi);
        assertTrue(gate.verify(p, GOOD));
    }

    function test_verifyChecks() public {
        HandshakeGate.Presentation memory p = _p(5, 6);
        assertTrue(gate.verify(p, GOOD));
        assertFalse(gate.verify(p, "bad"));

        // Unknown root, or a root of another epoch.
        p.root = root + 1;
        assertFalse(gate.verify(p, GOOD));
        p = _p(5, 6);
        p.epoch = e - 1;
        assertFalse(gate.verify(p, GOOD));

        // Fields out of range: the verifier would read them modulo the field.
        p = _p(5, 6 + FIELD);
        assertFalse(gate.verify(p, GOOD));
        p = _p(5 + FIELD, 6);
        assertFalse(gate.verify(p, GOOD));

        // A reverting verifier reads as false.
        HandshakeGate g2 = new HandshakeGate(new RevertingVerifier(), roster);
        assertFalse(g2.verify(_p(5, 6), GOOD));
    }

    function test_epochWindowIsThisHourAndTheOneBefore() public {
        HandshakeGate.Presentation memory p = _p(5, 6);
        assertTrue(gate.verify(p, GOOD));
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        assertEq(roster.epochNow(), e + 1);
        assertTrue(gate.verify(p, GOOD)); // last hour's root still works
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        assertFalse(gate.verify(p, GOOD)); // two hours back is too old
        // An epoch in the future never verifies.
        p.epoch = roster.epochNow() + 1;
        assertFalse(gate.verify(p, GOOD));
    }

    function test_consumeOncePerScope() public {
        bytes32 tag = "login";
        uint256 scope = gate.scopeFor(address(consumer), tag);
        HandshakeGate.Presentation memory p = _p(scope, 777);
        assertFalse(gate.used(scope, 777));

        vm.expectEmit(address(gate));
        emit Consumed(address(consumer), scope, 777);
        consumer.use(p, GOOD, tag);
        assertTrue(gate.used(scope, 777));

        vm.expectRevert(HandshakeGate.NullifierUsed.selector);
        consumer.use(p, GOOD, tag);

        // Another tag is another scope: the same agent can present there once too.
        uint256 scope2 = gate.scopeFor(address(consumer), "trade");
        consumer.use(_p(scope2, 777), GOOD, "trade");
        assertTrue(gate.used(scope2, 777));

        // The alias nullifier + FIELD is refused, not counted as new.
        p = _p(scope, 777 + FIELD);
        vm.expectRevert(HandshakeGate.InvalidProof.selector);
        consumer.use(p, GOOD, tag);
    }

    function test_consumeRejects() public {
        bytes32 tag = "login";
        uint256 scope = gate.scopeFor(address(consumer), tag);
        // The scope must be the caller's: a presentation made for the consumer cannot be used by anyone else.
        vm.expectRevert(HandshakeGate.WrongScope.selector);
        gate.consume(_p(scope, 1), GOOD, tag);
        vm.expectRevert(HandshakeGate.WrongScope.selector);
        consumer.use(_p(scope, 1), GOOD, "other");
        // A bad proof.
        vm.expectRevert(HandshakeGate.InvalidProof.selector);
        consumer.use(_p(scope, 1), "bad", tag);
        // A stale epoch.
        vm.warp(vm.getBlockTimestamp() + 2 hours);
        vm.expectRevert(HandshakeGate.InvalidProof.selector);
        consumer.use(_p(scope, 1), GOOD, tag);
        assertFalse(gate.used(scope, 1));
    }
}

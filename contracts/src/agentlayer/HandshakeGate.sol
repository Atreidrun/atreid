// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IVerifier} from "../interfaces/IVerifier.sol";
import {HandshakeRoster} from "./HandshakeRoster.sol";

/// Testnet add-on (docs/19 section 4.3, "Proof Handshake"). Checks a `handshake` proof against the roster: some
/// agent enrolled this hour or the hour before has a tier of at least minTier, a health proof at or after
/// freshAfter and, when asked, no lapse on record. The proof does not say which agent.
///
/// Off chain verifiers call `verify` with eth_call. A contract that wants one use per agent calls `consume`
/// with a tag: the scope is bound to the calling contract and the tag, and each nullifier counts once per scope.
/// The nullifier is stable per agent and scope, so a consumer can rate limit one agent inside its scope (with a
/// tag per day, for example), while two scopes cannot link the same agent. A consumer must check the terms in
/// the presentation (minTier, freshAfter, requireClean) against its own rules: the gate only checks the proof.
///
/// It holds no funds, has no owner, admin function or upgrade path, and changes no core contract.
contract HandshakeGate {
    /// BN254 scalar field modulus.
    uint256 public constant FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617;

    struct Presentation {
        uint256 root;
        uint64 epoch;
        uint8 minTier;
        uint64 freshAfter;
        bool requireClean;
        uint256 scope;
        uint256 nullifier;
    }

    IVerifier public immutable verifier;
    HandshakeRoster public immutable roster;

    mapping(uint256 scope => mapping(uint256 nullifier => bool)) internal _used;

    event Consumed(address indexed consumer, uint256 indexed scope, uint256 nullifier);

    error InvalidParams();
    error InvalidProof();
    error WrongScope();
    error NullifierUsed();

    constructor(IVerifier verifier_, HandshakeRoster roster_) {
        if (address(verifier_) == address(0) || address(roster_) == address(0)) revert InvalidParams();
        verifier = verifier_;
        roster = roster_;
    }

    /// The scope a consumer contract gets for a tag on this chain.
    function scopeFor(address consumer, bytes32 tag) public view returns (uint256) {
        return uint256(keccak256(abi.encode(block.chainid, consumer, tag))) % FIELD;
    }

    /// True when the epoch is this hour or the one before, the root is known for that epoch, every field is in
    /// range and the proof is valid. Never reverts on a bad proof.
    function verify(Presentation calldata p, bytes calldata proof) public view returns (bool) {
        uint64 nowE = roster.epochNow();
        if (p.epoch != nowE && (nowE == 0 || p.epoch != nowE - 1)) return false;
        // The verifier reads public inputs modulo the field; without these checks one nullifier would have
        // several encodings and could be consumed more than once.
        if (p.root >= FIELD || p.scope >= FIELD || p.nullifier >= FIELD) return false;
        if (!roster.isKnownRoot(p.epoch, p.root)) return false;
        try verifier.verify(proof, publicInputs(p)) returns (bool ok) {
            return ok;
        } catch {
            return false;
        }
    }

    /// For contracts: verify, check the scope is the caller's for `tag`, and use the nullifier in that scope.
    function consume(Presentation calldata p, bytes calldata proof, bytes32 tag) external {
        if (p.scope != scopeFor(msg.sender, tag)) revert WrongScope();
        if (_used[p.scope][p.nullifier]) revert NullifierUsed();
        if (!verify(p, proof)) revert InvalidProof();
        _used[p.scope][p.nullifier] = true;
        emit Consumed(msg.sender, p.scope, p.nullifier);
    }

    function used(uint256 scope, uint256 nullifier) external view returns (bool) {
        return _used[scope][nullifier];
    }

    /// The circuit's public inputs in order: root, epoch, min_tier, fresh_after, require_clean, scope, nullifier.
    function publicInputs(Presentation calldata p) public pure returns (bytes32[] memory pi) {
        pi = new bytes32[](7);
        pi[0] = bytes32(p.root);
        pi[1] = bytes32(uint256(p.epoch));
        pi[2] = bytes32(uint256(p.minTier));
        pi[3] = bytes32(uint256(p.freshAfter));
        pi[4] = bytes32(uint256(p.requireClean ? 1 : 0));
        pi[5] = bytes32(p.scope);
        pi[6] = bytes32(p.nullifier);
    }
}

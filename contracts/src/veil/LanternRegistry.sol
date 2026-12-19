// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {AtreidConfig} from "../AtreidConfig.sol";
import {Errors} from "../libraries/Errors.sol";

/// docs/18 section 7. Threshold public key, members, decryption requests and shares.
/// Shares and their DLEQ proofs are published as events and checked offchain by whoever combines them.
/// The contract does not need to trust that step: LeaseRegistry.revealEscape only accepts a
/// (leaseSecret, viewKey) pair that matches the hashes committed and proven at lease_open.
contract LanternRegistry {
    uint8 public constant THRESHOLD = 3;
    uint8 public constant MEMBERS = 5;

    struct Member {
        address account;
        uint256 shareX; // public key of the member share, d_i * G
        uint256 shareY;
    }

    AtreidConfig public immutable config;
    address public immutable leaseRegistry;

    uint256 public pubX; // combined threshold public key d * G
    uint256 public pubY;
    bool public genesisDone;
    Member[MEMBERS] public members;

    mapping(uint256 leaseId => bool) public requested;
    mapping(uint256 leaseId => uint8) public sharesSubmitted;
    mapping(uint256 leaseId => mapping(uint8 member => bool)) public submitted;

    event Genesis(uint256 pubX, uint256 pubY, bytes32 dealerDestroyedEvidence);
    event MemberRotated(uint8 index, address account, uint256 shareX, uint256 shareY);
    event DecryptRequested(uint256 indexed leaseId);
    /// share = d_i * R (R = escape ephemeral key); dleq proves log_G(sharePub) == log_R(share).
    event DecryptionShare(uint256 indexed leaseId, uint8 indexed member, uint256 shareX, uint256 shareY, bytes dleq);

    constructor(AtreidConfig config_, address leaseRegistry_) {
        config = config_;
        leaseRegistry = leaseRegistry_;
    }

    /// One time. Admin registers the combined key and the five share public keys after the
    /// members generated their shares in their own services (docs/13 section 3 step 3).
    function genesis(uint256 x, uint256 y, Member[MEMBERS] calldata ms, bytes32 dealerDestroyedEvidence) external {
        if (!config.isAdmin(msg.sender)) revert Errors.NotAdmin();
        if (genesisDone || x == 0) revert Errors.InvalidParams();
        for (uint8 i; i < MEMBERS; ++i) {
            if (ms[i].account == address(0)) revert Errors.InvalidParams();
            members[i] = ms[i];
            emit MemberRotated(i, ms[i].account, ms[i].shareX, ms[i].shareY);
        }
        (pubX, pubY, genesisDone) = (x, y, true);
        emit Genesis(x, y, dealerDestroyedEvidence);
    }

    /// Share rotation keeps the same combined key. Admin only (timelock).
    function rotateMember(uint8 i, Member calldata m) external {
        if (!config.isAdmin(msg.sender)) revert Errors.NotAdmin();
        if (i >= MEMBERS || m.account == address(0)) revert Errors.InvalidParams();
        members[i] = m;
        emit MemberRotated(i, m.account, m.shareX, m.shareY);
    }

    function request(uint256 leaseId) external {
        if (msg.sender != leaseRegistry) revert Errors.NotPool();
        requested[leaseId] = true;
        emit DecryptRequested(leaseId);
    }

    function submitShare(uint256 leaseId, uint8 i, uint256 shareX, uint256 shareY, bytes calldata dleq) external {
        if (i >= MEMBERS || members[i].account != msg.sender) revert Errors.BadDecryptionShare();
        if (!requested[leaseId] || submitted[leaseId][i]) revert Errors.BadDecryptionShare();
        submitted[leaseId][i] = true;
        sharesSubmitted[leaseId] += 1;
        emit DecryptionShare(leaseId, i, shareX, shareY, dleq);
    }
}

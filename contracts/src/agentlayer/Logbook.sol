// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {LeaseRegistry} from "../veil/LeaseRegistry.sol";
import {AgentRegistry} from "./AgentRegistry.sol";

/// Testnet add-on (docs/19 section 5, "Logbook"). A sealed, append only record per Lease of what its agents
/// decided and why. Entries are AES-256-GCM ciphertexts under a log key that the owner derives from the Lease
/// view key: logKey = keccak256(abi.encode(LOG_DOMAIN, leaseId, viewKey)). The view key itself never leaves the
/// owner; only the hash of the log key is stored here (the key commit).
///
/// Every entry extends a hash chain (head), so nobody can drop, reorder or change an entry later without the
/// head showing it. The book opens when the owner publishes the log key, or for anyone once the Lease lapsed and
/// the veil lifted (the revealed view key gives the log key). If the revealed key does not match the commit,
/// the book is marked with a key mismatch: the entries stay sealed, and no new entry can be posted.
///
/// The Logbook proves what was written and when, not that it is true. It holds no funds, has no owner, admin
/// function or upgrade path, and changes no core contract.
contract Logbook {
    struct Book {
        bytes32 keyCommit;
        bytes32 head;
        uint64 count;
        uint64 firstPostAt;
        uint64 lastPostAt;
        uint64 openedAt;
        bool keyMismatch;
        bytes32 logKey;
    }

    bytes32 public constant LOG_DOMAIN = keccak256("atreid.logbook.v1");
    uint256 public constant MAX_BATCH = 32;
    /// 12 byte nonce, at least 1 byte of ciphertext, 16 byte tag.
    uint256 public constant MIN_ENTRY = 29;
    uint256 public constant MAX_ENTRY = 2048;

    LeaseRegistry public immutable leases;
    AgentRegistry public immutable registry;

    mapping(uint256 leaseId => Book) internal _books;
    uint256[] internal _bookIds;

    event KeyCommitSet(uint256 indexed leaseId, bytes32 commit);
    event Entry(uint256 indexed leaseId, uint64 indexed index, address writer, uint64 at, bytes entry);
    event Opened(uint256 indexed leaseId, bytes32 logKey, bool byOwner);
    event KeyMismatch(uint256 indexed leaseId);

    error InvalidParams();
    error NotLeaseOwner();
    error NotWriter();
    error ZeroCommit();
    error CommitAlreadySet();
    error NoKeyCommit();
    error BadBatch(uint256 n);
    error BadEntry(uint256 i, uint256 length);
    error BookClosed();
    error AlreadyOpened();
    error WrongKey();
    error NotRevealed();

    constructor(LeaseRegistry leases_, AgentRegistry registry_) {
        if (address(leases_) == address(0) || address(registry_) == address(0)) revert InvalidParams();
        if (address(registry_.leases()) != address(leases_)) revert InvalidParams();
        leases = leases_;
        registry = registry_;
    }

    /// Lease owner only, once. commit = keccak256(abi.encode(logKey)).
    function setKeyCommit(uint256 leaseId, bytes32 commit) external {
        if (leaseId == 0 || leases.ownerOf(leaseId) != msg.sender) revert NotLeaseOwner();
        if (commit == bytes32(0)) revert ZeroCommit();
        Book storage b = _books[leaseId];
        if (b.keyCommit != bytes32(0)) revert CommitAlreadySet();
        b.keyCommit = commit;
        _bookIds.push(leaseId);
        emit KeyCommitSet(leaseId, commit);
    }

    /// The Lease owner, or an active agent bound to the Lease. 1 to MAX_BATCH entries of MIN_ENTRY to MAX_ENTRY
    /// bytes each.
    function post(uint256 leaseId, bytes[] calldata entries) external {
        if (!_isWriter(leaseId)) revert NotWriter();
        Book storage b = _books[leaseId];
        if (b.keyCommit == bytes32(0)) revert NoKeyCommit();
        if (b.openedAt != 0 || b.keyMismatch) revert BookClosed();
        uint256 n = entries.length;
        if (n == 0 || n > MAX_BATCH) revert BadBatch(n);
        bytes32 head = b.head;
        uint64 index = b.count;
        uint64 ts = uint64(block.timestamp);
        for (uint256 i; i < n; ++i) {
            bytes calldata e = entries[i];
            if (e.length < MIN_ENTRY || e.length > MAX_ENTRY) revert BadEntry(i, e.length);
            head = keccak256(abi.encode(head, leaseId, index, keccak256(e)));
            emit Entry(leaseId, index, msg.sender, ts, e);
            ++index;
        }
        b.head = head;
        if (b.count == 0) b.firstPostAt = ts;
        b.count = index;
        b.lastPostAt = ts;
    }

    /// The Lease owner publishes the log key, which must match the commit.
    function openByOwner(uint256 leaseId, bytes32 logKey) external {
        if (leaseId == 0 || leases.ownerOf(leaseId) != msg.sender) revert NotLeaseOwner();
        Book storage b = _books[leaseId];
        if (b.keyCommit == bytes32(0)) revert NoKeyCommit();
        if (b.openedAt != 0) revert AlreadyOpened();
        if (keccak256(abi.encode(logKey)) != b.keyCommit) revert WrongKey();
        _open(leaseId, b, logKey, true);
    }

    /// Anyone, once the Lease's escape keys are revealed. Opens the book when the key derived from the public
    /// view key matches the commit; otherwise marks a key mismatch, which is final.
    function openFromVeil(uint256 leaseId) external {
        Book storage b = _books[leaseId];
        if (b.keyCommit == bytes32(0)) revert NoKeyCommit();
        if (b.openedAt != 0) revert AlreadyOpened();
        if (b.keyMismatch) revert BookClosed();
        LeaseRegistry.Lease memory l = leases.lease(leaseId);
        if (!l.revealed) revert NotRevealed();
        bytes32 k = deriveKey(leaseId, l.viewKey);
        if (keccak256(abi.encode(k)) == b.keyCommit) {
            _open(leaseId, b, k, false);
        } else {
            b.keyMismatch = true;
            emit KeyMismatch(leaseId);
        }
    }

    // ---------- views ----------

    function book(uint256 leaseId) external view returns (Book memory) {
        return _books[leaseId];
    }

    function deriveKey(uint256 leaseId, uint256 viewKey) public pure returns (bytes32) {
        return keccak256(abi.encode(LOG_DOMAIN, leaseId, viewKey));
    }

    function bookCount() external view returns (uint256) {
        return _bookIds.length;
    }

    function bookAt(uint256 i) external view returns (uint256 leaseId) {
        return _bookIds[i];
    }

    // ---------- internal ----------

    function _isWriter(uint256 leaseId) internal view returns (bool) {
        if (leaseId == 0) return false;
        if (leases.ownerOf(leaseId) == msg.sender) return true;
        return registry.isActive(msg.sender) && registry.agent(msg.sender).leaseId == leaseId;
    }

    function _open(uint256 leaseId, Book storage b, bytes32 logKey, bool byOwner) internal {
        b.logKey = logKey;
        b.openedAt = uint64(block.timestamp);
        emit Opened(leaseId, logKey, byOwner);
    }
}

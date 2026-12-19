// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {AtreidConfig} from "../AtreidConfig.sol";
import {MarketCalendar} from "../MarketCalendar.sol";
import {CreditRegistry} from "../CreditRegistry.sol";
import {AnchorVault} from "../AnchorVault.sol";
import {PriceEpochs} from "./PriceEpochs.sol";
import {LanternRegistry} from "./LanternRegistry.sol";
import {Poseidon2} from "../libraries/Poseidon2.sol";
import {Errors} from "../libraries/Errors.sol";

/// docs/18 sections 2, 6.2 and 7. Public, pseudonymous Leases. Holds no balances.
contract LeaseRegistry {
    enum Status {
        NONE,
        ACTIVE,
        FROZEN,
        LAPSED,
        RETIRED
    }

    struct Lease {
        Status status;
        address owner; // the only withdraw recipient ("money only goes home")
        uint256 ownerKeyHash;
        uint256 leaseKeyHash; // Poseidon2(leaseSecret)
        uint256 viewKeyHash; // Poseidon2(viewKey)
        bytes32 escapeHash; // keccak of the escape ciphertext emitted at open
        uint64 lastProof;
        uint64 lastProofEpoch;
        bool revealed;
        uint256 leaseSecret; // set only after the reveal
        uint256 viewKey; // set only after the reveal
    }

    uint8 public constant MAX_LEASES_PER_OWNER = 3;
    uint64 public constant MIN_PROOF_GAP = 1 hours; // stats count at most one health proof per hour

    AtreidConfig public immutable config;
    MarketCalendar public immutable calendar;
    CreditRegistry public immutable credit;
    AnchorVault public immutable vault;
    PriceEpochs public immutable epochs;
    LanternRegistry public immutable lantern;
    address public immutable pool;

    uint256 public nextLeaseId = 1;
    mapping(uint256 => Lease) internal _leases;
    mapping(uint256 ownerKeyHash => uint8) public leasesOfOwner;

    event LeaseOpened(
        uint256 indexed leaseId, address owner, uint256 ownerKeyHash, uint256 leaseKeyHash, uint256 viewKeyHash
    );
    event HealthProven(uint256 indexed leaseId, uint64 epoch, uint8 band, uint64 provenAt);
    event LeaseLapsed(uint256 indexed leaseId, uint64 deadline);
    event EscapeRevealed(uint256 indexed leaseId, uint256 leaseSecret, uint256 viewKey);
    event LeaseFrozen(uint256 indexed leaseId, bool frozen);
    event LeaseRetired(uint256 indexed leaseId);

    struct Init {
        AtreidConfig config;
        MarketCalendar calendar;
        CreditRegistry credit;
        AnchorVault vault;
        PriceEpochs epochs;
        LanternRegistry lantern;
        address pool;
    }

    constructor(Init memory i) {
        config = i.config;
        calendar = i.calendar;
        credit = i.credit;
        vault = i.vault;
        epochs = i.epochs;
        lantern = i.lantern;
        pool = i.pool;
    }

    modifier onlyPool() {
        if (msg.sender != pool) revert Errors.NotPool();
        _;
    }

    function lease(uint256 id) external view returns (Lease memory) {
        return _leases[id];
    }

    function status(uint256 id) external view returns (Status) {
        return _leases[id].status;
    }

    function ownerOf(uint256 id) external view returns (address) {
        return _leases[id].owner;
    }

    // ---------- pool hooks ----------

    function open(address owner, uint256 ownerKeyHash, uint256 leaseKeyHash, uint256 viewKeyHash, bytes32 escapeHash)
        external
        onlyPool
        returns (uint256 id)
    {
        if (config.pausedNewLeases()) revert Errors.Paused(0);
        if (owner == address(0) || leasesOfOwner[ownerKeyHash] >= MAX_LEASES_PER_OWNER) revert Errors.InvalidParams();
        leasesOfOwner[ownerKeyHash] += 1;
        id = nextLeaseId++;
        Lease storage l = _leases[id];
        l.status = Status.ACTIVE;
        l.owner = owner;
        l.ownerKeyHash = ownerKeyHash;
        l.leaseKeyHash = leaseKeyHash;
        l.viewKeyHash = viewKeyHash;
        l.escapeHash = escapeHash;
        l.lastProof = uint64(block.timestamp);
        l.lastProofEpoch = epochs.current();
        emit LeaseOpened(id, owner, ownerKeyHash, leaseKeyHash, viewKeyHash);
    }

    /// Reverts unless the Lease may take an operator-style action (trade-free paths that show leaseId).
    function requireActive(uint256 id) external view {
        Status s = _leases[id].status;
        if (s == Status.LAPSED) revert Errors.LeaseLapsed();
        if (s == Status.FROZEN) revert Errors.LeaseFrozen();
        if (s != Status.ACTIVE) revert Errors.LeaseRetired();
    }

    /// Repay and health are allowed while frozen.
    function requireActiveOrFrozen(uint256 id) external view {
        Status s = _leases[id].status;
        if (s == Status.LAPSED) revert Errors.LeaseLapsed();
        if (s != Status.ACTIVE && s != Status.FROZEN) revert Errors.LeaseRetired();
    }

    function recordHealth(uint256 id, uint64 epoch, uint8 band) external onlyPool {
        Lease storage l = _leases[id];
        if (block.timestamp < uint256(l.lastProof) + MIN_PROOF_GAP && epoch == l.lastProofEpoch) {
            revert Errors.EpochMismatch(epoch);
        }
        if (epoch != epochs.current()) revert Errors.EpochMismatch(epoch);
        l.lastProof = uint64(block.timestamp);
        l.lastProofEpoch = epoch;
        emit HealthProven(id, epoch, band, uint64(block.timestamp));
    }

    function retire(uint256 id) external onlyPool {
        Lease storage l = _leases[id];
        if (vault.debtOf(id) != 0) revert Errors.HasDebt();
        l.status = Status.RETIRED;
        leasesOfOwner[l.ownerKeyHash] -= 1;
        emit LeaseRetired(id);
    }

    // ---------- deadlines and lapse (docs/18 section 6.2) ----------

    function _intervals(MarketCalendar.State s) internal pure returns (uint64 maxInterval, uint64 grace) {
        if (s == MarketCalendar.State.OPEN) return (4 hours, 30 minutes);
        if (s == MarketCalendar.State.PRE_CLOSE) return (1 hours, 20 minutes);
        return (12 hours, 30 minutes);
    }

    /// type(uint64).max when the Lease has no debt or is not active.
    function deadline(uint256 id) public view returns (uint64) {
        Lease storage l = _leases[id];
        if ((l.status != Status.ACTIVE && l.status != Status.FROZEN) || vault.debtOf(id) == 0) return type(uint64).max;
        MarketCalendar.Session memory s = calendar.currentSession();
        (uint64 maxInterval, uint64 grace) = _intervals(s.calendarStale ? MarketCalendar.State.CLOSED : s.state);
        uint64 d = l.lastProof + maxInterval;
        uint64 nextOpen = epochs.nextOpenedAt(l.lastProofEpoch);
        if (nextOpen != 0 && nextOpen + grace < d) d = nextOpen + grace;
        return d;
    }

    /// Anyone, once the deadline has passed.
    function markLapsed(uint256 id) external {
        uint64 d = deadline(id);
        if (d == type(uint64).max || block.timestamp <= d) revert Errors.LeaseNotLapsed();
        _leases[id].status = Status.LAPSED;
        credit.downgrade(id, 0, true);
        lantern.request(id);
        emit LeaseLapsed(id, d);
    }

    /// Anyone, with the keys combined from Lantern shares. Checked against the hashes proven at open.
    function revealEscape(uint256 id, uint256 leaseSecret, uint256 viewKey) external {
        Lease storage l = _leases[id];
        if (l.status != Status.LAPSED) revert Errors.LeaseNotLapsed();
        uint256[] memory a = new uint256[](1);
        a[0] = leaseSecret;
        uint256[] memory b = new uint256[](1);
        b[0] = viewKey;
        if (Poseidon2.hash(a) != l.leaseKeyHash || Poseidon2.hash(b) != l.viewKeyHash) {
            revert Errors.BadDecryptionShare();
        }
        l.revealed = true;
        l.leaseSecret = leaseSecret;
        l.viewKey = viewKey;
        emit EscapeRevealed(id, leaseSecret, viewKey);
    }

    // ---------- guardian ----------

    function setFrozen(uint256 id, bool frozen) external {
        if (frozen) {
            if (!config.isGuardianOrAdmin(msg.sender)) revert Errors.NotGuardian();
            if (_leases[id].status != Status.ACTIVE) revert Errors.InvalidParams();
            _leases[id].status = Status.FROZEN;
        } else {
            if (!config.isGuardianOrAdmin(msg.sender)) revert Errors.NotGuardian();
            if (_leases[id].status != Status.FROZEN) revert Errors.InvalidParams();
            _leases[id].status = Status.ACTIVE;
        }
        emit LeaseFrozen(id, frozen);
    }
}

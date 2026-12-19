// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {LeaseRegistry} from "../veil/LeaseRegistry.sol";
import {PriceEpochs} from "../veil/PriceEpochs.sol";
import {SLOTS} from "../libraries/Slots.sol";
import {AgentRegistry} from "./AgentRegistry.sol";

/// Testnet add-on (docs/19 section 6, "Standing Orders"). Reflexes an owner arms for a Lease while the agent's
/// brain may be offline: sell below a price, act above a price, or act when the market session changes. Only
/// the hash of each order is stored when it is armed, so its level stays sealed.
///
/// The contract does not trade. The owner's Helm watches the price epochs, trades through the core with the
/// operator proof and then records the fire here: either with the order, which the contract checks against the
/// core PriceEpochs snapshot it names and then publishes, or sealed, which checks nothing (and the page says
/// so). If the Helm is offline, nothing fires.
///
/// Writers are the Lease owner and the active agents bound to that Lease in the AgentRegistry. It holds no
/// funds, has no owner, admin function or upgrade path, and changes no core contract.
contract StandingOrders {
    enum Kind {
        PRICE_BELOW,
        PRICE_ABOVE,
        TIDE
    }

    enum State {
        NONE,
        ARMED,
        FIRED,
        CANCELLED
    }

    struct Order {
        uint256 leaseId;
        uint8 slot;
        Kind kind;
        uint128 triggerWad;
        uint8 tideState;
        uint16 actionBps;
        bool reduce;
        uint64 expiresAt;
        uint256 salt;
    }

    struct Slip {
        uint256 leaseId;
        bytes32 orderHash;
        uint64 armedAt;
        uint64 expiresAt;
        State state;
        uint64 firedAt;
        uint64 epoch;
        bool revealed;
    }

    bytes32 public constant ORDER_DOMAIN = keccak256("atreid.orders.v1");
    uint256 public constant MAX_ARMED = 16;
    uint64 public constant MAX_LIFE = 90 days;

    LeaseRegistry public immutable leases;
    AgentRegistry public immutable registry;
    PriceEpochs public immutable epochs;

    Slip[] internal _slips;
    mapping(uint256 leaseId => uint256[]) internal _slipsOf;
    /// Slips in state ARMED per Lease, expired ones included until the next arm prunes them. At most MAX_ARMED.
    mapping(uint256 leaseId => uint256[]) internal _armed;

    event Armed(uint256 indexed id, uint256 indexed leaseId, uint64 expiresAt);
    event Cancelled(uint256 indexed id);
    event Fired(uint256 indexed id, uint256 indexed leaseId, uint64 epoch, bool revealed);
    event Revealed(uint256 indexed id, Order order);

    error InvalidParams();
    error NotWriter();
    error UnknownSlip(uint256 id);
    error ZeroHash();
    error TooManyArmed();
    error BadExpiry();
    error NotArmed(State state);
    error HashMismatch();
    error LeaseMismatch();
    error UnknownEpoch(uint64 epoch);
    error EpochOutsideWindow(uint64 openedAt);
    error BadSlot(uint8 slot);
    error NotTriggered();

    constructor(LeaseRegistry leases_, AgentRegistry registry_, PriceEpochs epochs_) {
        if (address(leases_) == address(0) || address(registry_) == address(0) || address(epochs_) == address(0)) {
            revert InvalidParams();
        }
        if (address(registry_.leases()) != address(leases_) || address(leases_.epochs()) != address(epochs_)) {
            revert InvalidParams();
        }
        leases = leases_;
        registry = registry_;
        epochs = epochs_;
    }

    function arm(uint256 leaseId, bytes32 hash, uint64 expiresAt) external returns (uint256 id) {
        _onlyWriter(leaseId);
        if (hash == bytes32(0)) revert ZeroHash();
        if (expiresAt <= block.timestamp || expiresAt > block.timestamp + MAX_LIFE) revert BadExpiry();
        uint256[] storage list = _armed[leaseId];
        // Drop expired slips from the armed list; they stay in their state and can still be recorded.
        for (uint256 i = list.length; i > 0; --i) {
            if (_slips[list[i - 1]].expiresAt <= block.timestamp) {
                list[i - 1] = list[list.length - 1];
                list.pop();
            }
        }
        if (list.length >= MAX_ARMED) revert TooManyArmed();
        id = _slips.length;
        _slips.push(Slip(leaseId, hash, uint64(block.timestamp), expiresAt, State.ARMED, 0, 0, false));
        _slipsOf[leaseId].push(id);
        list.push(id);
        emit Armed(id, leaseId, expiresAt);
    }

    function cancel(uint256 id) external {
        Slip storage s = _armedSlip(id);
        s.state = State.CANCELLED;
        _unarm(s.leaseId, id);
        emit Cancelled(id);
    }

    /// Records a fire with the order: checks its hash and that the trigger held in the named price epoch, which
    /// opened at or after the arm and before the expiry. Publishes the order.
    function fire(uint256 id, Order calldata o, uint64 epochId) external {
        Slip storage s = _armedSlip(id);
        if (orderHash(o) != s.orderHash) revert HashMismatch();
        if (o.leaseId != s.leaseId) revert LeaseMismatch();
        if (epochId >= epochs.count()) revert UnknownEpoch(epochId);
        PriceEpochs.Epoch memory e = epochs.epoch(epochId);
        if (e.openedAt < s.armedAt || e.openedAt >= s.expiresAt) revert EpochOutsideWindow(e.openedAt);
        if (!_triggered(o, e)) revert NotTriggered();
        s.state = State.FIRED;
        s.firedAt = uint64(block.timestamp);
        s.epoch = epochId;
        s.revealed = true;
        _unarm(s.leaseId, id);
        emit Fired(id, s.leaseId, epochId, true);
        emit Revealed(id, o);
    }

    /// Records a fire without the order. Nothing about the trigger is checked. The slip notes the price epoch
    /// current at the time, for reference only.
    function fireSealed(uint256 id) external {
        Slip storage s = _armedSlip(id);
        uint64 epochId = epochs.current();
        s.state = State.FIRED;
        s.firedAt = uint64(block.timestamp);
        s.epoch = epochId;
        _unarm(s.leaseId, id);
        emit Fired(id, s.leaseId, epochId, false);
    }

    // ---------- views ----------

    function orderHash(Order calldata o) public pure returns (bytes32) {
        return keccak256(abi.encode(ORDER_DOMAIN, o));
    }

    function slip(uint256 id) external view returns (Slip memory) {
        if (id >= _slips.length) revert UnknownSlip(id);
        return _slips[id];
    }

    function slipCount() external view returns (uint256) {
        return _slips.length;
    }

    function slipsOf(uint256 leaseId) external view returns (uint256[] memory) {
        return _slipsOf[leaseId];
    }

    /// Armed and not expired.
    function armedCount(uint256 leaseId) external view returns (uint256 n) {
        uint256[] storage list = _armed[leaseId];
        for (uint256 i; i < list.length; ++i) {
            if (_slips[list[i]].expiresAt > block.timestamp) ++n;
        }
    }

    // ---------- internal ----------

    function _triggered(Order calldata o, PriceEpochs.Epoch memory e) internal pure returns (bool) {
        if (o.kind == Kind.TIDE) return e.sessionState == o.tideState;
        if (o.slot >= SLOTS) revert BadSlot(o.slot);
        uint256 p = e.prices[o.slot];
        // A stale or unlisted price is 0 and never triggers a price order.
        if (p == 0) return false;
        if (o.kind == Kind.PRICE_BELOW) return p <= o.triggerWad;
        return p >= o.triggerWad;
    }

    function _onlyWriter(uint256 leaseId) internal view {
        if (leaseId != 0) {
            if (leases.ownerOf(leaseId) == msg.sender) return;
            if (registry.isActive(msg.sender) && registry.agent(msg.sender).leaseId == leaseId) return;
        }
        revert NotWriter();
    }

    function _armedSlip(uint256 id) internal view returns (Slip storage s) {
        if (id >= _slips.length) revert UnknownSlip(id);
        s = _slips[id];
        _onlyWriter(s.leaseId);
        if (s.state != State.ARMED) revert NotArmed(s.state);
    }

    function _unarm(uint256 leaseId, uint256 id) internal {
        uint256[] storage list = _armed[leaseId];
        for (uint256 i; i < list.length; ++i) {
            if (list[i] == id) {
                list[i] = list[list.length - 1];
                list.pop();
                return;
            }
        }
    }
}

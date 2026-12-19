// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {CreditRegistry} from "../CreditRegistry.sol";
import {AtreidConfig} from "../AtreidConfig.sol";
import {LeaseRegistry} from "../veil/LeaseRegistry.sol";

/// Testnet add-on ("Agent Equity"). The owner of a tiered agent sells performance certificates for USDG and
/// pledges a share of the agent's profits to their holders. Testnet only: a share of an agent's performance
/// sold to the public needs a legal review before it could run with real money.
///
/// What the contract enforces: who may sell (the owner of an active, tiered, never lapsed Lease), the sale cap
/// and window, refunds when a sale is cancelled, and an exact pro rata split of every payout among holders.
/// What it cannot enforce: that payouts happen. A Lease can only send money to its owner, so profit reaches
/// holders only when someone (usually the owner) calls distribute(). The pledge is public and every payout is
/// recorded, so anyone can compare what an owner raised with what they paid out.
///
/// Certificates cannot be transferred. Proceeds go to the Lease owner's wallet, not into the Lease. There is no
/// owner, no admin function and no upgrade path. It does not change any core contract.
contract AgentEquity is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant BPS = 10_000;
    uint256 internal constant ACC = 1e30;

    uint64 public constant SALE_WINDOW = 7 days;
    uint64 public constant MIN_TERM = 30 days;
    uint64 public constant MAX_TERM = 365 days;
    /// Highest pledged profit share: 50%.
    uint16 public constant MAX_PLEDGE_BPS = 5000;

    enum State {
        NONE,
        SALE,
        LIVE,
        CANCELLED
    }

    struct Round {
        uint256 leaseId;
        address issuer; // owner of the Lease: the only address proceeds go to
        uint256 cap;
        uint256 raised; // equal to the certificates sold
        uint16 pledgeBps; // share of profits the issuer pledges to holders
        uint64 saleEndsAt;
        uint64 term;
        uint64 liveAt;
        uint64 endsAt; // pledge period end
        uint256 distributed;
        uint256 accPerUnit; // payouts per certificate, scaled by 1e30
        State state;
    }

    LeaseRegistry public immutable leases;
    CreditRegistry public immutable credit;
    AtreidConfig public immutable config;
    IERC20 public immutable usdg;
    uint8 public immutable minTier;
    uint256 public immutable maxRaise;

    Round[] internal _rounds;
    mapping(uint256 roundId => mapping(address holder => uint256)) public unitsOf;
    mapping(uint256 roundId => mapping(address holder => uint256)) internal _paidPerUnit;
    mapping(uint256 roundId => mapping(address holder => uint256)) internal _owed;
    /// Round id plus one of the Lease's round in sale or inside its pledge period, 0 when none.
    mapping(uint256 leaseId => uint256) internal _openRound;

    event Opened(
        uint256 indexed roundId, uint256 indexed leaseId, address issuer, uint256 cap, uint16 pledgeBps, uint64 term
    );
    event Bought(uint256 indexed roundId, address indexed buyer, uint256 amount);
    event Live(uint256 indexed roundId, uint256 raised, uint64 endsAt);
    event Cancelled(uint256 indexed roundId);
    event Refunded(uint256 indexed roundId, address indexed buyer, uint256 amount);
    event Distributed(uint256 indexed roundId, address indexed payer, uint256 amount, uint256 total);
    event Claimed(uint256 indexed roundId, address indexed holder, uint256 amount);

    error InvalidParams();
    error ZeroAmount();
    error NotIssuer();
    error LeaseNotEligible(uint256 leaseId);
    error OpenRoundExists(uint256 roundId);
    error RaiseTooLarge(uint256 cap, uint256 max);
    error WrongState(State state);
    error SaleClosed();
    error SaleOpen(uint64 saleEndsAt);
    error AboveCap(uint256 left);
    error IssuerCannotBuy();
    error NothingSold();
    error NothingToClaim();
    error DepositsPaused();

    constructor(LeaseRegistry leases_, CreditRegistry credit_, uint8 minTier_, uint256 maxRaise_) {
        if (address(leases_) == address(0) || address(leases_.credit()) != address(credit_)) revert InvalidParams();
        if (minTier_ > 3 || maxRaise_ == 0) revert InvalidParams();
        leases = leases_;
        credit = credit_;
        config = leases_.config();
        usdg = IERC20(leases_.vault().asset());
        minTier = minTier_;
        maxRaise = maxRaise_;
    }

    // ---------- issuer ----------

    function open(uint256 leaseId, uint256 cap, uint16 pledgeBps, uint64 term) external returns (uint256 id) {
        if (config.pausedDeposits()) revert DepositsPaused();
        if (leases.ownerOf(leaseId) != msg.sender) revert NotIssuer();
        if (!_eligible(leaseId)) revert LeaseNotEligible(leaseId);
        uint256 cur = _openRound[leaseId];
        if (cur != 0) {
            Round storage c = _rounds[cur - 1];
            bool done = c.state == State.CANCELLED || (c.state == State.LIVE && block.timestamp >= c.endsAt);
            if (!done) revert OpenRoundExists(cur - 1);
        }
        if (cap == 0) revert ZeroAmount();
        if (cap > maxRaise) revert RaiseTooLarge(cap, maxRaise);
        if (pledgeBps == 0 || pledgeBps > MAX_PLEDGE_BPS || term < MIN_TERM || term > MAX_TERM) revert InvalidParams();
        id = _rounds.length;
        Round storage r = _rounds.push();
        r.leaseId = leaseId;
        r.issuer = msg.sender;
        r.cap = cap;
        r.pledgeBps = pledgeBps;
        r.saleEndsAt = uint64(block.timestamp) + SALE_WINDOW;
        r.term = term;
        r.state = State.SALE;
        _openRound[leaseId] = id + 1;
        emit Opened(id, leaseId, msg.sender, cap, pledgeBps, term);
    }

    /// Ends the sale: proceeds go to the issuer and the pledge period starts. The issuer may do it at any time
    /// with something sold; anyone may once the window has ended. The Lease must still be eligible.
    function goLive(uint256 id) external nonReentrant {
        Round storage r = _round(id);
        if (r.state != State.SALE) revert WrongState(r.state);
        if (r.raised == 0) revert NothingSold();
        if (msg.sender != r.issuer && block.timestamp < r.saleEndsAt) revert SaleOpen(r.saleEndsAt);
        if (!_eligible(r.leaseId)) revert LeaseNotEligible(r.leaseId);
        r.state = State.LIVE;
        r.liveAt = uint64(block.timestamp);
        r.endsAt = uint64(block.timestamp) + r.term;
        usdg.safeTransfer(r.issuer, r.raised);
        emit Live(id, r.raised, r.endsAt);
    }

    /// The issuer may cancel a sale; anyone may when nothing sold by the end of the window or the Lease is no
    /// longer eligible. Buyers then take a full refund.
    function cancel(uint256 id) external {
        Round storage r = _round(id);
        if (r.state != State.SALE) revert WrongState(r.state);
        bool allowed =
            msg.sender == r.issuer || (block.timestamp >= r.saleEndsAt && r.raised == 0) || !_eligible(r.leaseId);
        if (!allowed) revert NotIssuer();
        r.state = State.CANCELLED;
        _openRound[r.leaseId] = 0;
        emit Cancelled(id);
    }

    // ---------- holders ----------

    function buy(uint256 id, uint256 amount) external nonReentrant {
        Round storage r = _round(id);
        if (config.pausedDeposits()) revert DepositsPaused();
        if (r.state != State.SALE) revert WrongState(r.state);
        if (block.timestamp >= r.saleEndsAt) revert SaleClosed();
        if (msg.sender == r.issuer) revert IssuerCannotBuy();
        if (amount == 0) revert ZeroAmount();
        uint256 left = r.cap - r.raised;
        if (amount > left) revert AboveCap(left);
        r.raised += amount;
        unitsOf[id][msg.sender] += amount;
        usdg.safeTransferFrom(msg.sender, address(this), amount);
        emit Bought(id, msg.sender, amount);
    }

    function refund(uint256 id) external nonReentrant returns (uint256 amount) {
        Round storage r = _round(id);
        if (r.state != State.CANCELLED) revert WrongState(r.state);
        amount = unitsOf[id][msg.sender];
        if (amount == 0) revert NothingToClaim();
        unitsOf[id][msg.sender] = 0;
        r.raised -= amount;
        usdg.safeTransfer(msg.sender, amount);
        emit Refunded(id, msg.sender, amount);
    }

    /// Anyone pays profit to the holders of a live round, usually the issuer. Split pro rata, exactly.
    function distribute(uint256 id, uint256 amount) external nonReentrant {
        Round storage r = _round(id);
        if (r.state != State.LIVE) revert WrongState(r.state);
        if (amount == 0) revert ZeroAmount();
        usdg.safeTransferFrom(msg.sender, address(this), amount);
        r.distributed += amount;
        r.accPerUnit += Math.mulDiv(amount, ACC, r.raised);
        emit Distributed(id, msg.sender, amount, r.distributed);
    }

    function claim(uint256 id) external nonReentrant returns (uint256 amount) {
        Round storage r = _round(id);
        if (r.state != State.LIVE) revert WrongState(r.state);
        _settle(id, r, msg.sender);
        amount = _owed[id][msg.sender];
        if (amount == 0) revert NothingToClaim();
        _owed[id][msg.sender] = 0;
        usdg.safeTransfer(msg.sender, amount);
        emit Claimed(id, msg.sender, amount);
    }

    // ---------- views ----------

    function roundCount() external view returns (uint256) {
        return _rounds.length;
    }

    function round(uint256 id) external view returns (Round memory) {
        return _round(id);
    }

    function openRoundOf(uint256 leaseId) external view returns (uint256 id, bool exists) {
        uint256 v = _openRound[leaseId];
        return v == 0 ? (0, false) : (v - 1, true);
    }

    function pending(uint256 id, address holder) external view returns (uint256) {
        Round storage r = _round(id);
        if (r.state == State.CANCELLED) return unitsOf[id][holder];
        return _owed[id][holder] + Math.mulDiv(unitsOf[id][holder], r.accPerUnit - _paidPerUnit[id][holder], ACC);
    }

    /// Payouts so far as a share of what the round raised, in basis points.
    function paidBackBps(uint256 id) external view returns (uint256) {
        Round storage r = _round(id);
        return r.raised == 0 ? 0 : Math.mulDiv(r.distributed, BPS, r.raised);
    }

    function isEligible(uint256 leaseId) external view returns (bool) {
        return _eligible(leaseId);
    }

    // ---------- internal ----------

    function _settle(uint256 id, Round storage r, address holder) internal {
        uint256 acc = r.accPerUnit;
        uint256 paid = _paidPerUnit[id][holder];
        if (acc != paid) {
            _owed[id][holder] += Math.mulDiv(unitsOf[id][holder], acc - paid, ACC);
            _paidPerUnit[id][holder] = acc;
        }
    }

    function _round(uint256 id) internal view returns (Round storage) {
        if (id >= _rounds.length) revert InvalidParams();
        return _rounds[id];
    }

    function _eligible(uint256 leaseId) internal view returns (bool) {
        return leases.status(leaseId) == LeaseRegistry.Status.ACTIVE && !credit.lapsedOnRecord(leaseId)
            && credit.tierOf(leaseId) >= minTier;
    }
}

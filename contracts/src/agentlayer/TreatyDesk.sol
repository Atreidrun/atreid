// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IVerifier} from "../interfaces/IVerifier.sol";
import {HandshakeRoster} from "./HandshakeRoster.sol";

/// Testnet add-on (docs/21 section 3, "Machine Treaties"). Two wallets put up USDG bonds and promise, period after
/// period, that their agents stay in good standing. The terms and the agents are sealed in a commitment; each period
/// the `treaty` circuit proves that the committed agent is in the hourly roster and meets the committed terms.
///
/// A side that misses a period loses its bond to the other side, also when its machine was offline or its Lease was
/// frozen. If both miss the same period, each gets its own bond back.
///
/// Bonds and payouts go only to the two parties of a treaty. It has no owner, admin function, upgrade path or generic
/// call, and it changes no core contract.
contract TreatyDesk is ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum State {
        NONE,
        OFFERED,
        SIGNED,
        WITHDRAWN, // the offer was taken back
        KEPT, // every period kept by both
        BROKEN, // one side missed a period
        VOID, // both missed the same period
        ENDED // both agreed to end it
    }

    struct Side {
        address party;
        uint256 commitment;
        uint128 bond;
        uint64 kept; // bit k = period k proven
        bool wantsEnd;
    }

    struct Treaty {
        State state;
        uint32 period; // seconds
        uint8 periods;
        uint64 offerUntil;
        uint64 start;
        uint8 brokenBy; // 1 or 2 when BROKEN
        Side a;
        Side b;
    }

    uint256 public constant FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
    uint32 public constant MIN_PERIOD = 1 days;
    uint32 public constant MAX_PERIOD = 30 days;
    uint8 public constant MAX_PERIODS = 52;
    uint64 public constant GRACE = 1 hours;
    uint64 public constant MAX_OFFER = 30 days;

    IERC20 public immutable usdg;
    HandshakeRoster public immutable roster;
    IVerifier public immutable verifier;
    uint128 public immutable maxBond;

    Treaty[] internal _treaties;
    mapping(address party => uint256[]) internal _of;
    mapping(address party => uint256) public credits;

    event Offered(
        uint256 indexed id,
        address indexed a,
        address indexed b,
        uint128 bondA,
        uint128 bondB,
        uint32 period,
        uint8 periods
    );
    event Signed(uint256 indexed id, uint64 start);
    event Complied(uint256 indexed id, uint8 side, uint8 period, uint64 epoch);
    event Closed(uint256 indexed id, State state, uint8 brokenBy, uint8 period);
    event CreditsWithdrawn(address indexed party, uint256 amount);

    error InvalidParams();
    error UnknownTreaty(uint256 id);
    error WrongState(State state);
    error NotParty();
    error OfferExpired();
    error BadPeriod();
    error AlreadyKept(uint8 period);
    error UnknownRoot();
    error InvalidProof();
    error NothingDue();
    error Overdue();
    error NothingToWithdraw();

    constructor(IERC20 usdg_, HandshakeRoster roster_, IVerifier verifier_, uint128 maxBond_) {
        if (
            address(usdg_) == address(0) || address(roster_) == address(0) || address(verifier_) == address(0)
                || maxBond_ == 0
        ) revert InvalidParams();
        usdg = usdg_;
        roster = roster_;
        verifier = verifier_;
        maxBond = maxBond_;
    }

    // ---------- signing ----------

    struct Offer {
        address counterparty;
        uint256 commitmentA;
        uint256 commitmentB;
        uint128 bondA;
        uint128 bondB;
        uint32 period;
        uint8 periods;
        uint64 offerUntil;
    }

    function propose(Offer calldata o) external nonReentrant returns (uint256 id) {
        if (o.counterparty == address(0) || o.counterparty == msg.sender) revert InvalidParams();
        if (o.commitmentA == 0 || o.commitmentA >= FIELD || o.commitmentB == 0 || o.commitmentB >= FIELD) {
            revert InvalidParams();
        }
        // One commitment for both sides would let one proof stand for both.
        if (o.commitmentA == o.commitmentB) revert InvalidParams();
        if (o.bondA == 0 || o.bondB == 0 || o.bondA > maxBond || o.bondB > maxBond) revert InvalidParams();
        if (o.period < MIN_PERIOD || o.period > MAX_PERIOD || o.periods == 0 || o.periods > MAX_PERIODS) {
            revert InvalidParams();
        }
        if (o.offerUntil <= block.timestamp || o.offerUntil > block.timestamp + MAX_OFFER) revert InvalidParams();
        id = _treaties.length;
        Treaty storage t = _treaties.push();
        t.state = State.OFFERED;
        t.period = o.period;
        t.periods = o.periods;
        t.offerUntil = o.offerUntil;
        t.a = Side(msg.sender, o.commitmentA, o.bondA, 0, false);
        t.b = Side(o.counterparty, o.commitmentB, o.bondB, 0, false);
        _of[msg.sender].push(id);
        _of[o.counterparty].push(id);
        usdg.safeTransferFrom(msg.sender, address(this), o.bondA);
        emit Offered(id, msg.sender, o.counterparty, o.bondA, o.bondB, o.period, o.periods);
    }

    function withdrawOffer(uint256 id) external {
        Treaty storage t = _in(id, State.OFFERED);
        if (msg.sender != t.a.party) revert NotParty();
        t.state = State.WITHDRAWN;
        credits[t.a.party] += t.a.bond;
        emit Closed(id, State.WITHDRAWN, 0, 0);
    }

    function sign(uint256 id) external nonReentrant {
        Treaty storage t = _in(id, State.OFFERED);
        if (msg.sender != t.b.party) revert NotParty();
        if (block.timestamp > t.offerUntil) revert OfferExpired();
        t.state = State.SIGNED;
        t.start = uint64(block.timestamp);
        usdg.safeTransferFrom(msg.sender, address(this), t.b.bond);
        emit Signed(id, t.start);
    }

    // ---------- keeping ----------

    /// Anyone holding the proof. `side` is 1 for A and 2 for B. The period follows from the roster hour.
    function comply(uint256 id, uint8 side, uint64 epoch, uint256 root, bytes calldata proof) external {
        Treaty storage t = _in(id, State.SIGNED);
        if (side != 1 && side != 2) revert InvalidParams();
        uint256 hourStart = uint256(epoch) * roster.EPOCH();
        if (hourStart < t.start) revert BadPeriod();
        uint256 k = (hourStart - t.start) / t.period;
        if (k >= t.periods || block.timestamp > _deadline(t, k)) revert BadPeriod();
        // A period missed earlier is final, so a later proof can't hide it.
        if (_due(t) != type(uint256).max) revert Overdue();
        Side storage s = side == 1 ? t.a : t.b;
        uint64 bit = uint64(1) << uint64(k);
        if (s.kept & bit != 0) revert AlreadyKept(uint8(k));
        if (root >= FIELD || !roster.isKnownRoot(epoch, root)) revert UnknownRoot();
        if (!_verify(proof, publicInputs(root, epoch, s.commitment))) revert InvalidProof();
        s.kept |= bit;
        emit Complied(id, side, uint8(k), epoch);
    }

    /// Anyone, once a period was missed or every period was kept.
    function settle(uint256 id) external {
        Treaty storage t = _in(id, State.SIGNED);
        uint256 k = _due(t);
        if (k == type(uint256).max) {
            uint64 all = uint64((uint256(1) << t.periods) - 1);
            if (t.a.kept != all || t.b.kept != all) revert NothingDue();
            _close(id, t, State.KEPT, 0, t.periods - 1);
            return;
        }
        bool a = t.a.kept >> k & 1 == 1;
        bool b = t.b.kept >> k & 1 == 1;
        if (!a && !b) _close(id, t, State.VOID, 0, uint8(k));
        else _close(id, t, State.BROKEN, a ? 2 : 1, uint8(k));
    }

    /// Ends the treaty when both sides asked for it and no period was missed.
    function agreeToEnd(uint256 id) external {
        Treaty storage t = _in(id, State.SIGNED);
        if (_due(t) != type(uint256).max) revert Overdue();
        if (msg.sender == t.a.party) t.a.wantsEnd = true;
        else if (msg.sender == t.b.party) t.b.wantsEnd = true;
        else revert NotParty();
        if (t.a.wantsEnd && t.b.wantsEnd) _close(id, t, State.ENDED, 0, 0);
    }

    function withdraw() external nonReentrant {
        uint256 x = credits[msg.sender];
        if (x == 0) revert NothingToWithdraw();
        credits[msg.sender] = 0;
        usdg.safeTransfer(msg.sender, x);
        emit CreditsWithdrawn(msg.sender, x);
    }

    // ---------- views ----------

    function treaty(uint256 id) external view returns (Treaty memory) {
        if (id >= _treaties.length) revert UnknownTreaty(id);
        return _treaties[id];
    }

    function treatyCount() external view returns (uint256) {
        return _treaties.length;
    }

    function treatiesOf(address party) external view returns (uint256[] memory) {
        return _of[party];
    }

    /// The first period whose deadline passed with a side missing, or type(uint256).max.
    function duePeriod(uint256 id) external view returns (uint256) {
        return _due(_in(id, State.SIGNED));
    }

    /// The circuit's public inputs in order: root, epoch, commitment.
    function publicInputs(uint256 root, uint64 epoch, uint256 commitment) public pure returns (bytes32[] memory pi) {
        pi = new bytes32[](3);
        pi[0] = bytes32(root);
        pi[1] = bytes32(uint256(epoch));
        pi[2] = bytes32(commitment);
    }

    // ---------- internal ----------

    function _deadline(Treaty storage t, uint256 k) internal view returns (uint256) {
        return uint256(t.start) + (k + 1) * t.period + GRACE;
    }

    function _due(Treaty storage t) internal view returns (uint256) {
        uint64 both = t.a.kept & t.b.kept;
        for (uint256 k; k < t.periods; ++k) {
            if (block.timestamp <= _deadline(t, k)) break;
            if (both >> k & 1 == 0) return k;
        }
        return type(uint256).max;
    }

    function _close(uint256 id, Treaty storage t, State state, uint8 brokenBy, uint8 k) internal {
        t.state = state;
        t.brokenBy = brokenBy;
        if (brokenBy == 0) {
            credits[t.a.party] += t.a.bond;
            credits[t.b.party] += t.b.bond;
        } else {
            credits[brokenBy == 1 ? t.b.party : t.a.party] += uint256(t.a.bond) + t.b.bond;
        }
        emit Closed(id, state, brokenBy, k);
    }

    /// A bb verifier reverts on a malformed proof instead of returning false.
    function _verify(bytes calldata proof, bytes32[] memory pi) internal view returns (bool) {
        try verifier.verify(proof, pi) returns (bool ok) {
            return ok;
        } catch {
            return false;
        }
    }

    function _in(uint256 id, State want) internal view returns (Treaty storage t) {
        if (id >= _treaties.length) revert UnknownTreaty(id);
        t = _treaties[id];
        if (t.state != want) revert WrongState(t.state);
    }
}

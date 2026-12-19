// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IVerifier} from "../interfaces/IVerifier.sol";
import {Poseidon2} from "../libraries/Poseidon2.sol";
import {SLOTS} from "../libraries/Slots.sol";
import {AnchorVault} from "../AnchorVault.sol";
import {RiskEngine} from "../RiskEngine.sol";
import {PriceEpochs} from "../veil/PriceEpochs.sol";
import {ShieldedPool} from "../veil/ShieldedPool.sol";
import {PilotDesk} from "./PilotDesk.sol";

/// Testnet add-on (docs/20 section 2, "Storm Market"). Pilots write storms: a fall for every listed asset. Each week
/// has a fixed catalogue of 4 storms, and an owner can prove that the note its Lease just created in a health proof
/// would still pass a health proof in all of them at one of 4 levels.
///
/// The rating says nothing about a level that was not proven: there is no failed state. It describes one note at one
/// health proof; the agent can trade a minute later. It is not a forecast.
///
/// `rate` sends the health proof to the pool itself, so the tested commitment is the one the pool accepted, and the
/// rating links nothing that the health proof did not already link.
///
/// USDG moves in two ways only: a rating fee from the caller, and a Pilot's credits to that Pilot. It has no owner,
/// admin function, upgrade path or generic call, and it changes no core contract.
contract StormDesk is ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Submission {
        address pilot;
        uint64 at;
        uint16[32] dropBps;
    }

    struct Rating {
        uint8 level;
        uint64 week;
        uint64 epoch;
        uint64 provenAt;
        uint256 commitment;
    }

    uint64 public constant WEEK = 7 days;
    uint256 public constant STORMS = 4;
    uint256 public constant MAX_SUBMISSIONS = 16;
    uint256 public constant SCORE_WINDOW = 8;
    uint16 public constant MIN_DROP_BPS = 500;
    uint16 public constant MAX_DROP_BPS = 9_000;
    uint256 public constant MAX_RATIO = 3;
    uint16 public constant REF_MILD_BPS = 1_000;
    uint16 public constant REF_HARD_BPS = 3_000;
    uint256 public constant MIN_AVERAGE_FALL_BPS = 300;
    uint256 internal constant BPS = 10_000;
    /// "storm.drops" and "storm.catalogue" as field elements, the same constants as the circuit.
    uint256 public constant STORM_TAG = 0x73746f726d2e64726f7073;
    uint256 public constant CAT_TAG = 0x73746f726d2e636174616c6f677565;

    ShieldedPool public immutable pool;
    AnchorVault public immutable vault;
    PriceEpochs public immutable epochs;
    RiskEngine public immutable risk;
    PilotDesk public immutable pilots;
    IVerifier public immutable verifier;
    IERC20 public immutable usdg;
    uint128 public immutable fee;

    mapping(uint64 week => Submission[]) internal _submissions;
    mapping(uint64 week => mapping(address pilot => bool)) public submitted;
    mapping(uint64 week => uint256) public catalogueHash;
    /// Zero address for a reference storm. Places 0 and 1 are always reference storms.
    mapping(uint64 week => address[4]) internal _author;
    mapping(uint64 week => uint16[32][4]) internal _storms;
    /// Best score so far, in bps.
    mapping(uint64 week => uint256[4]) internal _scores;
    /// Where a Pilot's storms are: week << 8 | place.
    mapping(address pilot => uint256[]) internal _places;
    mapping(uint256 leaseId => Rating) internal _ratings;
    mapping(address pilot => uint256) public credits;

    event StormSubmitted(uint64 indexed week, address indexed pilot, uint16[32] dropBps);
    event CatalogueFinalized(uint64 indexed week, uint256 catalogueHash, address pilotA, address pilotB);
    event Rated(uint256 indexed leaseId, uint64 indexed week, uint8 level, uint64 epoch, uint256 commitment);
    event StormScored(uint64 indexed week, uint8 index, address indexed pilot, uint256 scoreBps);
    event FeesWithdrawn(address indexed pilot, uint256 amount);

    error InvalidParams();
    error NotActivePilot();
    error BadStorm();
    error AlreadySubmitted();
    error CatalogueFull();
    error NotThisWeek(uint64 week);
    error AlreadyFinalized();
    error NotFinalized(uint64 week);
    error AlreadyRated(uint64 week);
    error BadLevel();
    error NoDebt();
    error InvalidProof();
    error NoPilotStorm();
    error BadEpoch();
    error NotScorable();
    error NotBetter();
    error NothingToWithdraw();

    constructor(
        ShieldedPool pool_,
        RiskEngine risk_,
        PriceEpochs epochs_,
        PilotDesk pilots_,
        IVerifier verifier_,
        IERC20 usdg_,
        uint128 fee_
    ) {
        if (address(verifier_) == address(0) || address(pilots_) == address(0)) {
            revert InvalidParams();
        }
        // One core: the pool's own risk engine, epochs and USDG, so a proof is never checked against other prices.
        if (address(pool_.risk()) != address(risk_) || address(pool_.epochs()) != address(epochs_)) {
            revert InvalidParams();
        }
        if (pool_.vault().asset() != address(usdg_) || address(pilots_.usdg()) != address(usdg_)) {
            revert InvalidParams();
        }
        pool = pool_;
        vault = pool_.vault();
        risk = risk_;
        epochs = epochs_;
        pilots = pilots_;
        verifier = verifier_;
        usdg = usdg_;
        fee = fee_;
    }

    // ---------- storms ----------

    function weekNow() public view returns (uint64) {
        return uint64(block.timestamp) / WEEK;
    }

    /// An active Pilot sends one storm for the next week.
    function submitStorm(uint16[32] calldata dropBps) external {
        PilotDesk.Pilot memory p = pilots.pilot(msg.sender);
        if (!p.active || p.bond < pilots.minBond()) revert NotActivePilot();
        if (!_valid(dropBps, risk.assetCount())) revert BadStorm();
        uint64 week = weekNow() + 1;
        if (submitted[week][msg.sender]) revert AlreadySubmitted();
        if (_submissions[week].length >= MAX_SUBMISSIONS) revert CatalogueFull();
        submitted[week][msg.sender] = true;
        _submissions[week].push(Submission(msg.sender, uint64(block.timestamp), dropBps));
        emit StormSubmitted(week, msg.sender, dropBps);
    }

    /// Anyone, once, during the week itself. The two best Pilots get a place; the earlier submission breaks a tie. A
    /// storm that no longer fits the listed assets is skipped, and an empty place repeats the hard reference storm.
    function finalize(uint64 week) external {
        if (week != weekNow()) revert NotThisWeek(week);
        if (catalogueHash[week] != 0) revert AlreadyFinalized();
        uint256 listed = risk.assetCount();
        Submission[] storage subs = _submissions[week];
        uint256 n = subs.length;
        uint256[2] memory best = [type(uint256).max, type(uint256).max];
        uint256[2] memory bestScore;
        for (uint256 i; i < n; ++i) {
            if (!_valid(subs[i].dropBps, listed)) continue;
            uint256 s = pilotScore(subs[i].pilot);
            if (best[0] == type(uint256).max || s > bestScore[0]) {
                (best[1], bestScore[1]) = (best[0], bestScore[0]);
                (best[0], bestScore[0]) = (i, s);
            } else if (best[1] == type(uint256).max || s > bestScore[1]) {
                (best[1], bestScore[1]) = (i, s);
            }
        }

        uint256[] memory xs = new uint256[](2 + STORMS);
        (xs[0], xs[1]) = (CAT_TAG, week);
        uint16[32] memory mild = _reference(REF_MILD_BPS, listed);
        uint16[32] memory hard = _reference(REF_HARD_BPS, listed);
        _storms[week][0] = mild;
        _storms[week][1] = hard;
        xs[2] = stormHash(mild);
        xs[3] = stormHash(hard);
        address[2] memory who;
        for (uint256 k; k < 2; ++k) {
            uint16[32] memory d = hard;
            if (best[k] != type(uint256).max) {
                d = subs[best[k]].dropBps;
                who[k] = subs[best[k]].pilot;
                _author[week][2 + k] = who[k];
                _places[who[k]].push((uint256(week) << 8) | (2 + k));
            }
            _storms[week][2 + k] = d;
            xs[4 + k] = stormHash(d);
        }
        uint256 h = Poseidon2.hash(xs);
        catalogueHash[week] = h;
        emit CatalogueFinalized(week, h, who[0], who[1]);
    }

    // ---------- ratings ----------

    /// Anyone holding both proofs. One rating per Lease and week. Everything reverts if the health proof does.
    function rate(
        ShieldedPool.LeaseArgs calldata a,
        uint256 debt,
        uint8 band,
        bytes calldata healthProof,
        uint8 level,
        bytes calldata stormProof
    ) external nonReentrant {
        uint64 week = weekNow();
        if (catalogueHash[week] == 0) revert NotFinalized(week);
        if (_ratings[a.leaseId].week == week) revert AlreadyRated(week);
        if (level == 0 || level > STORMS) revert BadLevel();
        // The circuit only sees a debt ceiling, which a caller could state for a Lease that owes nothing.
        if (vault.debtOf(a.leaseId) == 0) revert NoDebt();

        _charge(week);
        pool.proveHealth(a, debt, band, healthProof);
        if (!verifier.verify(stormProof, publicInputs(a.leaseId, a.newCommitment, a.priceEpoch, week, level))) {
            revert InvalidProof();
        }
        _ratings[a.leaseId] = Rating(level, week, a.priceEpoch, uint64(block.timestamp), a.newCommitment);
        emit Rated(a.leaseId, week, level, a.priceEpoch, a.newCommitment);
    }

    /// The circuit's public inputs in order: lease_id, commitment, prices, epoch_move_bps, params_hash,
    /// catalogue_hash, level. Prices, parameters and catalogue always come from the chain.
    function publicInputs(uint256 leaseId, uint256 commitment, uint64 priceEpoch, uint64 week, uint8 level)
        public
        view
        returns (bytes32[] memory pi)
    {
        pi = new bytes32[](6 + SLOTS);
        PriceEpochs.Epoch memory e = epochs.epoch(priceEpoch);
        pi[0] = bytes32(leaseId);
        pi[1] = bytes32(commitment);
        for (uint256 i; i < SLOTS; ++i) {
            pi[2 + i] = bytes32(uint256(e.prices[i]));
        }
        pi[2 + SLOTS] = bytes32(uint256(epochs.epochMoveBps()));
        pi[3 + SLOTS] = risk.paramsHash();
        pi[4 + SLOTS] = bytes32(catalogueHash[week]);
        pi[5 + SLOTS] = bytes32(uint256(level));
    }

    // ---------- storm score ----------

    /// Anyone. Compares a Pilot's storm with the fall from the week's first price epoch to a later one in that week,
    /// and keeps the best score. The caller names the first epoch; the chain checks that it is the first.
    function scoreStorm(uint64 week, uint8 index, uint64 firstEpoch, uint64 laterEpoch) external {
        if (index >= STORMS || _author[week][index] == address(0)) revert NoPilotStorm();
        uint256 start = uint256(week) * WEEK;
        if (laterEpoch <= firstEpoch) revert BadEpoch();
        PriceEpochs.Epoch memory f = epochs.epoch(firstEpoch);
        PriceEpochs.Epoch memory l = epochs.epoch(laterEpoch);
        if (f.openedAt < start || l.openedAt >= start + WEEK) revert BadEpoch();
        if (firstEpoch != 0 && epochs.epoch(firstEpoch - 1).openedAt >= start) revert BadEpoch();
        (bool ok, uint256 s) = closeness(_storms[week][index], f.prices, l.prices);
        if (!ok) revert NotScorable();
        if (s <= _scores[week][index]) revert NotBetter();
        _scores[week][index] = s;
        emit StormScored(week, index, _author[week][index], s);
    }

    /// docs/20 section 2.7. Not scorable when fewer than half of the listed assets have both prices, or when the
    /// average fall is under 3%.
    function closeness(uint16[32] memory drops, uint128[SLOTS] memory first, uint128[SLOTS] memory later)
        public
        pure
        returns (bool ok, uint256 scoreBps)
    {
        uint256 listed;
        uint256 priced;
        uint256 fall;
        uint256 low;
        uint256 high;
        for (uint256 i = 1; i < SLOTS; ++i) {
            uint256 d = drops[i];
            if (d == 0) continue;
            ++listed;
            if (first[i] == 0 || later[i] == 0) continue;
            ++priced;
            uint256 actual = first[i] > later[i] ? (uint256(first[i] - later[i]) * BPS) / first[i] : 0;
            fall += actual;
            low += actual < d ? actual : d;
            high += actual > d ? actual : d;
        }
        if (priced == 0 || priced * 2 < listed || fall < MIN_AVERAGE_FALL_BPS * priced) return (false, 0);
        return (true, (low * BPS) / high);
    }

    /// The average over a Pilot's last 8 storms in a catalogue. A storm nobody scored counts as 0.
    function pilotScore(address who) public view returns (uint256) {
        uint256[] storage ps = _places[who];
        uint256 n = ps.length;
        if (n == 0) return 0;
        uint256 count = n < SCORE_WINDOW ? n : SCORE_WINDOW;
        uint256 sum;
        for (uint256 i = n - count; i < n; ++i) {
            sum += _scores[uint64(ps[i] >> 8)][ps[i] & 0xff];
        }
        return sum / count;
    }

    // ---------- fees ----------

    function withdrawFees() external nonReentrant {
        uint256 x = credits[msg.sender];
        if (x == 0) revert NothingToWithdraw();
        credits[msg.sender] = 0;
        usdg.safeTransfer(msg.sender, x);
        emit FeesWithdrawn(msg.sender, x);
    }

    // ---------- views ----------

    function submissions(uint64 week) external view returns (Submission[] memory) {
        return _submissions[week];
    }

    function catalogue(uint64 week)
        external
        view
        returns (uint16[32][4] memory storms, address[4] memory authors, uint256[4] memory scores)
    {
        return (_storms[week], _author[week], _scores[week]);
    }

    function rating(uint256 leaseId) external view returns (Rating memory) {
        return _ratings[leaseId];
    }

    function stormHash(uint16[32] memory drops) public pure returns (uint256) {
        uint256[] memory xs = new uint256[](1 + SLOTS);
        xs[0] = STORM_TAG;
        for (uint256 i; i < SLOTS; ++i) {
            xs[1 + i] = drops[i];
        }
        return Poseidon2.hash(xs);
    }

    function validStorm(uint16[32] calldata drops) external view returns (bool) {
        return _valid(drops, risk.assetCount());
    }

    // ---------- internal ----------

    /// The fee goes to this week's Pilots in equal parts. Without a Pilot storm nothing is charged.
    function _charge(uint64 week) internal {
        address a = _author[week][2];
        address b = _author[week][3];
        if (fee == 0 || a == address(0)) return; // place 2 is always filled before place 3
        if (b == address(0)) {
            credits[a] += fee;
        } else {
            uint256 half = fee / 2;
            credits[b] += half;
            credits[a] += fee - half;
        }
        usdg.safeTransferFrom(msg.sender, address(this), fee);
    }

    /// Broad storms only, so nobody can test a Lease for one asset: USDG still, every listed asset falls by 5% to 90%,
    /// and the largest fall is at most 3 times the smallest.
    function _valid(uint16[32] memory d, uint256 listed) internal pure returns (bool) {
        if (listed < 2 || d[0] != 0) return false;
        uint256 min = type(uint256).max;
        uint256 max;
        for (uint256 i = 1; i < SLOTS; ++i) {
            uint256 x = d[i];
            if (i >= listed) {
                if (x != 0) return false;
                continue;
            }
            if (x < MIN_DROP_BPS || x > MAX_DROP_BPS) return false;
            if (x < min) min = x;
            if (x > max) max = x;
        }
        return max <= MAX_RATIO * min;
    }

    function _reference(uint16 drop, uint256 listed) internal pure returns (uint16[32] memory d) {
        for (uint256 i = 1; i < listed; ++i) {
            d[i] = drop;
        }
    }
}

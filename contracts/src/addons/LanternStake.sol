// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {AnchorVault} from "../AnchorVault.sol";
import {AtreidConfig} from "../AtreidConfig.sol";
import {LeaseRegistry} from "../veil/LeaseRegistry.sol";
import {LanternRegistry} from "../veil/LanternRegistry.sol";

/// Testnet add-on ("Veil v2", first step: staked Lantern). Anyone can stake USDG behind one of the five Lantern
/// members. A member who does not post its decryption share for a lapsed Lease within SHARE_WINDOW loses
/// SLASH_BPS of its stake pool: most goes to the Insurance Fund, a small bounty to whoever reported it.
///
/// What is checked onchain: LanternRegistry records whether each member posted its share for each lapsed Lease,
/// so a missed share is a fact anyone can prove. The window starts when noteRequest() first sees the request
/// (anyone, usually the keeper); a late note only gives members more time. What is not checked: whether a posted
/// share is correct (the DLEQ proof is checked off chain) and anything a member does off chain. Those still rest
/// on trust in the members during the beta.
///
/// Stakes earn whatever anyone pays into a member's pool with reward(). Leaving takes a request and
/// EXIT_COOLDOWN; queued stake stays slashable until it leaves. Proof aggregation and choosing members by stake
/// need new circuits and a core change, so they are not part of this contract.
///
/// There is no owner, no admin function and no upgrade path. USDG can only go back to a staker, to the
/// Insurance Fund, or to a reporter as a capped bounty. It does not change any core contract.
contract LanternStake is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant BPS = 10_000;
    uint256 internal constant VIRTUAL_UNITS = 1e6;
    uint256 internal constant VIRTUAL_ASSETS = 1;
    uint8 public constant MEMBERS = 5;

    /// Time a member has to post its share after the request is noted.
    uint64 public constant SHARE_WINDOW = 1 days;
    uint64 public constant EXIT_COOLDOWN = 14 days;
    /// Part of a member's pool taken per missed share.
    uint16 public constant SLASH_BPS = 1000;
    /// Part of a slash paid to the reporter.
    uint16 public constant BOUNTY_BPS = 1000;

    struct Pool {
        uint256 assets; // USDG staked behind the member, after slashes, plus rewards
        uint256 units;
        uint32 stakers;
        uint32 faults;
        uint256 slashed; // all time
        uint256 rewarded; // all time
    }

    struct ExitRequest {
        uint256 units;
        uint64 readyAt;
    }

    LanternRegistry public immutable lantern;
    LeaseRegistry public immutable leases;
    AtreidConfig public immutable config;
    IERC20 public immutable usdg;
    address public immutable insuranceFund;
    uint256 public immutable maxStakePerMember;

    Pool[5] internal _pools;
    mapping(uint8 member => mapping(address staker => uint256)) public unitsOf;
    mapping(uint8 member => mapping(address staker => ExitRequest)) internal _exits;
    mapping(uint256 leaseId => uint64) public requestSeenAt;
    mapping(uint256 leaseId => mapping(uint8 member => bool)) public slashedFor;

    event Staked(uint8 indexed member, address indexed staker, uint256 assets, uint256 units);
    event ExitRequested(uint8 indexed member, address indexed staker, uint256 units, uint64 readyAt);
    event Exited(uint8 indexed member, address indexed staker, uint256 units, uint256 assets);
    event Rewarded(uint8 indexed member, address indexed payer, uint256 assets);
    event RequestNoted(uint256 indexed leaseId, uint64 seenAt);
    event Slashed(uint256 indexed leaseId, uint8 indexed member, uint256 amount, uint256 bounty, address reporter);

    error InvalidParams();
    error ZeroAmount();
    error ZeroUnits();
    error BadMember();
    error DepositsPaused();
    error StakeCapExceeded(uint256 assets, uint256 cap);
    error InsufficientUnits(uint256 have, uint256 want);
    error NoExitRequest();
    error ExitNotReady(uint64 readyAt);
    error NotRequested();
    error NotNoted();
    error WindowOpen(uint64 endsAt);
    error SharePosted();
    error AlreadySlashed();
    error NothingToSlash();

    constructor(LeaseRegistry leases_, uint256 maxStakePerMember_) {
        if (address(leases_) == address(0) || maxStakePerMember_ == 0) revert InvalidParams();
        AnchorVault v = leases_.vault();
        LanternRegistry l = leases_.lantern();
        if (l.leaseRegistry() != address(leases_)) revert InvalidParams();
        leases = leases_;
        lantern = l;
        config = leases_.config();
        usdg = IERC20(v.asset());
        insuranceFund = v.insuranceFund();
        maxStakePerMember = maxStakePerMember_;
    }

    // ---------- stakers ----------

    function stake(uint8 member, uint256 assets) external nonReentrant returns (uint256 units) {
        Pool storage p = _pool(member);
        if (config.pausedDeposits()) revert DepositsPaused();
        if (assets == 0) revert ZeroAmount();
        if (p.assets + assets > maxStakePerMember) revert StakeCapExceeded(p.assets + assets, maxStakePerMember);
        units = Math.mulDiv(assets, p.units + VIRTUAL_UNITS, p.assets + VIRTUAL_ASSETS);
        if (units == 0) revert ZeroUnits();
        usdg.safeTransferFrom(msg.sender, address(this), assets);
        if (unitsOf[member][msg.sender] == 0) p.stakers += 1;
        p.assets += assets;
        p.units += units;
        unitsOf[member][msg.sender] += units;
        emit Staked(member, msg.sender, assets, units);
    }

    function requestExit(uint8 member, uint256 units) external {
        _pool(member);
        if (units == 0) revert ZeroUnits();
        uint256 have = unitsOf[member][msg.sender];
        if (units > have) revert InsufficientUnits(have, units);
        uint64 readyAt = uint64(block.timestamp) + EXIT_COOLDOWN;
        _exits[member][msg.sender] = ExitRequest(units, readyAt);
        emit ExitRequested(member, msg.sender, units, readyAt);
    }

    function exit(uint8 member) external nonReentrant returns (uint256 assets) {
        Pool storage p = _pool(member);
        ExitRequest memory r = _exits[member][msg.sender];
        if (r.units == 0) revert NoExitRequest();
        if (block.timestamp < r.readyAt) revert ExitNotReady(r.readyAt);
        uint256 have = unitsOf[member][msg.sender];
        uint256 units = r.units < have ? r.units : have;
        delete _exits[member][msg.sender];
        if (units == 0) revert ZeroUnits();
        assets = Math.mulDiv(units, p.assets + VIRTUAL_ASSETS, p.units + VIRTUAL_UNITS);
        if (assets > p.assets) assets = p.assets;
        unitsOf[member][msg.sender] = have - units;
        if (have == units) p.stakers -= 1;
        p.units -= units;
        p.assets -= assets;
        if (assets != 0) usdg.safeTransfer(msg.sender, assets);
        emit Exited(member, msg.sender, units, assets);
    }

    /// Anyone pays USDG to the stakers behind a member. It raises the value of every unit of that pool.
    function reward(uint8 member, uint256 assets) external nonReentrant {
        Pool storage p = _pool(member);
        if (assets == 0) revert ZeroAmount();
        if (p.units == 0) revert ZeroUnits();
        usdg.safeTransferFrom(msg.sender, address(this), assets);
        p.assets += assets;
        p.rewarded += assets;
        emit Rewarded(member, msg.sender, assets);
    }

    // ---------- faults ----------

    /// Anyone. Starts the share window for a lapsed Lease's decryption request.
    function noteRequest(uint256 leaseId) external {
        if (!lantern.requested(leaseId)) revert NotRequested();
        if (requestSeenAt[leaseId] != 0) return;
        requestSeenAt[leaseId] = uint64(block.timestamp);
        emit RequestNoted(leaseId, uint64(block.timestamp));
    }

    /// Anyone, once a member's window for a Lease has passed without its share. Takes SLASH_BPS of the pool
    /// behind the member, once per Lease and member; BOUNTY_BPS of it to the caller, the rest to the Insurance
    /// Fund.
    function slashLate(uint256 leaseId, uint8 member) external nonReentrant returns (uint256 amount) {
        Pool storage p = _pool(member);
        uint64 seen = requestSeenAt[leaseId];
        if (seen == 0) revert NotNoted();
        uint64 endsAt = seen + SHARE_WINDOW;
        if (block.timestamp <= endsAt) revert WindowOpen(endsAt);
        if (lantern.submitted(leaseId, member)) revert SharePosted();
        if (slashedFor[leaseId][member]) revert AlreadySlashed();
        amount = Math.mulDiv(p.assets, SLASH_BPS, BPS);
        if (amount == 0) revert NothingToSlash();
        slashedFor[leaseId][member] = true;
        uint256 bounty = Math.mulDiv(amount, BOUNTY_BPS, BPS);
        p.assets -= amount;
        p.slashed += amount;
        p.faults += 1;
        if (bounty != 0) usdg.safeTransfer(msg.sender, bounty);
        usdg.safeTransfer(insuranceFund, amount - bounty);
        emit Slashed(leaseId, member, amount, bounty, msg.sender);
    }

    // ---------- views ----------

    function pool(uint8 member) external view returns (Pool memory) {
        return _pool(member);
    }

    /// The member's operating address in LanternRegistry.
    function memberAccount(uint8 member) external view returns (address account) {
        if (member >= MEMBERS) revert BadMember();
        (account,,) = lantern.members(member);
    }

    function valueOf(uint8 member, address staker) external view returns (uint256) {
        Pool storage p = _pool(member);
        return Math.mulDiv(unitsOf[member][staker], p.assets + VIRTUAL_ASSETS, p.units + VIRTUAL_UNITS);
    }

    function exitRequest(uint8 member, address staker) external view returns (uint256 units, uint64 readyAt) {
        ExitRequest memory r = _exits[member][staker];
        return (r.units, r.readyAt);
    }

    function totalStaked() external view returns (uint256 sum) {
        for (uint8 i; i < MEMBERS; ++i) sum += _pools[i].assets;
    }

    /// True when slashLate(leaseId, member) would succeed now.
    function canSlash(uint256 leaseId, uint8 member) external view returns (bool) {
        if (member >= MEMBERS) return false;
        uint64 seen = requestSeenAt[leaseId];
        return seen != 0 && block.timestamp > uint256(seen) + SHARE_WINDOW && !lantern.submitted(leaseId, member)
            && !slashedFor[leaseId][member] && _pools[member].assets * SLASH_BPS >= BPS;
    }

    function _pool(uint8 member) internal view returns (Pool storage) {
        if (member >= MEMBERS) revert BadMember();
        return _pools[member];
    }
}

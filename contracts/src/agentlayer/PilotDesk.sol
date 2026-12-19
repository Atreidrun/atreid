// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {MarketCalendar} from "../MarketCalendar.sol";
import {AgentRegistry} from "./AgentRegistry.sol";

/// Testnet add-on (docs/19 section 7, "Harbor Pilot"). A second key in dangerous water. An owner appoints a
/// bonded Pilot for an agent and writes the limits onchain: above which order size, and in which market states,
/// the owner's Helm must get the Pilot's EIP-712 Approval before it trades, plus the hard limits a Pilot must
/// never approve past (largest order, allowed assets).
///
/// Enforcement is by the Helm, not by the core circuits: the chain cannot prove a trade went through a Helm.
/// What the chain does enforce is liability. If the appointed Pilot signs an Approval outside the hard limits,
/// the agent's owner can claim min(bond, slashUsdg) from the Pilot's bond, once per Approval.
///
/// Money flows, in USDG only:
///  - a Pilot's bond comes from the Pilot and goes back to the Pilot after EXIT_DELAY, less any claims, which go
///    to the owner of the agent the bad Approval was for;
///  - an owner's budget for an agent comes from that owner and goes either to the appointed Pilot as fees
///    (settled by receipts the agent signed, at the lower of the Pilot's fee now and at appointment) or back to
///    that owner. Nothing else can move it.
///
/// To keep a Pilot's liability fixed to the limits it read when it signed, an owner cannot change the limits of
/// an appointment, and cannot appoint the same Pilot for the same agent twice.
///
/// There is no owner, no admin function and no upgrade path. It changes no core contract.
contract PilotDesk is EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Pilot {
        uint256 bond;
        uint128 feeUsdg;
        uint64 exitAt;
        bool active;
        uint64 cosigns;
        uint64 claimsLost;
        uint256 earned;
        string meta;
    }

    struct Policy {
        address pilot;
        uint128 pilotAboveUsdg;
        bool pilotInPreClose;
        bool pilotWhenClosed;
        uint128 maxOrderUsdg;
        uint256 assetMask;
        uint128 slashUsdg;
        uint256 budget;
        uint64 settledNonce;
    }

    struct PolicyInput {
        address pilot;
        uint128 pilotAboveUsdg;
        bool pilotInPreClose;
        bool pilotWhenClosed;
        uint128 maxOrderUsdg;
        uint256 assetMask;
        uint128 slashUsdg;
    }

    struct Approval {
        address agent;
        bytes32 intentHash;
        uint8 slot;
        bool buy;
        uint128 orderUsdg;
        uint8 tideState;
        uint64 nonce;
        uint64 deadline;
    }

    struct Receipt {
        address agent;
        address pilot;
        uint64 toNonce;
        uint64 deadline;
    }

    uint128 public constant MAX_FEE = 5e6;
    uint64 public constant EXIT_DELAY = 7 days;
    bytes32 public constant APPROVAL_TYPEHASH = keccak256(
        "Approval(address agent,bytes32 intentHash,uint8 slot,bool buy,uint128 orderUsdg,uint8 tideState,uint64 nonce,uint64 deadline)"
    );
    bytes32 public constant RECEIPT_TYPEHASH =
        keccak256("Receipt(address agent,address pilot,uint64 toNonce,uint64 deadline)");

    IERC20 public immutable usdg;
    AgentRegistry public immutable registry;
    uint256 public immutable minBond;
    uint256 public immutable maxBudget;

    mapping(address pilot => Pilot) internal _pilots;
    address[] internal _pilotList;
    mapping(address pilot => bool) internal _listed;
    mapping(address agent => Policy) internal _policies;
    /// The Pilot's fee when it was appointed: settle never pays more per cosign.
    mapping(address agent => uint128) public appointedFee;
    mapping(address agent => mapping(address pilot => bool)) public wasAppointed;
    mapping(bytes32 approval => bool) public claimed;

    event PilotRegistered(address indexed pilot, uint128 fee, uint256 bond);
    event BondAdded(address indexed pilot, uint256 amount);
    event FeeSet(address indexed pilot, uint128 fee);
    event PilotExit(address indexed pilot, uint64 exitAt);
    event BondWithdrawn(address indexed pilot, uint256 amount);
    event Appointed(address indexed agent, address indexed pilot);
    event BudgetChanged(address indexed agent, uint256 budget);
    event Dismissed(address indexed agent);
    event Settled(address indexed agent, address indexed pilot, uint64 toNonce, uint256 paid);
    event Claimed(address indexed agent, address indexed pilot, bytes32 approval, uint256 paid);

    error InvalidParams();
    error ZeroAmount();
    error BondTooSmall(uint256 min);
    error FeeTooHigh(uint128 max);
    error AlreadyPilot();
    error PilotNotActive(address pilot);
    error ExitNotReady(uint64 exitAt);
    error NotOwner();
    error AgentNotActive(address agent);
    error AgentIsCut(address agent);
    error AlreadyAppointed();
    error AppointedBefore();
    error NotAppointed();
    error SlashTooHigh(uint256 max);
    error OverBudget(uint256 budget, uint256 max);
    error NotEnoughBudget(uint256 budget);
    error WrongPilot();
    error StaleNonce(uint64 settledNonce);
    error DeadlinePassed();
    error BadSignature();
    error AlreadyClaimed();
    error NoBreak();

    constructor(IERC20 usdg_, AgentRegistry registry_, uint256 minBond_, uint256 maxBudget_)
        EIP712("Atreid PilotDesk", "1")
    {
        if (address(usdg_) == address(0) || address(registry_) == address(0)) revert InvalidParams();
        if (minBond_ == 0 || maxBudget_ == 0) revert InvalidParams();
        // The same USDG as the core: the token the Anchor Vault lends.
        if (registry_.leases().vault().asset() != address(usdg_)) revert InvalidParams();
        usdg = usdg_;
        registry = registry_;
        minBond = minBond_;
        maxBudget = maxBudget_;
    }

    // ---------- pilots ----------

    /// A new Pilot, or a former one whose bond is fully withdrawn. Its record (cosigns, claims, earned) stays.
    function registerPilot(uint128 feeUsdg, uint256 bond, string calldata meta) external nonReentrant {
        Pilot storage p = _pilots[msg.sender];
        if (p.active || p.bond != 0) revert AlreadyPilot();
        if (bond < minBond) revert BondTooSmall(minBond);
        if (feeUsdg > MAX_FEE) revert FeeTooHigh(MAX_FEE);
        p.bond = bond;
        p.feeUsdg = feeUsdg;
        p.exitAt = 0;
        p.active = true;
        p.meta = meta;
        if (!_listed[msg.sender]) {
            _listed[msg.sender] = true;
            _pilotList.push(msg.sender);
        }
        usdg.safeTransferFrom(msg.sender, address(this), bond);
        emit PilotRegistered(msg.sender, feeUsdg, bond);
    }

    function addBond(uint256 amount) external nonReentrant {
        Pilot storage p = _activePilot(msg.sender);
        if (amount == 0) revert ZeroAmount();
        p.bond += amount;
        usdg.safeTransferFrom(msg.sender, address(this), amount);
        emit BondAdded(msg.sender, amount);
    }

    function setFee(uint128 feeUsdg) external {
        Pilot storage p = _activePilot(msg.sender);
        if (feeUsdg > MAX_FEE) revert FeeTooHigh(MAX_FEE);
        p.feeUsdg = feeUsdg;
        emit FeeSet(msg.sender, feeUsdg);
    }

    /// Inactive at once; the bond stays claimable for EXIT_DELAY.
    function requestExit() external {
        Pilot storage p = _activePilot(msg.sender);
        p.active = false;
        p.exitAt = uint64(block.timestamp) + EXIT_DELAY;
        emit PilotExit(msg.sender, p.exitAt);
    }

    /// After exitAt, the whole remaining bond to the Pilot.
    function withdrawBond() external nonReentrant {
        Pilot storage p = _pilots[msg.sender];
        if (p.active || p.exitAt == 0 || block.timestamp < p.exitAt) revert ExitNotReady(p.exitAt);
        uint256 amount = p.bond;
        if (amount == 0) revert ZeroAmount();
        p.bond = 0;
        usdg.safeTransfer(msg.sender, amount);
        emit BondWithdrawn(msg.sender, amount);
    }

    // ---------- owners ----------

    /// The agent's owner appoints an active Pilot with fixed limits and a budget for its fees.
    function appoint(address agent, PolicyInput calldata p, uint256 budget) external nonReentrant {
        _onlyOwner(agent);
        if (!registry.isActive(agent)) revert AgentNotActive(agent);
        Policy storage pol = _policies[agent];
        if (pol.pilot != address(0)) revert AlreadyAppointed();
        if (p.pilot == address(0) || !_pilots[p.pilot].active) revert PilotNotActive(p.pilot);
        // A Pilot whose bond claims have run down must top it up before it is appointed again.
        if (_pilots[p.pilot].bond < minBond) revert BondTooSmall(minBond);
        if (wasAppointed[agent][p.pilot]) revert AppointedBefore();
        if (p.slashUsdg > minBond) revert SlashTooHigh(minBond);
        if (budget > maxBudget) revert OverBudget(budget, maxBudget);
        wasAppointed[agent][p.pilot] = true;
        appointedFee[agent] = _pilots[p.pilot].feeUsdg;
        pol.pilot = p.pilot;
        pol.pilotAboveUsdg = p.pilotAboveUsdg;
        pol.pilotInPreClose = p.pilotInPreClose;
        pol.pilotWhenClosed = p.pilotWhenClosed;
        pol.maxOrderUsdg = p.maxOrderUsdg;
        pol.assetMask = p.assetMask;
        pol.slashUsdg = p.slashUsdg;
        pol.budget = budget;
        // settledNonce carries over from earlier appointments, so an old receipt can never be paid twice.
        if (budget != 0) usdg.safeTransferFrom(msg.sender, address(this), budget);
        emit Appointed(agent, p.pilot);
        emit BudgetChanged(agent, budget);
    }

    function topUp(address agent, uint256 amount) external nonReentrant {
        _onlyOwner(agent);
        Policy storage pol = _appointed(agent);
        if (amount == 0) revert ZeroAmount();
        uint256 b = pol.budget + amount;
        if (b > maxBudget) revert OverBudget(b, maxBudget);
        pol.budget = b;
        usdg.safeTransferFrom(msg.sender, address(this), amount);
        emit BudgetChanged(agent, b);
    }

    /// To the owner only.
    function withdrawBudget(address agent, uint256 amount) external nonReentrant {
        address o = _onlyOwner(agent);
        Policy storage pol = _appointed(agent);
        if (amount == 0) revert ZeroAmount();
        if (amount > pol.budget) revert NotEnoughBudget(pol.budget);
        pol.budget -= amount;
        usdg.safeTransfer(o, amount);
        emit BudgetChanged(agent, pol.budget);
    }

    /// Clears the appointment and sends the budget left to the owner. Claims need the appointment, so an owner
    /// claims before dismissing.
    function dismiss(address agent) external nonReentrant {
        address o = _onlyOwner(agent);
        Policy storage pol = _appointed(agent);
        uint256 refund = pol.budget;
        uint64 settled = pol.settledNonce;
        delete _policies[agent];
        _policies[agent].settledNonce = settled;
        delete appointedFee[agent];
        if (refund != 0) usdg.safeTransfer(o, refund);
        emit Dismissed(agent);
    }

    // ---------- fees and claims ----------

    /// Anyone. Pays the appointed Pilot for cosigns up to `toNonce`, on a receipt the agent signed.
    function settle(Receipt calldata r, bytes calldata agentSig) external nonReentrant {
        Policy storage pol = _policies[r.agent];
        if (pol.pilot == address(0)) revert NotAppointed();
        if (r.pilot != pol.pilot) revert WrongPilot();
        if (block.timestamp > r.deadline) revert DeadlinePassed();
        if (r.toNonce <= pol.settledNonce) revert StaleNonce(pol.settledNonce);
        // A cut agent's key may be in the wrong hands: its receipts no longer spend the owner's budget.
        if (registry.isCut(r.agent)) revert AgentIsCut(r.agent);
        if (!SignatureChecker.isValidSignatureNow(r.agent, receiptDigest(r), agentSig)) revert BadSignature();
        Pilot storage p = _pilots[r.pilot];
        uint64 count = r.toNonce - pol.settledNonce;
        uint256 fee = p.feeUsdg < appointedFee[r.agent] ? p.feeUsdg : appointedFee[r.agent];
        uint256 pay = uint256(count) * fee;
        if (pay > pol.budget) pay = pol.budget;
        pol.budget -= pay;
        pol.settledNonce = r.toNonce;
        // Saturates: a receipt with a huge nonce must not block this Pilot's other settlements.
        uint256 cosigns = uint256(p.cosigns) + count;
        p.cosigns = cosigns > type(uint64).max ? type(uint64).max : uint64(cosigns);
        p.earned += pay;
        if (pay != 0) usdg.safeTransfer(r.pilot, pay);
        emit Settled(r.agent, r.pilot, r.toNonce, pay);
        emit BudgetChanged(r.agent, pol.budget);
    }

    /// The agent's owner claims from the appointed Pilot's bond for an Approval it signed past the hard limits:
    /// an order over maxOrderUsdg (when set), or a slot outside assetMask. Once per Approval.
    function claim(Approval calldata a, bytes calldata pilotSig) external nonReentrant {
        address o = _onlyOwner(a.agent);
        Policy storage pol = _appointed(a.agent);
        bytes32 digest = approvalDigest(a);
        if (claimed[digest]) revert AlreadyClaimed();
        if (!SignatureChecker.isValidSignatureNow(pol.pilot, digest, pilotSig)) revert BadSignature();
        if (!breaksPolicy(a)) revert NoBreak();
        claimed[digest] = true;
        Pilot storage p = _pilots[pol.pilot];
        uint256 pay = p.bond < pol.slashUsdg ? p.bond : pol.slashUsdg;
        p.bond -= pay;
        p.claimsLost += 1;
        if (pay != 0) usdg.safeTransfer(o, pay);
        emit Claimed(a.agent, pol.pilot, digest, pay);
    }

    // ---------- views ----------

    /// True when the Helm must get the appointed Pilot's Approval for this order. Tide states are
    /// MarketCalendar.State values.
    function needsPilot(address agent, uint8, uint128 orderUsdg, uint8 tideState) external view returns (bool) {
        Policy storage pol = _policies[agent];
        if (pol.pilot == address(0)) return false;
        if (orderUsdg > pol.pilotAboveUsdg) return true;
        if (tideState == uint8(MarketCalendar.State.PRE_CLOSE) && pol.pilotInPreClose) return true;
        if (tideState == uint8(MarketCalendar.State.CLOSED) && pol.pilotWhenClosed) return true;
        return false;
    }

    /// Whether an Approval is past the hard limits of the agent's current appointment.
    function breaksPolicy(Approval calldata a) public view returns (bool) {
        Policy storage pol = _policies[a.agent];
        if (pol.pilot == address(0)) return false;
        if (pol.maxOrderUsdg != 0 && a.orderUsdg > pol.maxOrderUsdg) return true;
        return (pol.assetMask >> a.slot) & 1 == 0;
    }

    function pilot(address who) external view returns (Pilot memory) {
        return _pilots[who];
    }

    function policy(address agent) external view returns (Policy memory) {
        return _policies[agent];
    }

    function pilotCount() external view returns (uint256) {
        return _pilotList.length;
    }

    function pilotAt(uint256 i) external view returns (address) {
        return _pilotList[i];
    }

    function approvalDigest(Approval calldata a) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    APPROVAL_TYPEHASH,
                    a.agent,
                    a.intentHash,
                    a.slot,
                    a.buy,
                    a.orderUsdg,
                    a.tideState,
                    a.nonce,
                    a.deadline
                )
            )
        );
    }

    function receiptDigest(Receipt calldata r) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(RECEIPT_TYPEHASH, r.agent, r.pilot, r.toNonce, r.deadline)));
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // ---------- internal ----------

    function _onlyOwner(address agent) internal view returns (address o) {
        o = registry.agent(agent).owner;
        if (o == address(0) || o != msg.sender) revert NotOwner();
    }

    function _appointed(address agent) internal view returns (Policy storage pol) {
        pol = _policies[agent];
        if (pol.pilot == address(0)) revert NotAppointed();
    }

    function _activePilot(address who) internal view returns (Pilot storage p) {
        p = _pilots[who];
        if (!p.active) revert PilotNotActive(who);
    }
}

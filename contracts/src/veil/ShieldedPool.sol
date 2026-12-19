// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {AtreidConfig} from "../AtreidConfig.sol";
import {RiskEngine} from "../RiskEngine.sol";
import {CreditRegistry} from "../CreditRegistry.sol";
import {AnchorVault} from "../AnchorVault.sol";
import {IVerifier} from "../interfaces/IVerifier.sol";
import {NoteTree} from "./NoteTree.sol";
import {Errors} from "../libraries/Errors.sol";
import {SLOTS} from "../libraries/Slots.sol";
import {PriceEpochs} from "./PriceEpochs.sol";
import {LeaseRegistry} from "./LeaseRegistry.sol";
import {LanternRegistry} from "./LanternRegistry.sol";
import {BatchSettler} from "./BatchSettler.sol";

/// docs/18 section 5. Holds every token, the note tree and the nullifier set, routes proofs to verifiers.
/// Funds leave only to: the vault (repay), the settler (inside settle), the Lease owner (withdraw),
/// a reeler who repaid (reel-in), a lender's chosen address (unshield). No other path exists (R4, I1).
contract ShieldedPool is ReentrancyGuard {
    using SafeERC20 for IERC20;

    // Circuit ids.
    bytes32 public constant LEASE_OPEN = "lease_open";
    bytes32 public constant FUND = "fund";
    bytes32 public constant TRADE = "trade";
    bytes32 public constant CLAIM = "claim";
    bytes32 public constant BORROW = "borrow";
    bytes32 public constant REPAY = "repay";
    bytes32 public constant HEALTH = "health";
    bytes32 public constant WITHDRAW = "withdraw";
    bytes32 public constant TIER = "tier";
    bytes32 public constant OPERATOR = "operator";
    bytes32 public constant REEL = "reel";
    bytes32 public constant LENDER_WITHDRAW = "lender_withdraw";
    bytes32 public constant RETIRE = "retire";

    uint256 internal constant FIELD_P = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
    uint64 public constant ASSOCIATION_DELAY = 24 hours;
    /// A reel-in may state debt at most this much above the live debt (it only ever helps the owner to be exact).
    uint256 public constant REEL_DEBT_TOLERANCE_BPS = 1;

    struct Deps {
        AtreidConfig config;
        RiskEngine risk;
        CreditRegistry credit;
        AnchorVault vault;
        PriceEpochs epochs;
        LeaseRegistry leases;
        LanternRegistry lantern;
        BatchSettler settler;
        NoteTree tree; // deployed first, bound to this pool's address
        uint64 verifierDelay; // equals the timelock minDelay
    }

    AtreidConfig public immutable config;
    RiskEngine public immutable risk;
    CreditRegistry public immutable credit;
    AnchorVault public immutable vault;
    PriceEpochs public immutable epochs;
    LeaseRegistry public immutable leases;
    LanternRegistry public immutable lantern;
    BatchSettler public immutable settler;
    NoteTree public immutable tree;
    IERC20 public immutable usdg;
    uint64 public immutable verifierDelay;
    mapping(uint256 => bool) public nullifierUsed;

    struct VerifierSlot {
        IVerifier active;
        IVerifier pending;
        uint64 activeAt; // while pending, the circuit is paused
    }

    mapping(bytes32 circuit => VerifierSlot) public verifiers;
    mapping(uint256 root => uint64 activeAt) public associationRoots;

    event NoteInserted(uint256 indexed leafIndex, uint256 commitment, uint256 root, bytes ciphertext);
    event NullifierSpent(uint256 indexed nullifier);
    /// Escape ciphertext for Lantern: ephemeral x, ephemeral y, data0, data1, tag.
    event EscapeStored(uint256 indexed leaseId, uint256[5] escape);
    event Funded(uint256 amount);
    event TradeLocked(uint64 indexed batchId, uint8 slotIn, uint8 slotOut, uint256 amountIn, uint256 minOut);
    event FillClaimed(uint64 indexed batchId, uint8 slotIn, uint8 slotOut, bool refund);
    event Borrowed(uint256 indexed leaseId, uint256 amount);
    event Repaid(uint256 indexed leaseId, uint256 amount);
    event Withdrawn(uint256 indexed leaseId, address to, address asset, uint256 amount);
    event TierProofAccepted(uint256 indexed leaseId, uint8 tier, uint32 epochDay);
    event OperatorChanged(uint256 indexed leaseId, bool cut);
    event LeaseRetiredByOwner(uint256 indexed leaseId);
    event ReeledIn(
        uint256 indexed leaseId, address reeler, uint256 usdgFirst, uint256 repay, address asset, uint256 seize
    );
    event ShieldedDeposit(uint256 amount, uint256 shares, uint256 commitment);
    event Unshielded(address indexed recipient, uint256 shares, uint256 assets);
    event VerifierProposed(bytes32 circuit, address verifier, uint64 activeAt);
    event VerifierActivated(bytes32 circuit, address verifier);
    event AssociationRootProposed(uint256 root, uint64 activeAt);

    constructor(Deps memory d, bytes32[] memory circuits, IVerifier[] memory vs) {
        config = d.config;
        risk = d.risk;
        credit = d.credit;
        vault = d.vault;
        epochs = d.epochs;
        leases = d.leases;
        lantern = d.lantern;
        settler = d.settler;
        tree = d.tree;
        if (d.tree.pool() != address(this)) revert Errors.InvalidParams();
        usdg = IERC20(d.risk.usdg());
        verifierDelay = d.verifierDelay;
        if (circuits.length != vs.length) revert Errors.InvalidParams();
        for (uint256 i; i < circuits.length; ++i) {
            verifiers[circuits[i]].active = vs[i];
        }
        usdg.forceApprove(address(d.vault), type(uint256).max);
    }

    // ---------- views ----------

    function root() external view returns (uint256) {
        return tree.root();
    }

    function isKnownRoot(uint256 r) external view returns (bool) {
        return tree.isKnownRoot(r);
    }

    function leafCount() external view returns (uint256) {
        return tree.leafCount();
    }

    // ---------- Lease lifecycle ----------

    struct OpenArgs {
        address owner;
        uint256 ownerKeyHash;
        uint256 operatorKeyHash;
        uint256 leaseKeyHash;
        uint256 viewKeyHash;
        uint256[5] escape; // ephemeral x, ephemeral y, data0, data1, tag
        uint256 commitment;
        bytes noteCiphertext;
    }

    function openLease(OpenArgs calldata a, bytes calldata proof) external nonReentrant returns (uint256 id) {
        id = leases.nextLeaseId();
        uint256[] memory pi = new uint256[](13);
        pi[0] = id;
        pi[1] = a.leaseKeyHash;
        pi[2] = a.ownerKeyHash;
        pi[3] = a.operatorKeyHash;
        pi[4] = a.viewKeyHash;
        pi[5] = lantern.pubX();
        pi[6] = lantern.pubY();
        for (uint256 i; i < 5; ++i) {
            pi[7 + i] = a.escape[i];
        }
        pi[12] = a.commitment;
        _verify(LEASE_OPEN, proof, pi);
        if (!lantern.genesisDone()) revert Errors.InvalidParams();
        uint256 got =
            leases.open(a.owner, a.ownerKeyHash, a.leaseKeyHash, a.viewKeyHash, keccak256(abi.encode(a.escape)));
        if (got != id) revert Errors.InvalidParams();
        _insert(a.commitment, a.noteCiphertext);
        emit EscapeStored(id, a.escape);
    }

    /// Adds USDG to a note. Shows no Lease (V2).
    function fund(
        uint256 amount,
        uint256 root_,
        uint256 nullifier,
        uint256 newCommitment,
        bytes calldata ct,
        bytes calldata proof
    ) external nonReentrant {
        uint256[] memory pi = new uint256[](5);
        (pi[0], pi[1], pi[2], pi[3], pi[4]) = (amount, root_, nullifier, newCommitment, uint256(risk.paramsHash()));
        _spendAndVerify(FUND, root_, nullifier, proof, pi);
        usdg.safeTransferFrom(msg.sender, address(this), amount);
        _insert(newCommitment, ct);
        emit Funded(amount);
    }

    struct TradeArgs {
        uint256 root;
        uint256 nullifier;
        uint256 pendingCommitment;
        uint8 slotIn;
        uint8 slotOut;
        uint256 amountIn;
        uint256 minOut;
        uint64 batchId;
        uint64 priceEpoch;
        bytes ciphertext;
    }

    function trade(TradeArgs calldata a, bytes calldata proof) external nonReentrant {
        PriceEpochs.Epoch memory e = _currentEpoch(a.priceEpoch);
        uint256[] memory pi = new uint256[](12 + SLOTS);
        (pi[0], pi[1], pi[2], pi[3], pi[4]) = (a.root, a.nullifier, a.pendingCommitment, a.slotIn, a.slotOut);
        (pi[5], pi[6], pi[7], pi[8]) = (a.amountIn, a.minOut, a.batchId, a.priceEpoch);
        _putPrices(pi, 9, e);
        pi[9 + SLOTS] = e.sessionOpen ? 1 : 0;
        pi[10 + SLOTS] = epochs.epochMoveBps();
        pi[11 + SLOTS] = uint256(risk.paramsHash());
        _spendAndVerify(TRADE, a.root, a.nullifier, proof, pi);
        settler.record(a.batchId, a.slotIn, a.slotOut, a.amountIn, a.minOut);
        _insert(a.pendingCommitment, a.ciphertext);
        emit TradeLocked(a.batchId, a.slotIn, a.slotOut, a.amountIn, a.minOut);
    }

    function claimFill(
        uint256 root_,
        uint256 pendingNullifier,
        uint256 newCommitment,
        uint64 batchId,
        uint8 slotIn,
        uint8 slotOut,
        bytes calldata ct,
        bytes calldata proof
    ) external nonReentrant {
        uint8 slot = slotIn == 0 ? slotOut : slotIn;
        BatchSettler.Result memory r = settler.result(batchId, slot);
        if (!r.settled) revert Errors.BatchOpen(batchId);
        uint256 clearing = slotIn == 0 ? r.buyClearingWad : r.sellClearingWad;
        uint256[] memory pi = new uint256[](8);
        (pi[0], pi[1], pi[2], pi[3]) = (root_, pendingNullifier, newCommitment, batchId);
        (pi[4], pi[5], pi[6], pi[7]) = (slotIn, slotOut, r.failed ? 0 : clearing, r.failed ? 1 : 0);
        _spendAndVerify(CLAIM, root_, pendingNullifier, proof, pi);
        _insert(newCommitment, ct);
        emit FillClaimed(batchId, slotIn, slotOut, r.failed);
    }

    struct LeaseArgs {
        uint256 leaseId;
        uint256 root;
        uint256 nullifier;
        uint256 newCommitment;
        uint64 priceEpoch;
        bytes ciphertext;
    }

    /// debtBefore may be stated above the live debt (it only makes the proof stricter).
    function borrow(LeaseArgs calldata a, uint256 amount, uint256 debtBefore, bytes calldata proof)
        external
        nonReentrant
    {
        leases.requireActive(a.leaseId);
        vault.syncTier(a.leaseId); // accrue and apply any tier change before reading debt
        if (debtBefore < vault.debtOf(a.leaseId)) revert Errors.ParamsMismatch();
        PriceEpochs.Epoch memory e = _currentEpoch(a.priceEpoch);
        uint256[] memory pi = new uint256[](10 + SLOTS);
        (pi[0], pi[1], pi[2], pi[3], pi[4], pi[5]) =
        (a.leaseId, amount, debtBefore, a.root, a.nullifier, a.newCommitment);
        pi[6] = a.priceEpoch;
        _putPrices(pi, 7, e);
        pi[7 + SLOTS] = e.sessionOpen ? 1 : 0;
        pi[8 + SLOTS] = epochs.epochMoveBps();
        pi[9 + SLOTS] = uint256(risk.paramsHash());
        _spendAndVerify(BORROW, a.root, a.nullifier, proof, pi);
        vault.borrow(a.leaseId, amount); // checks credit line and liquidity, sends USDG here
        _insert(a.newCommitment, a.ciphertext);
        emit Borrowed(a.leaseId, amount);
    }

    /// debtAfter may be stated above the live debt after repaying.
    function repay(LeaseArgs calldata a, uint256 amount, uint256 debtAfter, bytes calldata proof)
        external
        nonReentrant
    {
        leases.requireActiveOrFrozen(a.leaseId);
        uint256[] memory pi = new uint256[](6);
        (pi[0], pi[1], pi[2], pi[3], pi[4], pi[5]) =
        (a.leaseId, amount, debtAfter, a.root, a.nullifier, a.newCommitment);
        _spendAndVerify(REPAY, a.root, a.nullifier, proof, pi);
        uint256 repaid = vault.repay(a.leaseId, amount);
        if (vault.debtOf(a.leaseId) > debtAfter) revert Errors.ParamsMismatch();
        // Anything the vault did not take (debt was smaller) goes home to the owner.
        if (repaid < amount) usdg.safeTransfer(leases.ownerOf(a.leaseId), amount - repaid);
        _insert(a.newCommitment, a.ciphertext);
        emit Repaid(a.leaseId, repaid);
    }

    function proveHealth(LeaseArgs calldata a, uint256 debt, uint8 band, bytes calldata proof) external nonReentrant {
        leases.requireActiveOrFrozen(a.leaseId);
        vault.syncTier(a.leaseId);
        if (debt < vault.debtOf(a.leaseId)) revert Errors.ParamsMismatch();
        PriceEpochs.Epoch memory e = _currentEpoch(a.priceEpoch);
        uint256[] memory pi = new uint256[](12 + SLOTS);
        (pi[0], pi[1], pi[2], pi[3], pi[4]) = (a.leaseId, a.root, a.nullifier, a.newCommitment, a.priceEpoch);
        _putPrices(pi, 5, e);
        pi[5 + SLOTS] = (e.sessionState == 2 || e.closedAfterGrace) ? 1 : 0;
        pi[6 + SLOTS] = e.closedAfterGrace ? 1 : 0;
        (pi[7 + SLOTS], pi[8 + SLOTS], pi[9 + SLOTS]) = (debt, band, block.timestamp / 1 days);
        pi[10 + SLOTS] = epochs.epochMoveBps();
        pi[11 + SLOTS] = uint256(risk.paramsHash());
        _spendAndVerify(HEALTH, a.root, a.nullifier, proof, pi);
        leases.recordHealth(a.leaseId, a.priceEpoch, band);
        _insert(a.newCommitment, a.ciphertext);
    }

    /// Owner only (checked in the circuit). Tokens go to the owner address registered at open.
    function withdraw(LeaseArgs calldata a, uint8 slot, uint256 amount, uint256 debt, bytes calldata proof)
        external
        nonReentrant
    {
        LeaseRegistry.Status s = leases.status(a.leaseId);
        vault.syncTier(a.leaseId);
        uint256 live = vault.debtOf(a.leaseId);
        if (debt < live) revert Errors.ParamsMismatch();
        if (s == LeaseRegistry.Status.RETIRED || s == LeaseRegistry.Status.NONE) revert Errors.LeaseRetired();
        if ((s == LeaseRegistry.Status.FROZEN || s == LeaseRegistry.Status.LAPSED) && live != 0) {
            revert Errors.HasDebt();
        }
        PriceEpochs.Epoch memory e = _currentEpoch(a.priceEpoch);
        uint256[] memory pi = new uint256[](11 + SLOTS);
        (pi[0], pi[1], pi[2], pi[3], pi[4], pi[5]) = (a.leaseId, slot, amount, debt, a.root, a.nullifier);
        (pi[6], pi[7]) = (a.newCommitment, a.priceEpoch);
        _putPrices(pi, 8, e);
        pi[8 + SLOTS] = e.sessionOpen ? 1 : 0;
        pi[9 + SLOTS] = epochs.epochMoveBps();
        pi[10 + SLOTS] = uint256(risk.paramsHash());
        _spendAndVerify(WITHDRAW, a.root, a.nullifier, proof, pi);
        address to = leases.ownerOf(a.leaseId);
        address asset = risk.assets(slot);
        IERC20(asset).safeTransfer(to, amount);
        _insert(a.newCommitment, a.ciphertext);
        emit Withdrawn(a.leaseId, to, asset, amount);
    }

    function proveTier(LeaseArgs calldata a, uint8 targetTier, uint32 epochDay, bytes calldata proof)
        external
        nonReentrant
    {
        leases.requireActive(a.leaseId);
        uint32 today = uint32(block.timestamp / 1 days);
        if (epochDay != today && epochDay + 1 != today) revert Errors.EpochMismatch(epochDay);
        uint256[] memory pi = new uint256[](6);
        (pi[0], pi[1], pi[2], pi[3], pi[4], pi[5]) =
        (a.leaseId, targetTier, epochDay, a.root, a.nullifier, a.newCommitment);
        _spendAndVerify(TIER, a.root, a.nullifier, proof, pi);
        credit.proposeTierFromProof(a.leaseId, targetTier, epochDay);
        _insert(a.newCommitment, a.ciphertext);
        emit TierProofAccepted(a.leaseId, targetTier, epochDay);
    }

    /// setOperator and cut. Owner key only (checked in the circuit).
    /// Owner only, by proof: spends the Lease's last note, which must hold nothing. The vault must show
    /// zero debt (LeaseRegistry.retire checks it). Active or frozen Leases only; a lapsed one is reeled in.
    function retireLease(uint256 leaseId, uint256 root_, uint256 nullifier, bytes calldata proof)
        external
        nonReentrant
    {
        leases.requireActiveOrFrozen(leaseId);
        vault.syncTier(leaseId);
        uint256[] memory pi = new uint256[](3);
        (pi[0], pi[1], pi[2]) = (leaseId, root_, nullifier);
        _spendAndVerify(RETIRE, root_, nullifier, proof, pi);
        leases.retire(leaseId);
        emit LeaseRetiredByOwner(leaseId);
    }

    function setOperator(LeaseArgs calldata a, bool isCut, bytes calldata proof) external nonReentrant {
        leases.requireActiveOrFrozen(a.leaseId);
        uint256[] memory pi = new uint256[](5);
        (pi[0], pi[1], pi[2], pi[3], pi[4]) = (a.leaseId, isCut ? 1 : 0, a.root, a.nullifier, a.newCommitment);
        _spendAndVerify(OPERATOR, a.root, a.nullifier, proof, pi);
        _insert(a.newCommitment, a.ciphertext);
        emit OperatorChanged(a.leaseId, isCut);
    }

    struct ReelArgs {
        uint256 leaseId;
        uint256 root;
        uint256 nullifier;
        uint256 remainingCommitment;
        uint256 debt;
        uint256 usdgFirst;
        uint256 repayRequested;
        uint256 repay;
        uint8 seizeSlot;
        uint256 seize;
        bool emptied;
        uint64 priceEpoch;
        uint256 minSeize;
        bytes ciphertext;
    }

    /// Only for a LAPSED Lease whose escape key was revealed.
    function reelIn(ReelArgs calldata a, bytes calldata proof) external nonReentrant {
        LeaseRegistry.Lease memory l = leases.lease(a.leaseId);
        if (l.status != LeaseRegistry.Status.LAPSED) revert Errors.LeaseNotLapsed();
        if (!l.revealed) revert Errors.EscapeNotRevealed();
        vault.syncTier(a.leaseId);
        uint256 live = vault.debtOf(a.leaseId);
        if (live == 0) revert Errors.NotBadDebt();
        if (a.debt < live || a.debt > live + live * REEL_DEBT_TOLERANCE_BPS / 10_000 + 1) {
            revert Errors.ParamsMismatch();
        }
        if (a.seize < a.minSeize) revert Errors.SeizeTooSmall(a.seize, a.minSeize);
        PriceEpochs.Epoch memory e = _currentEpoch(a.priceEpoch);
        if (a.seize != 0 && e.prices[a.seizeSlot] == 0) revert Errors.StalePrice(risk.assets(a.seizeSlot));

        uint256[] memory pi = new uint256[](14 + SLOTS);
        (pi[0], pi[1], pi[2], pi[3], pi[4]) = (a.leaseId, a.root, a.nullifier, a.remainingCommitment, a.debt);
        (pi[5], pi[6], pi[7], pi[8], pi[9]) = (a.usdgFirst, a.repayRequested, a.repay, a.seizeSlot, a.seize);
        (pi[10], pi[11]) = (a.emptied ? 1 : 0, a.priceEpoch);
        _putPrices(pi, 12, e);
        pi[12 + SLOTS] = e.closedAfterGrace ? 1 : 0;
        pi[13 + SLOTS] = uint256(risk.paramsHash());
        _spendAndVerify(REEL, a.root, a.nullifier, proof, pi);

        if (a.repay != 0) usdg.safeTransferFrom(msg.sender, address(this), a.repay);
        uint256 total = a.usdgFirst + a.repay;
        uint256 repaid = total == 0 ? 0 : vault.repay(a.leaseId, total);
        // If the stated debt was a little high, the surplus goes home to the owner.
        if (repaid < total) usdg.safeTransfer(l.owner, total - repaid);
        address asset = risk.assets(a.seizeSlot);
        if (a.seize != 0) IERC20(asset).safeTransfer(msg.sender, a.seize);
        if (a.emptied && vault.debtOf(a.leaseId) != 0) vault.writeOff(a.leaseId);
        _insert(a.remainingCommitment, a.ciphertext);
        emit ReeledIn(a.leaseId, msg.sender, a.usdgFirst, a.repay, asset, a.seize);
    }

    // ---------- shielded lenders (V4) ----------

    /// The commitment is computed here from public inputs; the nullifier H(lenderSecret, salt)
    /// still needs the lender spending key, so a deposit cannot be linked to its withdrawal.
    function shieldDeposit(uint256 amount, uint256 ownerKeyHash, uint256 salt, bytes calldata ct)
        external
        nonReentrant
        returns (uint256 commitment)
    {
        if (amount == 0 || ownerKeyHash == 0) revert Errors.InvalidParams();
        usdg.safeTransferFrom(msg.sender, address(this), amount);
        uint256 shares = vault.deposit(amount, address(this)); // maxDeposit enforces the caps
        uint256[] memory f = new uint256[](4);
        (f[0], f[1], f[2], f[3]) = (2, ownerKeyHash, shares, salt);
        commitment = tree.hash(f);
        _insert(commitment, ct);
        emit ShieldedDeposit(amount, shares, commitment);
    }

    function unshield(
        uint256 root_,
        uint256 nullifier,
        address recipient,
        uint256 shares,
        uint256 associationRoot,
        bytes calldata proof
    ) external nonReentrant returns (uint256 assets) {
        uint64 activeAt = associationRoots[associationRoot];
        if (activeAt == 0 || block.timestamp < activeAt) revert Errors.UnknownRoot(bytes32(associationRoot));
        uint256[] memory pi = new uint256[](5);
        (pi[0], pi[1], pi[2], pi[3], pi[4]) = (root_, nullifier, uint256(uint160(recipient)), shares, associationRoot);
        _spendAndVerify(LENDER_WITHDRAW, root_, nullifier, proof, pi);
        assets = vault.redeem(shares, recipient, address(this));
        emit Unshielded(recipient, shares, assets);
    }

    /// Guardian publishes the association set root; it becomes usable after 24 hours.
    function proposeAssociationRoot(uint256 r) external {
        if (!config.isGuardianOrAdmin(msg.sender)) revert Errors.NotGuardian();
        if (r == 0 || associationRoots[r] != 0) revert Errors.InvalidParams();
        uint64 activeAt = uint64(block.timestamp) + ASSOCIATION_DELAY;
        associationRoots[r] = activeAt;
        emit AssociationRootProposed(r, activeAt);
    }

    // ---------- settler hook ----------

    function releaseToSettler(address token, uint256 amount) external nonReentrant {
        if (msg.sender != address(settler)) revert Errors.NotSettler();
        IERC20(token).safeTransfer(msg.sender, amount);
    }

    // ---------- verifiers (timelock) ----------

    function proposeVerifier(bytes32 circuit, IVerifier v) external {
        if (!config.isAdmin(msg.sender)) revert Errors.NotAdmin();
        if (address(v).code.length == 0) revert Errors.InvalidParams();
        VerifierSlot storage s = verifiers[circuit];
        s.pending = v;
        s.activeAt = uint64(block.timestamp) + verifierDelay;
        emit VerifierProposed(circuit, address(v), s.activeAt);
    }

    function activateVerifier(bytes32 circuit) external {
        VerifierSlot storage s = verifiers[circuit];
        if (address(s.pending) == address(0) || block.timestamp < s.activeAt) revert Errors.InvalidParams();
        s.active = s.pending;
        s.pending = IVerifier(address(0));
        s.activeAt = 0;
        emit VerifierActivated(circuit, address(s.active));
    }

    // ---------- internal ----------

    function _currentEpoch(uint64 id) internal view returns (PriceEpochs.Epoch memory) {
        if (id != epochs.current()) revert Errors.EpochMismatch(id);
        return epochs.epoch(id);
    }

    function _putPrices(uint256[] memory pi, uint256 at, PriceEpochs.Epoch memory e) internal pure {
        for (uint256 i; i < SLOTS; ++i) {
            pi[at + i] = e.prices[i];
        }
    }

    function _spendAndVerify(
        bytes32 circuit,
        uint256 root_,
        uint256 nullifier,
        bytes calldata proof,
        uint256[] memory pi
    ) internal {
        if (!tree.isKnownRoot(root_)) revert Errors.UnknownRoot(bytes32(root_));
        if (nullifierUsed[nullifier]) revert Errors.NullifierUsed(bytes32(nullifier));
        nullifierUsed[nullifier] = true;
        emit NullifierSpent(nullifier);
        _verify(circuit, proof, pi);
    }

    function _verify(bytes32 circuit, bytes calldata proof, uint256[] memory pi) internal view {
        VerifierSlot storage s = verifiers[circuit];
        if (address(s.pending) != address(0)) revert Errors.Paused(255); // replacement pending: paused
        if (address(s.active) == address(0)) revert Errors.InvalidProof(circuit);
        bytes32[] memory b = new bytes32[](pi.length);
        for (uint256 i; i < pi.length; ++i) {
            if (pi[i] >= FIELD_P) revert Errors.InvalidParams();
            b[i] = bytes32(pi[i]);
        }
        if (!s.active.verify(proof, b)) revert Errors.InvalidProof(circuit);
    }

    function _insert(uint256 commitment, bytes calldata ct) internal {
        (uint256 idx, uint256 r) = tree.insert(commitment);
        emit NoteInserted(idx, commitment, r, ct);
    }
}

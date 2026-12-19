// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {AnchorVault} from "../AnchorVault.sol";
import {AtreidConfig} from "../AtreidConfig.sol";
import {LeaseRegistry} from "../veil/LeaseRegistry.sol";

/// Testnet add-on ("Riggers"). Riggers back one agent's Lease with second loss capital.
///
/// Intended loss order for a Lease: owner capital first, then the riggers of that Lease, then the Insurance
/// Fund, then lenders. The core contracts already took a write off from the Insurance Fund and lenders; when
/// a Lease that riggers back is written off, this contract pays back lenders first (a USDG donation to the
/// Anchor Vault, which raises the aUSDG share price back to its level before the write off) and then the
/// Insurance Fund, out of that Lease's pool.
///
/// Riggers carry the loss once. Their pool is aUSDG, so the write off already took its pro rata part of the
/// lender loss from them, like from every lender. Settle therefore pays only what restores the share price
/// and refills the Insurance Fund: at most the reported write off, and less the larger the riggers' own part.
///
/// Rigger capital is held as aUSDG, so it earns the vault's lender interest, plus any premium paid into the
/// Lease's pool. Units are priced against the pool's aUSDG with a virtual offset (1e6 virtual units, 1
/// virtual share) so a first backer cannot profit from inflating the unit price.
///
/// The per Lease loss of a write off is only visible in the vault's WrittenOff event, so a fixed reporter (the
/// keeper) reports it, bounded by the highest debt checkpointed onchain, and the guardian can veto a report
/// during a dispute window. Funds can only ever go to the Anchor Vault, to the Insurance Fund, or back to the
/// rigger who staked them. There is no owner, no admin function and no upgrade path.
///
/// This contract does not change any credit line or any core contract.
contract RiggerPool is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant VIRTUAL_UNITS = 1e6;
    uint256 internal constant VIRTUAL_SHARES = 1;

    /// Time between requestExit and exit. Queued units stay at risk and keep earning.
    uint64 public constant EXIT_COOLDOWN = 7 days;
    /// Time after markResolved during which the reporter may report a loss.
    uint64 public constant REPORT_WINDOW = 3 days;
    /// Time after a report during which the guardian may veto it.
    uint64 public constant DISPUTE_WINDOW = 2 days;

    struct ExitRequest {
        uint256 units;
        uint64 readyAt;
    }

    struct LossState {
        uint64 lapsedAt; // first checkpoint after the lapse
        uint256 maxDebt; // highest vault debt seen by checkpoint
        uint64 resolvedAt; // debt reached zero (repaid or written off)
        uint256 writtenOff; // reported write off for this Lease
        uint256 coveredByFund; // part of it the Insurance Fund paid
        uint64 disputeEndsAt; // nonzero while a report is live or once settled
        bool settled;
        uint32 vetoCount;
    }

    AnchorVault public immutable vault;
    LeaseRegistry public immutable leases;
    AtreidConfig public immutable config;
    IERC20 public immutable usdg;
    address public immutable insuranceFund;
    address public immutable reporter;
    uint256 public immutable maxBackingPerLease;

    /// aUSDG held for each Lease's riggers.
    mapping(uint256 leaseId => uint256) public poolShares;
    mapping(uint256 leaseId => uint256) public totalUnits;
    /// Number of addresses holding units of the Lease.
    mapping(uint256 leaseId => uint256) public riggerCount;
    mapping(uint256 leaseId => mapping(address rigger => uint256)) internal _units;
    mapping(uint256 leaseId => mapping(address rigger => ExitRequest)) internal _exits;
    mapping(uint256 leaseId => LossState) internal _loss;

    event Backed(uint256 indexed leaseId, address indexed rigger, uint256 assets, uint256 shares, uint256 units);
    event PremiumPaid(uint256 indexed leaseId, address indexed payer, uint256 assets, uint256 shares);
    event ExitRequested(uint256 indexed leaseId, address indexed rigger, uint256 units, uint64 readyAt);
    event Exited(uint256 indexed leaseId, address indexed rigger, uint256 units, uint256 shares);
    event Checkpointed(uint256 indexed leaseId, uint64 lapsedAt, uint256 maxDebt);
    event Resolved(uint256 indexed leaseId, uint64 resolvedAt);
    event LossReported(uint256 indexed leaseId, uint256 writtenOff, uint256 coveredByFund, uint64 disputeEndsAt);
    event Vetoed(uint256 indexed leaseId, address indexed by, uint32 vetoCount);
    event Settled(uint256 indexed leaseId, uint256 toVault, uint256 toFund);

    error InvalidParams();
    error ZeroAmount();
    error ZeroUnits();
    error DepositsPaused();
    error VaultDepositLimit(uint256 max);
    error LeaseNotBackable(LeaseRegistry.Status status);
    error BackingCapExceeded(uint256 backing, uint256 cap);
    error NoBackers();
    error InsufficientUnits(uint256 have, uint256 want);
    error NoExitRequest();
    error ExitNotReady(uint64 readyAt);
    error ExitBlocked();
    error LeaseNotLapsed();
    error NotCheckpointed();
    error AlreadyResolved();
    error DebtOutstanding(uint256 debt);
    error NotReporter();
    error NotGuardian();
    error NotResolved();
    error ReportWindowClosed();
    error ReportExists();
    error LossAboveMaxDebt(uint256 writtenOff, uint256 maxDebt);
    error NoReportInDispute();
    error NoReport();
    error AlreadySettled();
    error DisputeOpen(uint64 disputeEndsAt);
    error InsufficientVaultLiquidity(uint256 available);

    constructor(
        AnchorVault vault_,
        LeaseRegistry leases_,
        AtreidConfig config_,
        address insuranceFund_,
        address reporter_,
        uint256 maxBackingPerLease_
    ) {
        if (address(vault_) == address(0) || address(leases_) == address(0) || address(config_) == address(0)) {
            revert InvalidParams();
        }
        if (reporter_ == address(0) || maxBackingPerLease_ == 0) revert InvalidParams();
        // The three contracts and the Insurance Fund must belong to the same deployment.
        if (address(vault_.config()) != address(config_) || address(leases_.vault()) != address(vault_)) {
            revert InvalidParams();
        }
        if (insuranceFund_ != vault_.insuranceFund()) revert InvalidParams();
        vault = vault_;
        leases = leases_;
        config = config_;
        usdg = IERC20(vault_.asset());
        insuranceFund = insuranceFund_;
        reporter = reporter_;
        maxBackingPerLease = maxBackingPerLease_;
    }

    // ---------- riggers ----------

    /// Backs an ACTIVE or FROZEN Lease with USDG, held as aUSDG in that Lease's pool.
    function back(uint256 leaseId, uint256 assets) external nonReentrant returns (uint256 units) {
        if (assets == 0) revert ZeroAmount();
        if (config.pausedDeposits()) revert DepositsPaused();
        // A LAPSED Lease never becomes ACTIVE again, so an ACTIVE or FROZEN Lease has no loss state.
        LeaseRegistry.Status s = leases.status(leaseId);
        if (s != LeaseRegistry.Status.ACTIVE && s != LeaseRegistry.Status.FROZEN) revert LeaseNotBackable(s);

        uint256 shares = _depositToVault(assets);
        uint256 p = poolShares[leaseId];
        uint256 u = totalUnits[leaseId];
        units = Math.mulDiv(shares, u + VIRTUAL_UNITS, p + VIRTUAL_SHARES);
        if (units == 0) revert ZeroUnits();
        poolShares[leaseId] = p + shares;
        totalUnits[leaseId] = u + units;
        if (_units[leaseId][msg.sender] == 0) riggerCount[leaseId] += 1;
        _units[leaseId][msg.sender] += units;

        uint256 backing = vault.convertToAssets(p + shares);
        if (backing > maxBackingPerLease) revert BackingCapExceeded(backing, maxBackingPerLease);
        emit Backed(leaseId, msg.sender, assets, shares, units);
    }

    /// Anyone (in practice the Lease owner) pays USDG into a Lease's pool. Raises the value of every unit.
    function payPremium(uint256 leaseId, uint256 assets) external nonReentrant returns (uint256 shares) {
        if (assets == 0) revert ZeroAmount();
        if (totalUnits[leaseId] == 0) revert NoBackers();
        if (config.pausedDeposits()) revert DepositsPaused();
        shares = _depositToVault(assets);
        poolShares[leaseId] += shares;
        emit PremiumPaid(leaseId, msg.sender, assets, shares);
    }

    /// Starts the exit cooldown for `units`. One request per rigger per Lease; a new one replaces it.
    function requestExit(uint256 leaseId, uint256 units) external nonReentrant {
        if (units == 0) revert ZeroAmount();
        uint256 have = _units[leaseId][msg.sender];
        if (units > have) revert InsufficientUnits(have, units);
        uint64 readyAt = uint64(block.timestamp) + EXIT_COOLDOWN;
        _exits[leaseId][msg.sender] = ExitRequest(units, readyAt);
        emit ExitRequested(leaseId, msg.sender, units, readyAt);
    }

    /// Burns the requested units and sends the matching aUSDG (not USDG) to the rigger, so an exit never
    /// depends on vault liquidity. Rounds in favour of the pool.
    function exit(uint256 leaseId) external nonReentrant returns (uint256 shares) {
        ExitRequest memory r = _exits[leaseId][msg.sender];
        if (r.units == 0) revert NoExitRequest();
        if (block.timestamp < r.readyAt) revert ExitNotReady(r.readyAt);
        if (!exitOpen(leaseId)) revert ExitBlocked();

        // Units only fall through exit, which clears the request, so r.units <= the rigger's units.
        uint256 have = _units[leaseId][msg.sender];
        uint256 p = poolShares[leaseId];
        uint256 u = totalUnits[leaseId];
        shares = Math.mulDiv(r.units, p + VIRTUAL_SHARES, u + VIRTUAL_UNITS);
        delete _exits[leaseId][msg.sender];
        _units[leaseId][msg.sender] = have - r.units;
        if (have == r.units) riggerCount[leaseId] -= 1;
        totalUnits[leaseId] = u - r.units;
        poolShares[leaseId] = p - shares;
        if (shares != 0) IERC20(address(vault)).safeTransfer(msg.sender, shares);
        emit Exited(leaseId, msg.sender, r.units, shares);
    }

    // ---------- lapse handling ----------

    /// Anyone. Records the first time a LAPSED Lease was seen and the highest debt seen so far. The keeper
    /// calls it right after a lapse and again before a write off; a loss report cannot exceed maxDebt.
    function checkpoint(uint256 leaseId) external nonReentrant {
        if (leases.status(leaseId) != LeaseRegistry.Status.LAPSED) revert LeaseNotLapsed();
        LossState storage l = _loss[leaseId];
        if (l.lapsedAt == 0) l.lapsedAt = uint64(block.timestamp);
        uint256 d = vault.debtOf(leaseId);
        if (d > l.maxDebt) l.maxDebt = d;
        emit Checkpointed(leaseId, l.lapsedAt, l.maxDebt);
    }

    /// Anyone, once a checkpointed LAPSED Lease has no debt left. Opens the report window.
    function markResolved(uint256 leaseId) external nonReentrant {
        if (leases.status(leaseId) != LeaseRegistry.Status.LAPSED) revert LeaseNotLapsed();
        LossState storage l = _loss[leaseId];
        if (l.lapsedAt == 0) revert NotCheckpointed();
        if (l.resolvedAt != 0) revert AlreadyResolved();
        uint256 d = vault.debtOf(leaseId);
        if (d != 0) revert DebtOutstanding(d);
        l.resolvedAt = uint64(block.timestamp);
        emit Resolved(leaseId, l.resolvedAt);
    }

    /// Reporter only, inside the report window. `writtenOff` and `coveredByFund` are the values of the vault's
    /// WrittenOff event for this Lease (zero if the debt was repaid in full).
    function reportLoss(uint256 leaseId, uint256 writtenOff, uint256 coveredByFund) external nonReentrant {
        if (msg.sender != reporter) revert NotReporter();
        LossState storage l = _loss[leaseId];
        if (l.resolvedAt == 0) revert NotResolved();
        if (block.timestamp > uint256(l.resolvedAt) + REPORT_WINDOW) revert ReportWindowClosed();
        if (l.disputeEndsAt != 0) revert ReportExists();
        if (writtenOff > l.maxDebt) revert LossAboveMaxDebt(writtenOff, l.maxDebt);
        if (coveredByFund > writtenOff) revert InvalidParams();
        l.writtenOff = writtenOff;
        l.coveredByFund = coveredByFund;
        l.disputeEndsAt = uint64(block.timestamp) + DISPUTE_WINDOW;
        emit LossReported(leaseId, writtenOff, coveredByFund, l.disputeEndsAt);
    }

    /// Guardian or admin, while a report is in dispute. Clears it; the reporter may report again inside its window.
    function veto(uint256 leaseId) external nonReentrant {
        if (!config.isGuardianOrAdmin(msg.sender)) revert NotGuardian();
        LossState storage l = _loss[leaseId];
        // A settled report is past its dispute window, so this also refuses settled reports.
        if (l.disputeEndsAt == 0 || block.timestamp > l.disputeEndsAt) revert NoReportInDispute();
        l.writtenOff = 0;
        l.coveredByFund = 0;
        l.disputeEndsAt = 0;
        l.vetoCount += 1;
        emit Vetoed(leaseId, msg.sender, l.vetoCount);
    }

    /// Anyone, after the dispute window. Pays the reported loss out of the Lease's pool, up to its value:
    /// lenders first (USDG donated to the Anchor Vault until the aUSDG price is back where it was before the
    /// write off), then the Insurance Fund (refilled with what it paid). Riggers carry the loss once: their
    /// aUSDG already took its pro rata part of the lender loss, so the pool pays out at most the reported
    /// write off. Reverts while the vault lacks idle USDG; it can be retried. Units keep their claim on
    /// whatever aUSDG remains.
    function settle(uint256 leaseId) external nonReentrant returns (uint256 toVault, uint256 toFund) {
        LossState storage l = _loss[leaseId];
        if (l.disputeEndsAt == 0) revert NoReport();
        if (l.settled) revert AlreadySettled();
        if (block.timestamp <= l.disputeEndsAt) revert DisputeOpen(l.disputeEndsAt);

        // Accrue first, so the vault prices the withdrawal exactly as convertToAssets does below. Read the
        // vault's total before anything is withdrawn.
        vault.accrue();
        uint256 p = poolShares[leaseId];
        (toVault, toFund) =
            _split(l.writtenOff - l.coveredByFund, l.coveredByFund, vault.totalAssets(), vault.convertToAssets(p));
        uint256 cover = toVault + toFund;
        l.settled = true;

        if (cover != 0) {
            uint256 liquid = vault.maxWithdraw(address(this));
            if (cover > liquid) revert InsufficientVaultLiquidity(liquid);
            uint256 before = vault.balanceOf(address(this));
            vault.withdraw(cover, address(this), address(this));
            // The vault burns at most p shares here: cover <= convertToAssets(p) and shares round up.
            poolShares[leaseId] = p - (before - vault.balanceOf(address(this)));
            if (toVault != 0) usdg.safeTransfer(address(vault), toVault);
            if (toFund != 0) usdg.safeTransfer(insuranceFund, toFund);
        }
        emit Settled(leaseId, toVault, toFund);
    }

    // ---------- views ----------

    /// True when a rigger with a ready request may exit now. ACTIVE and FROZEN Leases close to exits once
    /// their proof deadline has passed (they can be marked LAPSED by anyone). A LAPSED Lease opens again once
    /// it is settled, or once it is resolved, the report window has passed and no report is live.
    function exitOpen(uint256 leaseId) public view returns (bool) {
        LeaseRegistry.Status s = leases.status(leaseId);
        if (s == LeaseRegistry.Status.LAPSED) {
            LossState storage l = _loss[leaseId];
            if (l.settled) return true;
            return l.resolvedAt != 0 && l.disputeEndsAt == 0 && block.timestamp > uint256(l.resolvedAt) + REPORT_WINDOW;
        }
        if (s == LeaseRegistry.Status.ACTIVE || s == LeaseRegistry.Status.FROZEN) {
            return block.timestamp <= leases.deadline(leaseId);
        }
        return true;
    }

    /// USDG value of a Lease's pool.
    function backingOf(uint256 leaseId) external view returns (uint256) {
        return vault.convertToAssets(poolShares[leaseId]);
    }

    /// USDG value of a rigger's units.
    function valueOf(uint256 leaseId, address rigger) external view returns (uint256) {
        uint256 shares = Math.mulDiv(
            _units[leaseId][rigger], poolShares[leaseId] + VIRTUAL_SHARES, totalUnits[leaseId] + VIRTUAL_UNITS
        );
        return vault.convertToAssets(shares);
    }

    function unitsOf(uint256 leaseId, address rigger) external view returns (uint256) {
        return _units[leaseId][rigger];
    }

    function exitRequest(uint256 leaseId, address rigger) external view returns (uint256 units, uint64 readyAt) {
        ExitRequest memory r = _exits[leaseId][rigger];
        return (r.units, r.readyAt);
    }

    function lossState(uint256 leaseId) external view returns (LossState memory) {
        return _loss[leaseId];
    }

    // ---------- internal ----------

    /// How much of a pool worth `v` goes to the vault and to the Insurance Fund, for a lender loss `lenderLoss`
    /// and an Insurance Fund payment `fundPaid`, when the vault holds `c` (its totalAssets now, before the
    /// pool withdraws anything).
    ///
    /// The write off lowered the aUSDG price by the factor c / (c + lenderLoss) for every holder, riggers
    /// included. Settle withdraws t from the vault at the current price, donates x of it back and sends
    /// t - x to the Insurance Fund. The price goes back to its level before the write off when
    /// x = lenderLoss * (c - t) / c. Lenders come first: with nothing for the Insurance Fund that takes
    /// t = c * lenderLoss / (c + lenderLoss); refilling the Insurance Fund in full takes
    /// t = c * (lenderLoss + fundPaid) / (c + lenderLoss), which is at most the write off. Measured at the
    /// restored price, the riggers then lose exactly the write off: they carry the loss once.
    /// Exact while the vault's size has not changed since the write off. Rounds in favour of lenders and the
    /// Insurance Fund.
    function _split(uint256 lenderLoss, uint256 fundPaid, uint256 c, uint256 v)
        internal
        pure
        returns (uint256 toVault, uint256 toFund)
    {
        // v > 0 means the vault holds something, so c > 0 below.
        if (v == 0 || lenderLoss + fundPaid == 0) return (0, 0);
        uint256 cover = Math.min(Math.mulDiv(c, lenderLoss + fundPaid, c + lenderLoss, Math.Rounding.Ceil), v);
        uint256 lendersOnly = Math.mulDiv(c, lenderLoss, c + lenderLoss, Math.Rounding.Ceil);
        // Not enough to make lenders whole: all of it goes to them.
        if (cover <= lendersOnly) return (cover, 0);
        // Lenders whole; the rest refills the Insurance Fund, never above what it paid.
        toVault = Math.min(cover, Math.mulDiv(lenderLoss, c - cover, c, Math.Rounding.Ceil));
        toFund = Math.min(cover - toVault, fundPaid);
    }

    function _depositToVault(uint256 assets) internal returns (uint256 shares) {
        uint256 maxIn = vault.maxDeposit(address(this));
        if (assets > maxIn) revert VaultDepositLimit(maxIn);
        usdg.safeTransferFrom(msg.sender, address(this), assets);
        usdg.forceApprove(address(vault), assets);
        uint256 before = vault.balanceOf(address(this));
        vault.deposit(assets, address(this));
        shares = vault.balanceOf(address(this)) - before;
    }
}

// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {AnchorVault} from "../AnchorVault.sol";
import {CreditRegistry} from "../CreditRegistry.sol";
import {AtreidConfig} from "../AtreidConfig.sol";
import {LeaseRegistry} from "../veil/LeaseRegistry.sol";

/// Testnet add-on ("Knot"). A credit desk between Leases: the owner of a tiered agent posts a line of USDG, and
/// the owners of other agents borrow from it for a fixed term against part collateral.
///
/// The risk rules of the core decide who may take part and how much:
///  - a lender's Lease must be active and at least minLenderTier;
///  - a borrower's Lease must be active, never lapsed, at least the line's tier floor, and proven healthy within
///    PROOF_FRESH;
///  - a borrower's Knot debt plus its Anchor Vault debt can never exceed the credit line its tier gives in the
///    CreditRegistry. Knot cannot be used to borrow past the limit the vault already enforces.
///
/// A loan is repaid in one payment of principal plus simple interest to the day, which flows back into the
/// lender's line. A loan defaults when it is not repaid by maturity plus GRACE, or at once when the borrower's
/// Lease lapses; the borrower's collateral then goes to the lender's line. Every loan, repayment and default is
/// public and counts in each Lease's Knot record.
///
/// USDG can only go to the lender who posted a line (unlent balance), to the borrower who owns the borrowing
/// Lease (the loan and its collateral back), or between them as described. There is no owner, no admin
/// function and no upgrade path. It does not change any core contract or any credit line.
contract KnotDesk is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant BPS = 10_000;
    uint256 internal constant YEAR = 365 days;

    uint64 public constant MIN_TERM = 1 days;
    uint64 public constant MAX_TERM = 30 days;
    uint64 public constant GRACE = 1 days;
    /// A borrower's last health proof must be at most this old.
    uint64 public constant PROOF_FRESH = 1 days;
    uint16 public constant MAX_RATE_BPS = 3000;

    enum LoanState {
        NONE,
        ACTIVE,
        REPAID,
        DEFAULTED
    }

    struct Line {
        uint256 lenderLeaseId;
        address lender; // owner of the lender Lease: the only address unlent USDG can go to
        uint256 available; // USDG ready to lend or to withdraw
        uint256 lent; // principal out on active loans
        uint16 rateBps; // simple yearly rate
        uint64 maxTerm;
        uint8 minBorrowerTier;
        uint16 collateralBps;
        bool closed; // no new loans; repayments still flow in
    }

    struct Loan {
        uint256 lineId;
        uint256 borrowerLeaseId;
        address borrower; // owner of the borrowing Lease: gets the loan and its collateral back
        uint256 principal;
        uint256 collateral;
        uint16 rateBps;
        uint64 start;
        uint64 maturity;
        LoanState state;
    }

    struct Record {
        uint32 loans;
        uint32 repaid;
        uint32 defaults;
        uint256 volume; // principal borrowed (borrower) or lent (lender) over all time
    }

    AnchorVault public immutable vault;
    LeaseRegistry public immutable leases;
    CreditRegistry public immutable credit;
    AtreidConfig public immutable config;
    IERC20 public immutable usdg;
    uint8 public immutable minLenderTier;
    /// Lowest collateral a line may ask for, in basis points of the principal.
    uint16 public immutable minCollateralBps;
    /// Largest balance one line may hold, in USDG (6 decimals).
    uint256 public immutable maxLine;

    Line[] internal _lines;
    Loan[] internal _loans;
    /// Principal of active Knot loans per borrowing Lease, counted against its credit line.
    mapping(uint256 leaseId => uint256) public knotDebtOf;
    mapping(uint256 leaseId => Record) public borrowerRecord;
    mapping(uint256 leaseId => Record) public lenderRecord;

    event LinePosted(
        uint256 indexed lineId,
        uint256 indexed lenderLeaseId,
        address lender,
        uint256 amount,
        uint16 rateBps,
        uint64 maxTerm,
        uint8 minBorrowerTier,
        uint16 collateralBps
    );
    event LineFunded(uint256 indexed lineId, uint256 amount);
    event LineWithdrawn(uint256 indexed lineId, uint256 amount);
    event LineClosed(uint256 indexed lineId);
    event Borrowed(
        uint256 indexed loanId,
        uint256 indexed lineId,
        uint256 indexed borrowerLeaseId,
        uint256 principal,
        uint256 collateral,
        uint64 maturity
    );
    event LoanRepaid(uint256 indexed loanId, address payer, uint256 amount);
    event LoanDefaulted(uint256 indexed loanId, uint256 collateralToLender);

    error InvalidParams();
    error ZeroAmount();
    error NotLeaseOwner();
    error NotLender();
    error LeaseNotEligible(uint256 leaseId);
    error LineTooLarge(uint256 balance, uint256 max);
    error LineIsClosed();
    error NotEnoughOnLine(uint256 available);
    error SelfDealing();
    error ProofTooOld(uint64 lastProof);
    error OverCreditLine(uint256 debtAfter, uint256 creditLine);
    error WrongState(LoanState state);
    error NotDefaultable();
    error DepositsPaused();
    error BorrowsPaused();

    constructor(
        AnchorVault vault_,
        LeaseRegistry leases_,
        CreditRegistry credit_,
        AtreidConfig config_,
        uint8 minLenderTier_,
        uint16 minCollateralBps_,
        uint256 maxLine_
    ) {
        if (address(vault_) == address(0) || address(leases_) == address(0) || address(credit_) == address(0)) {
            revert InvalidParams();
        }
        if (
            address(leases_.vault()) != address(vault_) || address(leases_.credit()) != address(credit_)
                || address(vault_.config()) != address(config_)
        ) revert InvalidParams();
        if (minLenderTier_ > 3 || minCollateralBps_ < 1000 || minCollateralBps_ > BPS || maxLine_ == 0) {
            revert InvalidParams();
        }
        vault = vault_;
        leases = leases_;
        credit = credit_;
        config = config_;
        usdg = IERC20(vault_.asset());
        minLenderTier = minLenderTier_;
        minCollateralBps = minCollateralBps_;
        maxLine = maxLine_;
    }

    // ---------- lender ----------

    function postLine(
        uint256 lenderLeaseId,
        uint256 amount,
        uint16 rateBps,
        uint64 maxTerm,
        uint8 minBorrowerTier,
        uint16 collateralBps
    ) external nonReentrant returns (uint256 id) {
        if (config.pausedDeposits()) revert DepositsPaused();
        if (leases.ownerOf(lenderLeaseId) != msg.sender) revert NotLeaseOwner();
        if (leases.status(lenderLeaseId) != LeaseRegistry.Status.ACTIVE || credit.tierOf(lenderLeaseId) < minLenderTier)
        {
            revert LeaseNotEligible(lenderLeaseId);
        }
        if (amount == 0) revert ZeroAmount();
        if (amount > maxLine) revert LineTooLarge(amount, maxLine);
        if (rateBps > MAX_RATE_BPS || maxTerm < MIN_TERM || maxTerm > MAX_TERM || minBorrowerTier > 3) {
            revert InvalidParams();
        }
        if (collateralBps < minCollateralBps || collateralBps > BPS) revert InvalidParams();
        id = _lines.length;
        _lines.push(Line(lenderLeaseId, msg.sender, amount, 0, rateBps, maxTerm, minBorrowerTier, collateralBps, false));
        usdg.safeTransferFrom(msg.sender, address(this), amount);
        emit LinePosted(id, lenderLeaseId, msg.sender, amount, rateBps, maxTerm, minBorrowerTier, collateralBps);
    }

    function fundLine(uint256 id, uint256 amount) external nonReentrant {
        Line storage l = _line(id);
        if (config.pausedDeposits()) revert DepositsPaused();
        if (msg.sender != l.lender) revert NotLender();
        if (l.closed) revert LineIsClosed();
        if (amount == 0) revert ZeroAmount();
        uint256 bal = l.available + l.lent + amount;
        if (bal > maxLine) revert LineTooLarge(bal, maxLine);
        l.available += amount;
        usdg.safeTransferFrom(msg.sender, address(this), amount);
        emit LineFunded(id, amount);
    }

    /// The lender takes back unlent USDG at any time.
    function withdrawLine(uint256 id, uint256 amount) external nonReentrant {
        Line storage l = _line(id);
        if (msg.sender != l.lender) revert NotLender();
        if (amount == 0) revert ZeroAmount();
        if (amount > l.available) revert NotEnoughOnLine(l.available);
        l.available -= amount;
        usdg.safeTransfer(l.lender, amount);
        emit LineWithdrawn(id, amount);
    }

    function closeLine(uint256 id) external {
        Line storage l = _line(id);
        if (msg.sender != l.lender) revert NotLender();
        l.closed = true;
        emit LineClosed(id);
    }

    // ---------- borrower ----------

    function borrow(uint256 lineId, uint256 borrowerLeaseId, uint256 amount, uint64 term)
        external
        nonReentrant
        returns (uint256 id)
    {
        if (config.pausedNewBorrows()) revert BorrowsPaused();
        Line storage l = _line(lineId);
        if (l.closed) revert LineIsClosed();
        if (leases.ownerOf(borrowerLeaseId) != msg.sender) revert NotLeaseOwner();
        if (borrowerLeaseId == l.lenderLeaseId || msg.sender == l.lender) revert SelfDealing();
        if (
            leases.status(borrowerLeaseId) != LeaseRegistry.Status.ACTIVE || credit.lapsedOnRecord(borrowerLeaseId)
                || credit.tierOf(borrowerLeaseId) < l.minBorrowerTier
        ) revert LeaseNotEligible(borrowerLeaseId);
        uint64 last = leases.lease(borrowerLeaseId).lastProof;
        if (uint256(last) + PROOF_FRESH < block.timestamp) revert ProofTooOld(last);
        if (amount == 0) revert ZeroAmount();
        if (amount > l.available) revert NotEnoughOnLine(l.available);
        if (term < MIN_TERM || term > l.maxTerm) revert InvalidParams();
        uint256 after_ = vault.debtOf(borrowerLeaseId) + knotDebtOf[borrowerLeaseId] + amount;
        uint256 cl = credit.creditLine(borrowerLeaseId);
        if (after_ > cl) revert OverCreditLine(after_, cl);

        uint256 coll = Math.mulDiv(amount, l.collateralBps, BPS, Math.Rounding.Ceil);
        l.available -= amount;
        l.lent += amount;
        knotDebtOf[borrowerLeaseId] += amount;
        id = _loans.length;
        uint64 maturity = uint64(block.timestamp) + term;
        _loans.push(
            Loan(
                lineId,
                borrowerLeaseId,
                msg.sender,
                amount,
                coll,
                l.rateBps,
                uint64(block.timestamp),
                maturity,
                LoanState.ACTIVE
            )
        );
        Record storage br = borrowerRecord[borrowerLeaseId];
        br.loans += 1;
        br.volume += amount;
        Record storage lr = lenderRecord[l.lenderLeaseId];
        lr.loans += 1;
        lr.volume += amount;
        usdg.safeTransferFrom(msg.sender, address(this), coll);
        usdg.safeTransfer(msg.sender, amount);
        emit Borrowed(id, lineId, borrowerLeaseId, amount, coll, maturity);
    }

    /// Anyone may repay a loan in full, usually its borrower. The payment goes to the lender's line and the
    /// collateral back to the borrower.
    function repay(uint256 id) external nonReentrant returns (uint256 amount) {
        Loan storage n = _loan(id);
        if (n.state != LoanState.ACTIVE) revert WrongState(n.state);
        amount = owedNow(id);
        Line storage l = _lines[n.lineId];
        n.state = LoanState.REPAID;
        l.lent -= n.principal;
        l.available += amount;
        knotDebtOf[n.borrowerLeaseId] -= n.principal;
        borrowerRecord[n.borrowerLeaseId].repaid += 1;
        lenderRecord[l.lenderLeaseId].repaid += 1;
        usdg.safeTransferFrom(msg.sender, address(this), amount);
        if (n.collateral != 0) usdg.safeTransfer(n.borrower, n.collateral);
        emit LoanRepaid(id, msg.sender, amount);
    }

    /// Anyone, once the loan is past maturity plus grace, or at once if the borrower's Lease lapsed. The
    /// collateral goes to the lender's line; the principal stays lost to the lender.
    function markDefault(uint256 id) external nonReentrant {
        Loan storage n = _loan(id);
        if (n.state != LoanState.ACTIVE) revert WrongState(n.state);
        if (!canDefault(id)) revert NotDefaultable();
        Line storage l = _lines[n.lineId];
        n.state = LoanState.DEFAULTED;
        l.lent -= n.principal;
        l.available += n.collateral;
        knotDebtOf[n.borrowerLeaseId] -= n.principal;
        borrowerRecord[n.borrowerLeaseId].defaults += 1;
        lenderRecord[l.lenderLeaseId].defaults += 1;
        emit LoanDefaulted(id, n.collateral);
    }

    // ---------- views ----------

    function lineCount() external view returns (uint256) {
        return _lines.length;
    }

    function loanCount() external view returns (uint256) {
        return _loans.length;
    }

    function line(uint256 id) external view returns (Line memory) {
        return _line(id);
    }

    function loan(uint256 id) external view returns (Loan memory) {
        return _loan(id);
    }

    /// Principal plus simple interest from the start to now, capped at maturity. Rounded up for the lender.
    function owedNow(uint256 id) public view returns (uint256) {
        Loan storage n = _loan(id);
        uint256 end = block.timestamp < n.maturity ? block.timestamp : n.maturity;
        uint256 dt = end - n.start;
        return n.principal + Math.mulDiv(n.principal, uint256(n.rateBps) * dt, YEAR * BPS, Math.Rounding.Ceil);
    }

    function canDefault(uint256 id) public view returns (bool) {
        Loan storage n = _loan(id);
        if (n.state != LoanState.ACTIVE) return false;
        if (block.timestamp > uint256(n.maturity) + GRACE) return true;
        return
            leases.status(n.borrowerLeaseId) == LeaseRegistry.Status.LAPSED || credit.lapsedOnRecord(n.borrowerLeaseId);
    }

    /// How much more a Lease may borrow on Knot now: its credit line minus vault and Knot debt.
    function headroom(uint256 leaseId) external view returns (uint256) {
        uint256 used = vault.debtOf(leaseId) + knotDebtOf[leaseId];
        uint256 cl = credit.creditLine(leaseId);
        return used >= cl ? 0 : cl - used;
    }

    // ---------- internal ----------

    function _line(uint256 id) internal view returns (Line storage) {
        if (id >= _lines.length) revert InvalidParams();
        return _lines[id];
    }

    function _loan(uint256 id) internal view returns (Loan storage) {
        if (id >= _loans.length) revert InvalidParams();
        return _loans[id];
    }
}

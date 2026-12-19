// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {CreditRegistry} from "../CreditRegistry.sol";
import {AtreidConfig} from "../AtreidConfig.sol";
import {LeaseRegistry} from "../veil/LeaseRegistry.sol";

/// Testnet add-on ("Agent Bonds"). The owner of a tiered Lease raises a fixed term loan from many lenders at
/// a fixed yearly rate, and posts part of it as collateral first.
///
/// Life of a bond: SALE (lenders buy units, one unit per USDG base unit) -> ACTIVE (the raised USDG goes to the
/// issuer, the Lease owner) -> REPAID (holders claim principal plus coupon, the issuer gets the collateral back)
/// or DEFAULTED (holders share whatever was repaid plus the collateral). A bond defaults when it is not repaid
/// in full by maturity plus a grace period, or at once when its Lease lapses: the Lease's public record is the
/// bond's covenant.
///
/// The rate is what the issuer owes, not a promise of the contract: a bond can default, and then holders get
/// only the repaid part plus the collateral. Units cannot be transferred. Proceeds go to the Lease owner's
/// wallet, not into the Lease. There is no owner, no admin function and no upgrade path, and USDG can only go to
/// the issuer (proceeds, collateral) or to the buyers of that bond. It does not change any core contract.
contract BondMarket is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant BPS = 10_000;
    uint256 internal constant YEAR = 365 days;

    /// Time buyers have to fill a bond before it can be activated by anyone.
    uint64 public constant SALE_WINDOW = 3 days;
    /// Time after maturity before a bond that is not fully repaid can be marked as defaulted.
    uint64 public constant GRACE = 2 days;
    uint64 public constant MIN_TERM = 7 days;
    uint64 public constant MAX_TERM = 180 days;
    /// Highest yearly rate an issuer may offer: 30%.
    uint16 public constant MAX_RATE_BPS = 3000;

    enum State {
        NONE,
        SALE,
        ACTIVE,
        REPAID,
        DEFAULTED,
        CANCELLED
    }

    struct Bond {
        uint256 leaseId;
        address issuer; // owner of the Lease at issue: the only address proceeds and collateral can go to
        uint256 face; // most USDG the bond can raise
        uint16 rateBps; // simple yearly rate on the principal
        uint64 term;
        uint64 saleEndsAt;
        uint64 maturity; // 0 until active
        uint256 sold; // principal raised, equal to the units sold
        uint256 owed; // principal plus coupon, fixed when the bond activates
        uint256 repaid;
        uint256 collateral; // USDG the issuer posted
        uint256 pot; // USDG left for holders to claim
        uint256 unitsLeft; // units not yet claimed
        State state;
    }

    LeaseRegistry public immutable leases;
    CreditRegistry public immutable credit;
    AtreidConfig public immutable config;
    IERC20 public immutable usdg;
    /// Lowest Lease tier that may issue.
    uint8 public immutable minIssuerTier;
    /// Collateral the issuer posts, in basis points of the principal.
    uint16 public immutable collateralBps;
    /// Largest face value per bond, in USDG (6 decimals).
    uint256 public immutable maxFace;

    Bond[] internal _bonds;
    mapping(uint256 bondId => mapping(address holder => uint256)) public unitsOf;
    /// Bond id plus one of the Lease's open bond (SALE or ACTIVE), 0 when none.
    mapping(uint256 leaseId => uint256) internal _openBond;

    event Issued(
        uint256 indexed bondId, uint256 indexed leaseId, address issuer, uint256 face, uint16 rateBps, uint64 term
    );
    event Bought(uint256 indexed bondId, address indexed buyer, uint256 amount);
    event Activated(uint256 indexed bondId, uint256 sold, uint256 owed, uint64 maturity, uint256 collateralBack);
    event Cancelled(uint256 indexed bondId);
    event Refunded(uint256 indexed bondId, address indexed buyer, uint256 amount);
    event Repaid(uint256 indexed bondId, address indexed payer, uint256 amount, uint256 repaid, uint256 owed);
    event Defaulted(uint256 indexed bondId, uint256 pot, uint256 collateralBack);
    event Claimed(uint256 indexed bondId, address indexed holder, uint256 units, uint256 amount);

    error InvalidParams();
    error ZeroAmount();
    error NotIssuer();
    error LeaseNotEligible(uint256 leaseId);
    error OpenBondExists(uint256 bondId);
    error FaceTooLarge(uint256 face, uint256 max);
    error WrongState(State state);
    error SaleClosed();
    error SaleOpen(uint64 saleEndsAt);
    error AboveFace(uint256 left);
    error IssuerCannotBuy();
    error NothingSold();
    error NotDefaultable();
    error NothingToClaim();
    error DepositsPaused();

    constructor(
        LeaseRegistry leases_,
        CreditRegistry credit_,
        AtreidConfig config_,
        IERC20 usdg_,
        uint8 minIssuerTier_,
        uint16 collateralBps_,
        uint256 maxFace_
    ) {
        if (address(leases_) == address(0) || address(credit_) == address(0) || address(usdg_) == address(0)) {
            revert InvalidParams();
        }
        if (address(leases_.credit()) != address(credit_) || address(leases_.config()) != address(config_)) {
            revert InvalidParams();
        }
        if (minIssuerTier_ > 3 || collateralBps_ < 500 || collateralBps_ > BPS || maxFace_ == 0) {
            revert InvalidParams();
        }
        leases = leases_;
        credit = credit_;
        config = config_;
        usdg = usdg_;
        minIssuerTier = minIssuerTier_;
        collateralBps = collateralBps_;
        maxFace = maxFace_;
    }

    // ---------- issuer ----------

    /// Opens a bond for sale. The caller must own the Lease, which must be active, at least minIssuerTier and
    /// never lapsed. Pulls the collateral for the full face value; the unused part comes back at activation.
    function issue(uint256 leaseId, uint256 face, uint16 rateBps, uint64 term)
        external
        nonReentrant
        returns (uint256 id)
    {
        if (config.pausedDeposits()) revert DepositsPaused();
        if (leases.ownerOf(leaseId) != msg.sender) revert NotIssuer();
        if (!_eligible(leaseId)) revert LeaseNotEligible(leaseId);
        uint256 open = _openBond[leaseId];
        if (open != 0) revert OpenBondExists(open - 1);
        if (face == 0) revert ZeroAmount();
        if (face > maxFace) revert FaceTooLarge(face, maxFace);
        if (rateBps > MAX_RATE_BPS || term < MIN_TERM || term > MAX_TERM) revert InvalidParams();

        uint256 coll = Math.mulDiv(face, collateralBps, BPS, Math.Rounding.Ceil);
        id = _bonds.length;
        Bond storage b = _bonds.push();
        b.leaseId = leaseId;
        b.issuer = msg.sender;
        b.face = face;
        b.rateBps = rateBps;
        b.term = term;
        b.saleEndsAt = uint64(block.timestamp) + SALE_WINDOW;
        b.collateral = coll;
        b.state = State.SALE;
        _openBond[leaseId] = id + 1;
        usdg.safeTransferFrom(msg.sender, address(this), coll);
        emit Issued(id, leaseId, msg.sender, face, rateBps, term);
    }

    /// Starts the bond: the raised USDG goes to the issuer and the clock starts. The issuer may activate at any
    /// time during the sale; anyone may once the sale window has ended. The Lease must still be eligible.
    function activate(uint256 id) external nonReentrant {
        Bond storage b = _bond(id);
        if (b.state != State.SALE) revert WrongState(b.state);
        if (b.sold == 0) revert NothingSold();
        if (msg.sender != b.issuer && block.timestamp < b.saleEndsAt) revert SaleOpen(b.saleEndsAt);
        if (!_eligible(b.leaseId)) revert LeaseNotEligible(b.leaseId);

        uint256 need = Math.mulDiv(b.sold, collateralBps, BPS, Math.Rounding.Ceil);
        uint256 back = b.collateral - need;
        b.collateral = need;
        b.owed = b.sold + Math.mulDiv(b.sold, uint256(b.rateBps) * b.term, YEAR * BPS, Math.Rounding.Ceil);
        b.maturity = uint64(block.timestamp) + b.term;
        b.unitsLeft = b.sold;
        b.state = State.ACTIVE;
        usdg.safeTransfer(b.issuer, b.sold + back);
        emit Activated(id, b.sold, b.owed, b.maturity, back);
    }

    /// Ends a sale without starting the bond. The issuer may cancel during the sale; anyone may when nothing
    /// sold by the end of the window, or when the Lease is no longer eligible. Buyers then take a refund.
    function cancel(uint256 id) external nonReentrant {
        Bond storage b = _bond(id);
        if (b.state != State.SALE) revert WrongState(b.state);
        bool allowed =
            msg.sender == b.issuer || (block.timestamp >= b.saleEndsAt && b.sold == 0) || !_eligible(b.leaseId);
        if (!allowed) revert NotIssuer();
        uint256 coll = b.collateral;
        b.collateral = 0;
        b.state = State.CANCELLED;
        b.pot = b.sold;
        b.unitsLeft = b.sold;
        _openBond[b.leaseId] = 0;
        if (coll != 0) usdg.safeTransfer(b.issuer, coll);
        emit Cancelled(id);
    }

    // ---------- buyers ----------

    function buy(uint256 id, uint256 amount) external nonReentrant {
        Bond storage b = _bond(id);
        if (config.pausedDeposits()) revert DepositsPaused();
        if (b.state != State.SALE) revert WrongState(b.state);
        if (block.timestamp >= b.saleEndsAt) revert SaleClosed();
        if (msg.sender == b.issuer) revert IssuerCannotBuy();
        if (amount == 0) revert ZeroAmount();
        uint256 left = b.face - b.sold;
        if (amount > left) revert AboveFace(left);
        b.sold += amount;
        unitsOf[id][msg.sender] += amount;
        usdg.safeTransferFrom(msg.sender, address(this), amount);
        emit Bought(id, msg.sender, amount);
    }

    /// Pays back the full purchase of a cancelled sale.
    function refund(uint256 id) external nonReentrant returns (uint256 amount) {
        Bond storage b = _bond(id);
        if (b.state != State.CANCELLED) revert WrongState(b.state);
        amount = unitsOf[id][msg.sender];
        if (amount == 0) revert NothingToClaim();
        unitsOf[id][msg.sender] = 0;
        b.pot -= amount;
        b.unitsLeft -= amount;
        usdg.safeTransfer(msg.sender, amount);
        emit Refunded(id, msg.sender, amount);
    }

    // ---------- repayment and default ----------

    /// Anyone may repay, usually the issuer. Takes at most what is still owed. When the bond is fully repaid,
    /// holders can claim and the collateral goes back to the issuer.
    function repay(uint256 id, uint256 amount) external nonReentrant returns (uint256 paid) {
        Bond storage b = _bond(id);
        if (b.state != State.ACTIVE) revert WrongState(b.state);
        if (amount == 0) revert ZeroAmount();
        uint256 due = b.owed - b.repaid;
        paid = amount < due ? amount : due;
        b.repaid += paid;
        usdg.safeTransferFrom(msg.sender, address(this), paid);
        emit Repaid(id, msg.sender, paid, b.repaid, b.owed);
        if (b.repaid == b.owed) {
            uint256 coll = b.collateral;
            b.collateral = 0;
            b.pot = b.owed;
            b.state = State.REPAID;
            _openBond[b.leaseId] = 0;
            if (coll != 0) usdg.safeTransfer(b.issuer, coll);
        }
    }

    /// Anyone, once the bond is past maturity plus grace and not fully repaid, or at once if its Lease lapsed.
    /// Holders then share what was repaid plus the collateral, up to what they were owed; the rest of the
    /// collateral goes back to the issuer.
    function markDefault(uint256 id) external nonReentrant {
        Bond storage b = _bond(id);
        if (b.state != State.ACTIVE) revert WrongState(b.state);
        if (!canDefault(id)) revert NotDefaultable();
        uint256 total = b.repaid + b.collateral;
        uint256 pot = total < b.owed ? total : b.owed;
        uint256 back = total - pot;
        b.collateral = 0;
        b.pot = pot;
        b.state = State.DEFAULTED;
        _openBond[b.leaseId] = 0;
        if (back != 0) usdg.safeTransfer(b.issuer, back);
        emit Defaulted(id, pot, back);
    }

    /// Holders of a repaid or defaulted bond take their part of the pot. The last claim takes any rounding dust.
    function claim(uint256 id) external nonReentrant returns (uint256 amount) {
        Bond storage b = _bond(id);
        if (b.state != State.REPAID && b.state != State.DEFAULTED) revert WrongState(b.state);
        uint256 units = unitsOf[id][msg.sender];
        if (units == 0) revert NothingToClaim();
        amount = Math.mulDiv(units, b.pot, b.unitsLeft);
        unitsOf[id][msg.sender] = 0;
        b.pot -= amount;
        b.unitsLeft -= units;
        usdg.safeTransfer(msg.sender, amount);
        emit Claimed(id, msg.sender, units, amount);
    }

    // ---------- views ----------

    function bondCount() external view returns (uint256) {
        return _bonds.length;
    }

    function bond(uint256 id) external view returns (Bond memory) {
        return _bond(id);
    }

    /// The Lease's open bond id and true, or (0, false).
    function openBondOf(uint256 leaseId) external view returns (uint256 id, bool exists) {
        uint256 v = _openBond[leaseId];
        return v == 0 ? (0, false) : (v - 1, true);
    }

    /// What `holder` can take now: a refund, or a share of a repaid or defaulted bond.
    function claimable(uint256 id, address holder) external view returns (uint256) {
        Bond storage b = _bond(id);
        uint256 units = unitsOf[id][holder];
        if (units == 0) return 0;
        if (b.state == State.CANCELLED) return units;
        if (b.state != State.REPAID && b.state != State.DEFAULTED) return 0;
        return Math.mulDiv(units, b.pot, b.unitsLeft);
    }

    /// True when markDefault would succeed now.
    function canDefault(uint256 id) public view returns (bool) {
        Bond storage b = _bond(id);
        if (b.state != State.ACTIVE) return false;
        if (block.timestamp > uint256(b.maturity) + GRACE) return true;
        return leases.status(b.leaseId) == LeaseRegistry.Status.LAPSED || credit.lapsedOnRecord(b.leaseId);
    }

    function isEligible(uint256 leaseId) external view returns (bool) {
        return _eligible(leaseId);
    }

    // ---------- internal ----------

    function _bond(uint256 id) internal view returns (Bond storage) {
        if (id >= _bonds.length) revert InvalidParams();
        return _bonds[id];
    }

    function _eligible(uint256 leaseId) internal view returns (bool) {
        return leases.status(leaseId) == LeaseRegistry.Status.ACTIVE && !credit.lapsedOnRecord(leaseId)
            && credit.tierOf(leaseId) >= minIssuerTier;
    }
}

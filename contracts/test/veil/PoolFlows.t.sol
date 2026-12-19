// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {VeilBase} from "./VeilBase.t.sol";
import {ShieldedPool} from "../../src/veil/ShieldedPool.sol";
import {NoteTree} from "../../src/veil/NoteTree.sol";
import {LeaseRegistry} from "../../src/veil/LeaseRegistry.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";
import {Poseidon2} from "../../src/libraries/Poseidon2.sol";
import {Errors} from "../../src/libraries/Errors.sol";

/// ShieldedPool paths the proof cannot check: live debt bounds, Lease states, payouts, reel-in
/// accounting, write-offs and admin controls. Proofs are mocked here; real proofs are in RealProof*.
contract PoolFlowsTest is VeilBase {
    uint256 constant SECRET = 7;
    uint256 constant VIEW = 8;
    uint256 nonce = 100;

    function _h(uint256 x) internal pure returns (uint256) {
        uint256[] memory a = new uint256[](1);
        a[0] = x;
        return Poseidon2.hash(a);
    }

    function _openReal(uint256 ownerKeyHash) internal returns (uint256 id) {
        ShieldedPool.OpenArgs memory a;
        a.owner = owner;
        a.ownerKeyHash = ownerKeyHash;
        a.operatorKeyHash = 22;
        a.leaseKeyHash = _h(SECRET);
        a.viewKeyHash = _h(VIEW);
        a.commitment = 5000 + ownerKeyHash;
        id = pool.openLease(a, hex"01");
    }

    function _a(uint256 id) internal returns (ShieldedPool.LeaseArgs memory) {
        ++nonce;
        return _args(id, nonce, nonce + 1_000_000);
    }

    function _tier1(uint256 id) internal {
        vm.prank(address(pool));
        credit.proposeTierFromProof(id, 1, 0);
        vm.warp(block.timestamp + credit.tierDelay());
        credit.applyTier(id);
        uint64 e = epochs.current();
        vm.prank(address(pool));
        leases.recordHealth(id, e, 0);
    }

    function _borrowed(uint256 amt) internal returns (uint256 id) {
        id = _openReal(11);
        _tier1(id);
        ShieldedPool.LeaseArgs memory a = _a(id);
        pool.borrow(a, amt, 0, hex"01");
    }

    // ---------- borrow ----------

    function test_borrowSendsUsdgToPoolAndRecordsDebt() public {
        uint256 id = _borrowed(200e6);
        assertEq(vault.debtOf(id), 200e6);
        assertEq(usdg.balanceOf(address(pool)), 200e6);
        assertEq(pool.leafCount(), 2);
    }

    function test_borrowStatedDebtMustCoverLive() public {
        uint256 id = _borrowed(200e6);
        vm.warp(block.timestamp + 30 days);
        ShieldedPool.LeaseArgs memory a = _a(id);
        vm.expectRevert(Errors.ParamsMismatch.selector);
        pool.borrow(a, 1e6, 200e6, hex"01"); // live debt grew with interest
    }

    // ---------- repay ----------

    function test_repayReducesDebt() public {
        uint256 id = _borrowed(200e6);
        ShieldedPool.LeaseArgs memory a = _a(id);
        pool.repay(a, 50e6, 150e6, hex"01");
        assertEq(vault.debtOf(id), 150e6);
    }

    function test_repayStatedDebtAfterMustHold() public {
        uint256 id = _borrowed(200e6);
        ShieldedPool.LeaseArgs memory a = _a(id);
        vm.expectRevert(Errors.ParamsMismatch.selector);
        pool.repay(a, 50e6, 100e6, hex"01"); // claims less debt than remains
    }

    function test_repayAboveDebtRefundsOwner() public {
        uint256 id = _borrowed(200e6);
        _fund(100e6, 777, 778); // extra USDG in the pool
        ShieldedPool.LeaseArgs memory a = _a(id);
        uint256 before = usdg.balanceOf(owner);
        pool.repay(a, 250e6, 0, hex"01");
        assertEq(vault.debtOf(id), 0);
        assertEq(usdg.balanceOf(owner) - before, 50e6);
    }

    function test_repayAllowedWhenFrozen() public {
        uint256 id = _borrowed(200e6);
        vm.prank(guardian);
        leases.setFrozen(id, true);
        ShieldedPool.LeaseArgs memory a = _a(id);
        pool.repay(a, 200e6, 0, hex"01");
        assertEq(vault.debtOf(id), 0);
    }

    // ---------- health ----------

    function test_proveHealthRecords() public {
        uint256 id = _borrowed(200e6);
        vm.warp(block.timestamp + 2 hours);
        ShieldedPool.LeaseArgs memory a = _a(id);
        pool.proveHealth(a, vault.debtOf(id) + 1, 1, hex"01");
        assertEq(leases.lease(id).lastProof, uint64(block.timestamp));
    }

    function test_proveHealthDebtAndEpochChecks() public {
        uint256 id = _borrowed(200e6);
        vm.warp(block.timestamp + 2 hours);
        ShieldedPool.LeaseArgs memory a = _a(id);
        vm.expectRevert(Errors.ParamsMismatch.selector);
        pool.proveHealth(a, 100e6, 1, hex"01");
        a.priceEpoch = epochs.current() + 1;
        uint256 d = vault.debtOf(id) + 1;
        vm.expectRevert(abi.encodeWithSelector(Errors.EpochMismatch.selector, a.priceEpoch));
        pool.proveHealth(a, d, 1, hex"01");
    }

    function test_proveHealthRejectedProof() public {
        uint256 id = _borrowed(200e6);
        vm.warp(block.timestamp + 2 hours);
        verifier.setAccept(false);
        ShieldedPool.LeaseArgs memory a = _a(id);
        uint256 d = vault.debtOf(id) + 1;
        bytes32 c = pool.HEALTH();
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidProof.selector, c));
        pool.proveHealth(a, d, 1, hex"01");
    }

    // ---------- tier and operator ----------

    function test_proveTierProposes() public {
        uint256 id = _openReal(11);
        uint32 today = uint32(block.timestamp / 1 days);
        ShieldedPool.LeaseArgs memory a = _a(id);
        pool.proveTier(a, 1, today, hex"01");
        (uint8 t,,) = credit.pending(id);
        assertEq(t, 1);
        a = _a(id);
        vm.expectRevert(abi.encodeWithSelector(Errors.EpochMismatch.selector, today - 5));
        pool.proveTier(a, 1, today - 5, hex"01");
        pool.proveTier(_a(id), 1, today - 1, hex"01"); // yesterday is accepted
    }

    function test_setOperatorAndCut() public {
        uint256 id = _openReal(11);
        pool.setOperator(_a(id), false, hex"01");
        pool.setOperator(_a(id), true, hex"01");
        assertEq(pool.leafCount(), 3);
    }

    function test_spentNullifierRejected() public {
        uint256 id = _openReal(11);
        ShieldedPool.LeaseArgs memory a = _a(id);
        pool.setOperator(a, false, hex"01");
        vm.expectRevert(abi.encodeWithSelector(Errors.NullifierUsed.selector, bytes32(a.nullifier)));
        pool.setOperator(a, false, hex"01");
    }

    function test_unknownRootRejected() public {
        uint256 id = _openReal(11);
        ShieldedPool.LeaseArgs memory a = _a(id);
        a.root = 12345;
        vm.expectRevert(abi.encodeWithSelector(Errors.UnknownRoot.selector, bytes32(uint256(12345))));
        pool.setOperator(a, false, hex"01");
        assertFalse(pool.isKnownRoot(12345));
        assertTrue(pool.isKnownRoot(pool.root()));
    }

    function test_inputAboveFieldRejected() public {
        uint256 id = _openReal(11);
        ShieldedPool.LeaseArgs memory a = _a(id);
        a.newCommitment = type(uint256).max;
        vm.expectRevert(Errors.InvalidParams.selector);
        pool.setOperator(a, false, hex"01");
    }

    // ---------- withdraw states ----------

    function test_withdrawStates() public {
        uint256 id = _borrowed(100e6);
        ShieldedPool.LeaseArgs memory a = _a(id);
        vm.expectRevert(Errors.ParamsMismatch.selector);
        pool.withdraw(a, 0, 1e6, 0, hex"01"); // stated debt below live
        vm.prank(guardian);
        leases.setFrozen(id, true);
        vm.expectRevert(Errors.HasDebt.selector);
        pool.withdraw(a, 0, 1e6, 100e6, hex"01"); // frozen with debt
        a.leaseId = 99;
        vm.expectRevert(Errors.LeaseRetired.selector);
        pool.withdraw(a, 0, 1e6, 0, hex"01"); // no such Lease
    }

    function test_withdrawWithDebtWhenActive() public {
        uint256 id = _borrowed(100e6);
        uint256 before = usdg.balanceOf(owner);
        pool.withdraw(_a(id), 0, 40e6, 100e6, hex"01");
        assertEq(usdg.balanceOf(owner) - before, 40e6);
    }

    // ---------- reel-in ----------

    function _lapsedRevealed(uint256 borrowAmt) internal returns (uint256 id) {
        id = _borrowed(borrowAmt);
        vm.warp(uint256(leases.deadline(id)) + 1);
        leases.markLapsed(id);
        leases.revealEscape(id, SECRET, VIEW);
    }

    function _reelArgs(uint256 id) internal returns (ShieldedPool.ReelArgs memory r) {
        ++nonce;
        r.leaseId = id;
        r.root = pool.root();
        r.nullifier = nonce;
        r.remainingCommitment = nonce + 1_000_000;
        r.debt = vault.debtOf(id);
        r.priceEpoch = epochs.current();
        r.seizeSlot = 1;
    }

    function test_reelChecks() public {
        uint256 id = _borrowed(200e6);
        vm.warp(uint256(leases.deadline(id)) + 1);
        leases.markLapsed(id);
        ShieldedPool.ReelArgs memory r = _reelArgs(id);
        vm.expectRevert(Errors.EscapeNotRevealed.selector);
        pool.reelIn(r, hex"01");

        leases.revealEscape(id, SECRET, VIEW);
        r = _reelArgs(id);
        r.debt = r.debt - 1;
        vm.expectRevert(Errors.ParamsMismatch.selector);
        pool.reelIn(r, hex"01"); // below live debt
        r.debt = r.debt * 2;
        vm.expectRevert(Errors.ParamsMismatch.selector);
        pool.reelIn(r, hex"01"); // far above live debt
        r = _reelArgs(id);
        r.seize = 1;
        r.minSeize = 2;
        vm.expectRevert(abi.encodeWithSelector(Errors.SeizeTooSmall.selector, 1, 2));
        pool.reelIn(r, hex"01");
    }

    function test_reelStalePriceBlocksSeize() public {
        uint256 id = _lapsedRevealed(200e6);
        vm.warp(block.timestamp + 4 days); // NVDA feed goes stale
        epochs.poke();
        ShieldedPool.ReelArgs memory r = _reelArgs(id);
        r.seize = 1e18;
        vm.expectRevert(abi.encodeWithSelector(Errors.StalePrice.selector, address(nvda)));
        pool.reelIn(r, hex"01");
    }

    function test_reelRepaysAndSeizes() public {
        uint256 id = _lapsedRevealed(200e6);
        nvda.mint(address(pool), 5e18); // the Lease's NVDA held by the pool
        ShieldedPool.ReelArgs memory r = _reelArgs(id);
        uint256 live = r.debt;
        r.usdgFirst = 150e6; // the Lease's own USDG
        r.repayRequested = live - 150e6;
        r.repay = 20e6;
        r.seize = 1e17;
        r.minSeize = 1e17;
        usdg.mint(reeler, 20e6);
        vm.startPrank(reeler);
        usdg.approve(address(pool), 20e6);
        pool.reelIn(r, hex"01");
        vm.stopPrank();
        assertEq(nvda.balanceOf(reeler), 1e17);
        assertApproxEqAbs(vault.debtOf(id), live - 170e6, 2); // partial repay rounds for the vault (I10)
        assertGe(vault.debtOf(id), live - 170e6);
    }

    function test_reelOverpayGoesToOwnerAndEmptiedWritesOff() public {
        uint256 id = _lapsedRevealed(200e6);
        ShieldedPool.ReelArgs memory r = _reelArgs(id);
        r.debt = r.debt + 1; // within the tolerance
        r.usdgFirst = 100e6;
        r.emptied = true; // nothing left: the rest is written off
        uint256 before = usdg.balanceOf(owner);
        pool.reelIn(r, hex"01");
        assertEq(vault.debtOf(id), 0);
        assertEq(usdg.balanceOf(owner), before);

        uint256 id2 = _lapsedRevealedFor(12, 50e6);
        ShieldedPool.ReelArgs memory r2 = _reelArgs(id2);
        r2.usdgFirst = 80e6; // more than the debt
        uint256 owed = r2.debt;
        uint256 b2 = usdg.balanceOf(owner);
        pool.reelIn(r2, hex"01");
        assertEq(usdg.balanceOf(owner) - b2, 80e6 - owed); // the excess goes back to the owner, to the wei
    }

    function _lapsedRevealedFor(uint256 key, uint256 amt) internal returns (uint256 id) {
        id = _openReal(key);
        _tier1(id);
        pool.borrow(_a(id), amt, 0, hex"01");
        vm.warp(uint256(leases.deadline(id)) + 1);
        leases.markLapsed(id);
        leases.revealEscape(id, SECRET, VIEW);
    }

    function test_reelNothingOwedIsNotBadDebt() public {
        uint256 id = _lapsedRevealed(200e6);
        usdg.mint(address(pool), 1e6); // the Lease holds a little more USDG than the interest
        ShieldedPool.ReelArgs memory r = _reelArgs(id);
        r.usdgFirst = r.debt;
        pool.reelIn(r, hex"01");
        ShieldedPool.ReelArgs memory again = _reelArgs(id);
        vm.expectRevert(Errors.NotBadDebt.selector);
        pool.reelIn(again, hex"01");
    }

    // ---------- claim ----------

    function test_claimNeedsSettledBatch() public {
        uint256 root = pool.root(); // read first: expectRevert applies to the next call
        vm.expectRevert(abi.encodeWithSelector(Errors.BatchOpen.selector, uint64(0)));
        pool.claimFill(root, 1, 2, 0, 0, 1, "", hex"01");
    }

    // ---------- admin ----------

    function test_associationRootRules() public {
        vm.expectRevert(Errors.NotGuardian.selector);
        pool.proposeAssociationRoot(5);
        vm.startPrank(guardian);
        vm.expectRevert(Errors.InvalidParams.selector);
        pool.proposeAssociationRoot(0);
        pool.proposeAssociationRoot(5);
        vm.expectRevert(Errors.InvalidParams.selector);
        pool.proposeAssociationRoot(5);
        vm.stopPrank();
    }

    function test_verifierRotationRules() public {
        bytes32 c = pool.FUND();
        vm.expectRevert(Errors.NotAdmin.selector);
        pool.proposeVerifier(c, verifier);
        vm.prank(admin);
        vm.expectRevert(Errors.InvalidParams.selector);
        pool.proposeVerifier(c, IVerifier(makeAddr("eoa")));
        vm.expectRevert(Errors.InvalidParams.selector);
        pool.activateVerifier(c); // nothing pending
        vm.prank(admin);
        pool.proposeVerifier(c, verifier);
        vm.expectRevert(Errors.InvalidParams.selector);
        pool.activateVerifier(c); // too early
    }

    function test_shieldDepositInputs() public {
        vm.expectRevert(Errors.InvalidParams.selector);
        pool.shieldDeposit(0, 1, 2, "");
        vm.expectRevert(Errors.InvalidParams.selector);
        pool.shieldDeposit(1, 0, 2, "");
    }

    function test_constructorChecks() public {
        NoteTree other = new NoteTree(address(1), hasher);
        bytes32[] memory ids = new bytes32[](1);
        IVerifier[] memory vs = new IVerifier[](0);
        ShieldedPool.Deps memory d =
            ShieldedPool.Deps(config, risk, credit, vault, epochs, leases, lantern, settler, other, 300);
        vm.expectRevert(Errors.InvalidParams.selector);
        new ShieldedPool(d, ids, vs); // tree bound to another pool

        address next = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        d.tree = new NoteTree(next, hasher);
        vm.expectRevert(Errors.InvalidParams.selector);
        new ShieldedPool(d, ids, vs); // lengths differ
    }

    function test_noteTreeOnlyPool() public {
        vm.expectRevert(NoteTree.NotPool.selector);
        tree.insert(1);
    }
}

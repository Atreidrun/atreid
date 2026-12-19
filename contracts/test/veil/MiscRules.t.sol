// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {VeilBase} from "./VeilBase.t.sol";
import {ShieldedPool} from "../../src/veil/ShieldedPool.sol";
import {AnchorVault} from "../../src/AnchorVault.sol";
import {AtreidConfig} from "../../src/AtreidConfig.sol";
import {MarketCalendar} from "../../src/MarketCalendar.sol";
import {PriceEpochs} from "../../src/veil/PriceEpochs.sol";
import {BatchSettler} from "../../src/veil/BatchSettler.sol";
import {MerkleTree} from "../../src/libraries/MerkleTree.sol";
import {Poseidon2} from "../../src/libraries/Poseidon2.sol";
import {IPoseidon2} from "poseidon2-evm/IPoseidon2.sol";
import {Errors} from "../../src/libraries/Errors.sol";

contract TreeHarness {
    using MerkleTree for MerkleTree.Tree;

    MerkleTree.Tree t;
    IPoseidon2 h;

    constructor(IPoseidon2 h_) {
        h = h_;
        t.init(h_);
    }

    function insert(uint256 x) external returns (uint256 i, uint256 r) {
        return t.insert(h, x);
    }

    function known(uint256 r) external view returns (bool) {
        return t.isKnownRoot(r);
    }

    function fill(uint256 n) external {
        t.nextIndex = n;
    }
}

/// Remaining admin and edge paths: vault settings and views, calendar, epochs, config, Insurance
/// Fund, Merkle tree, and pool and settler branches.
contract MiscRulesTest is VeilBase {
    address keeper = makeAddr("keeper");

    function _rate() internal pure returns (AnchorVault.RateModel memory) {
        return AnchorVault.RateModel(0.02e18, 0.08e18, 1e18, 0.8e18);
    }

    // ---------- AnchorVault ----------

    function test_vaultAdminSettings() public {
        vm.expectRevert(Errors.NotAdmin.selector);
        vault.setReserveFactor(500);
        vm.expectRevert(Errors.NotAdmin.selector);
        vault.setRateModel(_rate());
        vm.expectRevert(Errors.NotAdmin.selector);
        vault.setDepositCap(1);
        vm.expectRevert(Errors.NotAdmin.selector);
        vault.setPerLenderCap(1);
        vm.startPrank(admin);
        vm.expectRevert(Errors.InvalidParams.selector);
        vault.setReserveFactor(3001);
        vault.setReserveFactor(500);
        AnchorVault.RateModel memory r = _rate();
        r.kinkWad = 0;
        vm.expectRevert(Errors.InvalidParams.selector);
        vault.setRateModel(r);
        r = _rate();
        r.slope2Wad = 10e18; // max rate above 200%
        vm.expectRevert(Errors.InvalidParams.selector);
        vault.setRateModel(r);
        vault.setRateModel(_rate());
        vault.setDepositCap(3_000e6);
        vault.setPerLenderCap(10_000e6);
        vm.stopPrank();
        assertEq(vault.reserveFactorBps(), 500);
        // Room under the cap is now smaller than the per lender cap.
        assertEq(vault.maxDeposit(lender), 3_000e6 - vault.totalAssets());
        vm.prank(admin);
        vault.setDepositCap(1_000e6); // below what is already in
        assertEq(vault.maxDeposit(lender), 0);
        assertEq(vault.maxMint(lender), 0);
    }

    function test_vaultConstructorReserveCap() public {
        AnchorVault.Init memory i = AnchorVault.Init(config, credit, address(pool), address(fund), _rate(), 3001, 1, 1);
        vm.expectRevert(Errors.InvalidParams.selector);
        new AnchorVault(IERC20(address(usdg)), i);
    }

    function test_vaultViewsAndMint() public {
        vm.prank(address(pool));
        credit.proposeTierFromProof(1, 1, 0);
        _open();
        vm.warp(block.timestamp + credit.tierDelay());
        credit.applyTier(1);
        vm.prank(address(pool));
        vault.borrow(1, 400e6);
        assertEq(vault.utilizationWad(), uint256(400e6) * 1e18 / 2_000e6);
        assertEq(vault.currentIndex(1), vault.tierIndexRay(1)); // no time passed
        vm.warp(block.timestamp + 30 days);
        assertGt(vault.currentIndex(1), vault.tierIndexRay(1));
        assertGt(vault.baseRateWad(), 0.02e18);

        vm.startPrank(lender);
        uint256 shares = vault.previewMint(1e6) > 0 ? 1e12 : 0;
        vault.mint(shares, lender);
        vm.stopPrank();
    }

    function test_vaultPausedBorrowAndWriteOff() public {
        vm.prank(guardian);
        config.pause(1);
        vm.prank(address(pool));
        vm.expectRevert(abi.encodeWithSelector(Errors.Paused.selector, 1));
        vault.borrow(1, 1);
        vm.prank(address(pool));
        vm.expectRevert(Errors.NotBadDebt.selector);
        vault.writeOff(1);
    }

    function test_writeOffFullyCoveredByFund() public {
        vm.prank(address(pool));
        credit.proposeTierFromProof(1, 1, 0);
        _open();
        vm.warp(block.timestamp + credit.tierDelay());
        credit.applyTier(1);
        vm.prank(address(pool));
        vault.borrow(1, 100e6);
        usdg.mint(address(fund), 500e6);
        uint256 before = vault.totalAssets();
        vm.prank(address(pool));
        vault.writeOff(1);
        assertEq(usdg.balanceOf(address(fund)), 500e6 - 100e6);
        assertEq(vault.totalAssets(), before); // lenders lose nothing
    }

    // ---------- MarketCalendar ----------

    function test_calendarRules() public {
        MarketCalendar.Window[] memory ws = new MarketCalendar.Window[](1);
        uint64 t = uint64(block.timestamp);
        ws[0] = MarketCalendar.Window(t + 2 hours, t + 8 hours);
        vm.expectRevert(Errors.NotCalendar.selector);
        calendar.addWindows(ws);
        bytes32 role = config.CALENDAR_ROLE();
        vm.prank(admin);
        config.grantRole(role, keeper);
        vm.startPrank(keeper);
        calendar.addWindows(ws);
        ws[0] = MarketCalendar.Window(t + 7 hours, t + 12 hours); // overlaps the last one
        vm.expectRevert(Errors.CalendarOrder.selector);
        calendar.addWindows(ws);
        ws[0] = MarketCalendar.Window(t + 26 hours, t + 32 hours);
        calendar.addWindows(ws);
        vm.stopPrank();
        assertEq(calendar.windowCount(), 2);

        vm.expectRevert(Errors.NotAdmin.selector);
        calendar.setPreCloseSeconds(3600);
        vm.startPrank(admin);
        vm.expectRevert(Errors.InvalidParams.selector);
        calendar.setPreCloseSeconds(600);
        calendar.setPreCloseSeconds(3600);
        vm.stopPrank();
        assertEq(calendar.preCloseSeconds(), 3600);
    }

    function test_emergencyCloseWithoutWindows() public {
        vm.expectRevert(Errors.NotGuardian.selector);
        calendar.setEmergencyClosed(true);
        vm.prank(guardian);
        calendar.setEmergencyClosed(true);
        MarketCalendar.Session memory s = calendar.currentSession();
        assertEq(s.closedSince, uint64(block.timestamp));
        assertTrue(s.calendarStale);
        vm.expectRevert(Errors.NotAdmin.selector);
        vm.prank(guardian);
        calendar.setEmergencyClosed(false);
        vm.prank(admin);
        calendar.setEmergencyClosed(false);
    }

    // ---------- PriceEpochs ----------

    function test_epochsRules() public {
        vm.expectRevert(Errors.InvalidParams.selector);
        new PriceEpochs(oracle, risk, calendar, 0);
        vm.expectRevert(Errors.InvalidParams.selector);
        new PriceEpochs(oracle, risk, calendar, 10_000);
        uint256 c = epochs.count();
        assertFalse(epochs.wouldOpen());
        // A move under epochMoveBps (3%) keeps the epoch; a move of 3% or more opens a new one.
        nvdaFeed.set(185e8, block.timestamp); // +2.8%
        assertFalse(epochs.wouldOpen());
        assertFalse(epochs.poke());
        assertEq(epochs.count(), c);
        nvdaFeed.set(1854e7, block.timestamp); // +3.0%
        assertTrue(epochs.wouldOpen());
        assertTrue(epochs.poke());
        assertEq(epochs.count(), c + 1);
        assertFalse(epochs.poke());
    }

    function test_epochOpensOnSessionChange() public {
        bytes32 role = config.CALENDAR_ROLE();
        vm.prank(admin);
        config.grantRole(role, keeper);
        MarketCalendar.Window[] memory ws = new MarketCalendar.Window[](1);
        uint64 open = uint64(block.timestamp + 2 hours);
        ws[0] = MarketCalendar.Window(open, open + 6 hours);
        vm.prank(keeper);
        calendar.addWindows(ws);
        epochs.poke(); // record the session as it is now
        uint256 c = epochs.count();
        assertFalse(epochs.wouldOpen());
        vm.warp(open + 1); // the market opens: same prices, new session
        nvdaFeed.set(180e8, block.timestamp);
        assertTrue(epochs.wouldOpen());
        assertTrue(epochs.poke());
        assertEq(epochs.count(), c + 1);
        assertFalse(epochs.poke());
    }

    // ---------- AtreidConfig ----------

    function test_configRules() public {
        vm.expectRevert(Errors.InvalidParams.selector);
        new AtreidConfig(address(0));
        vm.startPrank(admin);
        config.pause(2);
        assertTrue(config.pausedDeposits());
        vm.expectRevert(Errors.InvalidParams.selector);
        config.pause(9);
        vm.stopPrank();
        assertEq(vault.maxDeposit(lender), 0);
    }

    // ---------- InsuranceFund ----------

    function test_fundPaysWhatItHas() public {
        usdg.mint(address(fund), 30e6);
        vm.expectRevert(Errors.NotPool.selector);
        fund.cover(1);
        vm.prank(address(vault));
        assertEq(fund.cover(100e6), 30e6);
        vm.prank(address(vault));
        assertEq(fund.cover(100e6), 0);
    }

    // ---------- MerkleTree ----------

    function test_treeEdges() public {
        TreeHarness h = new TreeHarness(hasher);
        assertFalse(h.known(0));
        assertFalse(h.known(123));
        (, uint256 r) = h.insert(5);
        assertTrue(h.known(r));
        h.fill(uint256(1) << 32);
        vm.expectRevert(MerkleTree.TreeFull.selector);
        h.insert(6);
    }

    function test_rootHistoryBoundary() public {
        TreeHarness h = new TreeHarness(hasher);
        (, uint256 first) = h.insert(1);
        for (uint256 i; i < 99; ++i) {
            h.insert(i + 2);
        }
        assertTrue(h.known(first)); // 99 newer roots: still one of the last 100
        h.insert(1000);
        assertFalse(h.known(first)); // the 100th newer root pushes it out (the ring slot is overwritten)
    }

    function test_poseidonHash2MatchesSponge() public pure {
        uint256[] memory a = new uint256[](2);
        (a[0], a[1]) = (1, 2);
        assertEq(Poseidon2.hash2(1, 2), Poseidon2.hash(a));
    }

    // ---------- pool and settler branches ----------

    function test_claimFailedAndSellSide() public {
        _open();
        _fund(1_000e6, 7, 2000);
        nvda.mint(address(pool), 5e18);
        router.setRate(100, 1e12); // swaps fail against the oracle
        uint64 b = settler.currentBatch();
        ShieldedPool.TradeArgs memory t;
        t.root = pool.root();
        t.nullifier = 9;
        t.pendingCommitment = 3000;
        t.slotIn = 1;
        t.slotOut = 0;
        t.amountIn = 1e18;
        t.minOut = 170e6;
        t.batchId = b;
        t.priceEpoch = epochs.current();
        pool.trade(t, hex"01");
        vm.warp(block.timestamp + 60);
        settler.settle(b);
        assertTrue(settler.result(b, 1).failed);
        uint256 root = pool.root();
        pool.claimFill(root, 10, 4000, b, 1, 0, "", hex"01"); // refund path, asset to USDG
        assertEq(pool.leafCount(), 4);
    }

    function test_netBuySwapFailure() public {
        _open();
        _fund(1_000e6, 7, 2000);
        router.setRate(1e12, 400); // far below the oracle: the buy swap fails
        nvda.mint(address(router), 10e18);
        uint64 b = settler.currentBatch();
        ShieldedPool.TradeArgs memory t;
        t.root = pool.root();
        t.nullifier = 9;
        t.pendingCommitment = 3000;
        t.slotOut = 1;
        t.amountIn = 180e6;
        t.minOut = 0.98e18;
        t.batchId = b;
        t.priceEpoch = epochs.current();
        uint256 before = usdg.balanceOf(address(pool));
        pool.trade(t, hex"01");
        vm.warp(block.timestamp + 60);
        settler.settle(b);
        assertTrue(settler.result(b, 1).failed);
        assertEq(usdg.balanceOf(address(pool)), before);
    }
}

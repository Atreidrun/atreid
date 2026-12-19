// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {VeilBase} from "./VeilBase.t.sol";
import {ShieldedPool} from "../../src/veil/ShieldedPool.sol";
import {BatchSettler} from "../../src/veil/BatchSettler.sol";
import {Errors} from "../../src/libraries/Errors.sol";
import {MockERC20} from "../mocks/Mocks.sol";

/// Batch netting: net sells, failures (stale price, slippage, clearing below a trader's minOut),
/// tokens never staying in the settler, and the adapter's pair and fee checks.
contract SettlementTest is VeilBase {
    uint256 n = 500;

    function setUp() public override {
        super.setUp();
        _open();
        _fund(3_000e6, 7, 2000);
        nvda.mint(address(pool), 10e18); // NVDA held in notes
        nvda.mint(address(router), 100e18);
        usdg.mint(address(router), 100_000e6);
        router.setRate(180, 1e12); // NVDA -> USDG at 180
    }

    function _trade(uint8 slotIn, uint8 slotOut, uint256 amountIn, uint256 minOut) internal returns (uint64 b) {
        ++n;
        b = settler.currentBatch();
        ShieldedPool.TradeArgs memory t;
        t.root = pool.root();
        t.nullifier = n;
        t.pendingCommitment = n + 10_000;
        t.slotIn = slotIn;
        t.slotOut = slotOut;
        t.amountIn = amountIn;
        t.minOut = minOut;
        t.batchId = b;
        t.priceEpoch = epochs.current();
        pool.trade(t, hex"01");
    }

    function _settle(uint64 b) internal returns (BatchSettler.Result memory) {
        vm.warp(block.timestamp + 60);
        settler.settle(b);
        return settler.result(b, 1);
    }

    function test_netSellSwapsResidual() public {
        _trade(1, 0, 2e18, 350e6); // sell 2 NVDA
        uint64 b = _trade(0, 1, 180e6, 0.98e18); // buy 1 NVDA: matched internally
        uint256 usdgBefore = usdg.balanceOf(address(pool));
        BatchSettler.Result memory r = _settle(b);
        assertTrue(r.settled);
        assertFalse(r.failed);
        assertEq(r.buyClearingWad, uint256(1e18) * 1e18 / 180e6); // buyers at the oracle price
        assertEq(usdg.balanceOf(address(pool)) - usdgBefore, 180e6); // 1 NVDA sold on the pool
        assertEq(nvda.balanceOf(address(settler)), 0);
        assertEq(usdg.balanceOf(address(settler)), 0);
    }

    function test_pureSell() public {
        uint64 b = _trade(1, 0, 1e18, 175e6);
        BatchSettler.Result memory r = _settle(b);
        assertFalse(r.failed);
        assertEq(r.sellClearingWad, uint256(180e6) * 1e18 / 1e18);
    }

    function test_swapFailureFailsAssetAndReturnsTokens() public {
        router.setRate(100, 1e12); // pool price far below the oracle
        uint64 b = _trade(1, 0, 1e18, 175e6);
        uint256 before = nvda.balanceOf(address(pool));
        BatchSettler.Result memory r = _settle(b);
        assertTrue(r.failed);
        assertEq(nvda.balanceOf(address(pool)), before); // the NVDA came back
        assertEq(nvda.balanceOf(address(settler)), 0);
    }

    function test_clearingBelowBuyerMinFails() public {
        _trade(1, 0, 2e18, 350e6);
        uint64 b = _trade(0, 1, 180e6, 1.01e18); // wants more than the oracle gives
        BatchSettler.Result memory r = _settle(b);
        assertTrue(r.failed);
    }

    function test_clearingBelowSellerMinFails() public {
        _trade(0, 1, 360e6, 1.9e18);
        uint64 b = _trade(1, 0, 1e18, 181e6); // wants more than the oracle gives
        BatchSettler.Result memory r = _settle(b);
        assertTrue(r.failed);
    }

    function test_stalePriceAtSettleFails() public {
        uint64 b = _trade(1, 0, 1e18, 175e6);
        vm.warp(block.timestamp + 4 days);
        settler.settle(b);
        assertTrue(settler.result(b, 1).failed);
    }

    function test_settleOnceAndRecordRules() public {
        uint64 b = _trade(1, 0, 1e18, 175e6);
        _settle(b);
        vm.expectRevert(abi.encodeWithSelector(Errors.BatchClosed.selector, b));
        settler.settle(b);

        vm.expectRevert(Errors.NotPool.selector);
        settler.record(b, 0, 1, 1, 1);
        uint64 cur = settler.currentBatch();
        vm.startPrank(address(pool));
        vm.expectRevert(abi.encodeWithSelector(Errors.BatchClosed.selector, cur - 1));
        settler.record(cur - 1, 0, 1, 1, 1);
        vm.expectRevert(Errors.InvalidParams.selector);
        settler.record(cur, 1, 1, 1, 1); // asset to asset
        vm.expectRevert(Errors.InvalidParams.selector);
        settler.record(cur, 0, 0, 1, 1); // USDG to USDG
        vm.stopPrank();
    }

    function test_staleSellRecordReverts() public {
        vm.warp(block.timestamp + 4 days);
        epochs.poke();
        uint64 cur = settler.currentBatch();
        vm.prank(address(pool));
        vm.expectRevert(abi.encodeWithSelector(Errors.StalePrice.selector, address(nvda)));
        settler.record(cur, 1, 0, 1e18, 1);
    }

    function test_emptyBatchSettles() public {
        uint64 b = settler.currentBatch();
        vm.warp(block.timestamp + 60);
        settler.settle(b);
        assertFalse(settler.result(b, 1).settled);
    }

    function test_constructorNeedsBatchLength() public {
        vm.expectRevert(Errors.InvalidParams.selector);
        new BatchSettler(risk, oracle, adapter, address(pool), 0, 1);
    }

    // ---------- adapter ----------

    function test_adapterChecks() public {
        vm.expectRevert(Errors.NotSettler.selector);
        adapter.swapExactIn(address(usdg), address(nvda), 3000, 1, 0, address(this));

        MockERC20 other = new MockERC20("O", "O", 18);
        vm.startPrank(address(settler));
        vm.expectRevert(abi.encodeWithSelector(Errors.PairNotAllowed.selector, address(nvda), address(other)));
        adapter.swapExactIn(address(nvda), address(other), 3000, 1, 0, address(this));
        vm.expectRevert(abi.encodeWithSelector(Errors.AssetNotListed.selector, address(other)));
        adapter.swapExactIn(address(usdg), address(other), 3000, 1, 0, address(this));
        vm.expectRevert(abi.encodeWithSelector(Errors.PairNotAllowed.selector, address(usdg), address(nvda)));
        adapter.swapExactIn(address(usdg), address(nvda), 500, 1, 0, address(this)); // wrong fee tier
        vm.stopPrank();
    }

    function test_adapterSellAndSlippageGuard() public {
        nvda.mint(address(settler), 2e18);
        vm.startPrank(address(settler));
        nvda.approve(address(adapter), 2e18);
        uint256 out = adapter.swapExactIn(address(nvda), address(usdg), 3000, 1e18, 170e6, address(this));
        assertEq(out, 180e6);
        vm.stopPrank();
    }
}

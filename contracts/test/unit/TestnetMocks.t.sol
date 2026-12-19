// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {MockStockToken, MockPriceFeed, MockSwapRouter02} from "../../script/TestnetMocks.sol";
import {UniswapV3Adapter, ISwapRouter} from "../../src/adapters/UniswapV3Adapter.sol";
import {RiskEngine} from "../../src/RiskEngine.sol";
import {AtreidConfig} from "../../src/AtreidConfig.sol";
import {MarketCalendar} from "../../src/MarketCalendar.sol";
import {MockERC20} from "../mocks/Mocks.sol";

/// The testnet MOCK_ contracts work with the real adapter through the SwapRouter02 struct, and only
/// their owner can mint or move prices.
contract TestnetMocksTest is Test {
    address keeper = makeAddr("keeper");
    address settler = makeAddr("settler");
    MockERC20 usdg = new MockERC20("Global Dollar", "USDG", 6);
    MockStockToken stock;
    MockPriceFeed feed;
    MockSwapRouter02 router;
    UniswapV3Adapter adapter;

    function setUp() public {
        address admin = makeAddr("admin");
        AtreidConfig config = new AtreidConfig(admin);
        MarketCalendar cal = new MarketCalendar(config);
        RiskEngine risk = new RiskEngine(
            config, cal, address(usdg), RiskEngine.GlobalParams(3000, 100, 5000, 1.05e18, 10e18, 7200, 2000)
        );
        stock = new MockStockToken("NVDA", address(this));
        feed = new MockPriceFeed("NVDA", 180e8, keeper);
        router = new MockSwapRouter02(address(usdg), address(this));
        stock.setMinter(address(router));
        router.setFeed(address(stock), feed);
        vm.prank(admin);
        risk.listAsset(address(stock), RiskEngine.AssetParams(true, 0, 0, 5000, 3500, 6500, 5000, 800, 3000, 2500e18));
        adapter = new UniswapV3Adapter(ISwapRouter(address(router)), risk, settler);
        usdg.mint(address(router), 10_000e6);
    }

    function test_namesAreMarked() public view {
        assertEq(stock.symbol(), "MOCK_NVDA");
        assertEq(feed.description(), "MOCK_NVDA / USD");
    }

    function test_buyAndSellThroughAdapter() public {
        usdg.mint(settler, 180e6);
        vm.startPrank(settler);
        usdg.approve(address(adapter), 180e6);
        uint256 got = adapter.swapExactIn(address(usdg), address(stock), 3000, 180e6, 0.99e18, settler);
        assertEq(got, 1e18 * 9970 / 10_000);
        stock.approve(address(adapter), got);
        uint256 back = adapter.swapExactIn(address(stock), address(usdg), 3000, got, 1, settler);
        vm.stopPrank();
        assertApproxEqAbs(back, uint256(180e6) * 9970 / 10_000 * 9970 / 10_000, 1);
    }

    function test_onlyOwnerControls() public {
        vm.expectRevert("not owner");
        feed.setAnswer(1);
        vm.prank(keeper);
        feed.setAnswer(200e8);
        assertEq(feed.answer(), 200e8);
        vm.prank(keeper);
        vm.expectRevert("not minter");
        stock.mint(keeper, 1);
        vm.prank(keeper);
        vm.expectRevert("not owner");
        router.setSpread(0);
    }
}

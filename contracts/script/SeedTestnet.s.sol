// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {MockStockToken, MockPriceFeed, MockSwapRouter02} from "./TestnetMocks.sol";

/// docs/13 section 3 step 1. Testnet only. Stock Tokens, Chainlink feeds and Uniswap do not exist on
/// Robinhood Chain testnet, so this deploys MOCK_ tokens, owner controlled MOCK_ feeds and a MOCK_
/// SwapRouter02, all owned by the keeper key. USDG is the real Paxos testnet USDG (env USDG).
/// Prints addresses for deployments/config/46630.json. Recorded in DECISIONS.md. Refuses mainnet.
contract SeedTestnet is Script {
    function run() external {
        require(block.chainid == 46630, "testnet only");
        uint256 pk = vm.envUint("DEPLOYER_PK");
        address keeper = vm.envAddress("KEEPER_ADDRESS");
        address usdg = vm.envAddress("USDG");
        string[3] memory tickers = ["NVDA", "TSLA", "AAPL"];
        int256[3] memory prices = [int256(180_00e6), 340_00e6, 235_00e6];
        vm.startBroadcast(pk);
        MockSwapRouter02 router = new MockSwapRouter02(usdg, vm.addr(pk));
        console.log("MOCK_ROUTER", address(router));
        for (uint256 i; i < tickers.length; ++i) {
            MockStockToken t = new MockStockToken(tickers[i], vm.addr(pk));
            MockPriceFeed f = new MockPriceFeed(tickers[i], prices[i], keeper);
            t.setMinter(address(router));
            router.setFeed(address(t), f);
            console.log(string.concat("MOCK_", tickers[i]), address(t), address(f));
        }
        vm.stopBroadcast();
    }
}

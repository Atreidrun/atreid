// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AtreidConfig} from "../../src/AtreidConfig.sol";
import {MarketCalendar} from "../../src/MarketCalendar.sol";
import {OracleRouter} from "../../src/OracleRouter.sol";
import {CreditRegistry} from "../../src/CreditRegistry.sol";
import {RiskEngine} from "../../src/RiskEngine.sol";
import {AnchorVault} from "../../src/AnchorVault.sol";
import {InsuranceFund} from "../../src/InsuranceFund.sol";
import {MockERC20, MockAggregator} from "../mocks/Mocks.sol";

/// Shared fixture. `pool` stands in for ShieldedPool, which is tested in test/veil.
abstract contract Base is Test {
    address admin = makeAddr("admin");
    address guardian = makeAddr("guardian");
    address calendarKeeper = makeAddr("calendarKeeper");
    address pool = makeAddr("pool");
    address lender = makeAddr("lender");

    AtreidConfig config;
    MarketCalendar calendar;
    OracleRouter oracle;
    CreditRegistry registry;
    RiskEngine risk;
    AnchorVault vault;
    InsuranceFund fund;
    MockERC20 usdg;
    MockERC20 nvda;
    MockAggregator nvdaFeed;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        usdg = new MockERC20("Global Dollar", "USDG", 6);
        nvda = new MockERC20("MOCK_NVDA", "NVDA", 18);
        nvdaFeed = new MockAggregator(8, "NVDA / USD", 180e8);

        config = new AtreidConfig(admin);
        vm.startPrank(admin);
        config.grantRole(config.GUARDIAN_ROLE(), guardian);
        config.grantRole(config.CALENDAR_ROLE(), calendarKeeper);
        vm.stopPrank();

        calendar = new MarketCalendar(config);
        oracle = new OracleRouter(config, calendar, address(usdg));
        registry = new CreditRegistry(config, pool, makeAddr("leaseRegistry"));
        risk = new RiskEngine(
            config,
            calendar,
            address(usdg),
            RiskEngine.GlobalParams({
                minEquityBps: 3000,
                maxSlippageBps: 100,
                closeFactorBps: 5000,
                fullCloseTensionWad: 1.05e18,
                dustUsd: 10e18,
                liquidationGraceSeconds: 7200,
                staleHaircutBps: 2000
            })
        );

        address vaultAddr = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        fund = new InsuranceFund(IERC20(address(usdg)), vaultAddr);
        vault = new AnchorVault(
            IERC20(address(usdg)),
            AnchorVault.Init({
                config: config,
                registry: registry,
                shieldedPool: pool,
                insuranceFund: address(fund),
                rate: AnchorVault.RateModel({baseWad: 0.02e18, slope1Wad: 0.08e18, slope2Wad: 1e18, kinkWad: 0.8e18}),
                reserveFactorBps: 1000,
                depositCap: 1_000_000e6,
                perLenderCap: 100_000e6
            })
        );
        assertEq(address(vault), vaultAddr);

        vm.startPrank(admin);
        registry.setTier(1, CreditRegistry.TierConfig(1_000e6, 400));
        registry.setTier(2, CreditRegistry.TierConfig(5_000e6, 250));
        registry.setTier(3, CreditRegistry.TierConfig(25_000e6, 150));
        registry.setMaxReachableTier(3);
        vm.stopPrank();

        vm.prank(pool);
        usdg.approve(address(vault), type(uint256).max);
    }

    function _lend(uint256 amt) internal {
        usdg.mint(lender, amt);
        vm.startPrank(lender);
        usdg.approve(address(vault), amt);
        vault.deposit(amt, lender);
        vm.stopPrank();
    }

    function _setTier(uint256 leaseId, uint8 tier) internal {
        for (uint8 t = registry.tierOf(leaseId) + 1; t <= tier; ++t) {
            vm.warp(block.timestamp + registry.minTimeInTier(t - 1));
            vm.prank(pool);
            registry.proposeTierFromProof(leaseId, t, 0);
            vm.warp(block.timestamp + registry.tierDelay());
            registry.applyTier(leaseId);
        }
    }
}

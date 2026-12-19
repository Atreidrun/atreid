// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {VeilBase} from "../veil/VeilBase.t.sol";
import {DeployAddonsMainnet} from "../../script/DeployAddonsMainnet.s.sol";
import {ReserveStrategy} from "../../src/addons/ReserveStrategy.sol";
import {TideHedge} from "../../src/addons/TideHedge.sol";
import {MockERC20} from "../mocks/Mocks.sol";

/// DeployAddonsMainnet (decision 2026-12-14): runs on chain 4663 only, wires every add-on to one core
/// deployment with the mainnet caps, and check() catches any add-on wired elsewhere.
contract DeployAddonsMainnetTest is VeilBase {
    bytes constant ONLY_MAINNET = bytes("DeployAddonsMainnet: mainnet 4663 only");
    address constant KEEPER = address(0xBEEF);

    function _core() internal view returns (DeployAddonsMainnet.Core memory c) {
        c.vault = vault;
        c.config = config;
        c.leases = leases;
        c.credit = credit;
        c.oracle = oracle;
        c.insuranceFund = address(fund);
        c.keeper = KEEPER;
        c.hedgeAssets = new address[](1);
        c.hedgeAssets[0] = address(nvda);
    }

    function test_refusesOtherChains() public {
        DeployAddonsMainnet s = new DeployAddonsMainnet();
        vm.chainId(46630);
        vm.expectRevert(ONLY_MAINNET);
        s.run();
        DeployAddonsMainnet.Core memory c = _core();
        vm.expectRevert(ONLY_MAINNET);
        s.deploy(c);
        vm.expectRevert(ONLY_MAINNET);
        s.readCore();
    }

    function test_deploysEveryAddOnWithMainnetCaps() public {
        vm.chainId(4663);
        DeployAddonsMainnet s = new DeployAddonsMainnet();
        DeployAddonsMainnet.Core memory c = _core();
        DeployAddonsMainnet.Out memory o = s.deploy(c);
        s.check(c, o);
        assertEq(o.riggers.reporter(), KEEPER);
        assertEq(o.bonds.maxFace(), 1_000e6);
        assertEq(o.knot.maxLine(), 1_000e6);
        assertEq(o.router.cap(), 2_500e6);
        assertEq(address(o.router.strategy()), address(o.strategy));
        assertEq(o.strategy.name(), "Atreid Reserve Strategy");
        assertEq(o.strategy.symbol(), "aRSV");
        assertEq(o.hedge.maxLeverage(), 3);
        assertEq(o.hedge.lpCap(), 2_500e6);
        assertEq(o.stake.maxStakePerMember(), 1_000e6);
        assertEq(o.equity.maxRaise(), 1_000e6);
        assertEq(o.equity.minTier(), 1);
        // Never above the core caps of docs/18 section 13.
        assertLe(s.ROUTER_CAP(), vault.perLenderCap());
        assertLe(s.SENIOR_CAP() + s.JUNIOR_CAP(), vault.depositCap());
        assertLe(o.hedge.lpCap(), vault.perLenderCap());
    }

    function test_checkCatchesAnAddOnWiredElsewhere() public {
        vm.chainId(4663);
        DeployAddonsMainnet s = new DeployAddonsMainnet();
        DeployAddonsMainnet.Core memory c = _core();
        DeployAddonsMainnet.Out memory o = s.deploy(c);
        // A reserve strategy that is not the router's.
        o.strategy = new ReserveStrategy(usdg, 0.04e18);
        vm.expectRevert(bytes("DeployAddonsMainnet: router.strategy"));
        s.check(c, o);
        // A different loss reporter.
        o = s.deploy(c);
        c.keeper = address(0xD00D);
        vm.expectRevert(bytes("DeployAddonsMainnet: riggers.reporter"));
        s.check(c, o);
    }

    function test_needsPricedHedgeAssetsAndAKeeper() public {
        vm.chainId(4663);
        DeployAddonsMainnet s = new DeployAddonsMainnet();
        DeployAddonsMainnet.Core memory c = _core();
        c.hedgeAssets[0] = address(new MockERC20("NOFEED", "NOFEED", 18));
        vm.expectRevert();
        s.deploy(c);
        c = _core();
        c.keeper = address(0);
        vm.expectRevert(bytes("DeployAddonsMainnet: no keeper"));
        s.deploy(c);
    }

    function test_hedgeAssetsComeFromTheMainnetConfig() public {
        DeployAddonsMainnet s = new DeployAddonsMainnet();
        string memory cfg = vm.readFile(string.concat(vm.projectRoot(), "/../deployments/config/4663.json"));
        address[] memory h = s.resolveHedge(cfg);
        assertEq(h.length, 8);
        assertLe(h.length, s.hedgeTickers().length);
        // NVDA is the first configured asset and the first hedge ticker.
        assertEq(h[0], vm.parseJsonAddress(cfg, ".assets[0].token"));
        for (uint256 i; i < h.length; ++i) {
            for (uint256 j = i + 1; j < h.length; ++j) {
                assertTrue(h[i] != h[j]);
            }
        }
        // A config without one of the tickers is refused.
        vm.expectRevert(bytes("DeployAddonsMainnet: not listed: NVDA"));
        s.resolveHedge('{"assets":[{"ticker":"TSLA","token":"0x0000000000000000000000000000000000000001"}]}');
    }

    function test_hedgeParamsPassTheContractChecks() public {
        TideHedge.Params memory p = (new DeployAddonsMainnet()).hedgeParams();
        assertLe(p.maxLeverage, 10);
        assertLt(uint256(p.maintBps) * p.maxLeverage, 10_000);
        assertLe(p.liqFeeBps, p.maintBps);
    }
}

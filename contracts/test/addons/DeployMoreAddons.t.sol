// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {VeilBase} from "../veil/VeilBase.t.sol";
import {DeployMoreAddons} from "../../script/DeployMoreAddons.s.sol";
import {MockERC20} from "../mocks/Mocks.sol";

/// DeployMoreAddons runs on testnet 46630 only and wires every add-on to one core deployment.
contract DeployMoreAddonsTest is VeilBase {
    bytes constant ONLY_TESTNET = bytes("DeployMoreAddons: testnet 46630 only");

    function _core() internal returns (DeployMoreAddons.Core memory c) {
        c.vault = vault;
        c.config = config;
        c.leases = leases;
        c.credit = credit;
        c.oracle = oracle;
        c.assets = new address[](2);
        c.assets[0] = address(new MockERC20("NOFEED", "NOFEED", 18)); // no feed in the oracle: skipped
        c.assets[1] = address(nvda);
    }

    function test_refusesOtherChains() public {
        DeployMoreAddons s = new DeployMoreAddons();
        vm.expectRevert(ONLY_TESTNET);
        s.run();
        vm.chainId(4663);
        vm.expectRevert(ONLY_TESTNET);
        s.readCore();
        DeployMoreAddons.Core memory c = _core();
        vm.expectRevert(ONLY_TESTNET);
        s.deploy(c);
    }

    function test_readsTestnetFiles() public {
        vm.chainId(46630);
        DeployMoreAddons s = new DeployMoreAddons();
        DeployMoreAddons.Core memory c = s.readCore();
        assertTrue(address(c.vault) != address(0));
        assertTrue(address(c.credit) != address(0));
        assertTrue(address(c.oracle) != address(0));
        assertGe(c.assets.length, 3);
    }

    function test_deploysEveryAddOnWiredToOneCore() public {
        vm.chainId(46630);
        DeployMoreAddons s = new DeployMoreAddons();
        DeployMoreAddons.Out memory o = s.deploy(_core());
        assertEq(address(o.bonds.leases()), address(leases));
        assertEq(o.bonds.minIssuerTier(), 1);
        assertEq(o.bonds.collateralBps(), 2000);
        assertEq(address(o.knot.vault()), address(vault));
        assertEq(o.knot.maxLine(), 2_000e6);
        assertEq(address(o.router.strategy()), address(o.strategy));
        assertEq(o.router.cap(), 5_000e6);
        assertEq(o.strategy.rateWad(), 0.04e18);
        address[] memory hedged = o.hedge.assets();
        assertEq(hedged.length, 1);
        assertEq(hedged[0], address(nvda));
        assertEq(o.hedge.maxLeverage(), 5);
        assertEq(o.stake.insuranceFund(), address(fund));
        assertEq(o.stake.maxStakePerMember(), 2_000e6);
        assertEq(o.equity.maxRaise(), 2_000e6);
    }

    function test_needsAPricedAsset() public {
        vm.chainId(46630);
        DeployMoreAddons s = new DeployMoreAddons();
        DeployMoreAddons.Core memory c = _core();
        c.assets = new address[](1);
        c.assets[0] = address(new MockERC20("NOFEED", "NOFEED", 18));
        vm.expectRevert(bytes("DeployMoreAddons: no priced asset"));
        s.deploy(c);
    }
}

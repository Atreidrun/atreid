// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {VeilBase} from "../veil/VeilBase.t.sol";
import {DeployAddons} from "../../script/DeployAddons.s.sol";
import {TrancheVault} from "../../src/addons/TrancheVault.sol";
import {RiggerPool} from "../../src/addons/RiggerPool.sol";

/// DeployAddons runs on testnet 46630 only and wires the add-ons to one core deployment.
contract DeployAddonsTest is VeilBase {
    bytes constant ONLY_TESTNET = bytes("DeployAddons: testnet 46630 only");

    function test_refusesMainnet() public {
        vm.chainId(4663);
        DeployAddons s = new DeployAddons();
        vm.expectRevert(ONLY_TESTNET);
        s.run();
        vm.expectRevert(ONLY_TESTNET);
        s.readCore();
        DeployAddons.Core memory c = _core();
        vm.expectRevert(ONLY_TESTNET);
        s.deploy(c);
    }

    function test_refusesOtherChains() public {
        DeployAddons s = new DeployAddons();
        vm.expectRevert(ONLY_TESTNET);
        s.run();
    }

    function test_readsTestnetFiles() public {
        vm.chainId(46630);
        DeployAddons s = new DeployAddons();
        DeployAddons.Core memory c = s.readCore();
        assertTrue(address(c.vault) != address(0));
        assertTrue(address(c.config) != address(0));
        assertTrue(address(c.leases) != address(0));
        assertTrue(c.insuranceFund != address(0));
        assertTrue(c.keeper != address(0));
    }

    function test_deploysWithTestnetParams() public {
        vm.chainId(46630);
        DeployAddons s = new DeployAddons();
        (TrancheVault t, RiggerPool r) = s.deploy(_core());
        assertEq(address(t.vault()), address(vault));
        assertEq(t.seniorRateWad(), 0.04e18);
        assertEq(t.minJuniorBps(), 2000);
        assertEq(t.seniorCap(), 4_000e6);
        assertEq(t.juniorCap(), 2_000e6);
        assertEq(address(r.vault()), address(vault));
        assertEq(address(r.leases()), address(leases));
        assertEq(r.insuranceFund(), address(fund));
        assertEq(r.reporter(), makeAddr("keeper"));
        assertEq(r.maxBackingPerLease(), 1_000e6);

        DeployAddons.Core memory c = _core();
        c.keeper = address(0);
        vm.expectRevert(bytes("DeployAddons: no keeper"));
        s.deploy(c);
    }

    function _core() internal returns (DeployAddons.Core memory c) {
        c.vault = vault;
        c.config = config;
        c.leases = leases;
        c.insuranceFund = address(fund);
        c.keeper = makeAddr("keeper");
    }
}

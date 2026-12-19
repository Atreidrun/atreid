// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {AtreidConfig} from "../../src/AtreidConfig.sol";
import {Caps} from "../../script/Caps.sol";
import {RiskEngine} from "../../src/RiskEngine.sol";

/// The handover sequence from HandOver.s.sol, run in-process: after it, the deployer holds nothing.
contract HandOverFlowTest is Test {
    function test_handoverLeavesNoDeployerRoles() public {
        address deployer = address(this);
        address admin = makeAddr("admin");
        address guardian = makeAddr("guardian");
        address keeper = makeAddr("keeper");
        AtreidConfig config = new AtreidConfig(deployer);
        address[] memory list = new address[](1);
        list[0] = admin;
        TimelockController tl = new TimelockController(Caps.MAINNET_MIN_DELAY, list, list, address(0));
        config.grantRole(config.DEFAULT_ADMIN_ROLE(), address(tl));
        config.grantRole(config.GUARDIAN_ROLE(), guardian);
        config.grantRole(config.CALENDAR_ROLE(), keeper);
        config.grantRole(config.KEEPER_ROLE(), keeper);
        config.renounceRole(config.DEFAULT_ADMIN_ROLE(), deployer);

        assertFalse(config.hasRole(config.DEFAULT_ADMIN_ROLE(), deployer));
        assertTrue(config.hasRole(config.DEFAULT_ADMIN_ROLE(), address(tl)));
        assertEq(config.getRoleMemberCount(config.DEFAULT_ADMIN_ROLE()), 1);
        assertFalse(tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), deployer));
        assertEq(tl.getMinDelay(), 48 hours);
        // Read the role first: expectRevert applies to the next external call, and GUARDIAN_ROLE() is one.
        bytes32 guardianRole = config.GUARDIAN_ROLE();
        vm.expectRevert();
        config.grantRole(guardianRole, deployer);
    }

    function test_capsPassRiskChecks() public pure {
        RiskEngine.AssetParams memory s = Caps.assetParams(false, 3000);
        RiskEngine.AssetParams memory e = Caps.assetParams(true, 3000);
        assertLt(uint256(10_000 + s.reelBonusBps) * s.ltOpenBps, 10_000 * 10_000);
        assertLt(uint256(10_000 + e.reelBonusBps) * e.ltOpenBps, 10_000 * 10_000);
    }
}

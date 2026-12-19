// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {RosterBase} from "./HandshakeRoster.t.sol";
import {PiVerifier} from "./HandshakeGate.t.sol";
import {DeployFleetLayer} from "../../script/DeployFleetLayer.s.sol";
import {Fleet} from "../../src/agentlayer/Fleet.sol";
import {HerdGuard} from "../../src/agentlayer/HerdGuard.sol";
import {PilotDesk} from "../../src/agentlayer/PilotDesk.sol";
import {StormDesk} from "../../src/agentlayer/StormDesk.sol";
import {TreatyDesk} from "../../src/agentlayer/TreatyDesk.sol";

contract DeployFleetLayerTest is RosterBase {
    DeployFleetLayer script;
    StormDesk storms;

    function setUp() public override {
        super.setUp();
        script = new DeployFleetLayer();
        PilotDesk pilots = new PilotDesk(IERC20(address(usdg)), reg, 25e6, 1000e6);
        storms = new StormDesk(pool, risk, epochs, pilots, new PiVerifier(), IERC20(address(usdg)), 0.5e6);
    }

    function test_refusesOtherChains() public {
        vm.chainId(4663);
        vm.expectRevert(bytes("DeployAgentLayer: testnet 46630 only"));
        script.deployFleet(pool, reg, roster, storms);
    }

    function test_deploysWiredWithoutAdmin() public {
        vm.chainId(46630);
        uint256 before = gasleft();
        (Fleet f, TreatyDesk t, HerdGuard h) = script.deployFleet(pool, reg, roster, storms);
        emit log_named_uint("deploy gas, two verifiers and three contracts", before - gasleft());
        script.checkFleet(f, t, h, pool, reg, roster, storms);
        assertEq(t.maxBond(), 100e6);
        assertGt(address(t.verifier()).code.length, 10_000);
        assertGt(address(h.verifier()).code.length, 10_000);
    }
}

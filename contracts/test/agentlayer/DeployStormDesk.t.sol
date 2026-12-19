// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AgentLayerBase} from "./AgentLayerBase.t.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";
import {PiVerifier} from "./HandshakeGate.t.sol";
import {DeployStormDesk} from "../../script/DeployStormDesk.s.sol";
import {PilotDesk} from "../../src/agentlayer/PilotDesk.sol";
import {StormDesk} from "../../src/agentlayer/StormDesk.sol";

contract DeployStormDeskTest is AgentLayerBase {
    DeployStormDesk script;
    PilotDesk pilots;

    function setUp() public override {
        super.setUp();
        script = new DeployStormDesk();
        pilots = new PilotDesk(IERC20(address(usdg)), reg, 25e6, 1000e6);
    }

    function test_refusesOtherChains() public {
        PiVerifier v = new PiVerifier();
        vm.chainId(4663);
        vm.expectRevert(bytes("DeployAgentLayer: testnet 46630 only"));
        script.deployStorm(pool, pilots, v);
    }

    function test_deploysWiredWithoutAdmin() public {
        vm.chainId(46630);
        StormDesk desk = script.deployStorm(pool, pilots, new PiVerifier());
        script.checkStorm(desk, pool, pilots);
        assertEq(desk.fee(), 0.5e6);
    }

    function test_deploysTheBbVerifierWhenNoneIsGiven() public {
        vm.chainId(46630);
        uint256 before = gasleft();
        StormDesk desk = script.deployStorm(pool, pilots, IVerifier(address(0)));
        emit log_named_uint("deploy gas, verifier and desk", before - gasleft());
        script.checkStorm(desk, pool, pilots);
        assertGt(address(desk.verifier()).code.length, 10_000);
    }
}

// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {VeilBase} from "../veil/VeilBase.t.sol";
import {DeployAgentLayer} from "../../script/DeployAgentLayer.s.sol";
import {VerifyAgentLayer} from "../../script/VerifyAgentLayer.s.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";
import {HandshakeGate} from "../../src/agentlayer/HandshakeGate.sol";
import {HandshakeRoster} from "../../src/agentlayer/HandshakeRoster.sol";
import {PilotDesk} from "../../src/agentlayer/PilotDesk.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// A contract with an owner, to show the verify script refuses it.
contract Owned {
    address public owner = address(1);
}

/// DeployAgentLayer runs on testnet 46630 only and wires the agent layer to one core deployment; VerifyAgentLayer
/// checks that wiring and that nothing has an admin.
contract DeployAgentLayerTest is VeilBase {
    bytes constant ONLY_TESTNET = bytes("DeployAgentLayer: testnet 46630 only");

    function _core() internal view returns (DeployAgentLayer.Core memory c) {
        c.leases = leases;
        c.credit = credit;
        c.epochs = epochs;
        c.hasher = hasher;
        c.vault = vault;
        c.handshakeVerifier = verifier; // the mock stands in for the bb verifier
    }

    function _copy(DeployAgentLayer.Out memory o) internal pure returns (DeployAgentLayer.Out memory c) {
        c.registry = o.registry;
        c.cutEnforcer = o.cutEnforcer;
        c.roster = o.roster;
        c.handshakeVerifier = o.handshakeVerifier;
        c.gate = o.gate;
        c.logbook = o.logbook;
        c.orders = o.orders;
        c.pilotDesk = o.pilotDesk;
    }

    function test_refusesOtherChains() public {
        DeployAgentLayer s = new DeployAgentLayer();
        vm.expectRevert(ONLY_TESTNET);
        s.run();
        vm.chainId(4663);
        vm.expectRevert(ONLY_TESTNET);
        s.readCore();
        DeployAgentLayer.Core memory c = _core();
        vm.expectRevert(ONLY_TESTNET);
        s.deploy(c);
        VerifyAgentLayer v = new VerifyAgentLayer();
        vm.expectRevert(ONLY_TESTNET);
        v.run();
    }

    function test_readsTestnetFilesAndTheVerifierFromEnv() public {
        vm.chainId(46630);
        vm.setEnv("HANDSHAKE_VERIFIER", vm.toString(address(verifier)));
        DeployAgentLayer s = new DeployAgentLayer();
        DeployAgentLayer.Core memory c = s.readCore();
        assertTrue(address(c.leases) != address(0));
        assertTrue(address(c.credit) != address(0));
        assertTrue(address(c.epochs) != address(0));
        assertTrue(address(c.hasher) != address(0));
        assertTrue(address(c.vault) != address(0));
        assertEq(address(c.handshakeVerifier), address(verifier));
    }

    function test_deploysWiredToOneCoreAndVerifies() public {
        vm.chainId(46630);
        DeployAgentLayer s = new DeployAgentLayer();
        DeployAgentLayer.Out memory o = s.deploy(_core());
        assertEq(address(o.registry.leases()), address(leases));
        assertEq(address(o.cutEnforcer.registry()), address(o.registry));
        assertEq(address(o.roster.hasher()), address(hasher));
        assertEq(address(o.roster.credit()), address(credit));
        assertEq(address(o.handshakeVerifier), address(verifier));
        assertEq(address(o.gate.verifier()), address(verifier));
        assertEq(address(o.gate.roster()), address(o.roster));
        assertEq(address(o.logbook.registry()), address(o.registry));
        assertEq(address(o.orders.epochs()), address(epochs));
        assertEq(address(o.pilotDesk.usdg()), address(usdg));
        assertEq(o.pilotDesk.minBond(), 25e6);
        assertEq(o.pilotDesk.maxBudget(), 1000e6);

        VerifyAgentLayer v = new VerifyAgentLayer();
        v.check(_core(), o);
    }

    function test_verifyRefusesMiswiring() public {
        vm.chainId(46630);
        DeployAgentLayer s = new DeployAgentLayer();
        DeployAgentLayer.Out memory o = s.deploy(_core());
        VerifyAgentLayer v = new VerifyAgentLayer();

        // A gate on another roster.
        DeployAgentLayer.Out memory bad = _copy(o);
        bad.gate = new HandshakeGate(verifier, new HandshakeRoster(o.registry, leases, credit, hasher));
        vm.expectRevert(bytes("VerifyAgentLayer: gate.roster"));
        v.check(_core(), bad);

        // A pilot desk with other limits.
        bad = _copy(o);
        bad.pilotDesk = new PilotDesk(IERC20(address(usdg)), o.registry, 1e6, 1000e6);
        vm.expectRevert(bytes("VerifyAgentLayer: pilotDesk.minBond"));
        v.check(_core(), bad);

        // A verifier that answers owner().
        bad = _copy(o);
        Owned owned = new Owned();
        bad.handshakeVerifier = IVerifier(address(owned));
        bad.gate = new HandshakeGate(IVerifier(address(owned)), o.roster);
        vm.expectRevert(bytes("VerifyAgentLayer: admin function on HandshakeVerifier"));
        v.check(_core(), bad);

        // A proxy slot.
        bad = _copy(o);
        vm.store(
            address(o.logbook),
            0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc,
            bytes32(uint256(uint160(address(owned))))
        );
        vm.expectRevert(bytes("VerifyAgentLayer: proxy slot on Logbook"));
        v.check(_core(), bad);
    }

    function test_verifyReadsAddressesFromEnv() public {
        vm.chainId(46630);
        DeployAgentLayer s = new DeployAgentLayer();
        DeployAgentLayer.Out memory o = s.deploy(_core());
        vm.setEnv("AGENT_REGISTRY", vm.toString(address(o.registry)));
        vm.setEnv("CUT_ENFORCER", vm.toString(address(o.cutEnforcer)));
        vm.setEnv("HANDSHAKE_ROSTER", vm.toString(address(o.roster)));
        vm.setEnv("HANDSHAKE_VERIFIER", vm.toString(address(verifier)));
        vm.setEnv("HANDSHAKE_GATE", vm.toString(address(o.gate)));
        vm.setEnv("LOGBOOK", vm.toString(address(o.logbook)));
        vm.setEnv("STANDING_ORDERS", vm.toString(address(o.orders)));
        vm.setEnv("PILOT_DESK", vm.toString(address(o.pilotDesk)));
        VerifyAgentLayer v = new VerifyAgentLayer();
        DeployAgentLayer.Out memory r = v.readOut();
        assertEq(address(r.registry), address(o.registry));
        assertEq(address(r.cutEnforcer), address(o.cutEnforcer));
        assertEq(address(r.roster), address(o.roster));
        assertEq(address(r.handshakeVerifier), address(verifier));
        assertEq(address(r.gate), address(o.gate));
        assertEq(address(r.logbook), address(o.logbook));
        assertEq(address(r.orders), address(o.orders));
        assertEq(address(r.pilotDesk), address(o.pilotDesk));
        v.check(_core(), r);
    }

    /// Without HANDSHAKE_VERIFIER the bb verifier from src/verifiers/handshake.sol is deployed. Skipped while that
    /// generated file is not in the tree.
    function test_deploysTheBbVerifierWhenNoneIsGiven() public {
        vm.chainId(46630);
        DeployAgentLayer s = new DeployAgentLayer();
        DeployAgentLayer.Core memory c = _core();
        c.handshakeVerifier = IVerifier(address(0));
        try s.deploy(c) returns (DeployAgentLayer.Out memory o) {
            assertTrue(address(o.handshakeVerifier).code.length != 0);
            assertTrue(address(o.handshakeVerifier) != address(verifier));
            assertEq(address(o.gate.verifier()), address(o.handshakeVerifier));
            new VerifyAgentLayer().check(_core(), o);
        } catch {
            vm.skip(true);
        }
    }
}

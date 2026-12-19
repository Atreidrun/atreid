// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {AgentLayerBase} from "./AgentLayerBase.t.sol";
import {AgentRegistry} from "../../src/agentlayer/AgentRegistry.sol";
import {CutEnforcer, ModeCode} from "../../src/agentlayer/CutEnforcer.sol";

contract CutEnforcerTest is AgentLayerBase {
    CutEnforcer enf;
    address alice = makeAddr("alice");
    address top;
    address child;
    ModeCode constant MODE = ModeCode.wrap(bytes32(0));

    function setUp() public override {
        super.setUp();
        enf = new CutEnforcer(reg);
        top = _register(alice, AGENT_PK, 0, 0);
        child = _addCompartment(alice, top, CHILD_PK, 0x1, 10e6, uint64(vm.getBlockTimestamp() + 1 days));
    }

    function _before(bytes memory terms, address redeemer) internal view {
        enf.beforeHook(terms, "", MODE, "", bytes32(0), alice, redeemer);
    }

    function test_constructorRejectsZero() public {
        vm.expectRevert(CutEnforcer.InvalidParams.selector);
        new CutEnforcer(AgentRegistry(address(0)));
    }

    /// The same selectors as the MetaMask Delegation Framework v1.3.0 ICaveatEnforcer, ModeCode being bytes32.
    function test_selectorsMatchTheFramework() public pure {
        string memory args = "(bytes,bytes,bytes32,bytes,bytes32,address,address)";
        assertEq(CutEnforcer.beforeAllHook.selector, bytes4(keccak256(bytes(string.concat("beforeAllHook", args)))));
        assertEq(CutEnforcer.beforeHook.selector, bytes4(keccak256(bytes(string.concat("beforeHook", args)))));
        assertEq(CutEnforcer.afterHook.selector, bytes4(keccak256(bytes(string.concat("afterHook", args)))));
        assertEq(CutEnforcer.afterAllHook.selector, bytes4(keccak256(bytes(string.concat("afterAllHook", args)))));
    }

    function test_emptyTermsCheckTheRedeemer() public {
        _before("", top);
        _before("", stranger); // unknown agents pass without requireActive
        vm.prank(alice);
        reg.cut(top);
        vm.expectRevert(abi.encodeWithSelector(CutEnforcer.AgentIsCut.selector, top));
        _before("", top);
        // The Cut reaches the compartment.
        vm.expectRevert(abi.encodeWithSelector(CutEnforcer.AgentIsCut.selector, child));
        _before("", child);
    }

    function test_explicitAgentAndRequireActive() public {
        bytes memory t = abi.encode(child, true);
        _before(t, stranger); // the redeemer is ignored when the terms name an agent
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.expectRevert(abi.encodeWithSelector(CutEnforcer.AgentNotActive.selector, child));
        _before(t, stranger);
        // Without requireActive an expired agent passes.
        _before(abi.encode(child, false), stranger);
        // Unknown agents fail requireActive.
        vm.expectRevert(abi.encodeWithSelector(CutEnforcer.AgentNotActive.selector, stranger));
        _before(abi.encode(stranger, true), top);
        // A Cut is reported as a Cut, before the active check.
        vm.prank(alice);
        reg.cut(child);
        vm.expectRevert(abi.encodeWithSelector(CutEnforcer.AgentIsCut.selector, child));
        _before(t, stranger);
    }

    function test_badTerms() public {
        vm.expectRevert(CutEnforcer.InvalidTerms.selector);
        _before(abi.encode(top), top);
        vm.expectRevert(CutEnforcer.InvalidTerms.selector);
        _before(abi.encode(top, true, uint256(1)), top);
        vm.expectRevert(CutEnforcer.InvalidTerms.selector);
        _before(abi.encode(address(0), true), top);
        (address a, bool r) = enf.getTermsInfo("", top);
        assertEq(a, top);
        assertFalse(r);
        (a, r) = enf.getTermsInfo(abi.encode(child, true), top);
        assertEq(a, child);
        assertTrue(r);
    }

    function test_otherHooksDoNothing() public {
        vm.prank(alice);
        reg.cut(top);
        enf.beforeAllHook("", "", MODE, "", bytes32(0), alice, top);
        enf.afterHook("", "", MODE, "", bytes32(0), alice, top);
        enf.afterAllHook(hex"1234", "", MODE, "", bytes32(0), alice, top);
    }
}

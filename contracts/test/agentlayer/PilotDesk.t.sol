// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AgentLayerBase} from "./AgentLayerBase.t.sol";
import {AgentRegistry} from "../../src/agentlayer/AgentRegistry.sol";
import {PilotDesk} from "../../src/agentlayer/PilotDesk.sol";
import {MarketCalendar} from "../../src/MarketCalendar.sol";
import {MockERC20} from "../mocks/Mocks.sol";

contract PilotDeskTest is AgentLayerBase {
    PilotDesk desk;
    address alice = makeAddr("alice");
    uint256 constant PILOT_PK = 0x9117;
    uint256 constant PILOT2_PK = 0x9118;
    address pilotA;
    address pilotB;
    address agentA;

    uint256 constant MIN_BOND = 25e6;
    uint256 constant MAX_BUDGET = 1000e6;

    event PilotRegistered(address indexed pilot, uint128 fee, uint256 bond);
    event PilotExit(address indexed pilot, uint64 exitAt);
    event Appointed(address indexed agent, address indexed pilot);
    event Dismissed(address indexed agent);
    event Settled(address indexed agent, address indexed pilot, uint64 toNonce, uint256 paid);
    event Claimed(address indexed agent, address indexed pilot, bytes32 approval, uint256 paid);

    function setUp() public override {
        super.setUp();
        desk = new PilotDesk(IERC20(address(usdg)), reg, MIN_BOND, MAX_BUDGET);
        pilotA = vm.addr(PILOT_PK);
        pilotB = vm.addr(PILOT2_PK);
        agentA = _register(alice, AGENT_PK, 0, 0);
        _registerPilot(pilotA, 1e6, 50e6);
    }

    // ---------- helpers ----------

    function _registerPilot(address p, uint128 fee, uint256 bond) internal {
        _mintApprove(p, address(desk), bond);
        vm.prank(p);
        desk.registerPilot(fee, bond, "rule based pilot");
    }

    function _policy(address p) internal pure returns (PilotDesk.PolicyInput memory) {
        return PilotDesk.PolicyInput({
            pilot: p,
            pilotAboveUsdg: 100e6,
            pilotInPreClose: true,
            pilotWhenClosed: false,
            maxOrderUsdg: 500e6,
            assetMask: 0x3,
            slashUsdg: 10e6
        });
    }

    function _appoint(address agentAddr, PilotDesk.PolicyInput memory p, uint256 budget) internal {
        _mintApprove(alice, address(desk), budget);
        vm.prank(alice);
        desk.appoint(agentAddr, p, budget);
    }

    function _approval(uint128 orderUsdg, uint8 slot, uint64 nonce) internal view returns (PilotDesk.Approval memory) {
        return PilotDesk.Approval(
            agentA, keccak256("intent"), slot, true, orderUsdg, 0, nonce, uint64(vm.getBlockTimestamp() + 1 hours)
        );
    }

    bytes32 constant APPROVAL_TYPEHASH = keccak256(
        "Approval(address agent,bytes32 intentHash,uint8 slot,bool buy,uint128 orderUsdg,uint8 tideState,uint64 nonce,uint64 deadline)"
    );
    bytes32 constant RECEIPT_TYPEHASH =
        keccak256("Receipt(address agent,address pilot,uint64 toNonce,uint64 deadline)");

    /// Computed here, without calling the desk, so it can sit inside a pranked or expected-revert call.
    function _approvalHash(PilotDesk.Approval memory a) internal view returns (bytes32) {
        bytes32 sh = keccak256(
            abi.encode(
                APPROVAL_TYPEHASH, a.agent, a.intentHash, a.slot, a.buy, a.orderUsdg, a.tideState, a.nonce, a.deadline
            )
        );
        return _digest(_domain("Atreid PilotDesk", address(desk)), sh);
    }

    function _approvalSig(uint256 pk, PilotDesk.Approval memory a) internal view returns (bytes memory) {
        return _sig(pk, _approvalHash(a));
    }

    function _receipt(address p, uint64 toNonce) internal view returns (PilotDesk.Receipt memory) {
        return PilotDesk.Receipt(agentA, p, toNonce, uint64(vm.getBlockTimestamp() + 1 hours));
    }

    function _receiptHash(PilotDesk.Receipt memory r) internal view returns (bytes32) {
        bytes32 sh = keccak256(abi.encode(RECEIPT_TYPEHASH, r.agent, r.pilot, r.toNonce, r.deadline));
        return _digest(_domain("Atreid PilotDesk", address(desk)), sh);
    }

    function _receiptSig(uint256 pk, PilotDesk.Receipt memory r) internal view returns (bytes memory) {
        return _sig(pk, _receiptHash(r));
    }

    // ---------- constructor and domain ----------

    function test_constructorChecks() public {
        vm.expectRevert(PilotDesk.InvalidParams.selector);
        new PilotDesk(IERC20(address(0)), reg, MIN_BOND, MAX_BUDGET);
        vm.expectRevert(PilotDesk.InvalidParams.selector);
        new PilotDesk(IERC20(address(usdg)), AgentRegistry(address(0)), MIN_BOND, MAX_BUDGET);
        vm.expectRevert(PilotDesk.InvalidParams.selector);
        new PilotDesk(IERC20(address(usdg)), reg, 0, MAX_BUDGET);
        vm.expectRevert(PilotDesk.InvalidParams.selector);
        new PilotDesk(IERC20(address(usdg)), reg, MIN_BOND, 0);
        // Only the core's USDG.
        MockERC20 other = new MockERC20("Other", "OTH", 6);
        vm.expectRevert(PilotDesk.InvalidParams.selector);
        new PilotDesk(IERC20(address(other)), reg, MIN_BOND, MAX_BUDGET);
    }

    function test_domainAndTypehashes() public view {
        bytes32 want = keccak256(
            abi.encode(
                EIP712_DOMAIN_TYPEHASH, keccak256("Atreid PilotDesk"), keccak256("1"), block.chainid, address(desk)
            )
        );
        assertEq(desk.domainSeparator(), want);
        assertEq(
            desk.APPROVAL_TYPEHASH(),
            keccak256(
                "Approval(address agent,bytes32 intentHash,uint8 slot,bool buy,uint128 orderUsdg,uint8 tideState,uint64 nonce,uint64 deadline)"
            )
        );
        assertEq(
            desk.RECEIPT_TYPEHASH(), keccak256("Receipt(address agent,address pilot,uint64 toNonce,uint64 deadline)")
        );
        assertEq(desk.MAX_FEE(), 5e6);
        assertEq(desk.EXIT_DELAY(), 7 days);
        assertEq(desk.minBond(), MIN_BOND);
        assertEq(desk.maxBudget(), MAX_BUDGET);
    }

    function test_digestsMatchEip712() public view {
        PilotDesk.Approval memory a = _approval(123e6, 3, 9);
        assertEq(desk.approvalDigest(a), _approvalHash(a));
        PilotDesk.Receipt memory r = _receipt(pilotA, 7);
        assertEq(desk.receiptDigest(r), _receiptHash(r));
    }

    // ---------- pilots ----------

    function test_registerPilot() public {
        PilotDesk.Pilot memory p = desk.pilot(pilotA);
        assertEq(p.bond, 50e6);
        assertEq(p.feeUsdg, 1e6);
        assertTrue(p.active);
        assertEq(p.meta, "rule based pilot");
        assertEq(desk.pilotCount(), 1);
        assertEq(desk.pilotAt(0), pilotA);
        assertEq(usdg.balanceOf(address(desk)), 50e6);

        _mintApprove(pilotB, address(desk), 100e6);
        vm.startPrank(pilotB);
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.BondTooSmall.selector, MIN_BOND));
        desk.registerPilot(1e6, MIN_BOND - 1, "");
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.FeeTooHigh.selector, 5e6));
        desk.registerPilot(5e6 + 1, MIN_BOND, "");
        vm.expectEmit(address(desk));
        emit PilotRegistered(pilotB, 5e6, MIN_BOND);
        desk.registerPilot(5e6, MIN_BOND, "");
        vm.expectRevert(PilotDesk.AlreadyPilot.selector);
        desk.registerPilot(1e6, MIN_BOND, "");
        vm.stopPrank();
    }

    function test_bondFeeAndExit() public {
        _mintApprove(pilotA, address(desk), 10e6);
        vm.startPrank(pilotA);
        desk.addBond(10e6);
        assertEq(desk.pilot(pilotA).bond, 60e6);
        vm.expectRevert(PilotDesk.ZeroAmount.selector);
        desk.addBond(0);
        desk.setFee(2e6);
        assertEq(desk.pilot(pilotA).feeUsdg, 2e6);
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.FeeTooHigh.selector, 5e6));
        desk.setFee(6e6);

        vm.expectRevert(abi.encodeWithSelector(PilotDesk.ExitNotReady.selector, 0));
        desk.withdrawBond();
        uint64 exitAt = uint64(vm.getBlockTimestamp()) + 7 days;
        vm.expectEmit(address(desk));
        emit PilotExit(pilotA, exitAt);
        desk.requestExit();
        assertFalse(desk.pilot(pilotA).active);
        assertEq(desk.pilot(pilotA).exitAt, exitAt);
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.PilotNotActive.selector, pilotA));
        desk.requestExit();
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.PilotNotActive.selector, pilotA));
        desk.setFee(1e6);
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.PilotNotActive.selector, pilotA));
        desk.addBond(1e6);
        // Cannot come back while the bond is still held.
        vm.expectRevert(PilotDesk.AlreadyPilot.selector);
        desk.registerPilot(1e6, MIN_BOND, "");

        vm.warp(uint256(exitAt) - 1);
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.ExitNotReady.selector, exitAt));
        desk.withdrawBond();
        vm.warp(exitAt);
        uint256 before = usdg.balanceOf(pilotA);
        desk.withdrawBond();
        assertEq(usdg.balanceOf(pilotA) - before, 60e6);
        assertEq(desk.pilot(pilotA).bond, 0);
        vm.expectRevert(PilotDesk.ZeroAmount.selector);
        desk.withdrawBond();
        vm.stopPrank();

        // A former Pilot may register again; its record and its place in the list stay.
        _registerPilot(pilotA, 1e6, MIN_BOND);
        assertTrue(desk.pilot(pilotA).active);
        assertEq(desk.pilot(pilotA).exitAt, 0);
        assertEq(desk.pilotCount(), 1);
    }

    function test_unregisteredPilotActions() public {
        vm.startPrank(stranger);
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.PilotNotActive.selector, stranger));
        desk.addBond(1);
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.PilotNotActive.selector, stranger));
        desk.setFee(1);
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.PilotNotActive.selector, stranger));
        desk.requestExit();
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.ExitNotReady.selector, 0));
        desk.withdrawBond();
        vm.stopPrank();
    }

    // ---------- owners ----------

    function test_appoint() public {
        uint256 before = usdg.balanceOf(address(desk));
        _mintApprove(alice, address(desk), 100e6);
        vm.expectEmit(address(desk));
        emit Appointed(agentA, pilotA);
        vm.prank(alice);
        desk.appoint(agentA, _policy(pilotA), 100e6);
        PilotDesk.Policy memory p = desk.policy(agentA);
        assertEq(p.pilot, pilotA);
        assertEq(p.pilotAboveUsdg, 100e6);
        assertTrue(p.pilotInPreClose);
        assertFalse(p.pilotWhenClosed);
        assertEq(p.maxOrderUsdg, 500e6);
        assertEq(p.assetMask, 0x3);
        assertEq(p.slashUsdg, 10e6);
        assertEq(p.budget, 100e6);
        assertEq(p.settledNonce, 0);
        assertEq(desk.appointedFee(agentA), 1e6);
        assertTrue(desk.wasAppointed(agentA, pilotA));
        assertEq(usdg.balanceOf(address(desk)) - before, 100e6);
    }

    function test_appointRejects() public {
        _mintApprove(alice, address(desk), 2 * MAX_BUDGET);
        PilotDesk.PolicyInput memory p = _policy(pilotA);

        vm.prank(stranger);
        vm.expectRevert(PilotDesk.NotOwner.selector);
        desk.appoint(agentA, p, 1e6);
        vm.prank(stranger);
        vm.expectRevert(PilotDesk.NotOwner.selector);
        desk.appoint(stranger, p, 1e6); // unknown agent

        vm.startPrank(alice);
        p.slashUsdg = uint128(MIN_BOND + 1);
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.SlashTooHigh.selector, MIN_BOND));
        desk.appoint(agentA, p, 1e6);
        p = _policy(pilotA);
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.OverBudget.selector, MAX_BUDGET + 1, MAX_BUDGET));
        desk.appoint(agentA, p, MAX_BUDGET + 1);
        p.pilot = pilotB; // not a Pilot
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.PilotNotActive.selector, pilotB));
        desk.appoint(agentA, p, 1e6);
        p.pilot = address(0);
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.PilotNotActive.selector, address(0)));
        desk.appoint(agentA, p, 1e6);
        p = _policy(pilotA);
        desk.appoint(agentA, p, MAX_BUDGET);
        vm.expectRevert(PilotDesk.AlreadyAppointed.selector);
        desk.appoint(agentA, p, 0);

        // Not for the same Pilot twice, even after a dismissal.
        desk.dismiss(agentA);
        vm.expectRevert(PilotDesk.AppointedBefore.selector);
        desk.appoint(agentA, p, 0);
        vm.stopPrank();

        // An exiting Pilot cannot be appointed.
        (address agentB,) = _newAgent(alice, 0, 0);
        vm.prank(pilotA);
        desk.requestExit();
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.PilotNotActive.selector, pilotA));
        desk.appoint(agentB, p, 0);

        // A cut or expired agent cannot get a Pilot.
        _registerPilot(pilotB, 1e6, MIN_BOND);
        p.pilot = pilotB;
        vm.prank(alice);
        reg.cut(agentB);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.AgentNotActive.selector, agentB));
        desk.appoint(agentB, p, 0);
    }

    function test_appointNeedsAFullBond() public {
        PilotDesk.PolicyInput memory p = _policy(pilotA);
        p.slashUsdg = uint128(MIN_BOND);
        _appoint(agentA, p, 0);
        // Two claims of 25 empty pilotA's 50 bond.
        for (uint64 i = 1; i <= 2; ++i) {
            PilotDesk.Approval memory a = _approval(1e6, 7, i);
            bytes memory sig = _approvalSig(PILOT_PK, a);
            vm.prank(alice);
            desk.claim(a, sig);
        }
        (address agentB,) = _newAgent(alice, 0, 0);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.BondTooSmall.selector, MIN_BOND));
        desk.appoint(agentB, _policy(pilotA), 0);
        _mintApprove(pilotA, address(desk), MIN_BOND);
        vm.prank(pilotA);
        desk.addBond(MIN_BOND);
        vm.prank(alice);
        desk.appoint(agentB, _policy(pilotA), 0);
        assertEq(desk.policy(agentB).pilot, pilotA);
    }

    function test_budgetOnlyGoesBackToTheOwner() public {
        _appoint(agentA, _policy(pilotA), 300e6);

        vm.prank(stranger);
        vm.expectRevert(PilotDesk.NotOwner.selector);
        desk.withdrawBudget(agentA, 1e6);
        vm.prank(pilotA);
        vm.expectRevert(PilotDesk.NotOwner.selector);
        desk.withdrawBudget(agentA, 1e6);
        vm.prank(agentA); // not even the agent itself
        vm.expectRevert(PilotDesk.NotOwner.selector);
        desk.withdrawBudget(agentA, 1e6);
        vm.prank(stranger);
        vm.expectRevert(PilotDesk.NotOwner.selector);
        desk.dismiss(agentA);
        vm.prank(stranger);
        vm.expectRevert(PilotDesk.NotOwner.selector);
        desk.topUp(agentA, 1e6);

        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.NotEnoughBudget.selector, 300e6));
        desk.withdrawBudget(agentA, 300e6 + 1);
        vm.expectRevert(PilotDesk.ZeroAmount.selector);
        desk.withdrawBudget(agentA, 0);
        uint256 before = usdg.balanceOf(alice);
        desk.withdrawBudget(agentA, 100e6);
        assertEq(usdg.balanceOf(alice) - before, 100e6);
        assertEq(desk.policy(agentA).budget, 200e6);
        vm.stopPrank();

        _mintApprove(alice, address(desk), 900e6);
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.OverBudget.selector, 1000e6 + 1, 1000e6));
        desk.topUp(agentA, 800e6 + 1);
        vm.expectRevert(PilotDesk.ZeroAmount.selector);
        desk.topUp(agentA, 0);
        desk.topUp(agentA, 800e6);
        assertEq(desk.policy(agentA).budget, 1000e6);

        before = usdg.balanceOf(alice);
        vm.expectEmit(address(desk));
        emit Dismissed(agentA);
        desk.dismiss(agentA);
        assertEq(usdg.balanceOf(alice) - before, 1000e6);
        assertEq(desk.policy(agentA).pilot, address(0));
        assertEq(desk.policy(agentA).budget, 0);
        vm.expectRevert(PilotDesk.NotAppointed.selector);
        desk.dismiss(agentA);
        vm.expectRevert(PilotDesk.NotAppointed.selector);
        desk.topUp(agentA, 1e6);
        vm.expectRevert(PilotDesk.NotAppointed.selector);
        desk.withdrawBudget(agentA, 1e6);
        vm.stopPrank();
    }

    function test_budgetStaysWithTheOwnerAfterACut() public {
        _appoint(agentA, _policy(pilotA), 300e6);
        vm.prank(alice);
        reg.cut(agentA);
        uint256 before = usdg.balanceOf(alice);
        vm.prank(alice);
        desk.dismiss(agentA);
        assertEq(usdg.balanceOf(alice) - before, 300e6);
    }

    function test_needsPilot() public {
        assertFalse(desk.needsPilot(agentA, 0, 1_000_000e6, uint8(MarketCalendar.State.CLOSED)));
        _appoint(agentA, _policy(pilotA), 0);
        uint8 open = uint8(MarketCalendar.State.OPEN);
        uint8 pre = uint8(MarketCalendar.State.PRE_CLOSE);
        uint8 closed = uint8(MarketCalendar.State.CLOSED);
        assertFalse(desk.needsPilot(agentA, 0, 100e6, open));
        assertTrue(desk.needsPilot(agentA, 0, 100e6 + 1, open));
        assertTrue(desk.needsPilot(agentA, 0, 1, pre)); // pilotInPreClose
        assertFalse(desk.needsPilot(agentA, 0, 1, closed)); // not pilotWhenClosed
        assertTrue(desk.needsPilot(agentA, 0, 200e6, closed));

        (address agentB,) = _newAgent(alice, 0, 0);
        PilotDesk.PolicyInput memory p = _policy(pilotA);
        p.pilotInPreClose = false;
        p.pilotWhenClosed = true;
        _appoint(agentB, p, 0);
        assertFalse(desk.needsPilot(agentB, 0, 1, pre));
        assertTrue(desk.needsPilot(agentB, 0, 1, closed));
    }

    // ---------- settle ----------

    function test_settleWithAgentReceipt() public {
        _appoint(agentA, _policy(pilotA), 100e6);
        PilotDesk.Receipt memory r = _receipt(pilotA, 5);
        bytes memory sig = _receiptSig(AGENT_PK, r);
        uint256 before = usdg.balanceOf(pilotA);
        vm.expectEmit(address(desk));
        emit Settled(agentA, pilotA, 5, 5e6);
        vm.prank(stranger); // anyone relays
        desk.settle(r, sig);
        assertEq(usdg.balanceOf(pilotA) - before, 5e6);
        PilotDesk.Policy memory p = desk.policy(agentA);
        assertEq(p.budget, 95e6);
        assertEq(p.settledNonce, 5);
        assertEq(desk.pilot(pilotA).cosigns, 5);
        assertEq(desk.pilot(pilotA).earned, 5e6);

        // Replay and older receipts are refused.
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.StaleNonce.selector, 5));
        desk.settle(r, sig);
        PilotDesk.Receipt memory r4 = _receipt(pilotA, 4);
        bytes memory sig4 = _receiptSig(AGENT_PK, r4);
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.StaleNonce.selector, 5));
        desk.settle(r4, sig4);

        // Only the new cosigns are paid.
        PilotDesk.Receipt memory r8 = _receipt(pilotA, 8);
        desk.settle(r8, _receiptSig(AGENT_PK, r8));
        assertEq(desk.policy(agentA).budget, 92e6);
        assertEq(desk.pilot(pilotA).cosigns, 8);
    }

    function test_settleRejects() public {
        PilotDesk.Receipt memory r = _receipt(pilotA, 5);
        bytes memory sig = _receiptSig(AGENT_PK, r);
        vm.expectRevert(PilotDesk.NotAppointed.selector);
        desk.settle(r, sig);

        _appoint(agentA, _policy(pilotA), 100e6);
        // Another Pilot than the appointed one.
        _registerPilot(pilotB, 1e6, MIN_BOND);
        PilotDesk.Receipt memory rb = _receipt(pilotB, 5);
        bytes memory sigB = _receiptSig(AGENT_PK, rb);
        vm.expectRevert(PilotDesk.WrongPilot.selector);
        desk.settle(rb, sigB);
        // Not signed by the agent.
        vm.expectRevert(PilotDesk.BadSignature.selector);
        desk.settle(r, _receiptSig(PILOT_PK, r));
        vm.expectRevert(PilotDesk.BadSignature.selector);
        desk.settle(r, _receiptSig(OWNER_PK, r));
        // Past the deadline.
        vm.warp(uint256(r.deadline) + 1);
        vm.expectRevert(PilotDesk.DeadlinePassed.selector);
        desk.settle(r, sig);
        // A cut agent's receipts no longer spend the budget.
        r = _receipt(pilotA, 5);
        sig = _receiptSig(AGENT_PK, r);
        vm.prank(alice);
        reg.cut(agentA);
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.AgentIsCut.selector, agentA));
        desk.settle(r, sig);
    }

    function test_settleFeeAndBudgetCaps() public {
        _appoint(agentA, _policy(pilotA), 10e6);
        // A fee raise after the appointment does not apply.
        vm.prank(pilotA);
        desk.setFee(5e6);
        PilotDesk.Receipt memory r = _receipt(pilotA, 3);
        desk.settle(r, _receiptSig(AGENT_PK, r));
        assertEq(desk.pilot(pilotA).earned, 3e6);
        // A fee cut does.
        vm.prank(pilotA);
        desk.setFee(0.5e6);
        r = _receipt(pilotA, 5);
        desk.settle(r, _receiptSig(AGENT_PK, r));
        assertEq(desk.pilot(pilotA).earned, 4e6);
        // Never more than the budget left.
        r = _receipt(pilotA, 1000);
        uint256 before = usdg.balanceOf(pilotA);
        desk.settle(r, _receiptSig(AGENT_PK, r));
        assertEq(usdg.balanceOf(pilotA) - before, 6e6);
        assertEq(desk.policy(agentA).budget, 0);
        assertEq(desk.policy(agentA).settledNonce, 1000);
        // With no budget a receipt still settles, for nothing.
        r = _receipt(pilotA, 1001);
        desk.settle(r, _receiptSig(AGENT_PK, r));
        assertEq(desk.pilot(pilotA).earned, 10e6);
    }

    function test_settledNonceSurvivesADismissal() public {
        _appoint(agentA, _policy(pilotA), 100e6);
        PilotDesk.Receipt memory r = _receipt(pilotA, 5);
        bytes memory sig = _receiptSig(AGENT_PK, r);
        desk.settle(r, sig);
        vm.prank(alice);
        desk.dismiss(agentA);
        assertEq(desk.policy(agentA).settledNonce, 5);
        assertEq(desk.appointedFee(agentA), 0);

        _registerPilot(pilotB, 2e6, MIN_BOND);
        _appoint(agentA, _policy(pilotB), 100e6);
        assertEq(desk.policy(agentA).settledNonce, 5);
        assertEq(desk.appointedFee(agentA), 2e6);
        // The old Pilot's receipt is not for the new appointment, and an old nonce never pays twice.
        vm.expectRevert(PilotDesk.WrongPilot.selector);
        desk.settle(r, sig);
        PilotDesk.Receipt memory rb = _receipt(pilotB, 5);
        bytes memory sigB = _receiptSig(AGENT_PK, rb);
        vm.expectRevert(abi.encodeWithSelector(PilotDesk.StaleNonce.selector, 5));
        desk.settle(rb, sigB);
        rb = _receipt(pilotB, 6);
        desk.settle(rb, _receiptSig(AGENT_PK, rb));
        assertEq(desk.pilot(pilotB).earned, 2e6);
    }

    function test_settleWithContractAgent() public {
        uint256 signerPk = 0x1273;
        address w = address(new Wallet1271Local(vm.addr(signerPk)));
        AgentRegistry.Registration memory reg_ = _registration(w, 0, 0);
        bytes memory accept = _sig(signerPk, _acceptDigest(alice, w, 0, reg_.deadline));
        vm.prank(alice);
        reg.register(reg_, accept);
        _appoint(w, _policy(pilotA), 10e6);
        PilotDesk.Receipt memory r = PilotDesk.Receipt(w, pilotA, 2, uint64(vm.getBlockTimestamp() + 1 hours));
        bytes32 d = desk.receiptDigest(r);
        desk.settle(r, _sig(signerPk, d));
        assertEq(desk.pilot(pilotA).earned, 2e6);
    }

    // ---------- claims ----------

    function test_claimOnlyForPolicyBreaks() public {
        _appoint(agentA, _policy(pilotA), 0);
        // Inside the limits: nothing to claim.
        PilotDesk.Approval memory ok = _approval(500e6, 1, 1);
        bytes memory okSig = _approvalSig(PILOT_PK, ok);
        assertFalse(desk.breaksPolicy(ok));
        vm.prank(alice);
        vm.expectRevert(PilotDesk.NoBreak.selector);
        desk.claim(ok, okSig);

        // Over the largest order.
        PilotDesk.Approval memory big = _approval(500e6 + 1, 1, 2);
        bytes memory bigSig = _approvalSig(PILOT_PK, big);
        assertTrue(desk.breaksPolicy(big));
        uint256 before = usdg.balanceOf(alice);
        vm.expectEmit(address(desk));
        emit Claimed(agentA, pilotA, _approvalHash(big), 10e6);
        vm.prank(alice);
        desk.claim(big, bigSig);
        assertEq(usdg.balanceOf(alice) - before, 10e6);
        assertEq(desk.pilot(pilotA).bond, 40e6);
        assertEq(desk.pilot(pilotA).claimsLost, 1);
        assertTrue(desk.claimed(desk.approvalDigest(big)));

        // Single use.
        vm.prank(alice);
        vm.expectRevert(PilotDesk.AlreadyClaimed.selector);
        desk.claim(big, bigSig);

        // A slot outside the mask.
        PilotDesk.Approval memory slot = _approval(1e6, 2, 3);
        bytes memory slotSig = _approvalSig(PILOT_PK, slot);
        vm.prank(alice);
        desk.claim(slot, slotSig);
        assertEq(desk.pilot(pilotA).bond, 30e6);
        assertEq(desk.pilot(pilotA).claimsLost, 2);
    }

    function test_claimRejects() public {
        PilotDesk.Approval memory big = _approval(600e6, 0, 1);
        bytes memory bigSig = _approvalSig(PILOT_PK, big);
        vm.prank(alice);
        vm.expectRevert(PilotDesk.NotAppointed.selector);
        desk.claim(big, bigSig);
        assertFalse(desk.breaksPolicy(big)); // no appointment, nothing to break

        _appoint(agentA, _policy(pilotA), 0);
        vm.prank(stranger);
        vm.expectRevert(PilotDesk.NotOwner.selector);
        desk.claim(big, bigSig);
        vm.prank(agentA);
        vm.expectRevert(PilotDesk.NotOwner.selector);
        desk.claim(big, bigSig);
        // Signed by another key than the appointed Pilot.
        _registerPilot(pilotB, 1e6, MIN_BOND);
        vm.prank(alice);
        vm.expectRevert(PilotDesk.BadSignature.selector);
        desk.claim(big, _approvalSig(PILOT2_PK, big));
        // A changed approval does not match the signature.
        PilotDesk.Approval memory changed = big;
        changed.orderUsdg = 700e6;
        vm.prank(alice);
        vm.expectRevert(PilotDesk.BadSignature.selector);
        desk.claim(changed, bigSig);
    }

    function test_noLimitMeansNoOrderBreak() public {
        PilotDesk.PolicyInput memory p = _policy(pilotA);
        p.maxOrderUsdg = 0;
        _appoint(agentA, p, 0);
        PilotDesk.Approval memory huge = _approval(type(uint128).max, 0, 1);
        bytes memory sig = _approvalSig(PILOT_PK, huge);
        vm.prank(alice);
        vm.expectRevert(PilotDesk.NoBreak.selector);
        desk.claim(huge, sig);
    }

    function test_claimIsCappedByTheBondLeft() public {
        PilotDesk.PolicyInput memory p = _policy(pilotA);
        p.slashUsdg = uint128(MIN_BOND);
        _appoint(agentA, p, 0);
        // Two claims of 25 take the whole 50 bond; a third pays nothing but still counts.
        for (uint64 i = 1; i <= 3; ++i) {
            PilotDesk.Approval memory a = _approval(1e6, 7, i);
            bytes memory sig = _approvalSig(PILOT_PK, a);
            vm.prank(alice);
            desk.claim(a, sig);
        }
        assertEq(desk.pilot(pilotA).bond, 0);
        assertEq(desk.pilot(pilotA).claimsLost, 3);
    }

    function test_claimsDuringTheExitDelay() public {
        _appoint(agentA, _policy(pilotA), 0);
        PilotDesk.Approval memory a = _approval(1e6, 9, 1);
        bytes memory sig = _approvalSig(PILOT_PK, a);
        vm.prank(pilotA);
        desk.requestExit();
        vm.warp(vm.getBlockTimestamp() + 6 days);
        vm.prank(alice);
        desk.claim(a, sig);
        assertEq(desk.pilot(pilotA).bond, 40e6);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        uint256 before = usdg.balanceOf(pilotA);
        vm.prank(pilotA);
        desk.withdrawBond();
        assertEq(usdg.balanceOf(pilotA) - before, 40e6);
    }

    // ---------- fuzz ----------

    function testFuzz_settleNeverPaysMoreThanTheBudget(uint64 toNonce, uint256 budget, uint128 fee, uint128 laterFee)
        public
    {
        toNonce = uint64(bound(toNonce, 1, type(uint64).max));
        budget = bound(budget, 0, MAX_BUDGET);
        fee = uint128(bound(fee, 0, 5e6));
        laterFee = uint128(bound(laterFee, 0, 5e6));
        _registerPilot(pilotB, fee, MIN_BOND);
        _appoint(agentA, _policy(pilotB), budget);
        vm.prank(pilotB);
        desk.setFee(laterFee);
        PilotDesk.Receipt memory r = _receipt(pilotB, toNonce);
        uint256 before = usdg.balanceOf(pilotB);
        desk.settle(r, _receiptSig(AGENT_PK, r));
        uint256 paid = usdg.balanceOf(pilotB) - before;
        uint256 minFee = fee < laterFee ? fee : laterFee;
        assertLe(paid, budget);
        assertLe(paid, uint256(toNonce) * minFee);
        assertEq(desk.policy(agentA).budget, budget - paid);
        // What was not paid goes back to the owner only.
        before = usdg.balanceOf(alice);
        vm.prank(alice);
        desk.dismiss(agentA);
        assertEq(usdg.balanceOf(alice) - before, budget - paid);
    }

    function testFuzz_claimNeverPaysMoreThanBondOrSlash(uint256 bond, uint128 slash, uint8 slot, uint128 order) public {
        bond = bound(bond, MIN_BOND, 10_000e6);
        slash = uint128(bound(slash, 0, MIN_BOND));
        _registerPilot(pilotB, 1e6, bond);
        PilotDesk.PolicyInput memory p = _policy(pilotB);
        p.slashUsdg = slash;
        _appoint(agentA, p, 0);
        PilotDesk.Approval memory a = _approval(order, slot, 1);
        bytes memory sig = _approvalSig(PILOT2_PK, a);
        bool breaks = order > 500e6 || (slot != 0 && slot != 1);
        uint256 before = usdg.balanceOf(alice);
        if (!breaks) vm.expectRevert(PilotDesk.NoBreak.selector);
        vm.prank(alice);
        desk.claim(a, sig);
        uint256 paid = usdg.balanceOf(alice) - before;
        assertLe(paid, bond);
        assertLe(paid, slash);
        assertEq(paid, breaks ? (bond < slash ? bond : slash) : 0);
        assertEq(desk.pilot(pilotB).bond, bond - paid);
    }
}

/// A contract agent for receipts (ERC-1271).
contract Wallet1271Local {
    address public immutable signer;

    constructor(address s) {
        signer = s;
    }

    function isValidSignature(bytes32 hash, bytes calldata sig) external view returns (bytes4) {
        if (sig.length != 65) return 0xffffffff;
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        return ecrecover(hash, v, r, s) == signer ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}

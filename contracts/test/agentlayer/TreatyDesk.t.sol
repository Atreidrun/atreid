// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {RosterBase} from "./HandshakeRoster.t.sol";
import {PiVerifier, RevertingVerifier} from "./HandshakeGate.t.sol";
import {TreatyDesk} from "../../src/agentlayer/TreatyDesk.sol";
import {HandshakeRoster} from "../../src/agentlayer/HandshakeRoster.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";

contract TreatyDeskTest is RosterBase {
    PiVerifier pv;
    TreatyDesk desk;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address agentA;
    uint256 leaseA;
    bytes constant GOOD = "good";
    uint128 constant MAX = 100e6;
    uint256 constant FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617;

    function setUp() public override {
        super.setUp();
        pv = new PiVerifier();
        desk = new TreatyDesk(IERC20(address(usdg)), roster, pv, MAX);
        (agentA, leaseA) = _hsAgent(alice, 1, 1111);
        _mintApprove(alice, address(desk), 1000e6);
        _mintApprove(bob, address(desk), 1000e6);
    }

    function _offer() internal view returns (TreatyDesk.Offer memory o) {
        o = TreatyDesk.Offer(bob, 111, 222, 30e6, 20e6, 1 days, 3, uint64(vm.getBlockTimestamp() + 1 days));
    }

    function _signed() internal returns (uint256 id) {
        vm.prank(alice);
        id = desk.propose(_offer());
        vm.prank(bob);
        desk.sign(id);
    }

    /// This hour's roster root, enrolling the agent first when the hour has none.
    function _root() internal returns (uint256 r) {
        uint64 e = roster.epochNow();
        r = roster.rootOf(e);
        if (!roster.isKnownRoot(e, r)) {
            _fresh(leaseA);
            roster.enroll(agentA);
            r = roster.rootOf(e);
        }
    }

    function _comply(uint256 id, uint8 side) internal {
        uint256 r = _root();
        desk.comply(id, side, roster.epochNow(), r, GOOD);
    }

    /// Two hours into period `k`.
    function _at(uint256 id, uint256 k) internal {
        TreatyDesk.Treaty memory t = desk.treaty(id);
        vm.warp(uint256(t.start) + k * t.period + 2 hours);
    }

    function test_constructorChecks() public {
        IERC20 u = IERC20(address(usdg));
        vm.expectRevert(TreatyDesk.InvalidParams.selector);
        new TreatyDesk(IERC20(address(0)), roster, pv, MAX);
        vm.expectRevert(TreatyDesk.InvalidParams.selector);
        new TreatyDesk(u, HandshakeRoster(address(0)), pv, MAX);
        vm.expectRevert(TreatyDesk.InvalidParams.selector);
        new TreatyDesk(u, roster, IVerifier(address(0)), MAX);
        vm.expectRevert(TreatyDesk.InvalidParams.selector);
        new TreatyDesk(u, roster, pv, 0);
    }

    function test_offerChecks() public {
        TreatyDesk.Offer[12] memory bad;
        for (uint256 i; i < 12; ++i) {
            bad[i] = _offer();
        }
        bad[0].counterparty = alice;
        bad[1].counterparty = address(0);
        bad[2].commitmentA = 0;
        bad[3].commitmentB = FIELD;
        bad[4].commitmentB = 111;
        bad[5].bondA = 0;
        bad[6].bondB = MAX + 1;
        bad[7].period = 1 days - 1;
        bad[8].period = 30 days + 1;
        bad[9].periods = 53;
        bad[10].offerUntil = uint64(vm.getBlockTimestamp());
        bad[11].offerUntil = uint64(vm.getBlockTimestamp() + 31 days);
        for (uint256 i; i < 12; ++i) {
            vm.prank(alice);
            vm.expectRevert(TreatyDesk.InvalidParams.selector);
            desk.propose(bad[i]);
        }
    }

    function test_anOfferCanBeTakenBack() public {
        vm.prank(alice);
        uint256 id = desk.propose(_offer());
        assertEq(usdg.balanceOf(address(desk)), 30e6);
        uint256 rest = usdg.balanceOf(alice);
        vm.prank(bob);
        vm.expectRevert(TreatyDesk.NotParty.selector);
        desk.withdrawOffer(id);
        vm.startPrank(alice);
        desk.withdrawOffer(id);
        desk.withdraw();
        vm.expectRevert(TreatyDesk.NothingToWithdraw.selector);
        desk.withdraw();
        vm.stopPrank();
        assertEq(usdg.balanceOf(alice), rest + 30e6);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.WrongState.selector, TreatyDesk.State.WITHDRAWN));
        desk.sign(id);
    }

    function test_onlyTheNamedPartySignsInTime() public {
        vm.prank(alice);
        uint256 id = desk.propose(_offer());
        vm.prank(stranger);
        vm.expectRevert(TreatyDesk.NotParty.selector);
        desk.sign(id);
        vm.warp(vm.getBlockTimestamp() + 1 days + 1);
        vm.prank(bob);
        vm.expectRevert(TreatyDesk.OfferExpired.selector);
        desk.sign(id);
    }

    function test_keptByBothReturnsBothBonds() public {
        uint256 id = _signed();
        for (uint256 k; k < 3; ++k) {
            _at(id, k);
            _comply(id, 1);
            _comply(id, 2);
            if (k < 2) {
                vm.expectRevert(TreatyDesk.NothingDue.selector);
                desk.settle(id);
            }
        }
        desk.settle(id);
        assertEq(uint8(desk.treaty(id).state), uint8(TreatyDesk.State.KEPT));
        assertEq(desk.credits(alice), 30e6);
        assertEq(desk.credits(bob), 20e6);
    }

    function test_aMissedPeriodPaysTheOtherSide() public {
        uint256 id = _signed();
        _at(id, 0);
        _comply(id, 1);
        TreatyDesk.Treaty memory t = desk.treaty(id);
        vm.warp(uint256(t.start) + t.period + 1 hours);
        vm.expectRevert(TreatyDesk.NothingDue.selector);
        desk.settle(id);
        vm.warp(uint256(t.start) + t.period + 1 hours + 1);
        assertEq(desk.duePeriod(id), 0);
        // A late proof can't hide the miss, and the parties can't end it by agreement now.
        uint256 root = _root();
        uint64 e = roster.epochNow();
        vm.expectRevert(TreatyDesk.Overdue.selector);
        desk.comply(id, 2, e, root, GOOD);
        vm.prank(bob);
        vm.expectRevert(TreatyDesk.Overdue.selector);
        desk.agreeToEnd(id);
        vm.prank(stranger);
        desk.settle(id);
        assertEq(uint8(desk.treaty(id).state), uint8(TreatyDesk.State.BROKEN));
        assertEq(desk.treaty(id).brokenBy, 2);
        assertEq(desk.credits(alice), 50e6);
        assertEq(desk.credits(bob), 0);
    }

    function test_bothMissingReturnsBothBonds() public {
        uint256 id = _signed();
        vm.warp(vm.getBlockTimestamp() + 200 days);
        desk.settle(id);
        assertEq(uint8(desk.treaty(id).state), uint8(TreatyDesk.State.VOID));
        assertEq(desk.credits(alice), 30e6);
        assertEq(desk.credits(bob), 20e6);
    }

    function test_anHourFromBeforeTheSignatureIsRefused() public {
        vm.warp((vm.getBlockTimestamp() / 1 hours + 1) * 1 hours + 10 minutes);
        uint256 id = _signed();
        uint256 root = _root();
        uint64 e = roster.epochNow();
        vm.expectRevert(TreatyDesk.BadPeriod.selector);
        desk.comply(id, 1, e, root, GOOD);
    }

    function test_complyChecks() public {
        uint256 id = _signed();
        _at(id, 0);
        uint256 root = _root();
        uint64 e = roster.epochNow();
        vm.expectRevert(TreatyDesk.InvalidParams.selector);
        desk.comply(id, 3, e, root, GOOD);
        vm.expectRevert(TreatyDesk.UnknownRoot.selector);
        desk.comply(id, 1, e, root + 1, GOOD);
        vm.expectRevert(TreatyDesk.UnknownRoot.selector);
        desk.comply(id, 1, e, FIELD, GOOD);
        vm.expectRevert(TreatyDesk.InvalidProof.selector);
        desk.comply(id, 1, e, root, "bad");
        pv.expect(desk.publicInputs(root, e, 111));
        vm.expectRevert(TreatyDesk.InvalidProof.selector);
        desk.comply(id, 2, e, root, GOOD); // side A's proof does not stand for side B
        desk.comply(id, 1, e, root, GOOD);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.AlreadyKept.selector, 0));
        desk.comply(id, 1, e, root, GOOD);
        pv.expect(desk.publicInputs(root, e, 222));
        desk.comply(id, 2, e, root, GOOD);
        // The old roster hour does nothing for the next period.
        _at(id, 1);
        vm.expectRevert(TreatyDesk.BadPeriod.selector);
        desk.comply(id, 1, e, root, GOOD);
    }

    function test_aRevertingVerifierIsARefusal() public {
        desk = new TreatyDesk(IERC20(address(usdg)), roster, new RevertingVerifier(), MAX);
        _mintApprove(alice, address(desk), 30e6);
        _mintApprove(bob, address(desk), 20e6);
        uint256 id = _signed();
        _at(id, 0);
        uint256 root = _root();
        uint64 e = roster.epochNow();
        vm.expectRevert(TreatyDesk.InvalidProof.selector);
        desk.comply(id, 1, e, root, GOOD);
    }

    function test_endByAgreement() public {
        uint256 id = _signed();
        vm.prank(stranger);
        vm.expectRevert(TreatyDesk.NotParty.selector);
        desk.agreeToEnd(id);
        vm.prank(alice);
        desk.agreeToEnd(id);
        assertEq(uint8(desk.treaty(id).state), uint8(TreatyDesk.State.SIGNED));
        vm.prank(bob);
        desk.agreeToEnd(id);
        assertEq(uint8(desk.treaty(id).state), uint8(TreatyDesk.State.ENDED));
        assertEq(desk.credits(alice), 30e6);
        assertEq(desk.credits(bob), 20e6);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.WrongState.selector, TreatyDesk.State.ENDED));
        desk.settle(id);
    }

    function test_lists() public {
        uint256 id = _signed();
        assertEq(desk.treatyCount(), 1);
        assertEq(desk.treatiesOf(alice)[0], id);
        assertEq(desk.treatiesOf(bob)[0], id);
        vm.expectRevert(abi.encodeWithSelector(TreatyDesk.UnknownTreaty.selector, 9));
        desk.treaty(9);
    }

    /// Random compliance over every period: what goes in comes out, and only to the two parties.
    function testFuzz_bondsAreConserved(uint256 moves, uint128 bondA, uint128 bondB, uint8 periods) public {
        TreatyDesk.Offer memory o = _offer();
        o.bondA = uint128(bound(bondA, 1, MAX));
        o.bondB = uint128(bound(bondB, 1, MAX));
        o.periods = uint8(bound(periods, 1, 5));
        vm.prank(alice);
        uint256 id = desk.propose(o);
        vm.prank(bob);
        desk.sign(id);
        for (uint256 k; k < o.periods; ++k) {
            _at(id, k);
            if (desk.duePeriod(id) != type(uint256).max) break;
            // Each side keeps a period three times out of four.
            if ((moves >> (4 * k)) & 3 != 0) _comply(id, 1);
            if ((moves >> (4 * k + 2)) & 3 != 0) _comply(id, 2);
        }
        vm.warp(uint256(desk.treaty(id).start) + (uint256(o.periods) + 1) * o.period);
        desk.settle(id);
        uint256 total = uint256(o.bondA) + o.bondB;
        assertEq(desk.credits(alice) + desk.credits(bob), total);
        assertEq(usdg.balanceOf(address(desk)), total);
        if (desk.credits(alice) != 0) {
            vm.prank(alice);
            desk.withdraw();
        }
        if (desk.credits(bob) != 0) {
            vm.prank(bob);
            desk.withdraw();
        }
        assertEq(usdg.balanceOf(address(desk)), 0);
    }
}

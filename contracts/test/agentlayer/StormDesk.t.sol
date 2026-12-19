// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AgentLayerBase} from "./AgentLayerBase.t.sol";
import {PiVerifier} from "./HandshakeGate.t.sol";
import {PilotDesk} from "../../src/agentlayer/PilotDesk.sol";
import {StormDesk} from "../../src/agentlayer/StormDesk.sol";
import {RiskEngine} from "../../src/RiskEngine.sol";
import {PriceEpochs} from "../../src/veil/PriceEpochs.sol";
import {ShieldedPool} from "../../src/veil/ShieldedPool.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";
import {SLOTS} from "../../src/libraries/Slots.sol";
import {MockERC20} from "../mocks/Mocks.sol";

contract StormDeskTest is AgentLayerBase {
    PilotDesk pilots;
    StormDesk desk;
    PiVerifier stormV;
    uint128 constant FEE = 0.5e6;
    bytes constant GOOD = "good";
    address alice = makeAddr("alice");
    uint256 nextNote = 900_001;

    function setUp() public override {
        super.setUp();
        pilots = new PilotDesk(IERC20(address(usdg)), reg, 25e6, 1000e6);
        stormV = new PiVerifier();
        desk = new StormDesk(pool, risk, epochs, pilots, stormV, IERC20(address(usdg)), FEE);
    }

    // ---------- helpers ----------

    function _drops(uint16 nvdaDrop) internal pure returns (uint16[32] memory d) {
        d[1] = nvdaDrop;
    }

    function _pilot(string memory name) internal returns (address p) {
        p = makeAddr(name);
        _mintApprove(p, address(pilots), 25e6);
        vm.prank(p);
        pilots.registerPilot(1e6, 25e6, "storms");
    }

    function _submit(address p, uint16 drop) internal {
        vm.prank(p);
        desk.submitStorm(_drops(drop));
    }

    function _nextWeek() internal returns (uint64 w) {
        w = desk.weekNow() + 1;
        vm.warp(uint256(w) * 7 days);
    }

    /// Opens a price epoch with NVDA at `usd`.
    function _epochAt(uint256 usd) internal returns (uint64) {
        vm.warp(vm.getBlockTimestamp() + 301);
        nvdaFeed.set(int256(usd * 1e8), vm.getBlockTimestamp());
        assertTrue(epochs.poke());
        return epochs.current();
    }

    function _indebted() internal returns (uint256 id) {
        id = _leaseAt(alice, 1);
        _vaultBorrow(id, 100e6);
        vm.warp(vm.getBlockTimestamp() + 2 hours); // past the gap between two health proofs in one epoch
    }

    function _leaseArgs(uint256 id) internal returns (ShieldedPool.LeaseArgs memory a) {
        a = _args(id, nextNote, nextNote + 1);
        nextNote += 2;
    }

    function _rate(uint256 id, uint8 level, bytes memory proof) internal {
        ShieldedPool.LeaseArgs memory a = _leaseArgs(id);
        uint256 d = vault.debtOf(id);
        vm.prank(alice);
        desk.rate(a, d, 0, hex"01", level, proof);
    }

    // ---------- deploy ----------

    function test_constructorWantsOneCore() public {
        IERC20 u = IERC20(address(usdg));
        MockERC20 other = new MockERC20("Other", "OTH", 6);
        vm.expectRevert(StormDesk.InvalidParams.selector);
        new StormDesk(pool, risk, epochs, pilots, IVerifier(address(0)), u, FEE);
        vm.expectRevert(StormDesk.InvalidParams.selector);
        new StormDesk(pool, RiskEngine(address(1)), epochs, pilots, stormV, u, FEE);
        vm.expectRevert(StormDesk.InvalidParams.selector);
        new StormDesk(pool, risk, PriceEpochs(address(1)), pilots, stormV, u, FEE);
        vm.expectRevert(StormDesk.InvalidParams.selector);
        new StormDesk(pool, risk, epochs, pilots, stormV, IERC20(address(other)), FEE);
        vm.mockCall(address(pilots), abi.encodeWithSignature("usdg()"), abi.encode(address(other)));
        vm.expectRevert(StormDesk.InvalidParams.selector);
        new StormDesk(pool, risk, epochs, pilots, stormV, u, FEE);
    }

    // ---------- storms ----------

    function test_onlyActivePilotsSubmitOncePerWeek() public {
        vm.expectRevert(StormDesk.NotActivePilot.selector);
        desk.submitStorm(_drops(1000));
        address p = _pilot("p1");
        _submit(p, 1000);
        assertEq(desk.submissions(desk.weekNow() + 1).length, 1);
        vm.prank(p);
        vm.expectRevert(StormDesk.AlreadySubmitted.selector);
        desk.submitStorm(_drops(2000));
        vm.prank(p);
        pilots.requestExit();
        _nextWeek();
        vm.prank(p);
        vm.expectRevert(StormDesk.NotActivePilot.selector);
        desk.submitStorm(_drops(1000));
    }

    function test_stormsMustBeBroadAndBounded() public {
        address p = _pilot("p1");
        uint16[32][4] memory bad;
        bad[0] = _drops(499);
        bad[1] = _drops(9001);
        bad[2] = _drops(1000);
        bad[2][0] = 1; // USDG can't fall
        bad[3] = _drops(1000);
        bad[3][2] = 1000; // not listed
        for (uint256 i; i < 4; ++i) {
            assertFalse(desk.validStorm(bad[i]));
            vm.prank(p);
            vm.expectRevert(StormDesk.BadStorm.selector);
            desk.submitStorm(bad[i]);
        }
        MockERC20 t = new MockERC20("MOCK_TSLA", "TSLA", 18);
        vm.prank(admin);
        risk.listAsset(address(t), RiskEngine.AssetParams(true, 0, 0, 5000, 3500, 6500, 5000, 800, 3000, 2500e18));
        uint16[32] memory d = _drops(1000);
        assertFalse(desk.validStorm(d)); // every listed asset must fall
        d[2] = 3001;
        assertFalse(desk.validStorm(d)); // a single name storm
        d[2] = 3000;
        assertTrue(desk.validStorm(d));
    }

    function test_catalogueHashMatchesCircuitVector() public view {
        assertEq(
            desk.stormHash(_drops(6000)), 11982469130997304647566758646690173623611215640284512462478714773488857733958
        );
    }

    /// The same vector as the `storm` circuit test: week 2977, a fall of 60 percent as the Pilot storm.
    function test_catalogueMatchesTheCircuit() public {
        vm.warp(2976 * 7 days + 1);
        _submit(_pilot("p1"), 6000);
        desk.finalize(_nextWeek());
        assertEq(desk.weekNow(), 2977);
        assertEq(
            desk.catalogueHash(2977), 12431557945669394239560024899165954933039018416259845801148306910970154999323
        );
    }

    function test_finalizeWithoutPilotsRepeatsTheHardStorm() public {
        uint64 w = desk.weekNow();
        vm.expectRevert(abi.encodeWithSelector(StormDesk.NotThisWeek.selector, w + 1));
        desk.finalize(w + 1);
        desk.finalize(w);
        vm.expectRevert(StormDesk.AlreadyFinalized.selector);
        desk.finalize(w);
        (uint16[32][4] memory s, address[4] memory who,) = desk.catalogue(w);
        assertEq(s[0][1], 1000);
        assertEq(s[1][1], 3000);
        assertEq(s[2][1], 3000);
        assertEq(s[3][1], 3000);
        assertEq(s[0][0], 0);
        assertEq(s[0][2], 0);
        assertEq(who[2], address(0));
        assertTrue(desk.catalogueHash(w) != 0);
    }

    function test_aSubmissionIsLockedBeforeItsWeek() public {
        address p = _pilot("p1");
        _submit(p, 6000);
        desk.finalize(desk.weekNow());
        (, address[4] memory who,) = desk.catalogue(desk.weekNow());
        assertEq(who[2], address(0));
        uint64 w = _nextWeek();
        desk.finalize(w);
        (, who,) = desk.catalogue(w);
        assertEq(who[2], p);
    }

    function test_aStormThatNoLongerFitsIsSkipped() public {
        _submit(_pilot("p1"), 6000);
        uint64 w = _nextWeek();
        MockERC20 t = new MockERC20("MOCK_TSLA", "TSLA", 18);
        vm.prank(admin);
        risk.listAsset(address(t), RiskEngine.AssetParams(true, 0, 0, 5000, 3500, 6500, 5000, 800, 3000, 2500e18));
        desk.finalize(w);
        (uint16[32][4] memory s, address[4] memory who,) = desk.catalogue(w);
        assertEq(who[2], address(0));
        assertEq(s[2][2], 3000);
    }

    /// 16 submissions and all 31 assets listed must fit the 16,777,216 gas limit of one transaction (EIP-7825).
    function test_finalizeFitsOneTransaction() public {
        for (uint256 i = 2; i < SLOTS; ++i) {
            MockERC20 t = new MockERC20("MOCK", "M", 18);
            vm.prank(admin);
            risk.listAsset(address(t), RiskEngine.AssetParams(true, 0, 0, 5000, 3500, 6500, 5000, 800, 3000, 2500e18));
        }
        uint16[32] memory d;
        for (uint256 i = 1; i < SLOTS; ++i) {
            d[i] = uint16(2000 + i);
        }
        for (uint256 i; i < 16; ++i) {
            address p = _pilot(string.concat("p", vm.toString(i)));
            vm.prank(p);
            desk.submitStorm(d);
        }
        address late = _pilot("late");
        vm.prank(late);
        vm.expectRevert(StormDesk.CatalogueFull.selector);
        desk.submitStorm(d);
        uint64 w = _nextWeek();
        uint256 g = gasleft();
        desk.finalize(w);
        g -= gasleft();
        emit log_named_uint("finalize gas", g);
        assertLt(g, 16_000_000);
    }

    // ---------- score ----------

    function test_closenessGoesBothWays() public view {
        uint128[SLOTS] memory a;
        uint128[SLOTS] memory b;
        (a[1], b[1]) = (100e18, 80e18);
        (bool ok, uint256 s) = desk.closeness(_drops(2000), a, b);
        assertTrue(ok);
        assertEq(s, 10_000);
        (, s) = desk.closeness(_drops(1000), a, b);
        assertEq(s, 5000);
        (, s) = desk.closeness(_drops(4000), a, b);
        assertEq(s, 5000);
        b[1] = 98e18; // a quiet week is never scored
        (ok,) = desk.closeness(_drops(500), a, b);
        assertFalse(ok);
        b[1] = 0;
        (ok,) = desk.closeness(_drops(500), a, b);
        assertFalse(ok);
    }

    function test_scoreRanksPilots() public {
        address good = _pilot("good");
        address wild = _pilot("wild");
        _submit(wild, 9000);
        _submit(good, 2000);
        uint64 before = epochs.current();
        uint64 w = _nextWeek();
        desk.finalize(w);
        uint64 first = _epochAt(200);
        uint64 mid = _epochAt(180);
        uint64 low = _epochAt(160); // 20% down

        vm.expectRevert(StormDesk.NoPilotStorm.selector);
        desk.scoreStorm(w, 0, first, low);
        vm.expectRevert(StormDesk.BadEpoch.selector);
        desk.scoreStorm(w, 2, before, low); // opened before the week
        vm.expectRevert(StormDesk.BadEpoch.selector);
        desk.scoreStorm(w, 2, mid, low); // not the first
        vm.expectRevert(StormDesk.BadEpoch.selector);
        desk.scoreStorm(w, 2, first, first);

        desk.scoreStorm(w, 3, first, mid);
        assertEq(desk.pilotScore(good), 5000);
        desk.scoreStorm(w, 3, first, low);
        assertEq(desk.pilotScore(good), 10_000);
        vm.expectRevert(StormDesk.NotBetter.selector);
        desk.scoreStorm(w, 3, first, mid);
        desk.scoreStorm(w, 2, first, low);
        assertEq(desk.pilotScore(wild), 2222);

        // The better Pilot now gets the first place although it sent its storm later.
        _submit(wild, 9000);
        _submit(good, 2000);
        uint64 w2 = _nextWeek();
        desk.finalize(w2);
        (, address[4] memory who,) = desk.catalogue(w2);
        assertEq(who[2], good);
        assertEq(who[3], wild);
        assertEq(desk.pilotScore(good), 5000); // the unscored storm counts as 0
        uint64 next = _epochAt(150);
        vm.expectRevert(StormDesk.BadEpoch.selector);
        desk.scoreStorm(w, 2, first, next); // after the week
    }

    // ---------- ratings ----------

    function test_rateProvesHealthChecksTheSameNoteAndPaysPilots() public {
        address p1 = _pilot("p1");
        address p2 = _pilot("p2");
        uint256 id = _indebted();
        _submit(p1, 2000);
        _submit(p2, 2500);
        uint64 w = _nextWeek();
        desk.finalize(w);
        _epochAt(190);
        ShieldedPool.LeaseArgs memory a = _leaseArgs(id);
        bytes32[] memory pi = desk.publicInputs(id, a.newCommitment, a.priceEpoch, w, 2);
        assertEq(pi.length, 38);
        assertEq(uint256(pi[0]), id);
        assertEq(uint256(pi[1]), a.newCommitment);
        assertEq(uint256(pi[3]), 190e18);
        assertEq(pi[35], risk.paramsHash());
        assertEq(uint256(pi[36]), desk.catalogueHash(w));
        assertEq(uint256(pi[37]), 2);
        stormV.expect(pi);
        _mintApprove(alice, address(desk), FEE);
        uint256 d = vault.debtOf(id);
        vm.prank(alice);
        desk.rate(a, d, 0, hex"01", 2, GOOD);
        assertEq(leases.lease(id).lastProof, uint64(vm.getBlockTimestamp()));
        StormDesk.Rating memory r = desk.rating(id);
        assertEq(r.level, 2);
        assertEq(r.week, w);
        assertEq(r.commitment, a.newCommitment);
        assertEq(desk.credits(p1) + desk.credits(p2), FEE);
        assertEq(desk.credits(p1), FEE / 2);
        vm.prank(p1);
        desk.withdrawFees();
        assertEq(usdg.balanceOf(p1), FEE / 2);
        vm.prank(p1);
        vm.expectRevert(StormDesk.NothingToWithdraw.selector);
        desk.withdrawFees();
        vm.expectRevert(abi.encodeWithSelector(StormDesk.AlreadyRated.selector, w));
        desk.rate(a, d, 0, hex"01", 3, GOOD);
    }

    function test_noPilotStormNoFee() public {
        uint256 id = _indebted();
        desk.finalize(desk.weekNow());
        _rate(id, 1, GOOD);
        assertEq(desk.rating(id).level, 1);
        assertEq(usdg.balanceOf(address(desk)), 0);
    }

    function test_rateRefusals() public {
        uint256 id = _indebted();
        ShieldedPool.LeaseArgs memory a = _leaseArgs(id);
        uint256 d = vault.debtOf(id);
        vm.expectRevert(abi.encodeWithSelector(StormDesk.NotFinalized.selector, desk.weekNow()));
        desk.rate(a, d, 0, hex"01", 1, GOOD);
        desk.finalize(desk.weekNow());
        vm.expectRevert(StormDesk.BadLevel.selector);
        desk.rate(a, d, 0, hex"01", 0, GOOD);
        vm.expectRevert(StormDesk.BadLevel.selector);
        desk.rate(a, d, 0, hex"01", 5, GOOD);
        vm.expectRevert(StormDesk.InvalidProof.selector);
        desk.rate(a, d, 0, hex"01", 1, "bad");
        assertFalse(pool.nullifierUsed(a.nullifier)); // the health proof is undone with it
        uint256 empty = _leaseAt(alice, 1);
        ShieldedPool.LeaseArgs memory b = _leaseArgs(empty);
        vm.expectRevert(StormDesk.NoDebt.selector);
        desk.rate(b, 0, 0, hex"01", 1, GOOD);
    }

    function test_aFailedHealthProofRevertsTheRating() public {
        uint256 id = _indebted();
        desk.finalize(desk.weekNow());
        verifier.setAccept(false);
        ShieldedPool.LeaseArgs memory a = _leaseArgs(id);
        uint256 d = vault.debtOf(id);
        vm.expectRevert();
        desk.rate(a, d, 0, hex"01", 1, GOOD);
        assertEq(desk.rating(id).level, 0);
    }

    // ---------- fuzz (docs/20 section 5) ----------

    function testFuzz_acceptedStormsAreBroad(uint256 seed, uint8 listedSeed) public {
        uint256 listed = bound(listedSeed, 2, 6);
        for (uint256 i = 2; i < listed; ++i) {
            MockERC20 t = new MockERC20("MOCK", "M", 18);
            vm.prank(admin);
            risk.listAsset(address(t), RiskEngine.AssetParams(true, 0, 0, 5000, 3500, 6500, 5000, 800, 3000, 2500e18));
        }
        uint16[32] memory d;
        uint256 min = type(uint256).max;
        uint256 max;
        for (uint256 i = 1; i < listed; ++i) {
            d[i] = uint16(bound(uint256(keccak256(abi.encode(seed, i))), 400, 4000));
            if (d[i] < min) min = d[i];
            if (d[i] > max) max = d[i];
        }
        assertEq(desk.validStorm(d), min >= 500 && max <= 3 * min);
        d[listed] = 1000;
        assertFalse(desk.validStorm(d));
    }

    function testFuzz_publicInputsComeFromTheChain(uint256 id, uint256 commitment, uint8 level) public {
        uint64 w = desk.weekNow();
        desk.finalize(w);
        uint64 e = epochs.current();
        bytes32[] memory pi = desk.publicInputs(id, commitment, e, w, level);
        PriceEpochs.Epoch memory ep = epochs.epoch(e);
        for (uint256 i; i < SLOTS; ++i) {
            assertEq(uint256(pi[2 + i]), ep.prices[i]);
        }
        assertEq(uint256(pi[34]), epochs.epochMoveBps());
        assertEq(pi[35], risk.paramsHash());
        assertEq(uint256(pi[36]), desk.catalogueHash(w));
        assertEq(uint256(pi[37]), level);
    }

    /// Every fee paid in is owed to exactly one Pilot, and the desk can always pay all of them.
    function testFuzz_feesAlwaysCoverCredits(uint8 weeksRun, uint8 pilotSeed) public {
        address[2] memory ps = [_pilot("p1"), _pilot("p2")];
        uint256 id = _indebted();
        uint256 n = bound(weeksRun, 1, 4);
        uint256 paid;
        for (uint256 i; i < n; ++i) {
            uint256 pick = uint256(keccak256(abi.encode(pilotSeed, i))) % 4;
            if (pick & 1 != 0) _submit(ps[0], 2000);
            if (pick & 2 != 0) _submit(ps[1], 2000);
            desk.finalize(_nextWeek());
            _mintApprove(alice, address(desk), FEE);
            if (pick != 0) paid += FEE;
            _rate(id, 1, GOOD);
            assertEq(usdg.balanceOf(address(desk)), paid);
            assertEq(desk.credits(ps[0]) + desk.credits(ps[1]), paid);
        }
        for (uint256 k; k < 2; ++k) {
            if (desk.credits(ps[k]) == 0) continue;
            vm.prank(ps[k]);
            desk.withdrawFees();
        }
        assertEq(usdg.balanceOf(address(desk)), 0);
    }
}

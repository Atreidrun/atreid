// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {VeilBase} from "./VeilBase.t.sol";
import {ShieldedPool} from "../../src/veil/ShieldedPool.sol";
import {LeaseRegistry} from "../../src/veil/LeaseRegistry.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";
import {SLOTS} from "../../src/libraries/Slots.sol";

/// End to end through ShieldedPool with real proofs for every pool circuit.
///
/// The steps live in test/fixtures/scenario/steps.json, written by ops/scripts/gen-pool-scenario.ts
/// from the same chain state (fixed timestamps, so everything is deterministic):
///   1. PoolScenarioDry.test_dumpState writes state.json (parameters, asset addresses, shares).
///   2. The script writes stage 1 steps; PoolScenarioDry.test_runStage1 runs them with mock verifiers
///      and writes the live debt at the reel-in moment to debt.json.
///   3. The script writes every step; the Railway circuits job proves them into fixtures/scenario/proofs.
///   4. PoolScenarioReal.test_fullScenario runs every step with the bb verifiers and the real proofs.
abstract contract PoolScenarioBase is VeilBase {
    string constant DIR = "test/fixtures/scenario/";
    string sc;
    mapping(bytes32 => IVerifier) realVerifier;

    function _real() internal pure virtual returns (bool);

    function _beforeDeploy() internal override {
        // Deployed in both modes so every later address is the same in the dry and the real run.
        string[13] memory names = [
            "lease_open",
            "fund",
            "trade",
            "claim",
            "borrow",
            "repay",
            "health",
            "withdraw",
            "tier",
            "operator",
            "reel",
            "lender_withdraw",
            "retire"
        ];
        for (uint256 i; i < names.length; ++i) {
            realVerifier[bytes32(bytes(names[i]))] =
                IVerifier(deployCode(string.concat("verifiers/", names[i], ".sol:HonkVerifier")));
        }
    }

    function _verifierFor(bytes32 id) internal override returns (IVerifier) {
        return _real() ? realVerifier[id] : verifier;
    }

    function _lanternPub() internal view override returns (uint256, uint256) {
        // The test Lantern key 7 x G, the same one every lease_open witness encrypts to.
        bytes memory raw = vm.readFileBinary("test/fixtures/proofs/lease_open/public_inputs");
        uint256 x;
        uint256 y;
        assembly ("memory-safe") {
            x := mload(add(raw, 192))
            y := mload(add(raw, 224))
        }
        return (x, y);
    }

    // ---------- step reading ----------

    function _k(uint256 i, string memory f) internal pure returns (string memory) {
        return string.concat(".steps[", vm.toString(i), "].", f);
    }

    function _u(uint256 i, string memory f) internal view returns (uint256) {
        return vm.parseUint(vm.parseJsonString(sc, _k(i, f)));
    }

    function _s(uint256 i, string memory f) internal view returns (string memory) {
        return vm.parseJsonString(sc, _k(i, f));
    }

    function _proof(uint256 i) internal view returns (bytes memory) {
        if (!_real()) return hex"01";
        return vm.readFileBinary(string.concat(DIR, "proofs/", _s(i, "id"), "/proof"));
    }

    function _la(uint256 i) internal view returns (ShieldedPool.LeaseArgs memory a) {
        a.leaseId = _u(i, "leaseId");
        a.root = _u(i, "root");
        a.nullifier = _u(i, "nullifier");
        a.newCommitment = _u(i, "newCommitment");
        a.priceEpoch = uint64(_u(i, "priceEpoch"));
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }

    // ---------- runner ----------

    function _runSteps(string memory file, bool dumpDebt) internal returns (uint256 n) {
        sc = vm.readFile(string.concat(DIR, file));
        while (vm.keyExistsJson(sc, string.concat(".steps[", vm.toString(n), "]"))) ++n;
        for (uint256 i; i < n; ++i) {
            vm.warp(_u(i, "time"));
            _step(i, dumpDebt);
        }
    }

    function _step(uint256 i, bool dumpDebt) internal {
        string memory kind = _s(i, "kind");
        if (_eq(kind, "shield")) {
            uint256 amount = _u(i, "amount");
            vm.startPrank(lender);
            usdg.approve(address(pool), amount);
            uint256 c = pool.shieldDeposit(amount, _u(i, "ownerKeyHash"), _u(i, "salt"), "");
            vm.stopPrank();
            assertEq(c, _u(i, "commitment"), "lender commitment");
            vm.prank(guardian);
            pool.proposeAssociationRoot(_u(i, "assocRoot"));
        } else if (_eq(kind, "open")) {
            ShieldedPool.OpenArgs memory a;
            a.owner = owner;
            a.ownerKeyHash = _u(i, "ownerKeyHash");
            a.operatorKeyHash = _u(i, "operatorKeyHash");
            a.leaseKeyHash = _u(i, "leaseKeyHash");
            a.viewKeyHash = _u(i, "viewKeyHash");
            for (uint256 j; j < 5; ++j) {
                a.escape[j] = _u(i, string.concat("escape", vm.toString(j)));
            }
            a.commitment = _u(i, "commitment");
            assertEq(pool.openLease(a, _proof(i)), _u(i, "leaseId"), "lease id");
        } else if (_eq(kind, "fund")) {
            uint256 amount = _u(i, "amount");
            usdg.mint(owner, amount);
            vm.startPrank(owner);
            usdg.approve(address(pool), amount);
            pool.fund(amount, _u(i, "root"), _u(i, "nullifier"), _u(i, "newCommitment"), "", _proof(i));
            vm.stopPrank();
        } else if (_eq(kind, "health")) {
            pool.proveHealth(_la(i), _u(i, "debt"), uint8(_u(i, "band")), _proof(i));
        } else if (_eq(kind, "unshield")) {
            uint256 before = usdg.balanceOf(lender);
            pool.unshield(_u(i, "root"), _u(i, "nullifier"), lender, _u(i, "shares"), _u(i, "assocRoot"), _proof(i));
            assertGt(usdg.balanceOf(lender), before, "lender paid");
        } else if (_eq(kind, "tier")) {
            pool.proveTier(_la(i), uint8(_u(i, "tier")), uint32(_u(i, "epochDay")), _proof(i));
        } else if (_eq(kind, "applyTier")) {
            credit.applyTier(_u(i, "leaseId"));
            assertEq(credit.tierOf(_u(i, "leaseId")), 1, "tier 1");
        } else if (_eq(kind, "borrow")) {
            pool.borrow(_la(i), _u(i, "amount"), _u(i, "debtBefore"), _proof(i));
        } else if (_eq(kind, "trade")) {
            ShieldedPool.TradeArgs memory t;
            t.root = _u(i, "root");
            t.nullifier = _u(i, "nullifier");
            t.pendingCommitment = _u(i, "pendingCommitment");
            t.slotIn = uint8(_u(i, "slotIn"));
            t.slotOut = uint8(_u(i, "slotOut"));
            t.amountIn = _u(i, "amountIn");
            t.minOut = _u(i, "minOut");
            t.batchId = uint64(_u(i, "batchId"));
            t.priceEpoch = uint64(_u(i, "priceEpoch"));
            pool.trade(t, _proof(i));
        } else if (_eq(kind, "settle")) {
            nvdaFeed.set(180e8, block.timestamp); // a fresh oracle answer for settlement
            router.setRate(1e12, 180); // 180 USDG raw -> 1 NVDA
            nvda.mint(address(router), 10e18);
            settler.settle(uint64(_u(i, "batchId")));
            assertFalse(settler.result(uint64(_u(i, "batchId")), 1).failed, "batch filled");
        } else if (_eq(kind, "claim")) {
            pool.claimFill(
                _u(i, "root"),
                _u(i, "pendingNullifier"),
                _u(i, "newCommitment"),
                uint64(_u(i, "batchId")),
                uint8(_u(i, "slotIn")),
                uint8(_u(i, "slotOut")),
                "",
                _proof(i)
            );
        } else if (_eq(kind, "repay")) {
            pool.repay(_la(i), _u(i, "amount"), _u(i, "debtAfter"), _proof(i));
        } else if (_eq(kind, "withdraw")) {
            uint256 before = usdg.balanceOf(owner);
            pool.withdraw(_la(i), uint8(_u(i, "slot")), _u(i, "amount"), _u(i, "debt"), _proof(i));
            assertEq(usdg.balanceOf(owner) - before, _u(i, "amount"), "withdrawn to owner");
        } else if (_eq(kind, "operator")) {
            pool.setOperator(_la(i), _u(i, "isCut") == 1, _proof(i));
        } else if (_eq(kind, "lapse")) {
            uint256 id = _u(i, "leaseId");
            leases.markLapsed(id);
            leases.revealEscape(id, _u(i, "leaseSecret"), _u(i, "viewKey"));
            if (dumpDebt) {
                vault.syncTier(id); // what reelIn does first
                vm.writeJson(
                    string.concat('{"debt":"', vm.toString(vault.debtOf(id)), '"}'), string.concat(DIR, "debt.json")
                );
            }
        } else if (_eq(kind, "reel")) {
            ShieldedPool.ReelArgs memory r;
            r.leaseId = _u(i, "leaseId");
            r.root = _u(i, "root");
            r.nullifier = _u(i, "nullifier");
            r.remainingCommitment = _u(i, "remainingCommitment");
            r.debt = _u(i, "debt");
            r.usdgFirst = _u(i, "usdgFirst");
            r.repayRequested = _u(i, "repayRequested");
            r.repay = _u(i, "repay");
            r.seizeSlot = uint8(_u(i, "seizeSlot"));
            r.seize = _u(i, "seize");
            r.emptied = _u(i, "emptied") == 1;
            r.priceEpoch = uint64(_u(i, "priceEpoch"));
            r.minSeize = r.seize;
            usdg.mint(reeler, r.repay);
            vm.startPrank(reeler);
            usdg.approve(address(pool), r.repay);
            pool.reelIn(r, _proof(i));
            vm.stopPrank();
            assertEq(nvda.balanceOf(reeler), r.seize, "seized to reeler");
        } else if (_eq(kind, "retire")) {
            pool.retireLease(_u(i, "leaseId"), _u(i, "root"), _u(i, "nullifier"), _proof(i));
            assertEq(uint8(leases.status(_u(i, "leaseId"))), uint8(LeaseRegistry.Status.RETIRED), "retired");
        } else {
            revert(string.concat("unknown step ", kind));
        }
    }
}

contract PoolScenarioDry is PoolScenarioBase {
    function _real() internal pure override returns (bool) {
        return false;
    }

    /// Chain values the witness script needs. Same setup as the real run.
    function test_dumpState() public {
        string memory o = "state";
        uint256[] memory f = new uint256[](7 + SLOTS * 9);
        (uint16 a0, uint16 a1, uint16 a2, uint64 a3, uint128 a4, uint32 a5, uint16 a6) = risk.g();
        (f[0], f[1], f[2], f[3], f[4], f[5], f[6]) = (a0, a1, a2, a3, a4, a5, a6);
        for (uint256 i; i < risk.assetCount(); ++i) {
            address asset = risk.assets(i);
            (
                bool en,
                uint8 slot,
                uint8 dec,
                uint16 lo,
                uint16 lc,
                uint16 to,
                uint16 tc,
                uint16 bonus,,
                uint128 maxExp
            ) = risk.params(asset);
            uint256 b = 7 + uint256(slot) * 9;
            (f[b], f[b + 1], f[b + 2], f[b + 3], f[b + 4]) = (uint160(asset), en ? 1 : 0, dec, lo, lc);
            (f[b + 5], f[b + 6], f[b + 7], f[b + 8]) = (to, tc, bonus, maxExp);
        }
        string[] memory fs = new string[](f.length);
        for (uint256 i; i < f.length; ++i) {
            fs[i] = vm.toString(f[i]);
        }
        vm.serializeString(o, "paramsFields", fs);
        vm.serializeString(o, "paramsHash", vm.toString(uint256(risk.paramsHash())));
        vm.serializeString(o, "lender", vm.toString(uint256(uint160(lender))));
        vm.serializeString(o, "t0", vm.toString(block.timestamp));
        vm.serializeString(o, "tierDelay", vm.toString(uint256(credit.tierDelay())));
        vm.serializeString(o, "epochMoveBps", vm.toString(uint256(epochs.epochMoveBps())));
        vm.serializeString(o, "nextLeaseId", vm.toString(leases.nextLeaseId()));
        string memory out = vm.serializeString(o, "sharesFor1000", vm.toString(vault.previewDeposit(1_000e6)));
        vm.writeJson(out, string.concat(DIR, "state.json"));
        assertEq(epochs.current(), 0);
    }

    /// Stage 1 with mock proofs: the state the reel-in witness needs (live debt after the lapse).
    function test_runStage1() public {
        if (!vm.exists(string.concat(DIR, "stage1.json"))) return;
        _runSteps("stage1.json", true);
    }
}

contract PoolScenarioReal is PoolScenarioBase {
    function _real() internal pure override returns (bool) {
        return true;
    }

    function test_fullScenario() public {
        uint256 n = _runSteps("steps.json", false);
        assertGe(n, 25);
        assertEq(uint8(leases.status(1)), uint8(LeaseRegistry.Status.LAPSED));
        assertEq(epochs.current(), 0);
    }
}

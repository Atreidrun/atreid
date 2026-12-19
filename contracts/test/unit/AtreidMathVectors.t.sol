// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {AtreidMath} from "../../src/libraries/AtreidMath.sol";

/// Checks AtreidMath against packages/shared/test-vectors/math.json (docs/05, phase 2).
contract AtreidMathVectorsTest is Test {
    function test_vectors() public view {
        string memory json = vm.readFile("../packages/shared/test-vectors/math.json");
        uint256 n;
        while (vm.keyExistsJson(json, string.concat(".cases[", vm.toString(n), "]"))) ++n;
        assertGe(n, 200);
        for (uint256 i; i < n; ++i) {
            string memory p = string.concat(".cases[", vm.toString(i), "]");
            uint256 v = AtreidMath.assetValue(
                vm.parseUint(vm.parseJsonString(json, string.concat(p, ".input.balance"))),
                vm.parseUint(vm.parseJsonString(json, string.concat(p, ".input.priceWad"))),
                uint8(vm.parseJsonUint(json, string.concat(p, ".input.decimals")))
            );
            uint256 u =
                AtreidMath.assetValue(vm.parseUint(vm.parseJsonString(json, string.concat(p, ".input.usdg"))), 1e18, 6);
            uint256 d = AtreidMath.debtUsd(
                vm.parseUint(vm.parseJsonString(json, string.concat(p, ".input.debtUsdg"))), 1e18, 6
            );
            uint256[] memory values = new uint256[](2);
            uint256[] memory ltv = new uint256[](2);
            uint256[] memory lt = new uint256[](2);
            (values[0], values[1], ltv[0], ltv[1], lt[0], lt[1]) = (v, u, 5000, 9500, 6500, 9500);
            AtreidMath.Risk memory r = AtreidMath.risk(values, ltv, lt, d);
            _eq(json, p, ".output.value", v);
            _eq(json, p, ".output.debtUsd", d);
            _eq(json, p, ".output.tensionWad", r.tensionWad);
            _eq(json, p, ".output.borrowTensionWad", r.borrowTensionWad);
            _eq(json, p, ".output.equityBps", r.equityBps);
            _eq(json, p, ".output.liqCapacityUsd", r.liqCapacityUsd);
        }
    }

    function _eq(string memory json, string memory p, string memory k, uint256 got) internal pure {
        assertEq(got, vm.parseUint(vm.parseJsonString(json, string.concat(p, k))), string.concat(p, k));
    }
}

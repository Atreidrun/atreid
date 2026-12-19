// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {AtreidMath} from "../../src/libraries/AtreidMath.sol";

/// The parts of docs/05 the circuits compute and Solidity mirrors: theta, stale values and reel-in.
/// Numbers from the worked example in docs/05 section 7.
contract AtreidMathExtraTest is Test {
    AtreidMath.ReelParams P = AtreidMath.ReelParams(1.05e18, 10e18, 5000, 800);

    function _in(uint256 tension, uint256 debt, uint256 repayAmt, uint256 price, uint256 bal)
        internal
        pure
        returns (AtreidMath.ReelInput memory)
    {
        return AtreidMath.ReelInput(tension, debt, debt * 1e12, repayAmt, 1e18, 6, price, 18, bal);
    }

    function test_theta() public pure {
        assertEq(AtreidMath.thetaProofWad(300), 0.9215e18); // 0.97 x 0.95
        assertEq(AtreidMath.thetaProofWad(0), 0.95e18);
    }

    function test_staleValue() public pure {
        assertEq(AtreidMath.staleValue(10e18, 0, 18, 2000), 0); // no price at all
        assertEq(AtreidMath.staleValue(10e18, 100e18, 18, 2000), 800e18); // 20% haircut
    }

    function test_reelWorkedExample() public view {
        // After the USDG repays first: 400 USDG owed, tension 0.941, NVDA at 85, 10 NVDA held.
        (uint256 repay, uint256 seize) = AtreidMath.reel(P, _in(0.941e18, 400e6, 400e6, 85e18, 10e18));
        assertEq(repay, 200e6); // close factor 50%
        assertEq(seize, uint256(216e18) * 1e18 / 85e18); // 200 x 1.08 / 85
    }

    function test_reelFullCloseAboveThreshold() public view {
        (uint256 repay,) = AtreidMath.reel(P, _in(1.1e18, 400e6, 400e6, 85e18, 10e18));
        assertEq(repay, 400e6);
    }

    function test_reelDustClosesFully() public view {
        (uint256 repay,) = AtreidMath.reel(P, _in(0.95e18, 5e6, 5e6, 85e18, 10e18));
        assertEq(repay, 5e6); // 5 USD of debt is under the 10 USD dust line
    }

    function test_reelRequestedBelowCap() public view {
        (uint256 repay,) = AtreidMath.reel(P, _in(0.95e18, 400e6, 50e6, 85e18, 10e18));
        assertEq(repay, 50e6);
    }

    function test_reelCappedByBalance() public view {
        // Only 1 NVDA left: seize all of it, repay only what it covers after the bonus (rounded up).
        (uint256 repay, uint256 seize) = AtreidMath.reel(P, _in(0.95e18, 400e6, 400e6, 85e18, 1e18));
        assertEq(seize, 1e18);
        uint256 capUsd = (uint256(85e18) * 10_000 + 10_799) / 10_800;
        assertEq(repay, (capUsd + 1e12 - 1) / 1e12);
        assertLe(repay * 1e12 * 10_800 / 10_000, 85e18 + 1e13);
    }
}

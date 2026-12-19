// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IVerifier} from "../../src/interfaces/IVerifier.sol";

/// Stands in for a bb-generated verifier in unit tests. Real verifiers are tested in test/veil/e2e
/// once circuits are compiled. Records the last public inputs so tests can check their layout.
contract MockVerifier is IVerifier {
    bool public accept = true;
    bytes32[] internal _last;

    function setAccept(bool a) external {
        accept = a;
    }

    function verify(bytes calldata, bytes32[] calldata pi) external view returns (bool) {
        return accept && pi.length > 0;
    }

    function last() external view returns (bytes32[] memory) {
        return _last;
    }
}

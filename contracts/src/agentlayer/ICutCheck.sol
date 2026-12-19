// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// The one call another protocol needs to honor a Universal Cut (docs/19 section 2): refuse to serve, pay or
/// accept a delegation from an agent whose owner cut it, or whose parent compartment was cut.
interface ICutCheck {
    function isCut(address agent) external view returns (bool);
}

// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {AgentRegistry} from "./AgentRegistry.sol";

/// ERC-7579 execution mode, as in the MetaMask Delegation Framework v1.3.0 (utils/Types.sol). Declared here so
/// this file does not import the framework; it is a bytes32 in the ABI, the same as the framework's type.
type ModeCode is bytes32;

/// The caveat enforcer hooks of the MetaMask Delegation Framework v1.3.0 (interfaces/ICaveatEnforcer.sol),
/// with the same selectors.
interface ICaveatEnforcer {
    function beforeAllHook(
        bytes calldata terms,
        bytes calldata args,
        ModeCode mode,
        bytes calldata executionCalldata,
        bytes32 delegationHash,
        address delegator,
        address redeemer
    ) external;

    function beforeHook(
        bytes calldata terms,
        bytes calldata args,
        ModeCode mode,
        bytes calldata executionCalldata,
        bytes32 delegationHash,
        address delegator,
        address redeemer
    ) external;

    function afterHook(
        bytes calldata terms,
        bytes calldata args,
        ModeCode mode,
        bytes calldata executionCalldata,
        bytes32 delegationHash,
        address delegator,
        address redeemer
    ) external;

    function afterAllHook(
        bytes calldata terms,
        bytes calldata args,
        ModeCode mode,
        bytes calldata executionCalldata,
        bytes32 delegationHash,
        address delegator,
        address redeemer
    ) external;
}

/// Testnet add-on (docs/19 section 3). An ERC-7710 caveat that stops a delegation from being redeemed by, or
/// for, an agent its owner cut in the AgentRegistry. A delegator adds it to a delegation once; every later
/// redemption checks the registry, so a Cut takes effect at once without revoking each delegation.
///
/// Terms: empty, meaning check the redeemer and do not require an active agent, or
/// abi.encode(address agent, bool requireActive). With requireActive an expired or unknown agent is refused too.
///
/// No Delegation Manager address is configured: any ERC-7710 manager can use it. It holds no funds, keeps no
/// state, and has no owner, admin function or upgrade path.
contract CutEnforcer is ICaveatEnforcer {
    AgentRegistry public immutable registry;

    error InvalidParams();
    error InvalidTerms();
    error AgentIsCut(address agent);
    error AgentNotActive(address agent);

    constructor(AgentRegistry registry_) {
        if (address(registry_) == address(0)) revert InvalidParams();
        registry = registry_;
    }

    function beforeAllHook(bytes calldata, bytes calldata, ModeCode, bytes calldata, bytes32, address, address)
        external
        pure {}

    function beforeHook(
        bytes calldata terms,
        bytes calldata,
        ModeCode,
        bytes calldata,
        bytes32,
        address,
        address redeemer
    ) external view {
        (address agentAddr, bool requireActive) = getTermsInfo(terms, redeemer);
        if (registry.isCut(agentAddr)) revert AgentIsCut(agentAddr);
        if (requireActive && registry.statusOf(agentAddr) != AgentRegistry.Status.ACTIVE) {
            revert AgentNotActive(agentAddr);
        }
    }

    function afterHook(bytes calldata, bytes calldata, ModeCode, bytes calldata, bytes32, address, address)
        external
        pure {}

    function afterAllHook(bytes calldata, bytes calldata, ModeCode, bytes calldata, bytes32, address, address)
        external
        pure {}

    /// The agent to check and whether it must be active. Terms of any other length, or a zero agent, revert.
    function getTermsInfo(bytes calldata terms, address redeemer)
        public
        pure
        returns (address agentAddr, bool requireActive)
    {
        if (terms.length == 0) return (redeemer, false);
        if (terms.length != 64) revert InvalidTerms();
        (agentAddr, requireActive) = abi.decode(terms, (address, bool));
        if (agentAddr == address(0)) revert InvalidTerms();
    }
}

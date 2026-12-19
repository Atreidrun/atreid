// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {AtreidConfig} from "./AtreidConfig.sol";
import {Errors} from "./libraries/Errors.sol";

/// docs/04 section 4.
contract CreditRegistry {
    struct TierConfig {
        uint128 creditLineUsdg;
        uint32 premiumBps;
    }

    struct Pending {
        uint8 tier;
        uint64 effectiveAt;
        uint32 epochDay;
    }

    AtreidConfig public immutable config;
    address public immutable shieldedPool;
    address public immutable leaseRegistry;

    TierConfig[4] public tiers;
    uint8 public maxReachableTier;
    uint32 public tierDelay = 86400;
    mapping(uint256 leaseId => uint8) public tierOf;
    mapping(uint256 leaseId => Pending) public pending;
    mapping(uint256 leaseId => bool) public lapsedOnRecord;
    mapping(uint256 leaseId => uint64) public tierSince;

    /// docs/06 section 4: time required in the current tier before proving the next one.
    function minTimeInTier(uint8 cur) public pure returns (uint64) {
        if (cur == 1) return 7 days;
        if (cur == 2) return 14 days;
        return 0;
    }

    event TierProposed(uint256 leaseId, uint8 from, uint8 to, uint64 effectiveAt, uint32 epochDay);
    event TierApplied(uint256 leaseId, uint8 from, uint8 to);
    event TierVetoed(uint256 leaseId, uint8 to);
    event TierDowngraded(uint256 leaseId, uint8 from, uint8 to);
    event TierConfigSet(uint8 tier, uint128 creditLine, uint32 premiumBps);
    event TierDelaySet(uint32 d);
    event MaxReachableTierSet(uint8 t);

    /// shieldedPool_ and leaseRegistry_ are precomputed addresses (deployed later in Deploy.s.sol).
    constructor(AtreidConfig config_, address shieldedPool_, address leaseRegistry_) {
        config = config_;
        shieldedPool = shieldedPool_;
        leaseRegistry = leaseRegistry_;
    }

    function creditLine(uint256 leaseId) external view returns (uint256) {
        return tiers[tierOf[leaseId]].creditLineUsdg;
    }

    function premiumBps(uint8 t) external view returns (uint32) {
        return tiers[t].premiumBps;
    }

    function proposeTierFromProof(uint256 leaseId, uint8 tier, uint32 epochDay) external {
        if (msg.sender != shieldedPool) revert Errors.NotPool();
        uint8 cur = tierOf[leaseId];
        if (tier != cur + 1 || tier > maxReachableTier || lapsedOnRecord[leaseId]) revert Errors.InvalidParams();
        if (block.timestamp < uint256(tierSince[leaseId]) + minTimeInTier(cur)) revert Errors.TierTooLow();
        uint64 effAt = uint64(block.timestamp) + tierDelay;
        pending[leaseId] = Pending(tier, effAt, epochDay);
        emit TierProposed(leaseId, cur, tier, effAt, epochDay);
    }

    /// LeaseRegistry calls this on lapse (markLapsed true). The guardian can also lower a tier.
    function downgrade(uint256 leaseId, uint8 tier, bool markLapsed) external {
        bool fromPool = msg.sender == shieldedPool || msg.sender == leaseRegistry;
        if (!fromPool && !config.isGuardianOrAdmin(msg.sender)) revert Errors.NotGuardian();
        uint8 cur = tierOf[leaseId];
        if (tier > cur) revert Errors.InvalidParams();
        if (markLapsed && fromPool) lapsedOnRecord[leaseId] = true;
        tierOf[leaseId] = tier;
        tierSince[leaseId] = uint64(block.timestamp);
        delete pending[leaseId];
        emit TierDowngraded(leaseId, cur, tier);
    }

    function applyTier(uint256 leaseId) external {
        Pending memory p = pending[leaseId];
        if (p.effectiveAt == 0 || block.timestamp < p.effectiveAt) revert Errors.InvalidParams();
        uint8 cur = tierOf[leaseId];
        delete pending[leaseId];
        // Checked again on apply, so a lapse or a lower cap since the proposal blocks the upgrade.
        if (p.tier != cur + 1 || p.tier > maxReachableTier || lapsedOnRecord[leaseId]) revert Errors.InvalidParams();
        tierOf[leaseId] = p.tier;
        tierSince[leaseId] = uint64(block.timestamp);
        emit TierApplied(leaseId, cur, p.tier);
    }

    function vetoTier(uint256 leaseId) external {
        if (!config.isGuardianOrAdmin(msg.sender)) revert Errors.NotGuardian();
        uint8 to = pending[leaseId].tier;
        delete pending[leaseId];
        emit TierVetoed(leaseId, to);
    }

    function setTier(uint8 t, TierConfig calldata c) external {
        if (!config.isAdmin(msg.sender)) revert Errors.NotAdmin();
        if (t > 3 || c.premiumBps > 2000) revert Errors.InvalidParams();
        if (t == 0 && c.creditLineUsdg != 0) revert Errors.InvalidParams();
        if (t > 0 && c.creditLineUsdg < tiers[t - 1].creditLineUsdg) revert Errors.InvalidParams();
        if (t < 3 && tiers[t + 1].creditLineUsdg != 0 && c.creditLineUsdg > tiers[t + 1].creditLineUsdg) {
            revert Errors.InvalidParams();
        }
        tiers[t] = c;
        emit TierConfigSet(t, c.creditLineUsdg, c.premiumBps);
    }

    function setTierDelay(uint32 d) external {
        if (!config.isAdmin(msg.sender)) revert Errors.NotAdmin();
        if (d < 3600 || d > 7 days) revert Errors.InvalidParams();
        tierDelay = d;
        emit TierDelaySet(d);
    }

    function setMaxReachableTier(uint8 t) external {
        if (!config.isAdmin(msg.sender)) revert Errors.NotAdmin();
        if (t > 3) revert Errors.InvalidParams();
        maxReachableTier = t;
        emit MaxReachableTierSet(t);
    }
}

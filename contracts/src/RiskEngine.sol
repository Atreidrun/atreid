// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {AtreidConfig} from "./AtreidConfig.sol";
import {MarketCalendar} from "./MarketCalendar.sol";
import {Errors} from "./libraries/Errors.sol";
import {Poseidon2} from "./libraries/Poseidon2.sol";
import {SLOTS, EMPTY_SLOT} from "./libraries/Slots.sol";

/// docs/04 section 5. Read and validate only. Holds no funds.
contract RiskEngine {
    uint256 public constant BPS = 10_000;
    uint256 public constant MAX_ASSETS = SLOTS;

    struct AssetParams {
        bool enabled;
        uint8 slot;
        uint8 decimals;
        uint16 ltvOpenBps;
        uint16 ltvClosedBps;
        uint16 ltOpenBps;
        uint16 ltClosedBps;
        uint16 reelBonusBps;
        uint24 poolFee;
        uint128 maxExposureUsd;
    }

    struct GlobalParams {
        uint16 minEquityBps;
        uint16 maxSlippageBps;
        uint16 closeFactorBps;
        uint64 fullCloseTensionWad;
        uint128 dustUsd;
        uint32 liquidationGraceSeconds;
        uint16 staleHaircutBps;
    }

    AtreidConfig public immutable config;
    MarketCalendar public immutable calendar;
    address public immutable usdg;

    address[] public assets;
    mapping(address => AssetParams) public params;
    mapping(address => bool) public listed;
    GlobalParams public g;
    /// Poseidon2 of each listed slot's 9 fields, kept so a change hashes one slot, not all of them.
    uint256[SLOTS] internal _slotHash;
    /// Poseidon2 of 9 zero fields: the hash of an empty slot (checked in RiskEngineHash.t.sol).
    uint256 public constant EMPTY_SLOT_HASH = EMPTY_SLOT;

    event AssetListed(address asset, AssetParams p);
    event AssetUpdated(address asset, AssetParams p);
    event GlobalSet(GlobalParams p);

    constructor(AtreidConfig config_, MarketCalendar calendar_, address usdg_, GlobalParams memory g_) {
        config = config_;
        calendar = calendar_;
        usdg = usdg_;
        _checkGlobal(g_);
        g = g_;
        AssetParams memory u = AssetParams({
            enabled: true,
            slot: 0,
            decimals: IERC20Metadata(usdg_).decimals(),
            ltvOpenBps: 9500,
            ltvClosedBps: 9500,
            ltOpenBps: 9500,
            ltClosedBps: 9500,
            reelBonusBps: 0,
            poolFee: 0,
            maxExposureUsd: type(uint128).max
        });
        assets.push(usdg_);
        params[usdg_] = u;
        listed[usdg_] = true;
        _slotHash[0] = _hashSlot(usdg_, u);
        paramsHash = _computeParamsHash();
        emit AssetListed(usdg_, u);
    }

    function assetCount() external view returns (uint256) {
        return assets.length;
    }

    function listAsset(address asset, AssetParams calldata p) external {
        if (!config.isAdmin(msg.sender)) revert Errors.NotAdmin();
        if (listed[asset] || assets.length >= MAX_ASSETS) revert Errors.InvalidParams();
        AssetParams memory q = p;
        q.decimals = IERC20Metadata(asset).decimals();
        q.slot = uint8(assets.length);
        _checkAsset(q);
        assets.push(asset);
        params[asset] = q;
        listed[asset] = true;
        _slotHash[q.slot] = _hashSlot(asset, q);
        paramsHash = _computeParamsHash();
        emit AssetListed(asset, q);
    }

    function updateAsset(address asset, AssetParams calldata p) external {
        if (!config.isAdmin(msg.sender)) revert Errors.NotAdmin();
        if (!listed[asset]) revert Errors.AssetNotListed(asset);
        if (asset == usdg) revert Errors.InvalidParams();
        AssetParams memory q = p;
        q.slot = params[asset].slot;
        q.decimals = params[asset].decimals;
        _checkAsset(q);
        params[asset] = q;
        _slotHash[q.slot] = _hashSlot(asset, q);
        paramsHash = _computeParamsHash();
        emit AssetUpdated(asset, q);
    }

    function setGlobal(GlobalParams calldata p) external {
        if (!config.isAdmin(msg.sender)) revert Errors.NotAdmin();
        _checkGlobal(p);
        g = p;
        paramsHash = _computeParamsHash();
        emit GlobalSet(p);
    }

    /// ltv and lt per slot for a session. Mode.ACTION and Mode.LIQUIDATION follow docs/05 section 5.
    function sessionParams(MarketCalendar.Session memory s)
        public
        view
        returns (uint16[SLOTS] memory actionLtv, uint16[SLOTS] memory actionLt, uint16[SLOTS] memory liqLt)
    {
        bool open = s.state == MarketCalendar.State.OPEN && !s.calendarStale;
        bool closedAfterGrace = s.calendarStale
            || (s.state == MarketCalendar.State.CLOSED
                && block.timestamp >= uint256(s.closedSince) + g.liquidationGraceSeconds);
        for (uint256 i; i < assets.length; ++i) {
            AssetParams memory p = params[assets[i]];
            uint8 k = p.slot;
            if (!p.enabled) {
                actionLtv[k] = 0;
                actionLt[k] = p.ltClosedBps;
                liqLt[k] = p.ltClosedBps;
                continue;
            }
            actionLtv[k] = open ? p.ltvOpenBps : p.ltvClosedBps;
            actionLt[k] = open ? p.ltOpenBps : p.ltClosedBps;
            liqLt[k] = closedAfterGrace ? p.ltClosedBps : p.ltOpenBps;
        }
    }

    function currentSessionParams()
        external
        view
        returns (uint16[SLOTS] memory actionLtv, uint16[SLOTS] memory actionLt, uint16[SLOTS] memory liqLt)
    {
        return sessionParams(calendar.currentSession());
    }

    /// Hash of every parameter the circuits use. A public input to every risk proof.
    /// Cached: recomputed only when parameters change, since every proof action reads it.
    bytes32 public paramsHash;

    /// The circuits see 7 global fields then MAX_ASSETS slots x 9 fields. The hash is two level:
    /// Poseidon2(7 globals, then one Poseidon2 of the 9 fields per slot), empty slots hash 9 zeros.
    /// Same in packages/veil/src/params.ts (paramsHashOf) and packages/circuits/lib/src/params.nr.
    function _computeParamsHash() internal view returns (bytes32) {
        uint256[] memory f = new uint256[](7 + MAX_ASSETS);
        f[0] = g.minEquityBps;
        f[1] = g.maxSlippageBps;
        f[2] = g.closeFactorBps;
        f[3] = g.fullCloseTensionWad;
        f[4] = g.dustUsd;
        f[5] = g.liquidationGraceSeconds;
        f[6] = g.staleHaircutBps;
        uint256 n = assets.length;
        for (uint256 i; i < MAX_ASSETS; ++i) {
            f[7 + i] = i < n ? _slotHash[i] : EMPTY_SLOT;
        }
        return bytes32(Poseidon2.hash(f));
    }

    function _hashSlot(address asset, AssetParams memory p) internal pure returns (uint256) {
        uint256[] memory f = new uint256[](9);
        f[0] = uint256(uint160(asset));
        f[1] = p.enabled ? 1 : 0;
        f[2] = p.decimals;
        f[3] = p.ltvOpenBps;
        f[4] = p.ltvClosedBps;
        f[5] = p.ltOpenBps;
        f[6] = p.ltClosedBps;
        f[7] = p.reelBonusBps;
        f[8] = p.maxExposureUsd;
        return Poseidon2.hash(f);
    }

    function _checkAsset(AssetParams memory p) internal pure {
        if (
            !(p.ltvClosedBps <= p.ltvOpenBps && p.ltvOpenBps < p.ltOpenBps && p.ltOpenBps < BPS)
                || !(p.ltvClosedBps < p.ltClosedBps && p.ltClosedBps <= p.ltOpenBps)
                || uint256(p.ltvOpenBps) + 500 > p.ltOpenBps || uint256(p.ltvClosedBps) + 500 > p.ltClosedBps
                || p.reelBonusBps > 1500 || (BPS + p.reelBonusBps) * p.ltOpenBps >= BPS * BPS
        ) revert Errors.InvalidParams();
    }

    function _checkGlobal(GlobalParams memory p) internal pure {
        if (
            p.minEquityBps > BPS || p.maxSlippageBps > 1000 || p.closeFactorBps == 0 || p.closeFactorBps > BPS
                || p.fullCloseTensionWad < 1e18 || p.staleHaircutBps > BPS
        ) revert Errors.InvalidParams();
    }
}

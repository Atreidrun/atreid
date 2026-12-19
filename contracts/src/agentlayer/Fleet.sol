// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {LeaseRegistry} from "../veil/LeaseRegistry.sol";
import {AgentRegistry} from "./AgentRegistry.sol";
import {StormDesk} from "./StormDesk.sol";

/// Testnet add-on (docs/21 section 2, "Evolving Fleet"). A family tree of agents, each with its own Lease. A strain
/// starts with a small daily budget. Passing the weekly storms in two consecutive weeks doubles it; missing weeks
/// halves it. The budgets of living strains never add up to more than the ceiling the owner fixed.
///
/// A stage shows that a Lease passed storms, not that a strategy earns. The contract holds no funds and does not
/// trade: the owner's Helm reads `budgetOf` and refuses buys above it. It has no owner, admin function or upgrade
/// path, and it changes no core contract.
contract Fleet {
    struct Line {
        address owner;
        uint128 seed; // daily budget at stage 0, USDG units
        uint128 ceiling;
        uint128 allotted; // sum of the strains' stored budgets, never above the ceiling
    }

    struct Strain {
        uint256 fleetId; // 0 = unknown agent
        address parent;
        uint8 generation; // 1 for a strain without a parent
        uint8 stage; // before decay; see stageOf
        uint8 passes; // consecutive weekly passes toward the next stage
        uint64 lastWeek; // the last week that counted
        bool retired;
        bytes32 genome; // hash of the strategy; the strategy itself stays sealed
    }

    uint8 public constant MAX_STAGE = 4;
    uint8 public constant PASSES = 2;
    uint64 public constant DECAY_WEEKS = 2;
    uint256 public constant MAX_STRAINS = 32;

    AgentRegistry public immutable registry;
    LeaseRegistry public immutable leases;
    StormDesk public immutable storms;

    Line[] internal _lines;
    mapping(uint256 fleetId => address[]) internal _members;
    mapping(address agent => Strain) internal _strains;
    /// The last week with a record. Strain.lastWeek also moves when a strain is added or decays.
    mapping(address agent => uint64) internal _recordedWeek;

    event FleetLaunched(uint256 indexed fleetId, address indexed owner, uint128 seed, uint128 ceiling);
    event StrainAdded(
        uint256 indexed fleetId, address indexed agent, address indexed parent, uint8 generation, bytes32 genome
    );
    event Recorded(address indexed agent, uint64 indexed week, uint8 level, uint8 stage, uint8 passes);
    event StrainRetired(address indexed agent, address by);

    error InvalidParams();
    error NotOwner();
    error UnknownFleet(uint256 fleetId);
    error UnknownStrain(address agent);
    error AlreadyInFleet(address agent);
    error NotLeaseAgent();
    error ParentNotProven(address parent);
    error FleetFull();
    error OverCeiling();
    error Retired();
    error NotRatedThisWeek();
    error AlreadyRecorded(uint64 week);
    error LevelTooLow(uint8 level, uint8 need);
    error StillAlive();

    constructor(AgentRegistry registry_, StormDesk storms_) {
        if (address(registry_) == address(0) || address(storms_) == address(0)) revert InvalidParams();
        // Ratings and agents must speak about the same Leases.
        if (address(storms_.pool().leases()) != address(registry_.leases())) revert InvalidParams();
        registry = registry_;
        leases = registry_.leases();
        storms = storms_;
        _lines.push(); // id 0 stays unused
    }

    // ---------- the owner ----------

    function launch(uint128 seed, uint128 ceiling) external returns (uint256 id) {
        if (seed == 0 || ceiling < seed) revert InvalidParams();
        id = _lines.length;
        _lines.push(Line(msg.sender, seed, ceiling, 0));
        emit FleetLaunched(id, msg.sender, seed, ceiling);
    }

    function addStrain(uint256 fleetId, address agent, address parent, bytes32 genome) external {
        Line storage f = _line(fleetId);
        if (f.owner != msg.sender) revert NotOwner();
        if (genome == bytes32(0)) revert InvalidParams();
        if (_strains[agent].fleetId != 0) revert AlreadyInFleet(agent);
        if (_members[fleetId].length >= MAX_STRAINS) revert FleetFull();
        AgentRegistry.Agent memory a = registry.agent(agent);
        if (a.owner != msg.sender) revert NotOwner();
        // A rating belongs to a Lease, so a strain is the top agent of its own Lease.
        if (a.parent != address(0) || a.leaseId == 0 || !_alive(agent, a.leaseId)) revert NotLeaseAgent();
        uint256 n = _members[fleetId].length;
        for (uint256 i; i < n; ++i) {
            address m = _members[fleetId][i];
            if (!_strains[m].retired && registry.agent(m).leaseId == a.leaseId) revert NotLeaseAgent();
        }
        uint8 generation = 1;
        if (parent != address(0)) {
            Strain storage p = _strains[parent];
            if (p.fleetId != fleetId || stageOf(parent) == 0) revert ParentNotProven(parent);
            generation = p.generation + 1;
        }
        if (uint256(f.allotted) + f.seed > f.ceiling) revert OverCeiling();
        f.allotted += f.seed;
        _strains[agent] = Strain(fleetId, parent, generation, 0, 0, storms.weekNow(), false, genome);
        _members[fleetId].push(agent);
        emit StrainAdded(fleetId, agent, parent, generation, genome);
    }

    // ---------- selection ----------

    /// Anyone, once a week per strain, after the Lease got this week's storm rating.
    function record(address agent) external {
        Strain storage s = _strain(agent);
        uint256 leaseId = registry.agent(agent).leaseId;
        if (s.retired || !_alive(agent, leaseId)) revert Retired();
        uint64 week = storms.weekNow();
        StormDesk.Rating memory r = storms.rating(leaseId);
        if (r.week != week) revert NotRatedThisWeek();
        _decay(s);
        if (_recordedWeek[agent] == week) revert AlreadyRecorded(week);
        uint8 need = s.stage == 0 ? 1 : s.stage;
        if (r.level < need) revert LevelTooLow(r.level, need);

        bool pass = s.stage < MAX_STAGE && r.level > s.stage;
        bool consecutive = _recordedWeek[agent] + 1 == week;
        s.passes = pass ? (consecutive ? s.passes + 1 : 1) : 0;
        s.lastWeek = week;
        _recordedWeek[agent] = week;
        if (s.passes >= PASSES) {
            Line storage f = _lines[s.fleetId];
            uint128 more = _budget(f.seed, s.stage); // doubling adds the budget once more
            if (uint256(f.allotted) + more <= f.ceiling) {
                f.allotted += more;
                s.stage += 1;
                s.passes = 0;
            } else {
                s.passes = PASSES; // the proof stands and is tried again next week
            }
        }
        emit Recorded(agent, week, r.level, s.stage, s.passes);
    }

    /// Writes down the decay that the views already apply, which frees room under the ceiling.
    function settle(address agent) external {
        Strain storage s = _strain(agent);
        if (!s.retired) _decay(s);
    }

    /// The owner at any time; anyone once the agent was cut or expired or its Lease is gone. Final.
    function retire(address agent) external {
        Strain storage s = _strain(agent);
        if (s.retired) revert Retired();
        if (_lines[s.fleetId].owner != msg.sender && _alive(agent, registry.agent(agent).leaseId)) revert StillAlive();
        _lines[s.fleetId].allotted -= _budget(_lines[s.fleetId].seed, s.stage);
        s.stage = 0;
        s.passes = 0;
        s.retired = true;
        emit StrainRetired(agent, msg.sender);
    }

    // ---------- views ----------

    /// The stage after decay: one stage less for every DECAY_WEEKS full weeks without a record.
    function stageOf(address agent) public view returns (uint8) {
        Strain storage s = _strains[agent];
        if (s.fleetId == 0 || s.retired || !_alive(agent, registry.agent(agent).leaseId)) return 0;
        uint64 lost = _lost(s.lastWeek);
        return lost >= s.stage ? 0 : s.stage - uint8(lost);
    }

    /// The most this strain may put into new positions in one UTC day, USDG units. 0 for a retired or dead strain.
    function budgetOf(address agent) external view returns (uint128) {
        Strain storage s = _strains[agent];
        if (s.fleetId == 0 || s.retired || !_alive(agent, registry.agent(agent).leaseId)) return 0;
        return _budget(_lines[s.fleetId].seed, stageOf(agent));
    }

    function strain(address agent) external view returns (Strain memory) {
        return _strains[agent];
    }

    function fleet(uint256 fleetId) external view returns (Line memory) {
        return _line(fleetId);
    }

    function membersOf(uint256 fleetId) external view returns (address[] memory) {
        return _members[fleetId];
    }

    /// Fleets have ids 1 to fleetCount.
    function fleetCount() external view returns (uint256) {
        return _lines.length - 1;
    }

    // ---------- internal ----------

    function _budget(uint128 seed, uint8 stage) internal pure returns (uint128) {
        // The ceiling check uses uint256 sums of these, and launch bounds the seed by the ceiling.
        return uint128(uint256(seed) << stage);
    }

    function _lost(uint64 lastWeek) internal view returns (uint64) {
        uint64 w = storms.weekNow();
        return w <= lastWeek + 1 ? 0 : (w - lastWeek - 1) / DECAY_WEEKS;
    }

    function _decay(Strain storage s) internal {
        uint64 lost = _lost(s.lastWeek);
        if (lost == 0) return;
        Line storage f = _lines[s.fleetId];
        uint8 to = lost >= s.stage ? 0 : s.stage - uint8(lost);
        f.allotted -= _budget(f.seed, s.stage) - _budget(f.seed, to);
        s.stage = to;
        s.passes = 0;
        s.lastWeek += lost * DECAY_WEEKS;
    }

    function _alive(address agent, uint256 leaseId) internal view returns (bool) {
        if (registry.statusOf(agent) != AgentRegistry.Status.ACTIVE) return false;
        LeaseRegistry.Status l = leases.status(leaseId);
        return l == LeaseRegistry.Status.ACTIVE || l == LeaseRegistry.Status.FROZEN;
    }

    function _line(uint256 id) internal view returns (Line storage) {
        if (id == 0 || id >= _lines.length) revert UnknownFleet(id);
        return _lines[id];
    }

    function _strain(address agent) internal view returns (Strain storage s) {
        s = _strains[agent];
        if (s.fleetId == 0) revert UnknownStrain(agent);
    }
}

// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IVerifier} from "../interfaces/IVerifier.sol";
import {Poseidon2} from "../libraries/Poseidon2.sol";
import {LeaseRegistry} from "../veil/LeaseRegistry.sol";
import {AgentRegistry} from "./AgentRegistry.sol";

/// Testnet add-on (docs/21 section 4, "Herd Immunity"). An owner seals a manifest of up to 8 component fingerprints
/// for an agent. After a Cut, the owner can open one of them. A fingerprint that 2 different owners opened in the same
/// season joins the list, and other agents prove with the `herd` circuit that none of their sealed fingerprints is on
/// it, without showing which components they use.
///
/// Manifests are stated by the owner: the chain can't tell which model really runs. A listed component was reported,
/// not proven guilty. The list starts empty every season, since nobody can remove an entry.
///
/// It holds no funds, has no owner, admin function or upgrade path, and changes no core contract.
contract HerdGuard {
    struct Manifest {
        uint256 commitment;
        uint64 sealedAt;
        uint64 provenSeason;
        uint32 provenCount; // entries on the list the last proof covered; 0 = no proof for this manifest
        uint64 provenAt;
    }

    uint256 public constant PLACES = 8;
    uint256 public constant MAX_THREATS = 64;
    uint64 public constant SEASON = 90 days;
    uint64 public constant MIN_AGE = 1 days;
    uint8 public constant CONFIRM = 2;
    uint256 public constant FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
    /// "herd.leaf", "herd.manifest" and "herd.list" as field elements, the same constants as the circuit.
    uint256 public constant TAG_LEAF = 0x686572642e6c656166;
    uint256 public constant TAG_MANIFEST = 0x686572642e6d616e6966657374;
    uint256 public constant TAG_LIST = 0x686572642e6c697374;

    AgentRegistry public immutable registry;
    LeaseRegistry public immutable leases;
    IVerifier public immutable verifier;

    mapping(address agent => Manifest) internal _manifests;
    mapping(address agent => bool) public reported;
    mapping(uint64 season => uint256[]) internal _threats;
    mapping(uint64 season => uint256) internal _acc;
    mapping(uint64 season => mapping(uint256 fingerprint => uint8)) public reports;
    mapping(uint64 season => mapping(uint256 fingerprint => mapping(address owner => bool))) public reportedBy;

    event Sealed(address indexed agent, uint256 commitment);
    event Reported(uint64 indexed season, uint256 indexed fingerprint, address indexed agent, uint8 reports);
    event Listed(uint64 indexed season, uint256 indexed fingerprint, uint256 index, uint256 acc);
    event ImmunityProven(address indexed agent, uint64 indexed season, uint32 count);

    error InvalidParams();
    error NotOwner();
    error NotActive();
    error NotCut();
    error NoLease();
    error NotSealed();
    error SealedTooLate();
    error AlreadyReported();
    error WrongOpening();
    error ListFull();
    error EmptyList();
    error InvalidProof();

    constructor(AgentRegistry registry_, IVerifier verifier_) {
        if (address(registry_) == address(0) || address(verifier_) == address(0)) revert InvalidParams();
        registry = registry_;
        leases = registry_.leases();
        verifier = verifier_;
    }

    function seasonNow() public view returns (uint64) {
        return uint64(block.timestamp) / SEASON;
    }

    // ---------- manifests ----------

    /// The owner, while the agent is active. A new manifest replaces the old one and its proof.
    function seal(address agent, uint256 commitment) external {
        if (registry.agent(agent).owner != msg.sender) revert NotOwner();
        if (registry.statusOf(agent) != AgentRegistry.Status.ACTIVE) revert NotActive();
        if (commitment == 0 || commitment >= FIELD) revert InvalidParams();
        _manifests[agent] = Manifest(commitment, uint64(block.timestamp), 0, 0, 0);
        emit Sealed(agent, commitment);
    }

    // ---------- the list ----------

    /// The owner of a cut agent opens one place of the manifest that was sealed at least a day before the Cut.
    function report(address agent, uint256 place, uint256 fingerprint, uint256 blind, uint256[8] calldata leaves)
        external
    {
        AgentRegistry.Agent memory a = registry.agent(agent);
        if (a.owner != msg.sender) revert NotOwner();
        if (a.cutAt == 0) revert NotCut();
        // One wallet with many Leases still counts once per fingerprint, see `reportedBy`.
        if (a.leaseId == 0) revert NoLease();
        if (reported[agent]) revert AlreadyReported();
        Manifest storage m = _manifests[agent];
        if (m.commitment == 0) revert NotSealed();
        if (uint256(m.sealedAt) + MIN_AGE > a.cutAt) revert SealedTooLate();
        if (place >= PLACES || fingerprint == 0 || fingerprint >= FIELD || blind >= FIELD) revert WrongOpening();
        if (leafOf(fingerprint, blind) != leaves[place] || manifestOf(agent, leaves) != m.commitment) {
            revert WrongOpening();
        }
        uint64 season = seasonNow();
        if (reportedBy[season][fingerprint][msg.sender]) revert AlreadyReported();
        reported[agent] = true;
        reportedBy[season][fingerprint][msg.sender] = true;
        uint8 n = reports[season][fingerprint] + 1;
        reports[season][fingerprint] = n;
        emit Reported(season, fingerprint, agent, n);
        if (n == CONFIRM) _list(season, fingerprint);
    }

    /// Anyone holding the proof. It covers the list as it is now; a new entry makes it out of date.
    function prove(address agent, bytes calldata proof) external {
        Manifest storage m = _manifests[agent];
        if (m.commitment == 0) revert NotSealed();
        if (registry.statusOf(agent) != AgentRegistry.Status.ACTIVE) revert NotActive();
        uint64 season = seasonNow();
        uint256 n = _threats[season].length;
        if (n == 0) revert EmptyList();
        if (!_verify(proof, publicInputs(agent, m.commitment, _acc[season], n))) revert InvalidProof();
        m.provenSeason = season;
        m.provenCount = uint32(n);
        m.provenAt = uint64(block.timestamp);
        emit ImmunityProven(agent, season, uint32(n));
    }

    // ---------- views ----------

    /// True when the agent is active and proved itself against the whole current list. False says nothing.
    function isImmune(address agent) external view returns (bool) {
        Manifest storage m = _manifests[agent];
        uint64 season = seasonNow();
        return m.provenCount != 0 && m.provenSeason == season && m.provenCount == _threats[season].length
            && registry.statusOf(agent) == AgentRegistry.Status.ACTIVE;
    }

    function manifest(address agent) external view returns (Manifest memory) {
        return _manifests[agent];
    }

    function threats(uint64 season) external view returns (uint256[] memory) {
        return _threats[season];
    }

    /// The running hash of a season's list: H(TAG_LIST, season), then H(acc, fingerprint) per entry.
    function accOf(uint64 season) external view returns (uint256) {
        uint256 a = _acc[season];
        return a == 0 ? Poseidon2.hash2(TAG_LIST, season) : a;
    }

    function leafOf(uint256 fingerprint, uint256 blind) public pure returns (uint256) {
        uint256[] memory xs = new uint256[](3);
        (xs[0], xs[1], xs[2]) = (TAG_LEAF, fingerprint, blind);
        return Poseidon2.hash(xs);
    }

    function manifestOf(address agent, uint256[8] calldata leaves) public pure returns (uint256) {
        uint256[] memory xs = new uint256[](2 + PLACES);
        (xs[0], xs[1]) = (TAG_MANIFEST, uint256(uint160(agent)));
        for (uint256 i; i < PLACES; ++i) {
            if (leaves[i] >= FIELD) revert WrongOpening();
            xs[2 + i] = leaves[i];
        }
        return Poseidon2.hash(xs);
    }

    /// The circuit's public inputs in order: agent, commitment, acc, count.
    function publicInputs(address agent, uint256 commitment, uint256 acc, uint256 count)
        public
        pure
        returns (bytes32[] memory pi)
    {
        pi = new bytes32[](4);
        pi[0] = bytes32(uint256(uint160(agent)));
        pi[1] = bytes32(commitment);
        pi[2] = bytes32(acc);
        pi[3] = bytes32(count);
    }

    // ---------- internal ----------

    function _list(uint64 season, uint256 fingerprint) internal {
        uint256[] storage t = _threats[season];
        if (t.length >= MAX_THREATS) revert ListFull();
        uint256 acc = _acc[season];
        if (acc == 0) acc = Poseidon2.hash2(TAG_LIST, season);
        acc = Poseidon2.hash2(acc, fingerprint);
        _acc[season] = acc;
        t.push(fingerprint);
        emit Listed(season, fingerprint, t.length - 1, acc);
    }

    /// A bb verifier reverts on a malformed proof instead of returning false.
    function _verify(bytes calldata proof, bytes32[] memory pi) internal view returns (bool) {
        try verifier.verify(proof, pi) returns (bool ok) {
            return ok;
        } catch {
            return false;
        }
    }
}

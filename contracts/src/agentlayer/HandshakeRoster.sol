// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IPoseidon2} from "poseidon2-evm/IPoseidon2.sol";
import {CreditRegistry} from "../CreditRegistry.sol";
import {LeaseRegistry} from "../veil/LeaseRegistry.sol";
import {MerkleTree} from "../libraries/MerkleTree.sol";
import {Poseidon2} from "../libraries/Poseidon2.sol";
import {AgentRegistry} from "./AgentRegistry.sol";

/// Testnet add-on (docs/19 section 4.1, "Proof Handshake"). One Poseidon2 Merkle tree per hour of agents whose
/// Lease is active and proven healthy within FRESH. Each leaf commits to the agent's handshake key hash and
/// the public facts of its Lease at enrollment: tier, last health proof time and whether a lapse is on record.
///
/// The `handshake` circuit proves membership of one leaf without saying which, so a verifier learns only that
/// some enrolled agent meets its terms. The crowd is every agent enrolled in the same hour with the same facts:
/// few agents enrolled means a small crowd. The roster itself shows which agents enrolled.
///
/// Anyone may enroll an eligible agent (a keeper does it once per hour). The tree is the same as the note tree
/// (MerkleTree, depth 32, hashed by the deployed Poseidon2 hasher). Leaves are rebuilt off chain from the
/// Enrolled events. It holds no funds, has no owner, admin function or upgrade path, and changes no core
/// contract.
contract HandshakeRoster {
    using MerkleTree for MerkleTree.Tree;

    uint64 public constant EPOCH = 1 hours;
    /// The longest health proof interval (closed market).
    uint64 public constant FRESH = 12 hours;
    /// "handshake.leaf" as a field element, the same constant as the circuit.
    uint256 public constant HS_LEAF = 0x68616e647368616b652e6c656166;

    AgentRegistry public immutable registry;
    LeaseRegistry public immutable leases;
    CreditRegistry public immutable credit;
    IPoseidon2 public immutable hasher;

    mapping(uint64 epoch => MerkleTree.Tree) internal _trees;
    mapping(uint64 epoch => mapping(address agent => bool)) public enrolled;

    event Enrolled(uint64 indexed epoch, address indexed agent, uint256 index, uint256 leaf, uint256 root);

    error InvalidParams();
    error AgentNotActive(address agent);
    error NotTopAgent();
    error NoLease();
    error NoHandshakeKey();
    error LeaseNotActive(uint256 leaseId);
    error ProofNotFresh(uint64 lastProof);
    error AlreadyEnrolled(uint64 epoch);

    constructor(AgentRegistry registry_, LeaseRegistry leases_, CreditRegistry credit_, IPoseidon2 hasher_) {
        if (
            address(registry_) == address(0) || address(leases_) == address(0) || address(credit_) == address(0)
                || address(hasher_) == address(0)
        ) revert InvalidParams();
        if (address(registry_.leases()) != address(leases_) || address(leases_.credit()) != address(credit_)) {
            revert InvalidParams();
        }
        registry = registry_;
        leases = leases_;
        credit = credit_;
        hasher = hasher_;
    }

    function epochNow() public view returns (uint64) {
        return uint64(block.timestamp / EPOCH);
    }

    /// Anyone. Adds the agent's leaf to this hour's tree.
    function enroll(address agentAddr) external returns (uint256 index, uint256 root) {
        if (registry.statusOf(agentAddr) != AgentRegistry.Status.ACTIVE) revert AgentNotActive(agentAddr);
        AgentRegistry.Agent memory a = registry.agent(agentAddr);
        if (a.parent != address(0)) revert NotTopAgent();
        if (a.leaseId == 0) revert NoLease();
        if (a.handshakeKeyHash == 0) revert NoHandshakeKey();
        LeaseRegistry.Lease memory l = leases.lease(a.leaseId);
        if (l.status != LeaseRegistry.Status.ACTIVE) revert LeaseNotActive(a.leaseId);
        if (l.lastProof == 0 || block.timestamp - l.lastProof > FRESH) revert ProofNotFresh(l.lastProof);
        uint64 e = epochNow();
        if (enrolled[e][agentAddr]) revert AlreadyEnrolled(e);
        enrolled[e][agentAddr] = true;

        uint256 leaf =
            leafOf(a.handshakeKeyHash, credit.tierOf(a.leaseId), l.lastProof, !credit.lapsedOnRecord(a.leaseId), e);
        MerkleTree.Tree storage t = _trees[e];
        if (!t.initialized) t.init(hasher);
        (index, root) = t.insert(hasher, leaf);
        emit Enrolled(e, agentAddr, index, leaf, root);
    }

    // ---------- views ----------

    /// Poseidon2([HS_LEAF, keyHash, tier, lastProof, clean, epoch]), the circuit's roster_leaf.
    function leafOf(uint256 keyHash, uint8 tier, uint64 lastProof, bool clean, uint64 epoch)
        public
        pure
        returns (uint256)
    {
        uint256[] memory xs = new uint256[](6);
        xs[0] = HS_LEAF;
        xs[1] = keyHash;
        xs[2] = tier;
        xs[3] = lastProof;
        xs[4] = clean ? 1 : 0;
        xs[5] = epoch;
        return Poseidon2.hash(xs);
    }

    /// 0 if nobody enrolled in that epoch.
    function rootOf(uint64 epoch) external view returns (uint256) {
        MerkleTree.Tree storage t = _trees[epoch];
        return t.nextIndex == 0 ? 0 : t.root();
    }

    /// One of the last 100 roots of that epoch's tree. The empty tree's root is never known.
    function isKnownRoot(uint64 epoch, uint256 root) external view returns (bool) {
        if (root == MerkleTree.zero(MerkleTree.DEPTH)) return false;
        return _trees[epoch].isKnownRoot(root);
    }

    function sizeOf(uint64 epoch) external view returns (uint256) {
        return _trees[epoch].nextIndex;
    }
}

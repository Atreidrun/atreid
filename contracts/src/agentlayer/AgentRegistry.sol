// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {LeaseRegistry} from "../veil/LeaseRegistry.sol";
import {ICutCheck} from "./ICutCheck.sol";

/// Testnet add-on (docs/19 sections 2 and 3, "Universal Cut" and "Bulkheads"). A public registry of agent
/// addresses: who owns each agent, which Lease it acts for, what it may trade and whether its owner cut it.
///
/// An owner registers an agent with the agent's own EIP-712 signature (an EOA or an ERC-1271 contract), so
/// nobody can claim an agent address without its key. A Lease bound agent can only be registered by the owner
/// address of that Lease. An owner can split an agent into compartments (Bulkheads): child agents with a subset
/// of the parent's assets, a smaller order size and an earlier expiry, at most MAX_DEPTH levels deep.
///
/// A Cut is permanent. It reaches every compartment under the cut agent, and an agent address can never be
/// registered again, also after a Cut. The owner cuts directly, by a signature anyone can relay, or the agent
/// cuts itself. Other protocols honor a Cut only where they check `isCut` or `statusOf` (ICutCheck).
///
/// The registry holds no funds and moves none. There is no owner, no admin function and no upgrade path. It
/// does not change any core contract.
contract AgentRegistry is EIP712, ICutCheck {
    enum Status {
        UNKNOWN,
        ACTIVE,
        EXPIRED,
        CUT
    }

    struct Agent {
        address owner; // may Cut; for a Lease bound agent, the Lease owner address
        address parent; // 0 for a top agent; the parent of a compartment (Bulkheads)
        uint256 leaseId; // 0 if none; compartments inherit the parent's
        uint256 handshakeKeyHash; // pub_key_hash of the agent's handshake secret; 0 if none
        uint256 erc8004Id; // optional pointer to an ERC-8004 identity; not checked
        uint256 assetMask; // slots the agent may trade, bit i = slot i; type(uint256).max for a top agent
        uint128 maxOrderUsdg; // largest single order; 0 = no limit (top agents only)
        uint64 expiresAt; // 0 = no expiry
        uint64 registeredAt;
        uint64 cutAt; // 0 while not cut
        bytes32 policyHash; // keccak256 of the Helm policy JSON the owner signed; 0 if none
        string card; // A2A agent card URL; may be empty
    }

    struct Registration {
        address agent;
        uint256 leaseId;
        uint256 handshakeKeyHash;
        uint256 erc8004Id;
        bytes32 policyHash;
        string card;
        uint64 deadline;
    }

    struct Compartment {
        address parent;
        address agent;
        uint256 assetMask;
        uint128 maxOrderUsdg;
        uint64 expiresAt;
        uint64 deadline;
    }

    /// BN254 scalar field. A handshake key hash is a field element (the circuit's pub_key_hash).
    uint256 public constant FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
    /// A top agent has depth 1; its compartments 2; theirs 3.
    uint256 public constant MAX_DEPTH = 3;
    uint256 public constant MAX_CHILDREN = 16;
    bytes32 public constant ACCEPT_TYPEHASH =
        keccak256("Accept(address owner,address agent,uint256 leaseId,uint64 deadline)");
    bytes32 public constant CUT_TYPEHASH = keccak256("Cut(address agent,uint256 nonce,uint64 deadline)");

    LeaseRegistry public immutable leases;

    mapping(address agent => Agent) internal _agents;
    mapping(address parent => address[]) internal _children;
    mapping(address owner => address[]) internal _owned;
    mapping(address owner => uint256) public nonces;
    address[] internal _all;

    event AgentRegistered(address indexed agent, address indexed owner, uint256 indexed leaseId, address parent);
    event AgentCut(address indexed agent, address indexed by, uint64 at);
    event CardSet(address indexed agent, string card);
    event PolicySet(address indexed agent, bytes32 policyHash);
    event HandshakeKeySet(address indexed agent, uint256 keyHash);

    error InvalidParams();
    error ZeroAgent();
    error AlreadyRegistered(address agent);
    error NotRegistered(address agent);
    error DeadlinePassed();
    error BadSignature();
    error NotLeaseOwner();
    error LeaseNotActive(uint256 leaseId);
    error NotOwner();
    error ParentNotActive(address parent);
    error TooDeep();
    error TooManyChildren();
    error BadAssetMask();
    error BadMaxOrder();
    error BadExpiry();
    error AlreadyCut(address agent);
    error NotTopLeaseAgent();
    error BadKeyHash();

    constructor(LeaseRegistry leases_) EIP712("Atreid AgentRegistry", "1") {
        if (address(leases_) == address(0)) revert InvalidParams();
        leases = leases_;
    }

    // ---------- registration ----------

    /// `msg.sender` becomes the owner. The agent signs Accept(owner, agent, leaseId, deadline).
    function register(Registration calldata r, bytes calldata agentSig) external {
        _checkNew(r.agent, r.deadline);
        if (r.handshakeKeyHash >= FIELD) revert BadKeyHash();
        // A handshake key only means something for a Lease bound agent (the roster reads the Lease).
        if (r.handshakeKeyHash != 0 && r.leaseId == 0) revert NotTopLeaseAgent();
        _checkAccept(msg.sender, r.agent, r.leaseId, r.deadline, agentSig);
        if (r.leaseId != 0) {
            if (leases.ownerOf(r.leaseId) != msg.sender) revert NotLeaseOwner();
            LeaseRegistry.Status s = leases.status(r.leaseId);
            if (s != LeaseRegistry.Status.ACTIVE && s != LeaseRegistry.Status.FROZEN) {
                revert LeaseNotActive(r.leaseId);
            }
        }
        Agent storage a = _agents[r.agent];
        a.owner = msg.sender;
        a.leaseId = r.leaseId;
        a.handshakeKeyHash = r.handshakeKeyHash;
        a.erc8004Id = r.erc8004Id;
        a.assetMask = type(uint256).max;
        a.registeredAt = uint64(block.timestamp);
        a.policyHash = r.policyHash;
        a.card = r.card;
        _record(r.agent, msg.sender);
        emit AgentRegistered(r.agent, msg.sender, r.leaseId, address(0));
        if (bytes(r.card).length != 0) emit CardSet(r.agent, r.card);
        if (r.policyHash != bytes32(0)) emit PolicySet(r.agent, r.policyHash);
        if (r.handshakeKeyHash != 0) emit HandshakeKeySet(r.agent, r.handshakeKeyHash);
    }

    /// Bulkheads: a child agent with a narrower scope than its parent. Only the parent's owner, while the parent
    /// (and every ancestor) is active. The child signs Accept(owner, child, leaseId of the parent, deadline).
    function addCompartment(Compartment calldata c, bytes calldata agentSig) external {
        Agent storage p = _agents[c.parent];
        if (p.owner == address(0) || p.owner != msg.sender) revert NotOwner();
        if (statusOf(c.parent) != Status.ACTIVE) revert ParentNotActive(c.parent);
        if (_depth(c.parent) + 1 > MAX_DEPTH) revert TooDeep();
        if (_children[c.parent].length >= MAX_CHILDREN) revert TooManyChildren();
        _checkNew(c.agent, c.deadline);
        if (c.assetMask == 0 || c.assetMask & ~p.assetMask != 0) revert BadAssetMask();
        if (c.maxOrderUsdg == 0 || (p.maxOrderUsdg != 0 && c.maxOrderUsdg > p.maxOrderUsdg)) revert BadMaxOrder();
        if (c.expiresAt <= block.timestamp || (p.expiresAt != 0 && c.expiresAt > p.expiresAt)) revert BadExpiry();
        uint256 leaseId = p.leaseId;
        _checkAccept(msg.sender, c.agent, leaseId, c.deadline, agentSig);
        Agent storage a = _agents[c.agent];
        a.owner = msg.sender;
        a.parent = c.parent;
        a.leaseId = leaseId;
        a.assetMask = c.assetMask;
        a.maxOrderUsdg = c.maxOrderUsdg;
        a.expiresAt = c.expiresAt;
        a.registeredAt = uint64(block.timestamp);
        _children[c.parent].push(c.agent);
        _record(c.agent, msg.sender);
        emit AgentRegistered(c.agent, msg.sender, leaseId, c.parent);
    }

    // ---------- owner settings ----------

    function setCard(address agentAddr, string calldata card) external {
        _ownerNotCut(agentAddr).card = card;
        emit CardSet(agentAddr, card);
    }

    function setPolicyHash(address agentAddr, bytes32 h) external {
        _ownerNotCut(agentAddr).policyHash = h;
        emit PolicySet(agentAddr, h);
    }

    /// Only a top agent bound to a Lease. 0 removes the key, so the agent can no longer enroll.
    function setHandshakeKey(address agentAddr, uint256 keyHash) external {
        Agent storage a = _ownerNotCut(agentAddr);
        if (a.parent != address(0) || a.leaseId == 0) revert NotTopLeaseAgent();
        if (keyHash >= FIELD) revert BadKeyHash();
        a.handshakeKeyHash = keyHash;
        emit HandshakeKeySet(agentAddr, keyHash);
    }

    // ---------- the Cut ----------

    function cut(address agentAddr) external {
        Agent storage a = _agents[agentAddr];
        if (a.owner == address(0) || a.owner != msg.sender) revert NotOwner();
        _cut(agentAddr, msg.sender);
    }

    /// The agent cuts itself, for example when its runtime sees its key leaked.
    function selfCut() external {
        if (_agents[msg.sender].registeredAt == 0) revert NotRegistered(msg.sender);
        _cut(msg.sender, msg.sender);
    }

    /// Anyone relays an owner signature over Cut(agent, nonces(owner), deadline).
    function cutBySig(address agentAddr, uint64 deadline, bytes calldata ownerSig) external {
        address o = _agents[agentAddr].owner;
        if (o == address(0)) revert NotRegistered(agentAddr);
        if (block.timestamp > deadline) revert DeadlinePassed();
        uint256 nonce = nonces[o];
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(CUT_TYPEHASH, agentAddr, nonce, deadline)));
        if (!SignatureChecker.isValidSignatureNow(o, digest, ownerSig)) revert BadSignature();
        nonces[o] = nonce + 1;
        _cut(agentAddr, o);
    }

    // ---------- views ----------

    function agent(address agentAddr) external view returns (Agent memory) {
        return _agents[agentAddr];
    }

    /// CUT if the agent or any ancestor is cut; else EXPIRED if it or any ancestor expired; else ACTIVE.
    function statusOf(address agentAddr) public view returns (Status) {
        if (_agents[agentAddr].registeredAt == 0) return Status.UNKNOWN;
        bool expired = false;
        for (address x = agentAddr; x != address(0); x = _agents[x].parent) {
            Agent storage a = _agents[x];
            if (a.cutAt != 0) return Status.CUT;
            if (a.expiresAt != 0 && block.timestamp >= a.expiresAt) expired = true;
        }
        return expired ? Status.EXPIRED : Status.ACTIVE;
    }

    function isCut(address agentAddr) public view returns (bool) {
        for (address x = agentAddr; x != address(0); x = _agents[x].parent) {
            if (_agents[x].cutAt != 0) return true;
        }
        return false;
    }

    function isActive(address agentAddr) external view returns (bool) {
        return statusOf(agentAddr) == Status.ACTIVE;
    }

    function childrenOf(address agentAddr) external view returns (address[] memory) {
        return _children[agentAddr];
    }

    function agentsOf(address ownerAddr) external view returns (address[] memory) {
        return _owned[ownerAddr];
    }

    function agentCount() external view returns (uint256) {
        return _all.length;
    }

    function agentAt(uint256 i) external view returns (address) {
        return _all[i];
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // ---------- internal ----------

    function _checkNew(address agentAddr, uint64 deadline) internal view {
        if (agentAddr == address(0)) revert ZeroAgent();
        if (_agents[agentAddr].registeredAt != 0) revert AlreadyRegistered(agentAddr);
        if (block.timestamp > deadline) revert DeadlinePassed();
    }

    function _checkAccept(address ownerAddr, address agentAddr, uint256 leaseId, uint64 deadline, bytes calldata sig)
        internal
        view
    {
        bytes32 digest =
            _hashTypedDataV4(keccak256(abi.encode(ACCEPT_TYPEHASH, ownerAddr, agentAddr, leaseId, deadline)));
        if (!SignatureChecker.isValidSignatureNow(agentAddr, digest, sig)) revert BadSignature();
    }

    function _record(address agentAddr, address ownerAddr) internal {
        _owned[ownerAddr].push(agentAddr);
        _all.push(agentAddr);
    }

    function _ownerNotCut(address agentAddr) internal view returns (Agent storage a) {
        a = _agents[agentAddr];
        if (a.owner == address(0) || a.owner != msg.sender) revert NotOwner();
        if (isCut(agentAddr)) revert AlreadyCut(agentAddr);
    }

    /// Reverts AlreadyCut when the agent or an ancestor is already cut: the Cut above already covers it.
    function _cut(address agentAddr, address by) internal {
        if (isCut(agentAddr)) revert AlreadyCut(agentAddr);
        uint64 ts = uint64(block.timestamp);
        _agents[agentAddr].cutAt = ts;
        emit AgentCut(agentAddr, by, ts);
    }

    function _depth(address agentAddr) internal view returns (uint256 d) {
        for (address x = agentAddr; x != address(0); x = _agents[x].parent) {
            ++d;
        }
    }
}

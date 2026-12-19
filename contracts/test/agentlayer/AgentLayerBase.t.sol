// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {AddonBase} from "../addons/AddonBase.t.sol";
import {ShieldedPool} from "../../src/veil/ShieldedPool.sol";
import {Poseidon2} from "../../src/libraries/Poseidon2.sol";
import {AgentRegistry} from "../../src/agentlayer/AgentRegistry.sol";

/// A contract agent that signs with ERC-1271: valid when its signer key signed the digest.
contract Wallet1271 {
    address public immutable signer;

    constructor(address signer_) {
        signer = signer_;
    }

    function isValidSignature(bytes32 hash, bytes calldata sig) external view returns (bytes4) {
        (address got, ECDSA.RecoverError err,) = ECDSA.tryRecover(hash, sig);
        return err == ECDSA.RecoverError.NoError && got == signer ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}

/// Shared helpers for the agent layer suites: an AgentRegistry on the full Veil core with mock verifiers,
/// agents with known keys, EIP-712 signatures, and Leases whose escape keys can be revealed.
abstract contract AgentLayerBase is AddonBase {
    AgentRegistry reg;
    address stranger = makeAddr("stranger");

    uint256 constant AGENT_PK = 0xA11CE;
    uint256 constant AGENT2_PK = 0xB0B;
    uint256 constant CHILD_PK = 0xC41D;
    uint256 constant GRANDCHILD_PK = 0x6C41D;
    uint256 constant OWNER_PK = 0x0E1;
    uint256 constant LEASE_SECRET = 7;
    uint256 constant VIEW_KEY = 8;
    uint256 internal nextAgentPk = 0x5000;

    bytes32 constant EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 constant ACCEPT_TYPEHASH = keccak256("Accept(address owner,address agent,uint256 leaseId,uint64 deadline)");
    bytes32 constant CUT_TYPEHASH = keccak256("Cut(address agent,uint256 nonce,uint64 deadline)");

    function setUp() public virtual override {
        super.setUp();
        reg = new AgentRegistry(leases);
    }

    // ---------- signatures ----------

    function _sig(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _digest(bytes32 domain, bytes32 structHash) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01", domain, structHash));
    }

    function _acceptDigest(address ownerAddr, address agentAddr, uint256 leaseId, uint64 deadline)
        internal
        view
        returns (bytes32)
    {
        bytes32 sh = keccak256(abi.encode(ACCEPT_TYPEHASH, ownerAddr, agentAddr, leaseId, deadline));
        return _digest(_domain("Atreid AgentRegistry", address(reg)), sh);
    }

    /// The EIP-712 domain separator of a contract with version "1", computed here so a helper never calls the
    /// contract (a call would be taken by vm.prank or vm.expectRevert).
    function _domain(string memory name, address verifying) internal view returns (bytes32) {
        return
            keccak256(
                abi.encode(EIP712_DOMAIN_TYPEHASH, keccak256(bytes(name)), keccak256("1"), block.chainid, verifying)
            );
    }

    function _acceptSig(uint256 agentPk, address ownerAddr, uint256 leaseId, uint64 deadline)
        internal
        view
        returns (bytes memory)
    {
        return _sig(agentPk, _acceptDigest(ownerAddr, vm.addr(agentPk), leaseId, deadline));
    }

    function _cutSig(uint256 ownerPk, address agentAddr, uint256 nonce, uint64 deadline)
        internal
        view
        returns (bytes memory)
    {
        bytes32 sh = keccak256(abi.encode(CUT_TYPEHASH, agentAddr, nonce, deadline));
        return _sig(ownerPk, _digest(_domain("Atreid AgentRegistry", address(reg)), sh));
    }

    // ---------- agents ----------

    function _registration(address agentAddr, uint256 leaseId, uint256 keyHash)
        internal
        view
        returns (AgentRegistry.Registration memory r)
    {
        r.agent = agentAddr;
        r.leaseId = leaseId;
        r.handshakeKeyHash = keyHash;
        r.deadline = uint64(vm.getBlockTimestamp() + 1 hours);
    }

    /// Registers the agent of `agentPk` for `ownerAddr`.
    function _register(address ownerAddr, uint256 agentPk, uint256 leaseId, uint256 keyHash)
        internal
        returns (address a)
    {
        a = vm.addr(agentPk);
        AgentRegistry.Registration memory r = _registration(a, leaseId, keyHash);
        bytes memory sig = _acceptSig(agentPk, ownerAddr, leaseId, r.deadline);
        vm.prank(ownerAddr);
        reg.register(r, sig);
    }

    /// A fresh agent key each call.
    function _newAgent(address ownerAddr, uint256 leaseId, uint256 keyHash) internal returns (address a, uint256 pk) {
        pk = nextAgentPk++;
        a = _register(ownerAddr, pk, leaseId, keyHash);
    }

    function _compartment(address parent, uint256 childPk, uint256 mask, uint128 maxOrder, uint64 expiresAt)
        internal
        view
        returns (AgentRegistry.Compartment memory c)
    {
        c = AgentRegistry.Compartment(
            parent, vm.addr(childPk), mask, maxOrder, expiresAt, uint64(vm.getBlockTimestamp() + 1)
        );
    }

    function _addCompartment(
        address ownerAddr,
        address parent,
        uint256 childPk,
        uint256 mask,
        uint128 maxOrder,
        uint64 exp
    ) internal returns (address child) {
        AgentRegistry.Compartment memory c = _compartment(parent, childPk, mask, maxOrder, exp);
        bytes memory sig = _acceptSig(childPk, ownerAddr, reg.agent(parent).leaseId, c.deadline);
        vm.prank(ownerAddr);
        reg.addCompartment(c, sig);
        child = c.agent;
    }

    // ---------- Leases ----------

    function _h1(uint256 x) internal pure returns (uint256) {
        uint256[] memory a = new uint256[](1);
        a[0] = x;
        return Poseidon2.hash(a);
    }

    /// A Lease owned by `who` whose escape keys are LEASE_SECRET and `viewKey`, so it can be revealed after a
    /// lapse.
    function _openRevealable(address who, uint256 viewKey) internal returns (uint256 id) {
        ShieldedPool.OpenArgs memory a;
        a.owner = who;
        a.ownerKeyHash = nextOwnerKey;
        a.operatorKeyHash = 22;
        a.leaseKeyHash = _h1(LEASE_SECRET);
        a.viewKeyHash = _h1(viewKey);
        a.commitment = 10_000 + nextOwnerKey;
        nextOwnerKey += 1;
        id = pool.openLease(a, hex"01");
    }

    /// Lapses the Lease, first raising it to Taut so it has a credit line to borrow on (a Lease without debt has no
    /// deadline).
    function _lapseTiered(uint256 id) internal {
        if (credit.tierOf(id) == 0) _tierTo(id, 1);
        _lapse(id);
    }

    /// Lapses the Lease and reveals its escape keys.
    function _lapseAndReveal(uint256 id, uint256 viewKey) internal {
        _lapseTiered(id);
        leases.revealEscape(id, LEASE_SECRET, viewKey);
    }

    function _freeze(uint256 id) internal {
        vm.prank(guardian);
        leases.setFrozen(id, true);
    }
}

// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {AgentLayerBase, Wallet1271} from "./AgentLayerBase.t.sol";
import {AgentRegistry} from "../../src/agentlayer/AgentRegistry.sol";
import {LeaseRegistry} from "../../src/veil/LeaseRegistry.sol";

contract AgentRegistryTest is AgentLayerBase {
    address alice;
    uint256 aliceLease;

    event AgentRegistered(address indexed agent, address indexed owner, uint256 indexed leaseId, address parent);
    event AgentCut(address indexed agent, address indexed by, uint64 at);
    event CardSet(address indexed agent, string card);
    event PolicySet(address indexed agent, bytes32 policyHash);
    event HandshakeKeySet(address indexed agent, uint256 keyHash);

    function setUp() public override {
        super.setUp();
        alice = vm.addr(OWNER_PK);
        aliceLease = _openFor(alice);
    }

    // ---------- constructor and domain ----------

    function test_constructorRejectsZeroLeases() public {
        vm.expectRevert(AgentRegistry.InvalidParams.selector);
        new AgentRegistry(LeaseRegistry(address(0)));
    }

    function test_domainAndTypehashes() public view {
        bytes32 want = keccak256(
            abi.encode(
                EIP712_DOMAIN_TYPEHASH, keccak256("Atreid AgentRegistry"), keccak256("1"), block.chainid, address(reg)
            )
        );
        assertEq(reg.domainSeparator(), want);
        assertEq(
            reg.ACCEPT_TYPEHASH(), keccak256("Accept(address owner,address agent,uint256 leaseId,uint64 deadline)")
        );
        assertEq(reg.CUT_TYPEHASH(), keccak256("Cut(address agent,uint256 nonce,uint64 deadline)"));
        assertEq(reg.MAX_DEPTH(), 3);
        assertEq(reg.MAX_CHILDREN(), 16);
    }

    // ---------- register ----------

    function test_registerTopAgentWithoutLease() public {
        address a = vm.addr(AGENT_PK);
        AgentRegistry.Registration memory r = _registration(a, 0, 0);
        r.erc8004Id = 42;
        r.policyHash = keccak256("policy");
        r.card = "https://agent.example/card.json";
        bytes memory sig = _acceptSig(AGENT_PK, alice, 0, r.deadline);
        vm.expectEmit(address(reg));
        emit AgentRegistered(a, alice, 0, address(0));
        vm.expectEmit(address(reg));
        emit CardSet(a, r.card);
        vm.expectEmit(address(reg));
        emit PolicySet(a, r.policyHash);
        vm.prank(alice);
        reg.register(r, sig);

        AgentRegistry.Agent memory g = reg.agent(a);
        assertEq(g.owner, alice);
        assertEq(g.parent, address(0));
        assertEq(g.leaseId, 0);
        assertEq(g.erc8004Id, 42);
        assertEq(g.assetMask, type(uint256).max);
        assertEq(g.maxOrderUsdg, 0);
        assertEq(g.expiresAt, 0);
        assertEq(g.registeredAt, vm.getBlockTimestamp());
        assertEq(g.cutAt, 0);
        assertEq(g.policyHash, keccak256("policy"));
        assertEq(g.card, "https://agent.example/card.json");
        assertEq(uint8(reg.statusOf(a)), uint8(AgentRegistry.Status.ACTIVE));
        assertTrue(reg.isActive(a));
        assertFalse(reg.isCut(a));
        assertEq(reg.agentCount(), 1);
        assertEq(reg.agentAt(0), a);
        assertEq(reg.agentsOf(alice).length, 1);
        assertEq(reg.agentsOf(alice)[0], a);
    }

    function test_registerLeaseBoundAgentWithKey() public {
        address a = vm.addr(AGENT_PK);
        AgentRegistry.Registration memory r = _registration(a, aliceLease, 123);
        bytes memory sig = _acceptSig(AGENT_PK, alice, aliceLease, r.deadline);
        vm.expectEmit(address(reg));
        emit AgentRegistered(a, alice, aliceLease, address(0));
        vm.expectEmit(address(reg));
        emit HandshakeKeySet(a, 123);
        vm.prank(alice);
        reg.register(r, sig);
        assertEq(reg.agent(a).leaseId, aliceLease);
        assertEq(reg.agent(a).handshakeKeyHash, 123);
    }

    function test_registerRejects() public {
        address a = vm.addr(AGENT_PK);
        AgentRegistry.Registration memory r = _registration(address(0), 0, 0);
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.ZeroAgent.selector);
        reg.register(r, "");

        // Past the deadline.
        r = _registration(a, 0, 0);
        bytes memory sig = _acceptSig(AGENT_PK, alice, 0, r.deadline);
        vm.warp(uint256(r.deadline) + 1);
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.DeadlinePassed.selector);
        reg.register(r, sig);

        // Signed by someone else.
        r = _registration(a, 0, 0);
        sig = _acceptSig(AGENT2_PK, alice, 0, r.deadline);
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.BadSignature.selector);
        reg.register(r, sig);

        // The agent accepted alice; nobody else can use its signature.
        sig = _acceptSig(AGENT_PK, alice, 0, r.deadline);
        vm.prank(stranger);
        vm.expectRevert(AgentRegistry.BadSignature.selector);
        reg.register(r, sig);

        // A signature for another Lease ID does not carry over.
        r = _registration(a, aliceLease, 0);
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.BadSignature.selector);
        reg.register(r, sig);

        // A handshake key outside the field, or without a Lease.
        r = _registration(a, aliceLease, reg.FIELD());
        sig = _acceptSig(AGENT_PK, alice, aliceLease, r.deadline);
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.BadKeyHash.selector);
        reg.register(r, sig);
        r = _registration(a, 0, 5);
        sig = _acceptSig(AGENT_PK, alice, 0, r.deadline);
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.NotTopLeaseAgent.selector);
        reg.register(r, sig);
    }

    function test_registerOnlyByLeaseOwner() public {
        address a = vm.addr(AGENT_PK);
        AgentRegistry.Registration memory r = _registration(a, aliceLease, 0);
        bytes memory sig = _acceptSig(AGENT_PK, stranger, aliceLease, r.deadline);
        vm.prank(stranger);
        vm.expectRevert(AgentRegistry.NotLeaseOwner.selector);
        reg.register(r, sig);

        // No such Lease: its owner is the zero address.
        r = _registration(a, 999, 0);
        sig = _acceptSig(AGENT_PK, alice, 999, r.deadline);
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.NotLeaseOwner.selector);
        reg.register(r, sig);
    }

    function test_registerLeaseStatusRules() public {
        // FROZEN is fine.
        _freeze(aliceLease);
        _register(alice, AGENT_PK, aliceLease, 0);

        // LAPSED is not.
        uint256 lapsed = _openFor(alice);
        _lapseTiered(lapsed);
        AgentRegistry.Registration memory r = _registration(vm.addr(AGENT2_PK), lapsed, 0);
        bytes memory sig = _acceptSig(AGENT2_PK, alice, lapsed, r.deadline);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(AgentRegistry.LeaseNotActive.selector, lapsed));
        reg.register(r, sig);

        // RETIRED is not.
        uint256 retired = _openFor(alice);
        vm.prank(address(pool));
        leases.retire(retired);
        r = _registration(vm.addr(AGENT2_PK), retired, 0);
        sig = _acceptSig(AGENT2_PK, alice, retired, r.deadline);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(AgentRegistry.LeaseNotActive.selector, retired));
        reg.register(r, sig);
    }

    function test_registerOnceEvenAfterCut() public {
        address a = _register(alice, AGENT_PK, 0, 0);
        AgentRegistry.Registration memory r = _registration(a, 0, 0);
        bytes memory sig = _acceptSig(AGENT_PK, alice, 0, r.deadline);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(AgentRegistry.AlreadyRegistered.selector, a));
        reg.register(r, sig);

        vm.prank(alice);
        reg.cut(a);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(AgentRegistry.AlreadyRegistered.selector, a));
        reg.register(r, sig);
        // Nor by anyone else.
        sig = _acceptSig(AGENT_PK, stranger, 0, r.deadline);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AgentRegistry.AlreadyRegistered.selector, a));
        reg.register(r, sig);
    }

    function test_registerContractAgentWithErc1271() public {
        uint256 signerPk = 0x1271;
        Wallet1271 w = new Wallet1271(vm.addr(signerPk));
        AgentRegistry.Registration memory r = _registration(address(w), 0, 0);
        bytes memory sig = _sig(signerPk, _acceptDigest(alice, address(w), 0, r.deadline));
        vm.prank(alice);
        reg.register(r, sig);
        assertEq(reg.agent(address(w)).owner, alice);

        // A wrong key is refused by the wallet.
        Wallet1271 w2 = new Wallet1271(vm.addr(signerPk));
        r = _registration(address(w2), 0, 0);
        sig = _sig(signerPk + 1, _acceptDigest(alice, address(w2), 0, r.deadline));
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.BadSignature.selector);
        reg.register(r, sig);
    }

    // ---------- compartments ----------

    function test_addCompartmentInheritsAndNarrows() public {
        address top = _register(alice, AGENT_PK, aliceLease, 77);
        vm.prank(alice);
        reg.setPolicyHash(top, keccak256("p"));
        uint64 exp = uint64(vm.getBlockTimestamp() + 1 days);
        AgentRegistry.Compartment memory c = _compartment(top, CHILD_PK, 0x6, 500e6, exp);
        bytes memory sig = _acceptSig(CHILD_PK, alice, aliceLease, c.deadline);
        vm.expectEmit(address(reg));
        emit AgentRegistered(c.agent, alice, aliceLease, top);
        vm.prank(alice);
        reg.addCompartment(c, sig);

        AgentRegistry.Agent memory g = reg.agent(c.agent);
        assertEq(g.owner, alice);
        assertEq(g.parent, top);
        assertEq(g.leaseId, aliceLease);
        assertEq(g.handshakeKeyHash, 0);
        assertEq(g.erc8004Id, 0);
        assertEq(g.assetMask, 0x6);
        assertEq(g.maxOrderUsdg, 500e6);
        assertEq(g.expiresAt, exp);
        assertEq(g.policyHash, bytes32(0));
        assertEq(bytes(g.card).length, 0);
        assertEq(reg.childrenOf(top).length, 1);
        assertEq(reg.childrenOf(top)[0], c.agent);
        assertEq(reg.agentsOf(alice).length, 2);
        assertTrue(reg.isActive(c.agent));

        // A grandchild must narrow its parent again.
        uint64 exp2 = uint64(vm.getBlockTimestamp() + 12 hours);
        address gc = _addCompartment(alice, c.agent, GRANDCHILD_PK, 0x2, 100e6, exp2);
        assertEq(reg.agent(gc).leaseId, aliceLease);
        assertEq(reg.agent(gc).parent, c.agent);
    }

    function test_addCompartmentRejects() public {
        address top = _register(alice, AGENT_PK, 0, 0);
        uint64 exp = uint64(vm.getBlockTimestamp() + 1 days);
        AgentRegistry.Compartment memory c = _compartment(top, CHILD_PK, 0x1, 10e6, exp);
        bytes memory sig = _acceptSig(CHILD_PK, alice, 0, c.deadline);

        vm.prank(stranger);
        vm.expectRevert(AgentRegistry.NotOwner.selector);
        reg.addCompartment(c, sig);

        // Unknown parent.
        c.parent = makeAddr("nobody");
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.NotOwner.selector);
        reg.addCompartment(c, sig);
        c.parent = top;

        c.assetMask = 0;
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.BadAssetMask.selector);
        reg.addCompartment(c, sig);
        c.assetMask = 0x1;

        c.maxOrderUsdg = 0;
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.BadMaxOrder.selector);
        reg.addCompartment(c, sig);
        c.maxOrderUsdg = 10e6;

        c.expiresAt = uint64(vm.getBlockTimestamp());
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.BadExpiry.selector);
        reg.addCompartment(c, sig);
        c.expiresAt = exp;

        c.agent = address(0);
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.ZeroAgent.selector);
        reg.addCompartment(c, sig);
        c.agent = vm.addr(CHILD_PK);

        c.agent = top;
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(AgentRegistry.AlreadyRegistered.selector, top));
        reg.addCompartment(c, sig);
        c.agent = vm.addr(CHILD_PK);

        // Wrong signer, then the right signer with the wrong Lease ID.
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.BadSignature.selector);
        reg.addCompartment(c, _acceptSig(AGENT2_PK, alice, 0, c.deadline));
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.BadSignature.selector);
        reg.addCompartment(c, _acceptSig(CHILD_PK, alice, 5, c.deadline));

        vm.warp(uint256(c.deadline) + 1);
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.DeadlinePassed.selector);
        reg.addCompartment(c, sig);
    }

    function test_compartmentLimitsAgainstParent() public {
        address top = _register(alice, AGENT_PK, 0, 0);
        uint64 exp = uint64(vm.getBlockTimestamp() + 1 days);
        address child = _addCompartment(alice, top, CHILD_PK, 0x3, 100e6, exp);

        // Mask not a subset.
        AgentRegistry.Compartment memory c = _compartment(child, GRANDCHILD_PK, 0x5, 50e6, exp);
        bytes memory sig = _acceptSig(GRANDCHILD_PK, alice, 0, c.deadline);
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.BadAssetMask.selector);
        reg.addCompartment(c, sig);

        // Larger order than the parent.
        c.assetMask = 0x1;
        c.maxOrderUsdg = 100e6 + 1;
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.BadMaxOrder.selector);
        reg.addCompartment(c, sig);

        // Later expiry than the parent.
        c.maxOrderUsdg = 100e6;
        c.expiresAt = exp + 1;
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.BadExpiry.selector);
        reg.addCompartment(c, sig);

        // Equal limits are fine.
        c.expiresAt = exp;
        vm.prank(alice);
        reg.addCompartment(c, sig);
    }

    function test_compartmentDepthAndChildren() public {
        address top = _register(alice, AGENT_PK, 0, 0);
        uint64 exp = uint64(vm.getBlockTimestamp() + 1 days);
        address child = _addCompartment(alice, top, CHILD_PK, 0x1, 10e6, exp);
        address gc = _addCompartment(alice, child, GRANDCHILD_PK, 0x1, 10e6, exp);

        // Depth 4 is too deep.
        AgentRegistry.Compartment memory c = _compartment(gc, 0xDEE9, 0x1, 10e6, exp);
        bytes memory sig = _acceptSig(0xDEE9, alice, 0, c.deadline);
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.TooDeep.selector);
        reg.addCompartment(c, sig);

        // 16 children at most.
        for (uint256 i = 1; i < 16; ++i) {
            _addCompartment(alice, top, 0x9000 + i, 0x1, 10e6, exp);
        }
        assertEq(reg.childrenOf(top).length, 16);
        c = _compartment(top, 0x9100, 0x1, 10e6, exp);
        sig = _acceptSig(0x9100, alice, 0, c.deadline);
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.TooManyChildren.selector);
        reg.addCompartment(c, sig);
    }

    function test_compartmentNeedsActiveParent() public {
        address top = _register(alice, AGENT_PK, 0, 0);
        uint64 exp = uint64(vm.getBlockTimestamp() + 1 days);
        address child = _addCompartment(alice, top, CHILD_PK, 0x1, 10e6, exp);

        // Expired parent.
        vm.warp(exp);
        AgentRegistry.Compartment memory c = _compartment(child, GRANDCHILD_PK, 0x1, 10e6, exp);
        c.expiresAt = uint64(vm.getBlockTimestamp() + 1);
        bytes memory sig = _acceptSig(GRANDCHILD_PK, alice, 0, c.deadline);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(AgentRegistry.ParentNotActive.selector, child));
        reg.addCompartment(c, sig);

        // Cut parent.
        vm.prank(alice);
        reg.cut(top);
        c = _compartment(top, 0x7777, 0x1, 10e6, uint64(vm.getBlockTimestamp() + 1 days));
        sig = _acceptSig(0x7777, alice, 0, c.deadline);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(AgentRegistry.ParentNotActive.selector, top));
        reg.addCompartment(c, sig);
    }

    // ---------- owner settings ----------

    function test_settersOwnerOnlyAndNotCut() public {
        address top = _register(alice, AGENT_PK, aliceLease, 0);
        vm.expectEmit(address(reg));
        emit CardSet(top, "https://a");
        vm.prank(alice);
        reg.setCard(top, "https://a");
        vm.expectEmit(address(reg));
        emit PolicySet(top, bytes32(uint256(9)));
        vm.prank(alice);
        reg.setPolicyHash(top, bytes32(uint256(9)));
        vm.expectEmit(address(reg));
        emit HandshakeKeySet(top, 55);
        vm.prank(alice);
        reg.setHandshakeKey(top, 55);
        assertEq(reg.agent(top).card, "https://a");
        assertEq(reg.agent(top).policyHash, bytes32(uint256(9)));
        assertEq(reg.agent(top).handshakeKeyHash, 55);

        vm.startPrank(stranger);
        vm.expectRevert(AgentRegistry.NotOwner.selector);
        reg.setCard(top, "x");
        vm.expectRevert(AgentRegistry.NotOwner.selector);
        reg.setPolicyHash(top, bytes32(0));
        vm.expectRevert(AgentRegistry.NotOwner.selector);
        reg.setHandshakeKey(top, 1);
        vm.stopPrank();

        uint256 field = reg.FIELD();
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.BadKeyHash.selector);
        reg.setHandshakeKey(top, field);

        address child = _addCompartment(alice, top, CHILD_PK, 0x1, 10e6, uint64(vm.getBlockTimestamp() + 1 days));
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.NotTopLeaseAgent.selector);
        reg.setHandshakeKey(child, 1);
        address noLease = _register(alice, AGENT2_PK, 0, 0);
        vm.prank(alice);
        vm.expectRevert(AgentRegistry.NotTopLeaseAgent.selector);
        reg.setHandshakeKey(noLease, 1);

        // After a Cut of the parent, the child's settings are frozen too.
        vm.prank(alice);
        reg.cut(top);
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(AgentRegistry.AlreadyCut.selector, top));
        reg.setCard(top, "y");
        vm.expectRevert(abi.encodeWithSelector(AgentRegistry.AlreadyCut.selector, child));
        reg.setCard(child, "y");
        vm.expectRevert(abi.encodeWithSelector(AgentRegistry.AlreadyCut.selector, top));
        reg.setPolicyHash(top, bytes32(0));
        vm.expectRevert(abi.encodeWithSelector(AgentRegistry.AlreadyCut.selector, top));
        reg.setHandshakeKey(top, 1);
        vm.stopPrank();
    }

    // ---------- the Cut ----------

    function test_cutCascadesThroughCompartments() public {
        address top = _register(alice, AGENT_PK, 0, 0);
        uint64 exp = uint64(vm.getBlockTimestamp() + 1 days);
        address child = _addCompartment(alice, top, CHILD_PK, 0x1, 10e6, exp);
        address gc = _addCompartment(alice, child, GRANDCHILD_PK, 0x1, 10e6, exp);
        address sibling = _register(alice, AGENT2_PK, 0, 0);

        vm.prank(stranger);
        vm.expectRevert(AgentRegistry.NotOwner.selector);
        reg.cut(child);

        vm.warp(vm.getBlockTimestamp() + 10);
        vm.expectEmit(address(reg));
        emit AgentCut(child, alice, uint64(vm.getBlockTimestamp()));
        vm.prank(alice);
        reg.cut(child);

        assertEq(uint8(reg.statusOf(top)), uint8(AgentRegistry.Status.ACTIVE));
        assertEq(uint8(reg.statusOf(child)), uint8(AgentRegistry.Status.CUT));
        assertEq(uint8(reg.statusOf(gc)), uint8(AgentRegistry.Status.CUT));
        assertTrue(reg.isCut(gc));
        assertFalse(reg.isActive(gc));
        assertEq(reg.agent(child).cutAt, vm.getBlockTimestamp());
        assertEq(reg.agent(gc).cutAt, 0); // covered by the Cut above it

        // The grandchild is already cut through its parent.
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(AgentRegistry.AlreadyCut.selector, gc));
        reg.cut(gc);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(AgentRegistry.AlreadyCut.selector, child));
        reg.cut(child);

        // Cutting the top reaches everything below; the sibling is untouched.
        vm.prank(alice);
        reg.cut(top);
        assertTrue(reg.isCut(top));
        assertFalse(reg.isCut(sibling));
        // Cut beats expiry.
        vm.warp(exp + 1);
        assertEq(uint8(reg.statusOf(gc)), uint8(AgentRegistry.Status.CUT));
    }

    function test_expiryReachesDescendants() public {
        address top = _register(alice, AGENT_PK, 0, 0);
        uint64 exp = uint64(vm.getBlockTimestamp() + 1 days);
        address child = _addCompartment(alice, top, CHILD_PK, 0x1, 10e6, exp);
        address gc = _addCompartment(alice, child, GRANDCHILD_PK, 0x1, 10e6, exp - 1 hours);
        vm.warp(exp - 1 hours);
        assertEq(uint8(reg.statusOf(gc)), uint8(AgentRegistry.Status.EXPIRED));
        assertEq(uint8(reg.statusOf(child)), uint8(AgentRegistry.Status.ACTIVE));
        vm.warp(exp);
        assertEq(uint8(reg.statusOf(child)), uint8(AgentRegistry.Status.EXPIRED));
        assertFalse(reg.isActive(child));
        assertFalse(reg.isCut(child));
        assertEq(uint8(reg.statusOf(top)), uint8(AgentRegistry.Status.ACTIVE));
        assertEq(uint8(reg.statusOf(stranger)), uint8(AgentRegistry.Status.UNKNOWN));
        assertFalse(reg.isCut(stranger));
        assertFalse(reg.isActive(stranger));
        // An expired agent can still be cut.
        vm.prank(alice);
        reg.cut(child);
        assertEq(uint8(reg.statusOf(gc)), uint8(AgentRegistry.Status.CUT));
    }

    function test_selfCut() public {
        address a = _register(alice, AGENT_PK, 0, 0);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AgentRegistry.NotRegistered.selector, stranger));
        reg.selfCut();

        vm.expectEmit(address(reg));
        emit AgentCut(a, a, uint64(vm.getBlockTimestamp()));
        vm.prank(a);
        reg.selfCut();
        assertTrue(reg.isCut(a));
        vm.prank(a);
        vm.expectRevert(abi.encodeWithSelector(AgentRegistry.AlreadyCut.selector, a));
        reg.selfCut();
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(AgentRegistry.AlreadyCut.selector, a));
        reg.cut(a);
    }

    function test_cutBySigAndReplay() public {
        address a = _register(alice, AGENT_PK, 0, 0);
        address b = _register(alice, AGENT2_PK, 0, 0);
        uint64 deadline = uint64(vm.getBlockTimestamp() + 1 hours);
        bytes memory sigA = _cutSig(OWNER_PK, a, 0, deadline);
        bytes memory sigB = _cutSig(OWNER_PK, b, 0, deadline); // same nonce: only one of them can be used

        vm.expectRevert(abi.encodeWithSelector(AgentRegistry.NotRegistered.selector, stranger));
        reg.cutBySig(stranger, deadline, sigA);
        // A signature by someone else.
        vm.expectRevert(AgentRegistry.BadSignature.selector);
        reg.cutBySig(a, deadline, _cutSig(AGENT2_PK, a, 0, deadline));
        // A signature for another agent.
        vm.expectRevert(AgentRegistry.BadSignature.selector);
        reg.cutBySig(a, deadline, sigB);

        vm.expectEmit(address(reg));
        emit AgentCut(a, alice, uint64(vm.getBlockTimestamp()));
        vm.prank(stranger); // anyone relays
        reg.cutBySig(a, deadline, sigA);
        assertTrue(reg.isCut(a));
        assertEq(reg.nonces(alice), 1);

        // The nonce moved: the old signatures are dead.
        vm.expectRevert(abi.encodeWithSelector(AgentRegistry.AlreadyCut.selector, a));
        reg.cutBySig(a, deadline, _cutSig(OWNER_PK, a, 1, deadline));
        vm.expectRevert(AgentRegistry.BadSignature.selector);
        reg.cutBySig(b, deadline, sigB);

        // Past the deadline.
        bytes memory sigB1 = _cutSig(OWNER_PK, b, 1, deadline);
        vm.warp(uint256(deadline) + 1);
        vm.expectRevert(AgentRegistry.DeadlinePassed.selector);
        reg.cutBySig(b, deadline, sigB1);
        uint64 d2 = uint64(vm.getBlockTimestamp() + 1);
        reg.cutBySig(b, d2, _cutSig(OWNER_PK, b, 1, d2));
        assertTrue(reg.isCut(b));
        assertEq(reg.nonces(alice), 2);
    }

    function test_cutBySigFromContractOwner() public {
        uint256 signerPk = 0x1272;
        Wallet1271 w = new Wallet1271(vm.addr(signerPk));
        address a = _register(address(w), AGENT_PK, 0, 0);
        uint64 deadline = uint64(vm.getBlockTimestamp() + 1 hours);
        bytes memory sig = _cutSig(signerPk, a, 0, deadline);
        reg.cutBySig(a, deadline, sig);
        assertTrue(reg.isCut(a));
        assertEq(reg.nonces(address(w)), 1);
    }

    // ---------- fuzz ----------

    /// A compartment's mask must be non zero and a subset of its parent's.
    function testFuzz_assetMaskSubsetRule(uint256 parentMask, uint256 childMask) public {
        parentMask = parentMask == 0 ? 1 : parentMask;
        address top = _register(alice, AGENT_PK, 0, 0);
        uint64 exp = uint64(vm.getBlockTimestamp() + 1 days);
        address mid = _addCompartment(alice, top, CHILD_PK, parentMask, 100e6, exp);
        AgentRegistry.Compartment memory c = _compartment(mid, GRANDCHILD_PK, childMask, 10e6, exp);
        bytes memory sig = _acceptSig(GRANDCHILD_PK, alice, 0, c.deadline);
        bool ok = childMask != 0 && childMask & ~parentMask == 0;
        if (!ok) vm.expectRevert(AgentRegistry.BadAssetMask.selector);
        vm.prank(alice);
        reg.addCompartment(c, sig);
        if (ok) assertEq(reg.agent(c.agent).assetMask, childMask);
    }
}

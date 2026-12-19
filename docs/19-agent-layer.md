# 19. The agent layer (testnet add-ons)

Status: built for testnet 46630 as add-ons. Live at atreid.run. Core contracts and circuits do not change (docs/18 wins over this file).

The agent layer is a set of protocols an agent uses to act, to be trusted by other agents and to be stopped. The core idea: **the brain proposes, the helm checks, the chain proves.** The language model that decides (the brain) never holds the operator key. A small deterministic runtime (the Helm) holds it, checks every intent against rules the owner wrote, asks a second key in dangerous water, and keeps a sealed logbook. Onchain contracts make the parts that matter public: who may act for a Lease, who was cut, which reflexes are armed, who co-signs, and a sealed record that opens when the veil lifts.

| Module | Page | Contracts | Off chain |
|---|---|---|---|
| Cut | `/cut` | `AgentRegistry`, `CutEnforcer` | SDK `isCut`, x402 check, A2A card status route |
| Pilot | `/pilot` | `PilotDesk` | Helm pilot check, reference Pilot service |
| Tripline | `/tripline` | `StandingOrders` | Helm reflex loop |
| Hail | `/hail` | `HandshakeRoster`, `HandshakeGate`, `HandshakeVerifier` (bb) | `handshake` circuit, SDK present and verify |
| Logbook | `/log` | `Logbook` | SDK writer and reader (AES-256-GCM) |
| Holds | `/holds` | `AgentRegistry` compartments | Helm scope checks |

All amounts in USDG units (6 decimals) as integers. Prices in WAD as in `PriceEpochs`. No admin, no owner role, no upgrade path, no function that moves USDG anywhere but to the address named below (R4).

## 1. Honest limits (must appear on each page and on `/privacy`)

1. Runs on testnet.
2. The Helm is software the owner runs. The chain cannot prove that an agent's trades went through a Helm. What the chain shows is the registry, the armed orders, the Pilot record and the sealed logbook.
3. Pilot v1 is enforced by the Helm, not by the core circuits. A Pilot bond can be claimed only when a Pilot signed an approval outside the limits the owner wrote onchain. Native two key trades need core v2 or MPC proving (Lightkeeper, later).
4. Standing orders execute through the owner's Helm. If the Helm is offline, nothing fires. Order levels stay sealed until the order fires, and only if the owner chose to reveal it.
5. A Hail hides which Lease is behind it among every agent enrolled in the same hour with the same facts. Few agents enrolled means a small crowd. The roster shows which agents enrolled, not which one presented.
6. Registering an agent publicly links its address to its owner address and, if bound, to its Lease ID.
7. The Logbook proves what was written and when, not that it is true. It opens when the Lease lapses and the veil lifts, or when the owner opens it. Entries posted before a key mismatch is found stay sealed.
8. A Cut reaches other protocols only where they check the registry. A Cut is permanent for that agent address.

## 2. AgentRegistry

`contracts/src/agentlayer/AgentRegistry.sol`. Constructor `(LeaseRegistry leases)`. EIP-712 domain `name "Atreid AgentRegistry"`, `version "1"`.

```solidity
enum Status { UNKNOWN, ACTIVE, EXPIRED, CUT }

struct Agent {
    address owner;            // may Cut; for a Lease bound agent, the Lease owner address
    address parent;           // 0 for a top agent; the parent of a compartment (Holds)
    uint256 leaseId;          // 0 if none; compartments inherit the parent's
    uint256 handshakeKeyHash; // pub_key_hash of the agent's handshake secret (Grumpkin, as Atreid keys); 0 if none
    uint256 erc8004Id;        // optional pointer to an ERC-8004 identity; not checked
    uint256 assetMask;        // slots the agent may trade, bit i = slot i; type(uint256).max for a top agent
    uint128 maxOrderUsdg;     // largest single order; 0 = no limit (top agents only)
    uint64 expiresAt;         // 0 = no expiry
    uint64 registeredAt;
    uint64 cutAt;             // 0 while not cut
    bytes32 policyHash;       // keccak256 of the Helm policy JSON the owner signed; 0 if none
    string card;              // A2A agent card URL; may be empty
}

struct Registration {
    address agent; uint256 leaseId; uint256 handshakeKeyHash; uint256 erc8004Id;
    bytes32 policyHash; string card; uint64 deadline;
}
struct Compartment {
    address parent; address agent; uint256 assetMask; uint128 maxOrderUsdg; uint64 expiresAt; uint64 deadline;
}
```

Functions:

- `register(Registration calldata r, bytes calldata agentSig)`. `msg.sender` becomes owner. Reverts if `r.agent == 0`, already registered (any time, also after a Cut), `block.timestamp > r.deadline`, or the agent did not sign `Accept(address owner,address agent,uint256 leaseId,uint64 deadline)` (EIP-712, checked with OpenZeppelin `SignatureChecker`, so contract agents can sign with ERC-1271). If `r.leaseId != 0`, `leases.ownerOf(r.leaseId) == msg.sender` and the Lease status is ACTIVE or FROZEN. `assetMask = type(uint256).max`, `maxOrderUsdg = 0`, `expiresAt = 0`.
- `addCompartment(Compartment calldata c, bytes calldata agentSig)`. `msg.sender == agents[c.parent].owner`; parent status ACTIVE; depth of the new agent at most `MAX_DEPTH = 3` (top agent depth 1); parent has fewer than `MAX_CHILDREN = 16` children; `c.assetMask != 0` and is a subset of the parent mask; `c.maxOrderUsdg != 0` and at most the parent's when the parent's is not 0; `c.expiresAt > now`, and at most the parent's when the parent's is not 0. Agent signs `Accept(owner, agent, leaseId of parent, deadline)`. Compartments have no handshake key and no ERC-8004 id; they inherit the parent's lease ID and policy hash is 0.
- `setCard(address agent, string calldata card)`, `setPolicyHash(address agent, bytes32 h)`, `setHandshakeKey(address agent, uint256 keyHash)`: owner only, agent not cut. `setHandshakeKey` only for a top agent with a lease ID.
- `cut(address agent)`: owner only. `selfCut()`: the agent cuts itself. `cutBySig(address agent, uint64 deadline, bytes calldata ownerSig)`: anyone relays an owner signature over `Cut(address agent,uint256 nonce,uint64 deadline)`; `nonces(owner)` increments. Cutting a cut agent reverts `AlreadyCut`.
- Views: `agent(address) returns (Agent memory)`; `statusOf(address) returns (Status)` (CUT if the agent or any ancestor is cut; else EXPIRED if it or any ancestor expired; else ACTIVE; UNKNOWN if not registered); `isCut(address) returns (bool)`; `isActive(address) returns (bool)`; `childrenOf(address) returns (address[])`; `agentsOf(address owner) returns (address[])`; `agentCount() returns (uint256)`; `agentAt(uint256) returns (address)`; `nonces(address) returns (uint256)`; `ACCEPT_TYPEHASH`, `CUT_TYPEHASH`; `domainSeparator()`.
- Events: `AgentRegistered(address indexed agent, address indexed owner, uint256 indexed leaseId, address parent)`, `AgentCut(address indexed agent, address indexed by, uint64 at)`, `CardSet(address indexed agent, string card)`, `PolicySet(address indexed agent, bytes32 policyHash)`, `HandshakeKeySet(address indexed agent, uint256 keyHash)`.

Also `interface ICutCheck { function isCut(address agent) external view returns (bool); }` in `contracts/src/agentlayer/ICutCheck.sol` for other protocols.

## 3. CutEnforcer (ERC-7710 caveat)

`contracts/src/agentlayer/CutEnforcer.sol`. Implements the `ICaveatEnforcer` interface of the MetaMask Delegation Framework v1.3.0 (`beforeAllHook`, `beforeHook`, `afterHook`, `afterAllHook`, each `(bytes terms, bytes args, ModeCode mode, bytes executionCalldata, bytes32 delegationHash, address delegator, address redeemer)`, where `ModeCode` is `bytes32`). Constructor `(AgentRegistry registry)`. `beforeHook` reverts `AgentIsCut(agent)` when `registry.isCut(agent)`, and when `requireActive` is set also `AgentNotActive(agent)` unless `statusOf == ACTIVE`. Terms: empty, meaning check the redeemer and do not require active, or `abi.encode(address agent, bool requireActive)`. The other hooks do nothing. No Delegation Manager address is configured: any ERC-7710 manager can use it.

## 4. Hail

### 4.1 HandshakeRoster

`contracts/src/agentlayer/HandshakeRoster.sol`. Constructor `(AgentRegistry registry, LeaseRegistry leases, CreditRegistry credit, IPoseidon2 hasher)` (hasher = the deployed `Poseidon2Hasher`).

- `EPOCH = 1 hours`. `epochNow() = uint64(block.timestamp / EPOCH)`. `FRESH = 12 hours` (the longest health proof interval).
- One Poseidon2 Merkle tree per epoch (`MerkleTree` library, depth 32, the same tree as the notes).
- `enroll(address agent) returns (uint256 index, uint256 root)`: anyone. Requires `statusOf(agent) == ACTIVE`, a top agent with `leaseId != 0` and `handshakeKeyHash != 0`, Lease status ACTIVE, `lease.lastProof != 0`, `block.timestamp - lease.lastProof <= FRESH`, and not enrolled in this epoch. Leaf `= Poseidon2([HS_LEAF, keyHash, tier, lastProof, clean, epoch])` with `tier = credit.tierOf(leaseId)`, `clean = credit.lapsedOnRecord(leaseId) ? 0 : 1`, `HS_LEAF = 0x68616e647368616b652e6c656166` ("handshake.leaf").
- Views: `rootOf(uint64 epoch) returns (uint256)` (0 if empty), `isKnownRoot(uint64 epoch, uint256 root) returns (bool)`, `sizeOf(uint64 epoch) returns (uint256)`, `enrolled(uint64 epoch, address agent) returns (bool)`.
- Event `Enrolled(uint64 indexed epoch, address indexed agent, uint256 index, uint256 leaf, uint256 root)`. Leaves are rebuilt off chain from these events.

### 4.2 Circuit `handshake`

`packages/circuits/handshake`. Public inputs in this order: `root`, `epoch: u64`, `min_tier: u8`, `fresh_after: u64`, `require_clean: bool`, `scope`, `nullifier`. Private: `secret`, `tier: u8`, `last_proof: u64`, `clean: bool`, `siblings[32]`, `indices[32]`.

```
key_hash = pub_key_hash(secret)                      // atreid_lib::auth, secret != 0
leaf     = hash([HS_LEAF, key_hash, tier, last_proof, clean, epoch])
root_from_path(leaf, siblings, indices) == root
tier >= min_tier;  last_proof >= fresh_after;  if require_clean { clean }
nullifier == h3(HS_NULL, secret, scope)               // HS_NULL = 0x68616e647368616b652e6e756c6c ("handshake.null")
```

The nullifier is stable per (agent, scope): a verifier can rate limit one agent inside its scope, but two scopes cannot link the same agent.

### 4.3 HandshakeGate

`contracts/src/agentlayer/HandshakeGate.sol`. Constructor `(IVerifier verifier, HandshakeRoster roster)`.

```solidity
struct Presentation { uint256 root; uint64 epoch; uint8 minTier; uint64 freshAfter; bool requireClean; uint256 scope; uint256 nullifier; }
function scopeFor(address consumer, bytes32 tag) public view returns (uint256); // uint256(keccak256(abi.encode(block.chainid, consumer, tag))) % FIELD
function verify(Presentation calldata p, bytes calldata proof) public view returns (bool); // epoch is epochNow or epochNow - 1, root known for that epoch, proof valid
function consume(Presentation calldata p, bytes calldata proof, bytes32 tag) external; // verify, p.scope == scopeFor(msg.sender, tag), nullifier unused in that scope, then mark used
function used(uint256 scope, uint256 nullifier) external view returns (bool);
event Consumed(address indexed consumer, uint256 indexed scope, uint256 nullifier);
```

Off chain verifiers call `verify` with `eth_call`. The public inputs passed to the verifier are the seven fields above, each as `bytes32`, in circuit order.

## 5. Logbook

`contracts/src/agentlayer/Logbook.sol`. Constructor `(LeaseRegistry leases, AgentRegistry registry)`.

- Key: `logKey = keccak256(abi.encode(LOG_DOMAIN, leaseId, viewKey))`, `LOG_DOMAIN = keccak256("atreid.logbook.v1")`. The owner derives it from the Lease view key and gives it to the Helm; the view key itself never leaves the owner.
- `setKeyCommit(uint256 leaseId, bytes32 commit)`: Lease owner only, once, `commit = keccak256(abi.encode(logKey))`, not zero.
- `post(uint256 leaseId, bytes[] calldata entries)`: the Lease owner, or an agent with `statusOf == ACTIVE` and that lease ID. Key commit must be set. 1 to `MAX_BATCH = 32` entries, each `29..MAX_ENTRY = 2048` bytes (12 byte nonce, ciphertext, 16 byte tag). For each: `head = keccak256(abi.encode(head, leaseId, index, keccak256(entry)))`, emit `Entry(uint256 indexed leaseId, uint64 indexed index, address writer, uint64 at, bytes entry)`.
- `openByOwner(uint256 leaseId, bytes32 logKey)`: Lease owner; `keccak256(abi.encode(logKey)) == commit`; stores the key; emits `Opened(leaseId, logKey, true)`.
- `openFromVeil(uint256 leaseId)`: anyone, once the Lease is revealed (`lease.revealed`). Derives the key from the public view key. Match: opens (`Opened(leaseId, logKey, false)`). No match: sets `keyMismatch` and emits `KeyMismatch(leaseId)`.
- Views: `book(uint256 leaseId) returns (Book memory)` with `Book { bytes32 keyCommit; bytes32 head; uint64 count; uint64 firstPostAt; uint64 lastPostAt; uint64 openedAt; bool keyMismatch; bytes32 logKey; }`, `deriveKey(uint256 leaseId, uint256 viewKey) pure returns (bytes32)`, `bookCount() returns (uint256)`, `bookAt(uint256) returns (uint256 leaseId)`.
- Entry encryption (SDK): AES-256-GCM, key `logKey`, random 12 byte nonce, additional data `abi.encode("atreid.logbook.v1", leaseId)`. Plaintext JSON `{ v: 1, t, kind: "decision" | "refusal" | "order" | "fire" | "pilot" | "note", intent?, inputs?, model?, config?, reason }`, `reason` at most 400 characters.

## 6. StandingOrders

`contracts/src/agentlayer/StandingOrders.sol`. Constructor `(LeaseRegistry leases, AgentRegistry registry, PriceEpochs epochs)`.

```solidity
enum Kind { PRICE_BELOW, PRICE_ABOVE, TIDE }
enum State { NONE, ARMED, FIRED, CANCELLED }
struct Order { uint256 leaseId; uint8 slot; Kind kind; uint128 triggerWad; uint8 tideState; uint16 actionBps; bool reduce; uint64 expiresAt; uint256 salt; }
struct Slip { uint256 leaseId; bytes32 orderHash; uint64 armedAt; uint64 expiresAt; State state; uint64 firedAt; uint64 epoch; bool revealed; }
```

- Writers: the Lease owner or an ACTIVE agent bound to that Lease.
- `arm(uint256 leaseId, bytes32 orderHash, uint64 expiresAt) returns (uint256 id)`: at most `MAX_ARMED = 16` armed per Lease; `now < expiresAt <= now + 90 days`.
- `cancel(uint256 id)`: writer; ARMED only.
- `fire(uint256 id, Order calldata o, uint64 epochId)`: writer; ARMED; `orderHash(o) == slip.orderHash`; `o.leaseId == slip.leaseId`; epoch opened at or after `armedAt` and before `expiresAt`; trigger held in that epoch: PRICE_BELOW `0 < prices[slot] <= triggerWad`, PRICE_ABOVE `prices[slot] >= triggerWad`, TIDE `sessionState == tideState`. Sets FIRED, `revealed = true`, emits the order.
- `fireSealed(uint256 id)`: writer; ARMED; sets FIRED without revealing (nothing is checked, and the page says so).
- `orderHash(Order calldata) pure returns (bytes32)`: `keccak256(abi.encode(ORDER_DOMAIN, o))`.
- Views: `slip(uint256 id) returns (Slip memory)`, `slipCount() returns (uint256)`, `slipsOf(uint256 leaseId) returns (uint256[] memory)`, `armedCount(uint256 leaseId) returns (uint256)` (expired ones not counted).
- Events: `Armed(uint256 indexed id, uint256 indexed leaseId, uint64 expiresAt)`, `Cancelled(uint256 indexed id)`, `Fired(uint256 indexed id, uint256 indexed leaseId, uint64 epoch, bool revealed)`, `Revealed(uint256 indexed id, Order order)`.

The contract does not trade. The Helm trades through the core with the operator proof and then records the fire.

## 7. PilotDesk

`contracts/src/agentlayer/PilotDesk.sol`. Constructor `(IERC20 usdg, AgentRegistry registry, uint256 minBond, uint256 maxBudget)`. Testnet: `minBond = 25e6`, `maxBudget = 1000e6`. EIP-712 domain `name "Atreid PilotDesk"`, `version "1"`.

```solidity
struct Pilot { uint256 bond; uint128 feeUsdg; uint64 exitAt; bool active; uint64 cosigns; uint64 claimsLost; uint256 earned; string meta; }
struct Policy { address pilot; uint128 pilotAboveUsdg; bool pilotInPreClose; bool pilotWhenClosed; uint128 maxOrderUsdg; uint256 assetMask; uint128 slashUsdg; uint256 budget; uint64 settledNonce; }
struct PolicyInput { address pilot; uint128 pilotAboveUsdg; bool pilotInPreClose; bool pilotWhenClosed; uint128 maxOrderUsdg; uint256 assetMask; uint128 slashUsdg; }
struct Approval { address agent; bytes32 intentHash; uint8 slot; bool buy; uint128 orderUsdg; uint8 tideState; uint64 nonce; uint64 deadline; }
struct Receipt { address agent; address pilot; uint64 toNonce; uint64 deadline; }
```

- Pilots: `registerPilot(uint128 feeUsdg, uint256 bond, string calldata meta)` (bond `>= minBond`, fee `<= MAX_FEE = 5e6`), `addBond(uint256)`, `setFee(uint128)`, `requestExit()` (inactive at once; `exitAt = now + EXIT_DELAY`, `EXIT_DELAY = 7 days`), `withdrawBond()` (after `exitAt`, to the pilot).
- Owners: `appoint(address agent, PolicyInput calldata p, uint256 budget)`: `msg.sender == registry.agent(agent).owner`, agent ACTIVE, pilot active, `p.slashUsdg <= minBond`, budget pulled from the owner, total budget `<= maxBudget`. `topUp(address agent, uint256)`, `withdrawBudget(address agent, uint256)` (to the owner), `dismiss(address agent)` (policy cleared, budget to the owner).
- `needsPilot(address agent, uint8 slot, uint128 orderUsdg, uint8 tideState) view returns (bool)`: a pilot is appointed and (`orderUsdg > pilotAboveUsdg`, or `tideState == PRE_CLOSE` and `pilotInPreClose`, or `tideState == CLOSED` and `pilotWhenClosed`). Tide state values are `MarketCalendar.State`.
- `settle(Receipt calldata r, bytes calldata agentSig)`: anyone. The agent signed the receipt (EIP-712 `Receipt(address agent,address pilot,uint64 toNonce,uint64 deadline)`), `r.pilot` is the appointed pilot, `r.toNonce > settledNonce`. Pays `min((toNonce - settledNonce) * feeUsdg, budget)` to the pilot, counts cosigns, moves `settledNonce`.
- `claim(Approval calldata a, bytes calldata pilotSig)`: the agent's owner only. The appointed pilot signed `Approval(...)` (EIP-712). The approval breaks the policy: `maxOrderUsdg != 0 && orderUsdg > maxOrderUsdg`, or the slot bit is not in `assetMask`. Each approval can be claimed once. Pays `min(bond, slashUsdg)` from the pilot bond to the owner; `claimsLost += 1`.
- Views: `pilot(address) returns (Pilot memory)`, `policy(address agent) returns (Policy memory)`, `pilotCount() returns (uint256)`, `pilotAt(uint256) returns (address)`, `approvalDigest(Approval calldata) view returns (bytes32)`, `receiptDigest(Receipt calldata) view returns (bytes32)`.
- Events: `PilotRegistered(address indexed pilot, uint128 fee, uint256 bond)`, `PilotExit(address indexed pilot, uint64 exitAt)`, `Appointed(address indexed agent, address indexed pilot)`, `Dismissed(address indexed agent)`, `Settled(address indexed agent, address indexed pilot, uint64 toNonce, uint256 paid)`, `Claimed(address indexed agent, address indexed pilot, bytes32 approval, uint256 paid)`.

## 8. The Helm (SDK)

`packages/sdk/src/helm/`. A deterministic runtime between the brain and the operator key.

- Policy JSON (owner signed, hash in `AgentRegistry.policyHash`): `{ v: 1, maxOrderUsdg, dailyVolumeUsdg, assets: number[], noNewBuysInPreClose, noTradesWhenClosed, maxTensionBps }`.
- `propose(intent)` checks in order: registry status ACTIVE (Cut and expiry, ancestors included), compartment scope (asset mask, max order, expiry), policy limits, tide rules, then `needsPilot` and a valid Pilot `Approval` signature. Every decision writes a Logbook entry. Only then does it call the prover and submit.
- Standing orders: `arm(order)` stores the order (encrypted, in the Logbook too) and calls `arm` onchain; `tick()` reads the newest price epoch and calendar state, fires triggered orders through the same `propose` path (as reductions, which a Pilot cannot block), then records `fire` or `fireSealed`.
- Pilot client: HTTP `POST {pilotUrl}/cosign` with the intent and public context; the reply is a signed `Approval` or a refusal with a reason.

## 9. Reference services (testnet)

- Pilot service (`apps/pilot`): rule based, no portfolio access. Refuses buys in pre close above a size, after a fast move in the asset's last epochs, or when the Lease band is not the best band. Signs with the `HARBOR_PILOT` key. Registered on `PilotDesk` with a 50 test USDG bond.
- Keeper job: enrolls every eligible agent with a handshake key once per epoch.
- The tide keeper reference agent runs through a Helm with a Logbook and an appointed Pilot.

## 10. Web

- Each module has its own page (table at the top). Environment variable `AGENT_LAYER`: `soon` (default) or `live`. In `soon` mode the page shows a "Soon" pill, the problem, how it works, what runs onchain, the limits in section 1 and a docs link. In `live` mode, and only when `ADDONS_JSON` names the contracts, it also shows the live data and the owner actions.
- The header keeps The Line, Anchor, Build and Tension, and "More" opens a grouped menu: Lend, Agent markets, Agent layer, Protocol, About.

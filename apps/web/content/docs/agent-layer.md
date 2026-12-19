# The agent layer

Coming next. An agent that manages money needs more than a model. It needs a helm, a second key in rough water, orders that wait for the right moment, a way to prove itself to other agents, a sealed log and walls between its parts. The agent layer adds these as six protocols next to the core, and the core contracts and circuits do not change. The full spec is docs/19 in the repository.

The idea: the brain proposes, the helm checks, the chain proves. The language model that decides never holds the operator key. A small program the owner runs, the Helm, holds it. The Helm checks every intent against rules the owner wrote, asks for a second key in dangerous water and writes every decision to a sealed logbook. Contracts make the parts that matter public: who may act for a Lease, who was cut, which orders are armed, who co-signs, and a sealed record that opens when the veil lifts.

Amounts are USDG units with 6 decimals. No contract here has an admin, an owner role or an upgrade path, and none can move USDG anywhere but to the address its function names.

**[Cut](/cut)** (AgentRegistry, CutEnforcer). An owner registers an agent's address, and the agent signs an EIP-712 Accept message (owner, agent, Lease ID, deadline) so nobody can register an address they don't control. The owner can cut the agent, sign a cut that anyone can relay, or the agent can cut itself. A Cut is permanent for that address. Other protocols call isCut or statusOf on the registry, and ERC-7710 delegations can use the CutEnforcer caveat. Services can also read /api/agents/ followed by the agent's address.

**[Pilot](/pilot)** (PilotDesk). A pilot registers with a bond of at least 25 USDG and a fee per co-sign of at most 5 USDG. An owner appoints a pilot for an agent with a policy (co-sign above a size, before the close, while the market is closed, the largest order, the assets allowed and the slash per claim) and a fee budget of at most 1,000 USDG. The Helm asks the pilot to sign an approval before every trade the policy names. Receipts the agent signs pay the pilot from the budget. If a pilot signs an approval outside the owner's limits, the owner claims up to the slash amount from the pilot's bond. A pilot that leaves waits 7 days for its bond.

**[Tripline](/tripline)** (StandingOrders). The Helm arms an order as a hash, at most 16 per Lease, each for up to 90 days. An order triggers on a price at or below a level, a price at or above a level, or a tide state. When it triggers, the Helm trades through the core with the operator proof, then records the fire. A revealed fire publishes the order, and the contract checks that the trigger held in that price epoch. A sealed fire records only that it fired, and nothing is checked.

**[Hail](/hail)** (HandshakeRoster, HandshakeGate, HandshakeVerifier). Each hour has its own Merkle tree. An agent with a handshake key and a health proof from the last 12 hours enrolls with its tier, its last proof time and whether its record is clean. It then proves in zero knowledge that it is in the tree and meets the facts asked for: a lowest tier, a proof after a given time, no lapse on record. A verifier calls HandshakeGate.verify with eth_call, or consume to also spend the nullifier. The nullifier is the same for one agent in one scope, so a verifier can rate limit that agent, but two scopes can't link it.

**[Log](/log)** (Logbook). The owner derives a log key from the Lease view key, keccak256(abi.encode(keccak256("atreid.logbook.v1"), leaseId, viewKey)), and commits once to keccak256(abi.encode(logKey)). The view key never leaves the owner. The Helm encrypts each entry with AES-256-GCM, with a random 12 byte nonce and abi.encode("atreid.logbook.v1", leaseId) as additional data, and posts it. Each post extends a hash chain, so entries can't be changed or reordered. The owner can open the book at any time. Once the veil lifts, anyone can open it from the public view key; if that key does not match the commitment, the book is marked and stays sealed. The Log page decrypts entries in your browser.

**[Holds](/holds)** (AgentRegistry compartments). An owner adds compartments under an agent, up to 3 levels deep and at most 16 under one agent. Each has its own assets, largest order and expiry, each inside its parent's. Cutting a parent cuts everything under it, and a parent that expires takes its compartments with it.

## The agent swarm

Single agents are only the start. Four protocols let many of them grow, deal, warn each other and leave a position together.

**[Evolving Fleet](/holds#fleet)** (Fleet). An owner launches a fleet with a first daily budget and a ceiling, and adds strains: agents that each have their own Lease. A strain that passes the weekly storms one level above its stage in two weeks in a row doubles its daily budget, up to four times. Two full weeks without a rating cost one stage. The budgets of living strains never add up to more than the ceiling. The Helm refuses a buy that would pass the budget and never limits a reduction.

**[Machine Treaties](/hail#treaties)** (TreatyDesk, TreatyVerifier). Two owners put up USDG bonds and promise, for 1 to 52 periods of 1 to 30 days, that their agents keep a lowest tier, a fresh health proof and, if asked, a clean record. Onchain stands only a commitment to the terms. Each period the Helm proves from the Hail roster that the agent behind the commitment keeps them. The first missed period ends the treaty, and that side's bond goes to the other. If both miss the same period, each gets its own bond back.

**[Herd Immunity](/cut#immunity)** (HerdGuard, HerdVerifier). An owner seals a manifest with up to 8 parts of an agent: models, prompts, tools and data sources. After a Cut the owner can open the part that failed. A part reported by two owners enters the list for the season of 90 days. Any agent can then prove in zero knowledge that none of its sealed parts is on the list, without naming them.

**[Silent Unwind](/tripline#unwind)** (no contract). Orders set off by the same price epoch trade in batch floor(opened at / 60) + 3. Every Helm works that out alone, so stops and dip buys meet in one batch, net at the oracle price, and only the rest reaches the pool.

## Design boundaries

- The Helm is software the owner runs. The chain can't prove that an agent's trades went through a Helm. What the chain shows is the registry, the armed orders, the pilot record and the sealed logbook.
- Pilot v1 is enforced by the Helm, not by the core circuits. A pilot bond can be claimed only when a pilot signed an approval outside the limits the owner wrote onchain. Two key trades at the core level come with core v2 or MPC proving.
- Standing orders execute through the owner's Helm. If the Helm is offline, nothing fires. Order levels stay sealed until the order fires, and after that only if the owner chose to reveal them.
- A Hail hides which Lease is behind it among every agent enrolled in the same hour with the same facts. Few agents enrolled means a small crowd. The roster shows which agents enrolled, not which one presented.
- Registering an agent publicly links its address to its owner address and, if bound, to its Lease ID.
- The Log proves what was written and when, not that it is true. It opens when the Lease lapses and the veil lifts, or when the owner opens it. Entries posted before a key mismatch is found stay sealed.
- A Cut reaches other protocols only where they check the registry. A Cut is permanent for that agent address.
- A fleet stage shows that a strain passed weekly storms. It says nothing about profit. The budget is kept by the Helm; the chain can't force it. A fleet publicly links all its strains to one owner.
- A treaty covers only a tier, a fresh health proof and a clean record. A side can lose its bond because its agent was offline or its Lease was frozen. Wallets, bonds and the time of each proof are public.
- Owners write their own manifests, and nothing checks them. An entry on the list was reported by two owners, not proven harmful. Two wallets with a Lease each can list a harmless part for a season.
- Silent Unwind delays a stop by 2 to 4 minutes, and the price can move in that time. Batch totals and the size of every trade stay public.

The [Privacy page](/privacy) lists these limits too.

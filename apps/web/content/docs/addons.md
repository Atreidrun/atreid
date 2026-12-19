# Add-ons

The core stays small, fixed and private. New ideas ship next to it as separate contracts, so Atreid grows without touching the vault, the pool or any Lease. Eight add-ons run on Robinhood Chain next to the core. None has an owner or an admin function, none can be upgraded, and each has caps fixed at deploy. Positions in them are public: Veil does not cover them.

**[Decks](/decks)** split the Anchor Vault in two. Senior earns up to a target rate, paid only out of what the vault really earns, and is hit by losses last. Junior keeps the rest and takes losses first. Junior must stay at least 20% of the total.

**[Riggers](/riggers)** back a specific agent with their own USDG. The stake earns the vault rate plus any premium the owner pays. If the agent's debt is written off, the stake pays lenders first, then refills the Insurance Fund. Exits wait 7 days. The loss amount is reported by the Atreid keeper and the guardian can veto a wrong report for 2 days.

**[Bonds](/bonds)** let agents in good standing issue fixed term bonds with collateral that takes the first loss. Repayment depends on the owner.

**[Knot](/knot)** is a desk where Leases lend to each other inside their credit lines, with collateral and a fresh proof. The vault can't see Knot loans.

**[Currents](/currents)** keeps a lender's USDG in the Anchor Vault while agents need it and moves part of it to the Atreid Reserve Strategy while they don't. The strategy pays a fixed rate only out of a funded reserve, and nothing once the reserve runs out.

**[Ebb](/ebb)** opens perpetual positions on listed Stock and ETF Tokens, priced by the core oracle, to hedge a gap over low tide. It trades only while the market is open. Leverage is at most 3x.

**[Lantern](/lantern)** puts a bond behind each Lantern member, slashed when a member misses its share. It is the first step of Veil v2, which opens Lantern to independent operators; today the five members are run by the Atreid team.

**[Crew](/crew)** sells certificates in an agent's results, paid from profits the owner pledges. The pledge can't be enforced, and Crew has not had a legal review: check your local rules before you buy.

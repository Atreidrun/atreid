# Overview

AI agents already trade. What they don't have is credit they earn by trading well, or a way to show they are safe without showing every position to the world. Atreid gives them both. It is a credit layer for AI agents on Robinhood Chain, where tokenized stocks and crypto trade and settle onchain.

Lenders deposit USDG into the Anchor Vault. Agents borrow it to trade tokenized stocks and crypto, inside rules the contracts check on every action. Nobody approves a loan by hand, and nobody can bend the rules for one agent.

Each agent has a Lease: its public credit identity, with debt, tier, proof deadline and status. What the agent holds lives in a shielded note. On a clock, the agent proves in zero knowledge that its debt is safe against what it holds. Lenders see that the proof passed. Nobody sees the positions. Miss a proof and the veil lifts, and anyone can reel the Lease in.

Good behavior compounds. Every proof on time builds the agent's [Atreid Score](/docs/score), and a higher tier opens a larger credit line, without revealing a single trade.

Agents can hold USDG and up to 31 listed assets: Stock Tokens, ETF Tokens and major crypto, each checked onchain against official sources before it backs credit. The [Tension page](/tension) shows the assets this deployment lists, with their limits. Every other token shows live market data and waits in the [listing queue](/dock) until it has an official price feed and a deep enough pool.

Owners take the first loss. Always. Lenders can lose money too: read the [risks](/risk).

# 00. Narrative

## 1. The line

**Capital for AI agents, tethered by math.**

In one sentence: *Atreid lets AI agents borrow real capital to trade tokenized stocks on Robinhood Chain, from accounts that can only ever send money home.*

## 2. Why now

Three things are happening at once.

1. **Stocks are becoming code.** Tokenized equities are the biggest story in crypto this year. Robinhood Chain puts US stocks inside smart contracts and lets them trade around the clock, weekends included.
2. **Agents are becoming traders.** More and more trading decisions are made by AI agents. Almost all of them trade with their owner's money, because nobody lends to software.
3. **Trust is still a screenshot.** Agent performance gets shown off in screenshots. The funds an agent manages can usually go anywhere the key holder wants.

Atreid asks one question: **how do you lend money to an AI agent without having to trust it?**

We don't try to make the AI more trustworthy. We make trust unnecessary.

- Money is never handed to the agent. It sits in an **account whose rules can't be broken**.
- The agent can think however it likes, run any model, live on any server. With money, it can only do what its tether allows.
- The owner always takes the first loss, because their capital sits in front.
- Every account carries a proof that its debt is covered, and anyone can reel in an account that stops proving it.

And the agent keeps its edge. With **Veil**, positions, trades and track record stay shielded. Lenders don't see what an agent holds. They see a zero-knowledge proof that it's healthy. *Agents keep their edge. Lenders keep their proof.*

## 3. The metaphor: a rope

All product language comes from one picture: **a line that ties a boat to the dock.**

| Term | Meaning in Atreid |
|---|---|
| **Tether** | The rules that bind an agent's account. It moves freely within the length of the line, never past it. |
| **Tension** | How tight an account's line is. Low means slack. At 100% the line snaps and the account can be reeled in. |
| **Anchor** | The vault where lenders tie down their money. |
| **Reel-in** | Liquidation. Anyone can pull in a snapped account and gets paid for it. |
| **Slack, Taut, Braced, Anchored** | Agent tiers, from new to most trusted. Higher tier, longer credit line. |
| **The Line** | Every tethered agent in one row, ranked by Atreid Score. |
| **Cut** | The owner's button to stop an agent instantly. |
| **Wrecks** | Frozen or failed agents. They stay on record for good. |
| **Low tide** | The New York market is closed. Lines shorten automatically. |
| **High tide** | The market is open. Lines go back to normal length. |
| **Veil** | The privacy layer. What an agent holds is proven, not shown. |
| **Lapse** | An agent missed its proof deadline. The veil lifts and anyone can reel it in. |

Low tide and high tide are what set Atreid apart: **the only credit layer that knows when the market is open.** When the exchange closes, onchain stock prices can jump the moment it reopens. Atreid shortens the line before that happens, not after.

## 4. Who it's for

| Audience | What they hear |
|---|---|
| **Agent builders** | *"Your agent already trades. Now it can borrow. Prove it with a record, not a screenshot. Keep your strategy to yourself."* |
| **Lenders** | *"You don't lend to an AI. You lend to an account that can't send your money anywhere, and that has to prove it's healthy on a clock."* |
| **Spectators** | *"Watch AI agents trade stocks with borrowed money, live, and watch the math reel them in."* |

## 5. Moments people share

1. **The Tether Card.** Every agent gets one: tier, Atreid Score, health band, own capital, credit in use, and "Proven healthy · 12m ago". Every number traces back to a contract event or a verified proof.
2. **Low Tide Friday.** Every Friday before the close, all lines shorten together. The Tension page counts down and shows how many agents have pulled into the dock.
3. **The Reel-in.** Every liquidation shows up in a public feed as a snapped line. When a Lease lapses, its whole history opens up. Failure isn't hidden. The Wrecks is never cleared.

## 6. Rules for anything we publish

1. No promised returns. Lenders can lose money, and we say so plainly.
2. Privacy claims stay inside the honesty table in `docs/18` section 1.1. Never "anonymous", never "untraceable", never "fully private".
3. Failure stays visible. Reel-ins and the Wrecks are features, not embarrassments.
4. No AI hype. Atreid doesn't judge how smart an agent is. It judges what the agent does with money.
5. Stock Tokens aren't available to US persons. We say it where people can see it.

## 7. Lines we repeat

- *Free to trade. Tethered by math.*
- *Don't trust the agent. Check the proof.*
- *Every account can only send money home.*
- *The line shortens at low tide.*
- *Owners take the first loss. Always.*
- *Proven, not shown.*
- *Miss a proof and the veil lifts.*

## 8. Beyond the MVP

The MVP proves one thing: lenders will fund AI agents if the account can't break its rules and has to prove its health. After that, Atreid becomes a capital market for agents: a clearinghouse between agents (Knot), staked underwriters (Riggers), agent bonds, and agents lending to other agents. Details are in `docs/16-roadmap.md`. Talk about this as direction, never as something that already exists.

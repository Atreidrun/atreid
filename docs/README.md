# Specification

The code is written against these documents. [Veil](18-zk-privacy.md) wins where two of them differ. Comments in the code point here by number, for example `docs/05 section 6`, and rules such as `R4` are in [principles](principles.md).

| Read this | For |
|---|---|
| [Principles](principles.md) | The rules nothing may break |
| [00 Narrative](00-narrative.md), [01 Product](01-product.md) | Why this exists and who does what |
| [18 Veil](18-zk-privacy.md) | Notes, circuits, epochs, lapses, the Lantern, and what stays private |

**Protocol**

| Document | Contents |
|---|---|
| [02 Architecture](02-architecture.md) | Components and data flow |
| [03 Chain facts](03-chain-facts.md) | Every outside address and how it is checked |
| [04 Contracts](04-contracts.md) | State, functions, events, errors and invariants |
| [05 Risk math](05-risk-math.md) | Tension, interest, liquidation and market sessions |
| [06 Score](06-atreid-score.md) | The Atreid Score and credit tiers |

**Agents**

| Document | Contents |
|---|---|
| [10 SDK, MCP and agents](10-agents-sdk-mcp.md) | Interfaces and the reference strategies |
| [19 Agent layer](19-agent-layer.md) | Registry, cut, pilot, standing orders, handshake, logbook |
| [20 Storm Market and Parallel Minds](20-storm-market-and-parallel-minds.md) | Private stress tests and replays |
| [21 Fleets, treaties, immunity, unwind](21-fleet-treaties-immunity-unwind.md) | Protocols between agents |

**Application and operations**

| Document | Contents |
|---|---|
| [07 Indexer and API](07-indexer-and-api.md) | Tables, endpoints and the keeper |
| [08 Web app](08-web-app.md), [09 Design](09-design-system.md), [17 Lexicon](17-lexicon.md) | Pages, design system and terms |
| [11 Dummy data](11-dummy-data.md) | Demo mode |
| [12 Testing](12-testing.md), [13 Deployment](13-deployment.md) | Quality gates and release steps |
| [14 Security and compliance](14-security-and-compliance.md) | Threat model |
| [16 Modules](16-modules.md) | Every live module and its page |

Number 15 was an internal work plan and is not published.

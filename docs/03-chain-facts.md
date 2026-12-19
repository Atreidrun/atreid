# 03. Robinhood Chain facts and how to verify them

## 1. What we already know (check again while building)

| Fact | Value | How to check |
|---|---|---|
| Mainnet chain ID | `4663` | `cast chain-id --rpc-url $RPC_MAINNET` returns 4663 |
| Testnet chain ID | `46630` | `cast chain-id --rpc-url $RPC_TESTNET` returns 46630 |
| Gas token | ETH | Official docs |
| Stack | Arbitrum Orbit (Nitro), settles to Ethereum | Official docs |
| Public mainnet RPC | `https://rpc.mainnet.chain.robinhood.com` | Rate limited. Use a dedicated provider (Alchemy, Chainstack, QuickNode) in production. |
| Public testnet RPC | `https://rpc.testnet.chain.robinhood.com` | Same |
| Official docs | `https://docs.robinhood.com/chain/` | Main source for addresses |
| Explorer | Blockscout for Robinhood Chain | Take the official URL from the docs and store it in `packages/shared/src/chains.ts` |
| Stock Tokens | Standard ERC-20 with one Chainlink price feed per asset | Official docs |
| Corporate actions | Reflected through an onchain multiplier, not balance changes | Read the token contract, see section 4 |
| Legal status | Tokenized debt securities issued by Robinhood Assets (Jersey) Limited, not for US persons | Official docs |
| Sequencer | One sequencer run by Robinhood, which screens sanctioned addresses | Official docs |
| `safe` block | Lags `latest` by a few minutes | The indexer uses confirmations, see `docs/07` |

## 2. Addresses to find

| Config key | What | Main source |
|---|---|---|
| `USDG` | Global Dollar stablecoin on Robinhood Chain | Robinhood Chain docs or Paxos docs |
| `STOCK_<TICKER>` | Stock Token contract per ticker | Robinhood Chain docs (Stock Token list) |
| `FEED_<TICKER>` | Chainlink price feed per Stock Token | Chainlink data feeds directory for Robinhood Chain |
| `FEED_USDG` | USDG/USD feed if one exists | Chainlink directory. If none, USDG is valued at 1.0 (see `docs/05`). |
| `UNISWAP_V3_FACTORY`, `UNISWAP_V3_SWAP_ROUTER`, `UNISWAP_V3_QUOTER` | Uniswap v3 deployment | Uniswap deployment docs for Robinhood Chain |
| `CRYPTO_<TICKER>` | Crypto token (bridged or wrapped) | The issuer's own list: Robinhood Chain docs for WETH, Chainlink's CCIP token directory for tokens bridged by CCIP (cbBTC). A token found only by scanning pools is never a source. |
| `FEED_<TICKER>` (crypto) | Chainlink feed for that crypto asset | Chainlink data feeds directory for Robinhood Chain, risk tier low or medium only |

MVP assets to try, in priority order: `NVDA`, `TSLA`, `AAPL`, `MSFT`, `SPY`, `QQQ`, then any other Robinhood Stock Token that has a Chainlink "Robinhood X / USD" feed. At most 31 (slots 1 to 31, docs/18 section 4). Skip any asset that fails verification. On 2026-12-03, 24 passed the checks below. On 2026-12-12 the mainnet fork test (`contracts/test/fork`, step 7) took out TSM, SNDK, MSTR and ASML, whose only deep pools charge 1%, so 20 are listed in `deployments/config/4663.json`.

Crypto (decision 2026-12-14): crypto with a Chainlink feed on Robinhood Chain can be listed under the crypto profile in `docs/05` section 6.2, through the same checks plus a feed risk tier of low or medium. On 2026-12-14 WETH and cbBTC passed and were added, so 22 assets are listed. Memecoins have no Chainlink feed on Robinhood Chain and can't be listed: they appear in the public Listing Queue (`/dock`, built by `ops/scripts/market-universe.ts`) with the checks they miss.

## 3. Verification procedure (`ops/scripts/verify-chain-facts.ts`)

This script must exist and must pass before any address goes into `packages/shared/src/addresses/4663.ts`. For every address:

1. **Code exists:** `getBytecode(address)` isn't empty.
2. **ERC-20 interface (tokens):** `name`, `symbol`, `decimals` and `totalSupply` can be read. `symbol` matches the expected ticker (case insensitive, allowing any suffix Robinhood uses). Record `decimals` as it is. Don't assume 18.
3. **Price feed:** `latestRoundData()` returns `answer > 0` with `updatedAt` in the last 7 days. `description()` contains the right ticker. Record `decimals()`.
4. **Price sanity:** compare the feed price with the Uniswap pool price for that asset against USDG (if a pool exists). More than 5% apart during high tide is a failure and needs a manual look.
5. **Uniswap:** call `factory.getPool(asset, USDG, fee)` for fees 100, 500, 3000 and 10000. Record the deepest pool below the 1% fee tier (a 1% fee uses the whole settlement slippage limit, step 7). If no such pool holds at least 10,000 USD of liquidity, skip the asset.
6. **Source:** record every address with its official source URL and check date in the `thirdParty` section of `deployments/4663.json`.
7. **Settlement:** `FORK_URL=<mainnet RPC> forge test --match-path test/fork/MainnetFork.t.sol`, run during NYSE regular hours. For every listed asset, 100 USDG bought and sold back through the real adapter must land within `maxSlippageBps` of the feed, as `BatchSettler` requires. Use the deepest pool that passes, not simply the deepest: a 1% fee pool uses the whole 1% limit and fails whenever its price sits on the wrong side of the feed. An asset with no passing pool isn't listed. The 1,000 USDG run is a depth report, not a gate.

Output: a pass or fail table per address, and `ops/out/chain-facts-4663.json`.

## 4. Corporate action multiplier

The docs say corporate actions show up through an onchain multiplier. For every Stock Token:

1. Read the verified source or ABI of the Stock Token on the explorer and find the multiplier function. Take its name from the contract. Don't guess.
2. Work out whether the Chainlink price already includes the multiplier or needs to be multiplied. Compare `feedPrice`, `feedPrice × multiplier` and the Uniswap pool price. Whichever matches the pool is right.
3. Write the finding in `DECISIONS.md` and apply it in `OracleRouter` as a per asset mode: `MULTIPLIER_NONE`, or `MULTIPLIER_APPLY` with the recorded function selector.
4. If the mechanism can't be confirmed for an asset, don't list that asset.

## 5. Feed behavior while the market is closed

Before setting `heartbeatOpen` and `heartbeatClosed` (see `docs/05` section 6), measure real feed update intervals on mainnet:

1. Pull `AnswerUpdated` events or feed rounds for at least the last 14 days.
2. Find the longest gap between updates during open sessions and during closed sessions.
3. `heartbeatOpen = max_interval_open × 1.5`, rounded up to the minute. `heartbeatClosed = max_interval_closed × 1.5`, rounded up to the minute, capped at 72 hours.
4. Write the raw numbers and the results in `DECISIONS.md`.

## 6. Market schedule data

Session windows come from the official NYSE schedule for regular sessions, including holidays and early closes. Write the 2026 and 2027 schedule as data in `ops/calendar/nyse-sessions.json` in the form `[{ "openUtc": "...", "closeUtc": "..." }]`, taking US daylight saving changes into account. Record the source in the same file. The calendar keeper loads windows into the contract at most 30 days ahead.

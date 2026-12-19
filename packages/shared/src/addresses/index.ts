// Third party addresses. Only addresses that passed ops/scripts/verify-chain-facts.ts go here (R1).
// Testnet 46630: USDG passed on 2026-11-29 (ops/out/chain-facts-46630.json). Stock Tokens, feeds and Uniswap do not
// exist officially on testnet; the MOCK_ stand-ins are Atreid's own contracts, listed in deployments/46630.json.
export type ChainAddresses = {
  usdg: `0x${string}` | null;
  uniswapV3Factory: `0x${string}` | null;
  uniswapV3Router: `0x${string}` | null;
  assets: { ticker: string; token: `0x${string}`; feed: `0x${string}`; decimals: number; class?: "crypto" }[];
};
// Mainnet 4663: USDG, Uniswap and the 20 listed Stock Tokens with their Chainlink feeds passed on 2026-12-12; WETH and cbBTC (crypto profile) on 2026-12-14
// (ops/out/chain-facts-4663.json); the list matches deployments/config/4663.json (test/addresses.test.ts).
// WETH and cbBTC (24/7 crypto profile, decision 2026-12-14) passed on 2026-12-14.
export const ADDRESSES: Record<46630 | 4663, ChainAddresses> = {
  46630: { usdg: "0x7E955252E15c84f5768B83c41a71F9eba181802F", uniswapV3Factory: null, uniswapV3Router: null, assets: [] },
  4663: {
    usdg: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    uniswapV3Factory: "0x1f7d7550b1b028f7571e69a784071f0205fd2efa",
    uniswapV3Router: "0xcaf681a66d020601342297493863e78c959e5cb2",
    assets: [
      { ticker: "NVDA", token: "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC", feed: "0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15", decimals: 18 },
      { ticker: "TSLA", token: "0x322F0929c4625eD5bAd873c95208D54E1c003b2d", feed: "0x4A1166a659A55625345e9515b32adECea5547C38", decimals: 18 },
      { ticker: "AAPL", token: "0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9", feed: "0x6B22A786bAa607d76728168703a39Ea9C99f2cD0", decimals: 18 },
      { ticker: "MSFT", token: "0xe93237C50D904957Cf27E7B1133b510C669c2e74", feed: "0x45C3C877C15E6BA2EBB19eA114Ea508d14C1Af2E", decimals: 18 },
      { ticker: "SPY", token: "0x117cc2133c37B721F49dE2A7a74833232B3B4C0C", feed: "0x319724394D3A0e3669269846abE664Cd621f9f6A", decimals: 18 },
      { ticker: "QQQ", token: "0xD5f3879160bc7c32ebb4dC785F8a4F505888de68", feed: "0x80901d846d5D7B030F26B480776EE3b29374C2ae", decimals: 18 },
      { ticker: "SPCX", token: "0x4a0E65A3EcceC6dBe60AE065F2e7bb85Fae35eEa", feed: "0xB265810950ba6c5C0Ff821c9963014a56fD8Bffb", decimals: 18 },
      { ticker: "INTC", token: "0xc72b96e0E48ecd4DC75E1e45396e26300BC39681", feed: "0x3f390C5C24628Ac7C489515402235FeAD71D1913", decimals: 18 },
      { ticker: "META", token: "0xc0D6457C16Cc70d6790Dd43521C899C87ce02f35", feed: "0x7C38C00C30BEe9378381E7B6135d7283356D71b1", decimals: 18 },
      { ticker: "AMZN", token: "0x12f190a9F9d7D37a250758b26824B97CE941bF54", feed: "0xD5a1508ceD74c084eBf3cBe853e2C968fB2a651C", decimals: 18 },
      { ticker: "CRCL", token: "0xdF0992E440dD0be65BD8439b609d6D4366bf1CB5", feed: "0x6652eDf64bA3731C4F2D3ce821A0Fb1f1f6b482a", decimals: 18 },
      { ticker: "GOOGL", token: "0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3", feed: "0xF6f373a037c30F0e5010d854385cA89185AE638b", decimals: 18 },
      { ticker: "BABA", token: "0xad25Ac6C84D497db898fa1E8387bf6Af3532a1c4", feed: "0x62Cc8F9b5f56a33c9C8A60c8B92779f523c4E984", decimals: 18 },
      { ticker: "PLTR", token: "0x894E1EC2D74FFE5AEF8Dc8A9e84686acCB964F2A", feed: "0x820ABedFF239034956B7A9d2F0a331f9F075eB4c", decimals: 18 },
      { ticker: "MU", token: "0xfF080c8ce2E5feadaCa0Da81314Ae59D232d4afD", feed: "0x425EEFdCf05ed6526C3cE61Af99429A228a6d596", decimals: 18 },
      { ticker: "AMD", token: "0x86923f96303D656E4aa86D9d42D1e57ad2023fdC", feed: "0x943A29E7ae51A4798823ca9eEd2ed533B2A22C72", decimals: 18 },
      { ticker: "USO", token: "0xa30FA36Db767ad9eD3f7a60fC79526fB4d56D344", feed: "0x75a9c76Ef439e2C7c2E5a34Ab105EcFe3766431c", decimals: 18 },
      { ticker: "COIN", token: "0x6330D8C3178a418788dF01a47479c0ce7CCF450b", feed: "0xA3a468A452940B7D6b69991207B508c609a98Ef2", decimals: 18 },
      { ticker: "GME", token: "0x1b0E319c6A659F002271B69dB8A7df2F911c153E", feed: "0x27C71df6A64fB476468EdF256CF72c038baB5B67", decimals: 18 },
      { ticker: "SLV", token: "0x411eFb0E7f985935DAec3D4C3ebaEa0d0AD7D89f", feed: "0x209b73908e92Ae021826eD79609845451Ecba2ce", decimals: 18 },
      { ticker: "WETH", token: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73", feed: "0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9", decimals: 18, class: "crypto" },
      { ticker: "cbBTC", token: "0xCEC185eB182c47d1bA1EFc84e6959e18cd620Be4", feed: "0x0009cD492adf8167f9eEBf1293556A673530a21a", decimals: 8, class: "crypto" },
    ],
  },
};

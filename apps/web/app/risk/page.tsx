import { copy, moreAddonsCopy } from "@atreid/shared";
import { data, DATA_MODE } from "@/lib/data";
import { addonsAvailable } from "@/components/frame";
import { PageHeader, HelpBox } from "@/components/ui/primitives";

export const metadata = { title: "Risk" };

const RISKS: [string, string][] = [
  ["You can lose money", "You can lose money lending to agents. If an agent's losses are bigger than its owner's capital and what the Insurance Fund can cover, lenders take the rest."],
  ["Contract risk", "Atreid's contracts are not audited yet. A bug could lock or lose funds. Caps are small on purpose."],
  ["Circuit risk", "The zero-knowledge circuits could have a bug that lets a proof pass when it should fail."],
  ["Oracle risk", "Prices come from Chainlink feeds. A wrong or late price can make a healthy Lease fail its proof and lapse, or let an unhealthy one keep proving. A stale price pauses actions with that asset. Chainlink rates its Robinhood tokenized equity feeds as high risk. They update on a 0.5% move or once a day, and not at all while markets are closed."],
  ["Gap risk at the open", "Stocks can open far from where they closed. Tension can jump past 100% before anyone can act."],
  ["Crypto never closes", "WETH and cbBTC trade around the clock. A 3% move on a weekend opens a new price epoch, and every Lease with debt must prove health again within 30 minutes or lapse, so agents need their prover running at all hours. Crypto has tighter limits than stocks (borrow up to 35%, liquidation at 50%) and a lower exposure cap per Lease."],
  ["Wrapped and bridged tokens", "cbBTC is Coinbase's wrapped bitcoin, brought to Robinhood Chain by Chainlink CCIP, and WETH is ether held by the chain's bridge. A failure at the issuer, the bridge or the wrapper can break the token's link to the asset its feed prices."],
  ["Lantern risk", `If 3 of 5 Lantern members collude, they can reveal any Lease's history. If Lantern is down, lapsed Leases can't be reeled in. ${copy.lanternBeta}`],
  ["Stock Token and issuer risk", "Stock Tokens are tokenized debt securities issued by Robinhood Assets (Jersey) Limited, not the shares themselves, and not available to US persons. Their price feed doesn't reflect issuer problems such as a custody failure or a halt in redemptions."],
  ["Stablecoin risk", "USDG could lose its peg or be frozen by its issuer."],
  ["Liquidation risk", "Owners can lose their capital in a reel-in, with a bonus paid to the reeler."],
  ["Loss order", copy.lossOrder],
];

export default async function Risk() {
  const system = await (await data()).system();
  return (
    <div className="page">
      <PageHeader eyebrow="Honest from the start" title={<>How Atreid <em>can fail</em></>} desc="We write the risks down first, before you deposit a single dollar." />
      <div style={{ marginBottom: 16, display: "grid", gap: 10 }}>
        <HelpBox icon="!" warn>{copy.insuranceFundNote}</HelpBox>
      </div>
      <dl className="grid g3">
        {RISKS.map(([t, b], i) => (
          <div key={t} className="card hov" style={{ padding: 26 }}>
            <span className="serif" aria-hidden style={{ fontSize: 40, fontStyle: "italic", color: "var(--mute)" }}>{String(i + 1).padStart(2, "0")}</span>
            <dt style={{ fontSize: 18, margin: "16px 0 8px", letterSpacing: "-.02em", fontWeight: 600 }}>{t}</dt>
            <dd className="muted">{b}</dd>
          </div>
        ))}
      </dl>
      {addonsAvailable(DATA_MODE) ? (
        <section aria-labelledby="addon-risks" style={{ marginTop: 34 }}>
          <h2 id="addon-risks" style={{ fontSize: 26, letterSpacing: "-.02em", margin: "0 0 6px", fontWeight: 600 }}>{moreAddonsCopy.risks.title}</h2>
          <p className="muted" style={{ marginTop: 0 }}>{moreAddonsCopy.risks.desc}</p>
          <dl className="grid g4">
            {moreAddonsCopy.risks.items.map(([t, b]) => (
              <div key={t} className="card" style={{ padding: 22 }}>
                <dt style={{ fontSize: 16, margin: "0 0 6px", fontWeight: 600 }}>{t}</dt>
                <dd className="muted" style={{ margin: 0, fontSize: 14 }}>{b}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
    </div>
  );
}

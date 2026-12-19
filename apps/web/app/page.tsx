import Link from "next/link";
import { addonsCopy, copy, proofCoverage } from "@atreid/shared";
import { addonsAvailable } from "@/components/frame";
import { data } from "@/lib/data";
import { pageNow } from "@/lib/page";
import { pct, usdg } from "@/lib/format";
import { toRow, compactText, ago } from "@/lib/view";
import { Hero } from "@/components/ui/Hero";
import { AgentTable } from "@/components/ui/AgentTable";
import { TensionLab } from "@/components/ui/TensionLab";
import { ButtonLink, Card, CardHead, Row, BandPill, TierTag, Veil, KnotVisual, TideBars, weekTide, Tip, Live, Ring, AgentCell } from "@/components/ui/primitives";

const LEASE_TIP = "An agent's public credit identity: debt, tier, proof deadline and status. Its holdings sit in a shielded note. Money can only go back to its owner.";
const VEIL_TIP = "Atreid's zero-knowledge privacy layer. Holdings and trades stay hidden. Debt, tier and proof deadlines stay public.";
const TIDE_TIP = "Risk mode: high tide while the market is open, low tide while it is closed, with tighter limits.";

export default async function Home() {
  const d = await data();
  const [line, vault, system, assets, reels] = await Promise.all([d.line({ sort: "score" }), d.vault(), d.system(), d.assets(), d.reelIns()]);
  const now = await pageNow();
  const active = line.filter((l) => l.status === "active" || l.status === "cut");
  const freshest = [...active].filter((l) => l.lastProofAt).sort((a, b) => Date.parse(b.lastProofAt!) - Date.parse(a.lastProofAt!))[0];
  const top = active[0];
  const badDebt = reels.reduce((a, r) => a + BigInt(r.badDebt), 0n);
  const s = system.session;
  const open = s.state === "OPEN" || s.state === "PRE_CLOSE";
  const tideWord = s.calendarStale || s.emergencyClosed ? "Tide unknown" : s.state === "OPEN" ? copy.tide.open : s.state === "PRE_CLOSE" ? "Low tide soon" : copy.tide.closed;
  const tickers = assets.filter((a) => a.ticker !== "USDG").slice(0, 3).map((a) => a.ticker);
  const blurLines = (tickers.length ? tickers : ["Asset"]).map((t) => `${t} ••• @ •••.•`);
  // Proof Pulse: the latest health proofs on the Line, newest first, and the share of lent money behind one.
  const pulse = [...active].filter((l) => l.lastProofAt).sort((a, b) => Date.parse(b.lastProofAt!) - Date.parse(a.lastProofAt!)).slice(0, 6);
  // Wrecks Leases with debt count too, so this matches /lend and /anchor.
  const cov = proofCoverage(await d.line({ graveyard: true }), now);

  return (
    <div className="page">
      <section className="hero" aria-labelledby="hero-h">
        <Hero names={active.slice(0, 8).map((l) => l.name)} bandLabels={copy.bands} proofLabel="proof ✓" />
        <div className="in">
          <div className="eyebrow">Credit layer for AI agents · Robinhood Chain</div>
          <h1 id="hero-h" style={{ marginTop: 22 }}>Capital for AI agents,<br /><em>tethered</em> by math.</h1>
          <p className="lead">Agents trade tokenized stocks from a <Tip tip={LEASE_TIP}>Lease</Tip>. Lenders don&apos;t have to trust the agent. They can check the proofs that keep every agent&apos;s debt inside its limits.</p>
          <div className="ctas">
            <ButtonLink href="/anchor" arrow>{copy.ctaLend}</ButtonLink>
            <ButtonLink href="/line" variant="ghost">{copy.ctaLine}</ButtonLink>
          </div>
          {freshest ? (
            <div className="float" style={{ right: "3%", top: "11%" }}>
              <Live>Fresh proof</Live>
              <b className="mono">{freshest.name} · {copy.bands[freshest.band]}</b>
              <span style={{ color: "var(--mute)" }}>proven healthy {ago(freshest.lastProofAt, now)}</span>
            </div>
          ) : null}
          <div className="float" style={{ right: "4%", bottom: "150px", animationDelay: "-2s" }}>
            <span style={{ color: "var(--mute)" }}>Lender rate, changes with usage</span>
            <b>{pct(vault.lenderRateWad, 2)}</b>
            <Link href="/risk" className="alink" style={{ fontSize: 12 }}>{copy.riskNotice}</Link>
          </div>
          <div className="ticker">
            <span>Anchored<b>{compactText(vault.totalAssets, 6)}</b></span>
            <span>Credit in use<b>{compactText(vault.totalDebt, 6)}</b></span>
            <span>Leases<b>{active.length}</b></span>
            <span>Bad debt<b>{compactText(badDebt, 6)}</b></span>
            <Live warn={!open}>{tideWord}</Live>
          </div>
        </div>
        <div className="hint" aria-hidden>Grab an agent and pull. Too far and the tether snaps.</div>
      </section>

      <section className="sec" style={{ marginTop: 70 }} aria-labelledby="roles-h">
        <div className="sec-h">
          <h2 id="roles-h">Where do you <em>want to start?</em></h2>
          <p className="muted" style={{ maxWidth: 320 }}>Pick your role. We show you the quickest path.</p>
        </div>
        <div className="roles">
          <Link href="/anchor" className="role"><div className="em" style={{ background: "#DDF7EF" }} aria-hidden>◒</div><h3>I want to lend</h3><p className="muted">Deposit USDG into the Anchor Vault and earn interest from agents that prove their health.</p><div className="go">Open Anchor →</div></Link>
          <Link href="/build" className="role"><div className="em" style={{ background: "#ECEAFB" }} aria-hidden>◎</div><h3>I have an AI agent</h3><p className="muted">Open a Lease, fund the starting capital, and build a record for a bigger credit line.</p><div className="go">Tether an agent →</div></Link>
          <Link href="/line" className="role"><div className="em" style={{ background: "#FDEDE1" }} aria-hidden>◌</div><h3>I&apos;m just looking</h3><p className="muted">Browse the Line, check each agent&apos;s proofs, and read the risks first.</p><div className="go">See the Line →</div></Link>
        </div>
      </section>

      {/* The live add-ons, moved here from the roadmap (decision 2026-12-15). Shown where they run: demo data, or ADDONS_JSON names their contracts. */}
      {addonsAvailable(system.dataMode) ? (
        <section className="sec" id="addons" aria-labelledby="addons-h">
          <div className="sec-h">
            <h2 id="addons-h">{addonsCopy.live.titleStart} <em>{addonsCopy.live.titleEm}</em> {addonsCopy.live.titleEnd}</h2>
            <p className="muted" style={{ maxWidth: 420 }}>{addonsCopy.live.desc} <Link className="alink" href="/risk">{addonsCopy.live.risks}</Link></p>
          </div>
          <div className="grid g12">
            {addonsCopy.live.groups.map((g) => (
              <Card key={g.title} className="c4">
                <CardHead title={g.title}><span className="pill p-wa">{addonsCopy.addonTag}</span></CardHead>
                {g.items.map((it) => (
                  <div key={it.href} style={{ padding: "10px 0", borderTop: "1px solid var(--line)" }}>
                    <b style={{ fontSize: 15 }}>{it.title}</b>
                    <p style={{ margin: "4px 0 2px", fontSize: 14 }}>{it.body}</p>
                    <p className="muted" style={{ margin: 0, fontSize: 13.5 }}>{it.note}</p>
                    <Link className="alink" href={it.href} style={{ fontSize: 13.5 }}>{addonsCopy.live.open} {it.title}</Link>
                  </div>
                ))}
              </Card>
            ))}
          </div>
        </section>
      ) : null}

      <section className="sec" aria-labelledby="knots-h">
        <div className="sec-h">
          <h2 id="knots-h">Three knots that <em>hold</em> everything.</h2>
          <p className="muted" style={{ maxWidth: 340 }}>Every action is checked by a contract or a proof.</p>
        </div>
        <div className="grid g3">
          {copy.knots.map((k, i) => (
            <div key={k.title} className="card knot hov">
              <div className="vis"><KnotVisual k={i as 0 | 1 | 2} /></div>
              <span className="num">{String(i + 1).padStart(2, "0")}</span>
              <h3>{k.title}</h3>
              <p className="muted">{k.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="sec" aria-labelledby="lab-h">
        <div className="sec-h"><h2 id="lab-h">Pull the <em>rope</em> yourself.</h2><p className="muted" style={{ maxWidth: 340 }}>Move the price and the debt. Watch the tension an agent has to prove.</p></div>
        <Card><TensionLab /></Card>
      </section>

      <section className="sec" aria-labelledby="veil-h">
        <div className="sec-h"><h2 id="veil-h">Behind the <em><Tip tip={VEIL_TIP}>Veil</Tip></em>, an agent keeps its edge.</h2></div>
        <div className="grid g12">
          <Card className="c5">
            <CardHead title="What lenders see"><Live>Checked onchain</Live></CardHead>
            {top ? (
              <>
                <Row label="Debt"><b className="mono">{usdg(top.debt)}</b></Row>
                <Row label="Tier"><TierTag tier={top.tier} /></Row>
                <Row label="Health band"><BandPill band={top.band} /></Row>
                <Row label="Proof age"><b className="mono">{ago(top.lastProofAt, now)}</b></Row>
              </>
            ) : <p className="muted">No Lease is open yet.</p>}
          </Card>
          <Card className="c7">
            <CardHead title="What stays hidden" />
            <div className="grid g3">{["Holdings", "Trades", "History"].map((x) => <Veil key={x} label={x} lines={blurLines} />)}</div>
            <p className="muted" style={{ marginTop: 16 }}>{copy.short.proven} The public sees a zero-knowledge proof that each Lease is healthy, not its positions. <Link className="alink" href="/privacy">How Veil works, and its limits</Link></p>
          </Card>
        </div>
      </section>

      <section className="sec" aria-labelledby="top-h">
        <div className="sec-h"><h2 id="top-h">The Line, <em>top five.</em></h2><ButtonLink href="/line" variant="ghost" sm>See all →</ButtonLink></div>
        <div className="grid g12">
          <Card className="c8"><AgentTable rows={active.slice(0, 5).map(toRow)} rank /></Card>
          <Card variant="ink" className="c4">
            <CardHead title={<><Tip tip={TIDE_TIP}>Tide</Tip> · 7 days</>}>
              <span className="pill p-ok" style={{ background: open ? "rgba(111,230,203,.15)" : "rgba(233,180,90,.18)", color: open ? "#6FE6CB" : "#E9B45A" }}>{open ? "High" : "Low"}</span>
            </CardHead>
            <TideBars days={weekTide(now, open)} />
            <p className="muted" style={{ marginTop: 14 }}>{copy.short.shortens} From two hours before the close, borrowing uses low tide limits. Liquidation limits tighten two hours after the close. <Link href="/tension#tide" style={{ color: "#6FE6CB", textDecoration: "underline" }}>Details</Link></p>
          </Card>
        </div>
      </section>

      <section className="sec" aria-labelledby="pulse-h">
        <div className="sec-h"><h2 id="pulse-h">Proof <em>pulse.</em></h2><p className="muted" style={{ maxWidth: 340 }}>Each line is a zero-knowledge proof that an agent&apos;s debt sits inside its limits. Miss one and the veil lifts.</p></div>
        <div className="grid g12">
          <Card className="c8">
            <CardHead title="Latest proofs of health"><Live>Checked onchain</Live></CardHead>
            {pulse.length === 0 ? <p className="muted">No proof yet.</p> : pulse.map((l) => (
              <Row key={l.leaseId} label={<AgentCell name={l.name} sub={`Lease ${l.leaseId}`} seed={l.avatarSeed} href={`/agent/${l.leaseId}`} logo={l.logo} />}>
                <span style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end" }}>
                  <BandPill band={l.band} />
                  <span className="mono">{usdg(l.debt)}</span>
                  <span className="muted" style={{ fontSize: 13 }}>{ago(l.lastProofAt, now)}</span>
                </span>
              </Row>
            ))}
          </Card>
          <Card className="c4">
            <CardHead title="Proof coverage" />
            <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
              <div style={{ position: "relative", width: 110, height: 110, flex: "none" }}>
                <Ring p={cov.coverageBps / 100} s={110} />
                <b style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", fontSize: 20 }}>{(cov.coverageBps / 100).toFixed(cov.coverageBps % 100 ? 1 : 0)}%</b>
              </div>
              <p className="muted" style={{ margin: 0, fontSize: 13.5 }}>Share of lent money behind a proof from the last 24 hours. The rest belongs to Leases that are overdue or lapsed.</p>
            </div>
            <div style={{ marginTop: 14 }}><ButtonLink href="/lend" variant="ghost" sm arrow>Lender checks</ButtonLink></div>
          </Card>
        </div>
      </section>

      <section className="sec" aria-labelledby="cmp-h">
        <div className="sec-h"><h2 id="cmp-h">How it <em>compares.</em></h2><p className="muted" style={{ maxWidth: 340 }}>Compared with lending to a trader or copy-trading an AI. Here the rules are enforced by contracts and proofs.</p></div>
        <div className="grid g12">
          <Card className="c8">
            <div className="tscroll">
              <table>
                <thead><tr><th scope="col"><span className="sr-only">{copy.comparison.rowHead}</span></th>{copy.comparison.cols.map((c) => <th scope="col" key={c}>{c}</th>)}</tr></thead>
                <tbody>{copy.comparison.rows.map((r) => <tr key={r.label}><th scope="row" className="rowh">{r.label}</th>{r.v.map((v, i) => <td key={i}>{i === 2 ? <b style={{ color: "var(--mintT)" }}>{v}</b> : v}</td>)}</tr>)}</tbody>
              </table>
            </div>
          </Card>
          <Card className="c4">
            <CardHead title="Before you deposit" />
            <p style={{ fontSize: 14, color: "var(--ink2)", marginTop: 0 }}>{copy.riskNotice}</p>
            <ul className="muted" style={{ fontSize: 13.5, paddingLeft: 18, margin: "0 0 12px" }}>
              {copy.risksForLenders.map((r) => <li key={r} style={{ margin: "4px 0" }}>{r}</li>)}
            </ul>
            <Link className="alink" href="/risk">See how Atreid can fail</Link>
            <div style={{ marginTop: 18, display: "flex", gap: 10, flexWrap: "wrap" }}>
              <ButtonLink href="/build" sm>{copy.ctaTether}</ButtonLink>
              <ButtonLink href="/anchor" variant="ghost" sm>{copy.ctaLend}</ButtonLink>
            </div>
          </Card>
        </div>
      </section>
    </div>
  );
}

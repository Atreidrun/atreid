"use client";
// "Your Leases" on /build (docs/08 section 9). Live: the connected wallet's Leases from /api/line?owner=, read with
// eth_accounts so nothing asks the wallet for permission. Dummy: the demo owner's Leases, since demo data has no wallets.
import Link from "next/link";
import { useEffect, useState } from "react";
import type { LeaseSummary } from "@atreid/shared";
import { Orb, orbIndex, BandPill } from "./ui/primitives";

type Eth = { request(a: { method: string }): Promise<unknown>; on?: (e: string, f: (a: unknown) => void) => void; removeListener?: (e: string, f: (a: unknown) => void) => void };
type Lite = Pick<LeaseSummary, "leaseId" | "name" | "tagline" | "avatarSeed" | "logo" | "band" | "status">;

export function YourLeases({ demo }: { demo: Lite[] | null }) {
  const [account, setAccount] = useState<string | null>(null);
  const [rows, setRows] = useState<Lite[] | null>(demo);
  const [err, setErr] = useState(false);

  useEffect(() => {
    if (demo) return;
    const eth = (window as unknown as { ethereum?: Eth }).ethereum;
    if (!eth) return;
    const onAccounts = (a: unknown) => setAccount(((a as string[])[0] ?? null)?.toLowerCase() ?? null);
    eth.request({ method: "eth_accounts" }).then(onAccounts).catch(() => setAccount(null));
    eth.on?.("accountsChanged", onAccounts);
    // The header Connect button asks for accounts; check again when the page regains focus after it.
    const onFocus = () => void eth.request({ method: "eth_accounts" }).then(onAccounts).catch(() => {});
    addEventListener("focus", onFocus);
    const poll = setInterval(onFocus, 4_000);
    return () => { eth.removeListener?.("accountsChanged", onAccounts); removeEventListener("focus", onFocus); clearInterval(poll); };
  }, [demo]);

  useEffect(() => {
    if (demo) return;
    if (!account) {
      setRows(null);
      return;
    }
    let stop = false;
    setErr(false);
    fetch(`/api/line?owner=${account}`, { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<Lite[]>) : Promise.reject(new Error(String(r.status)))))
      .then((x) => { if (!stop) setRows(x); })
      .catch(() => { if (!stop) setErr(true); });
    return () => { stop = true; };
  }, [account, demo]);

  return (
    <div className="card">
      <div className="ch"><h3>Your Leases</h3><span className="sp" /><span className="muted">{rows ? rows.length : ""}</span></div>
      {demo ? <p className="muted" style={{ marginBottom: 6 }}>An owner&apos;s Leases.</p> : null}
      {!demo && !account ? <p className="muted">Connect your wallet to see the Leases it owns.</p>
        : err ? <p className="muted" role="alert">Your Leases could not be loaded. Reload the page to try again.</p>
        : rows === null ? <p className="muted" aria-live="polite">Loading your Leases...</p>
        : rows.length ? rows.map((l) => (
          <Link key={l.leaseId} href={`/build/${l.leaseId}`} className="row" style={{ padding: "12px 0" }}>
            <span className="who"><Orb i={orbIndex(l.avatarSeed)} name={l.name} logo={l.logo} /><span style={{ minWidth: 0 }}><b style={{ color: "var(--ink)" }}>{l.name}</b><span>{l.tagline || `Lease ${l.leaseId}`}</span></span></span>
            <BandPill band={l.band} />
          </Link>
        )) : <p className="muted">This wallet owns no Lease yet.</p>}
      {!demo ? <p className="muted" style={{ marginTop: 10 }}>Open your Lease page and sign to see its private panel. Only the owner wallet can.</p> : null}
    </div>
  );
}

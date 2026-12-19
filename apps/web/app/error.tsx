"use client";
// Shown when a page's server data fails, for example an RPC or index read on live data. Calm and plain: nothing was
// sent, and the Status page says what is working.
import { useEffect } from "react";
import Link from "next/link";
import { copy } from "@atreid/shared";
import { PageHeader, Horizon } from "@/components/ui/primitives";

export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error.digest ?? error.message);
  }, [error]);
  const t = copy.loadError;
  return (
    <div className="page" style={{ padding: "40px 0" }}>
      <PageHeader eyebrow={t.eyebrow} title={<>{t.title}</>} desc={t.body} />
      <Horizon w={80} />
      <div style={{ marginTop: 24, display: "flex", gap: 12, flexWrap: "wrap" }}>
        <button type="button" className="btn" onClick={() => reset()}>{t.retry}</button>
        <Link className="btn ghost" href="/status">{t.status}</Link>
      </div>
    </div>
  );
}

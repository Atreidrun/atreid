"use client";
// Logbook reader and owner actions (docs/19 section 5). Entries come from /api/agent-layer/logbook/<lease> as
// ciphertext and are decrypted here with WebCrypto: the key never leaves the browser. Open books use their public
// key; a sealed book needs its log key pasted. Owner actions send with the wallet, or show the call in demo data (R10).
import { useState } from "react";
import type { Hex } from "viem";
import { agentLayerCopy, isLogKey, logKeyCommit, type BookRow } from "@atreid/shared";
import { DemoAction } from "@/components/client";
import { sendTx, type AddonCfg } from "@/components/addons/wallet";
import { TxLine } from "@/components/addons/TxLine";
import { useAddon, Select, Note } from "@/components/addons/kit";
import { logbookAbi } from "./abi";
import { parseUint, readBook, type BookRead } from "./lib";
import { TextField } from "./ui";

const c = agentLayerCopy;
const k = c.logbook;
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC";

export function LogbookReader({ books }: { books: BookRow[] }) {
  const first = books.find((b) => b.logKey) ?? books[0];
  const [lease, setLease] = useState(first?.leaseId ?? "");
  const book = books.find((b) => b.leaseId === lease);
  const [pasted, setPasted] = useState("");
  const [state, setState] = useState<{ busy: boolean; err: string | null; rows: BookRead[] | null }>({ busy: false, err: null, rows: null });
  const key = (book?.logKey ?? pasted.trim()) as Hex;
  const keyOk = isLogKey(key);

  const read = async (id = lease, k2 = key) => {
    setState({ busy: true, err: null, rows: null });
    try {
      const rows = await readBook(id, k2);
      setState({ busy: false, err: rows.length && rows.every((r) => !r.plain) ? k.failed : null, rows });
    } catch (e) {
      setState({ busy: false, err: (e as Error).message, rows: null });
    }
  };

  if (!books.length) return <p className="muted">{k.noBooks}</p>;
  const ok = state.rows?.filter((r) => r.plain) ?? [];
  return (
    <div>
      <div className="tscroll stack-wrap">
        <table className="stack">
          <thead><tr><th>{k.lease}</th><th>{k.entries}</th><th>{k.lastPost}</th><th>{k.state}</th><th><span className="sr-only">Action</span></th></tr></thead>
          <tbody>
            {books.map((b) => (
              <tr key={b.leaseId} aria-current={b.leaseId === lease ? "true" : undefined}>
                <td className="s-main"><b>{b.leaseName}</b> <span className="muted mono">Lease {b.leaseId}</span></td>
                <td className="mono" data-label={k.entries}>{b.count}</td>
                <td data-label={k.lastPost}>{b.lastPostAt ? when(b.lastPostAt) : "Never"}</td>
                <td data-label={k.state}>
                  {b.keyMismatch ? <span className="pill p-ba" title={k.mismatchNote}>{k.mismatch}</span>
                    : b.logKey ? <span className="pill p-ok" title={b.openedBy ? k.opened(b.openedBy) : undefined}>{k.open}</span>
                    : <span className="pill p-mu">{k.sealed}</span>}
                </td>
                <td data-label="">
                  {b.logKey ? <button type="button" className="btn ghost sm" aria-label={`${k.read}, ${b.leaseName}`} onClick={() => { setLease(b.leaseId); void read(b.leaseId, b.logKey as Hex); }}>{k.read}</button> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {books.some((b) => b.keyMismatch) ? <p className="muted" style={{ fontSize: 13 }}>{k.mismatchNote}</p> : null}

      <div className="al-reader">
        <h3 style={{ fontSize: 15, fontWeight: 600, margin: "18px 0 6px" }}>{k.keyTitle}</h3>
        <p className="muted" style={{ fontSize: 13.5, margin: "0 0 14px" }}>{k.keyHint}</p>
        <div className="grid g2" style={{ gap: 10 }}>
          <Select label={k.lease} value={lease} onChange={(v) => { setLease(v); setState({ busy: false, err: null, rows: null }); }} options={books.map((b) => [b.leaseId, `${b.leaseName} (Lease ${b.leaseId})`])} />
          {book?.logKey ? <TextField label={k.keyLabel} value={book.logKey} onChange={() => undefined} hint={k.open} />
            : <TextField label={k.keyLabel} value={pasted} onChange={setPasted} placeholder="0x" error={pasted && !isLogKey(pasted) ? k.keyBad : null} />}
        </div>
        <button type="button" className="btn sm" disabled={!keyOk || state.busy} onClick={() => read()}>{state.busy ? k.reading : k.read}</button>
        <div role="status" aria-live="polite">
          {state.err ? <p className="err" style={{ fontSize: 13.5 }}>{state.err}</p> : null}
          {state.rows && !state.err ? <p className="muted" style={{ fontSize: 13 }}>{state.rows.length ? k.decrypted(ok.length) : k.noEntries}</p> : null}
        </div>
        {ok.length ? (
          <ol className="al-log" aria-label={`${k.entries}, ${book?.leaseName ?? ""}`}>
            {ok.map(({ index, at, plain }) => {
              const { v: _v, t: _t, kind, reason, ...rest } = plain!;
              return (
                <li key={index}>
                  <div className="al-log-h"><span className={`pill ${kind === "refusal" ? "p-wa" : kind === "fire" ? "p-ok" : "p-mu"}`}>{k.kinds[kind] ?? kind}</span><span className="mono muted">#{index}</span><span className="muted">{when(at)}</span></div>
                  <p>{reason}</p>
                  {Object.keys(rest).length ? <pre className="code pre al-code">{JSON.stringify(rest, null, 2)}</pre> : null}
                </li>
              );
            })}
          </ol>
        ) : null}
      </div>
    </div>
  );
}

export function LogbookOwner({ books, address, live }: { books: BookRow[]; address: string | null; live: AddonCfg | null }) {
  const a = useAddon(live, address);
  const [lease, setLease] = useState(books.find((b) => !b.keyCommit)?.leaseId ?? books[0]?.leaseId ?? "");
  const [key, setKey] = useState("");
  const id = parseUint(lease);
  const keyOk = isLogKey(key);
  const commit = keyOk ? logKeyCommit(key.trim() as Hex) : null;
  const book = books.find((b) => b.leaseId === lease);
  const revealed = book?.leaseStatus === "revealed" && !book.logKey && !book.keyMismatch;
  const send = (fn: "setKeyCommit" | "openByOwner" | "openFromVeil", done: string) => a.run((s, sent) => {
    if (id === null) throw new Error("Enter a Lease ID.");
    const args = fn === "setKeyCommit" ? [id, commit] : fn === "openByOwner" ? [id, key.trim()] : [id];
    return sendTx(s, a.address!, logbookAbi, fn, args, sent);
  }, done);
  return (
    <div>
      <p className="muted" style={{ fontSize: 13.5, margin: "0 0 14px" }}>{k.commitHint}</p>
      <TextField label={k.lease} value={lease} onChange={setLease} error={lease && id === null ? "Enter a whole number." : null} />
      <TextField label={k.keyLabel} value={key} onChange={setKey} placeholder="0x" error={key && !keyOk ? k.keyBad : null} />
      {commit ? <p className="muted" style={{ fontSize: 12.5, wordBreak: "break-all" }}>{k.commit}: <span className="mono">{commit}</span></p> : null}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
        {live ? (
          <>
            <button type="button" className="btn sm" disabled={!commit || id === null || a.busy} onClick={() => send("setKeyCommit", k.setDone)}>{a.s ? k.setCommit : c.connect}</button>
            <button type="button" className="btn ghost sm" disabled={!keyOk || id === null || a.busy} onClick={() => send("openByOwner", k.openDone)}>{k.openByOwner}</button>
            {revealed ? <button type="button" className="btn ghost sm" disabled={id === null || a.busy} onClick={() => send("openFromVeil", k.veilDone)}>{k.openFromVeil}</button> : null}
          </>
        ) : (
          <>
            <DemoAction className="btn sm" label={k.setCommit} fn="Logbook.setKeyCommit" args={{ leaseId: lease || "Lease ID", commit: commit ?? "keccak256(abi.encode(logKey))" }} result="the Helm can post sealed entries to this Lease's book" />
            <DemoAction className="btn ghost sm" label={k.openByOwner} fn="Logbook.openByOwner" args={{ leaseId: lease || "Lease ID", logKey: keyOk ? key : "your log key" }} result="the book is open and every entry can be read" />
          </>
        )}
      </div>
      {live ? <TxLine tx={a.tx} explorer={live.explorer} /> : null}
      <Note>{c.limits.logbookTruth.body}</Note>
    </div>
  );
}

"use client";
// One line of transaction state for the add-on panels: waiting for the wallet, sent (with explorer link), confirmed or failed.
export type Tx = { state: "idle" | "wallet" | "sent" | "done" | "failed"; hash?: string; msg?: string };

export function TxLine({ tx, explorer }: { tx: Tx; explorer: string }) {
  if (tx.state === "idle") return null;
  const link = tx.hash ? <a className="alink" href={`${explorer}/tx/${tx.hash}`} target="_blank" rel="noreferrer">View on explorer</a> : null;
  const text =
    tx.state === "wallet" ? "Confirm in your wallet." :
    tx.state === "sent" ? "Sent. Waiting for the block." :
    tx.state === "done" ? (tx.msg ?? "Confirmed.") :
    tx.msg ?? "Failed. Nothing changed.";
  return (
    <p role={tx.state === "failed" ? "alert" : "status"} aria-live="polite" className={tx.state === "failed" ? "err" : "muted"} style={{ margin: "10px 0 0", fontSize: 13.5 }}>
      {text} {link}
    </p>
  );
}

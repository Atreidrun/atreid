"use client";
// Files the owner keeps: a strategy, a treaty key, a manifest. They are made and read in this browser and never sent.
import { useId, useState } from "react";

export function SaveFile({ name, text, label, onSaved, ghost }: { name: string; text: string; label: string; onSaved?: () => void; ghost?: boolean }) {
  return (
    <button type="button" className={`btn sm ${ghost ? "ghost" : ""}`} onClick={() => {
      const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onSaved?.();
    }}>{label}</button>
  );
}

export function LoadFile({ label, onText }: { label: string; onText: (text: string) => void }) {
  const id = useId();
  const [name, setName] = useState("");
  return (
    <div className="field">
      <label htmlFor={id}>{label}{name ? <small>{name}</small> : null}</label>
      <input id={id} className="inp" type="file" accept=".json,application/json" onChange={async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        setName(f.name);
        onText(f.size > 20_000 ? "" : await f.text());
      }} />
    </div>
  );
}

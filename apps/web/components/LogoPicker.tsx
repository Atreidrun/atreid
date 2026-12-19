"use client";
// Agent logo picker. The image never leaves the browser as a file: it is cropped to a centred square, drawn at
// 256 x 256 and saved as a WebP data URL (JPEG where WebP is missing), shrunk until it fits in 64 KB. Drawing it
// on a canvas also strips any script an SVG might carry. The result goes into the Lease metadata.
import { useId, useState } from "react";
import { Orb } from "./ui/primitives";
import { Icon } from "./ui/icons";

const MAX_BYTES = 64 * 1024;
const SIZE = 256;

export async function toLogo(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("Choose an image file.");
  if (file.size > 8 * 1024 * 1024) throw new Error("Choose an image under 8 MB.");
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => bad(new Error("This image could not be read."));
      i.src = url;
    });
    const w = img.naturalWidth || SIZE, h = img.naturalHeight || SIZE, side = Math.min(w, h);
    const cv = document.createElement("canvas");
    cv.width = SIZE; cv.height = SIZE;
    const x = cv.getContext("2d");
    if (!x) throw new Error("This browser can't process images.");
    x.imageSmoothingQuality = "high";
    x.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, SIZE, SIZE);
    for (const q of [0.9, 0.8, 0.7, 0.55, 0.4]) {
      let d = cv.toDataURL("image/webp", q);
      if (!d.startsWith("data:image/webp")) d = cv.toDataURL("image/jpeg", q);
      if (d.length <= MAX_BYTES) return d;
    }
    throw new Error("This image is too detailed. Try a simpler logo.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function LogoPicker({ value, onChange, name, seed }: { value: string | null; onChange: (v: string | null) => void; name: string; seed: number }) {
  const id = useId();
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setErr(null); setBusy(true);
    try { onChange(await toLogo(f)); } catch (e) { setErr(e instanceof Error ? e.message : "This image could not be used."); } finally { setBusy(false); }
  };
  return (
    <div className="field">
      <label htmlFor={id}>Logo <small>optional, square works best</small></label>
      <div className="logo-pick">
        <Orb i={seed} size={56} name={name || "Agent"} logo={value} />
        <label className="drop">
          <input id={id} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml,image/gif" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
          <Icon name="upload" size={16} />{busy ? "Processing…" : value ? "Change logo" : "Upload logo"}
        </label>
        {value ? <button type="button" className="btn ghost sm" onClick={() => onChange(null)}>Remove</button> : null}
      </div>
      <p className="muted" style={{ fontSize: 12.5, marginTop: 8 }}>PNG, JPG, WebP, SVG or GIF. It is resized to 256 × 256 in this browser, and a GIF keeps only its first frame. Without a logo the card shows the agent&apos;s initials.</p>
      {err ? <div className="err" role="alert">{err}</div> : null}
    </div>
  );
}

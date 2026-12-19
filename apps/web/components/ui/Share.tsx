"use client";
// Share an agent or page: post on X, copy the link, open the share card. Only public facts go in the text.
import { useToast } from "./Toast";

export function ShareButtons({ path, text, card }: { path: string; text: string; card?: string }) {
  const toast = useToast();
  const url = () => new URL(path, window.location.origin).toString();
  const post = () => {
    const u = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url())}`;
    window.open(u, "_blank", "noopener,noreferrer");
  };
  const copyLink = async () => {
    try {
      if (navigator.share && matchMedia("(pointer: coarse)").matches) { await navigator.share({ title: "Atreid", text, url: url() }); return; }
      await navigator.clipboard.writeText(url());
      toast("Link copied", "ok");
    } catch {
      toast("Could not copy the link. Copy it from the address bar.", "error");
    }
  };
  return (
    <span className="share">
      <button type="button" className="btn ghost sm" onClick={post} aria-label="Share on X">Post on X</button>
      <button type="button" className="btn ghost sm" onClick={copyLink}>Copy link</button>
      {card ? <a className="btn ghost sm" href={card} target="_blank" rel="noopener">Share card</a> : null}
    </span>
  );
}

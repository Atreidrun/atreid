"use client";
// Landing hero. Shows the WebGL scene (heroScene.ts, loaded after the page is idle) on devices with a hardware GPU,
// and the 2D canvas (HeroField) where WebGL is missing, software rendered or too slow. Until the scene's first frame
// is ready the section shows a painted backdrop of the same sky and water.
import { useEffect, useRef, useState } from "react";
import { HeroField } from "./HeroField";

type Band = "slack" | "taut" | "strained" | "snapped";
type Props = { names: string[]; bandLabels: Record<Band, string>; proofLabel: string };

function hardwareWebGL(): boolean {
  try {
    const c = document.createElement("canvas");
    const gl = c.getContext("webgl2");
    if (!gl) return false;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return !/swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
  } catch {
    return false;
  }
}

export function Hero(p: Props) {
  const [mode, setMode] = useState<"3d" | "2d">("3d");
  const [ready, setReady] = useState(false);
  const cv = useRef<HTMLCanvasElement>(null);
  const lab = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (mode !== "3d") return;
    const canvas = cv.current, labels = lab.current, host = canvas?.closest("section") as HTMLElement | null;
    if (!canvas || !labels || !host) return;
    if (!hardwareWebGL()) { setMode("2d"); return; }
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let dispose: (() => void) | null = null, gone = false, idle = 0;
    const go = async () => {
      try {
        const { mountHero } = await import("./heroScene");
        if (gone) return;
        dispose = mountHero({
          canvas, host, labels, names: p.names, bandLabels: p.bandLabels, proofLabel: p.proofLabel, reduced,
          onReady: () => { if (!gone) setReady(true); },
          onFail: () => { const d = dispose; dispose = null; d?.(); if (!gone) setMode("2d"); },
        });
      } catch {
        if (!gone) setMode("2d");
      }
    };
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    const later = () => { idle = ric ? ric(() => void go(), { timeout: 2500 }) : window.setTimeout(() => void go(), 1200); };
    if (document.readyState === "complete") later(); else addEventListener("load", later, { once: true });
    return () => {
      gone = true;
      removeEventListener("load", later);
      const cic = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      if (cic) cic(idle); else clearTimeout(idle);
      dispose?.();
    };
  }, [mode, p.names, p.bandLabels, p.proofLabel]);

  if (mode === "2d") return <HeroField {...p} />;
  return (
    <>
      <canvas ref={cv} aria-hidden className={`hero3d${ready ? " on" : ""}`} />
      <div className="hero-veil" aria-hidden />
      <div ref={lab} className="hero-labels" aria-hidden />
    </>
  );
}

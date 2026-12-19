"use client";
// Landing hero: "the tether field", in soft 3D. The Atreid sun is a lit sphere resting on still water; every orb is an
// agent from the Line, orbiting the sun in 3D (it passes behind the sun and fades with distance) and tied to it by a
// rope (verlet physics, in screen space). Grab an orb and pull: the rope colours by tension band (slack, taut,
// strained) and snaps past the limit, then the agent is reeled in and tethered again. Proof pulses run down the ropes
// into the sun. Pure canvas 2D (no 3D library), pauses off screen and in hidden tabs, one static frame with reduced motion.
import { useEffect, useRef } from "react";
import { ORB } from "./primitives";

type P = { x: number; y: number; px: number; py: number };
type Band = "slack" | "taut" | "strained" | "snapped";
type RGB = [number, number, number];
type Agent = {
  name: string; c: RGB; phi0: number; el: number; ph: number; s: number;
  hx: number; hy: number; hz: number; hs: number; ax: number; ay: number; // home on screen, depth, scale, rope anchor
  x: number; y: number; vx: number; vy: number; hidden: boolean;
  rope: P[]; seg: number; state: "tied" | "snapped" | "retie"; t: number; label: number; hover: number;
};
type Pulse = { a: Agent; k: number };
type Ripple = { x: number; y: number; t: number };
type Spark = { x: number; y: number; vx: number; vy: number; t: number; c: string };

const SEGS = 16;
const COL: Record<Band, string> = { slack: "79,216,182", taut: "43,181,150", strained: "233,180,90", snapped: "224,106,90" };
const LIMITS = { taut: 1.0, strained: 1.14, snapped: 1.32 };
const F = 1100; // perspective distance
const TILT = 0.2; // camera a little above the orbit: far points sit higher
const OMEGA = (Math.PI * 2) / 120000; // one slow turn every two minutes
const INK: RGB = [30, 47, 58];
const WHITE: RGB = [255, 255, 255];
const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const mix = (a: RGB, b: RGB, k: number): RGB => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
const rgba = (c: RGB, a: number) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
// next/font gives the family a generated name, so the canvas reads it from the page.
let fontCache = "";
const FONT = () => fontCache || (fontCache = getComputedStyle(document.body).fontFamily || "system-ui, sans-serif");

export function HeroField({ names, bandLabels, proofLabel }: { names: string[]; bandLabels: Record<Band, string>; proofLabel: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    const host = cv?.closest("section") as HTMLElement | null;
    const x = cv?.getContext("2d");
    if (!cv || !host || !x) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let W = 0, H = 0, cx = 0, hy = 0, R = 0, rx = 0, rz = 0, maxY = 0, minLX = 0, mobile = false;
    let yaw = 0;
    const mouse = { x: -999, y: -999, tx: -999, ty: -999, inside: false };
    const ripples: Ripple[] = [];
    const pulses: Pulse[] = [];
    const sparks: Spark[] = [];
    let anchorPulse = 0;
    let drag: Agent | null = null;
    const list = names.length ? names : ["Agent"];
    const motes = Array.from({ length: 28 }, () => ({ x: Math.random(), y: Math.random() * 0.62, r: 1 + Math.random() * 2.6, p: Math.random() * 6, v: 0.4 + Math.random() }));
    let agents: Agent[] = [];

    const proj = (X: number, Y: number, Z: number) => { const s = F / (F + Z); return { x: cx + X * s, y: hy - (Y + Z * TILT) * s, s }; };

    // Home position of an agent at time t: on the orbit, at its own height, with a slow bob.
    const place = (a: Agent, t: number) => {
      const phi = a.phi0 + t * OMEGA + yaw;
      const X = Math.cos(phi) * rx, Z = Math.sin(phi) * rz;
      const Y = Math.max(rz * TILT + 26, a.el * maxY + Math.sin(t / 1900 + a.ph) * 6);
      const p = proj(X, Y, Z);
      a.hx = p.x; a.hy = p.y; a.hz = Z; a.hs = p.s;
      const d = Math.hypot(X, Y, Z) || 1, k = (R * 0.97) / d; // rope anchor on the sphere, facing the agent
      const q = proj(X * k, Y * k, Z * k);
      a.ax = q.x; a.ay = q.y;
    };

    const makeRope = (a: Agent) => {
      a.rope = Array.from({ length: SEGS + 1 }, (_, i) => {
        const k = i / SEGS;
        const px = a.ax + (a.x - a.ax) * k, py = a.ay + (a.y - a.ay) * k;
        return { x: px, y: py, px, py };
      });
      a.seg = (Math.hypot(a.hx - a.ax, a.hy - a.ay) * 1.035) / SEGS;
    };

    const layout = () => {
      W = cv.clientWidth; H = cv.clientHeight;
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
      x.setTransform(dpr, 0, 0, dpr, 0, 0);
      mobile = W < 700;
      if (mobile) {
        cx = W * 0.5; R = Math.min(W * 0.2, 86); hy = H - 150;
        rx = Math.min(W * 0.42, R * 2.3); maxY = R * 2.1; minLX = 8;
      } else {
        // The orbit stays right of the copy column and inside the right edge, the top orbs below the cards.
        R = Math.min(W * 0.105, 150); cx = W * 0.735; hy = H * 0.64;
        rx = Math.max(R * 1.5, Math.min(W - cx - 70, cx - W * 0.57, R * 2.1)); maxY = Math.min(hy - 140, R * 2.4); minLX = W * 0.55;
      }
      // Near points grow with perspective (scale F / (F - rz)), so shrink the orbit until its widest point still fits.
      rx = rx / (F / (F - rx * 0.55)); rz = rx * 0.55;
      const n = Math.min(mobile ? 6 : 8, Math.max(5, list.length));
      agents = Array.from({ length: n }, (_, i) => {
        const [c] = ORB[i % ORB.length];
        const a: Agent = {
          name: list[i % list.length], c: hex(c), phi0: (i / n) * Math.PI * 2 + 0.35, el: 0.32 + ((i * 0.618) % 1) * 0.62, ph: Math.random() * 6,
          s: mobile ? 8 + ((i * 0.37) % 1) * 4 : 9 + ((i * 0.37) % 1) * 5,
          hx: 0, hy: 0, hz: 0, hs: 1, ax: 0, ay: 0, x: 0, y: 0, vx: 0, vy: 0, hidden: false,
          rope: [], seg: 0, state: "tied", t: 0, label: 0, hover: 0,
        };
        place(a, 0); a.x = a.hx; a.y = a.hy;
        makeRope(a);
        return a;
      });
      for (let i = 0; i < 90; i++) step(16, 0);
    };

    const tension = (a: Agent) => Math.hypot(a.x - a.ax, a.y - a.ay) / (a.seg * SEGS);
    const band = (t: number): Band => (t >= LIMITS.snapped ? "snapped" : t >= LIMITS.strained ? "strained" : t >= LIMITS.taut ? "taut" : "slack");
    const radius = (a: Agent) => a.s * a.hs * (1 + a.hover * 0.4);

    const snap = (a: Agent) => {
      a.state = "snapped"; a.t = 0;
      for (let i = 0; i < 18; i++) {
        const ang = Math.random() * Math.PI * 2, sp = 0.6 + Math.random() * 2.4;
        sparks.push({ x: a.x, y: a.y, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, t: 0, c: COL.snapped });
      }
      if (drag === a) { drag = null; host.style.cursor = ""; }
    };

    function step(dt: number, t: number) {
      const k = dt / 16;
      yaw += ((mouse.inside && !drag ? ((mouse.x - cx) / W) * 0.5 : 0) - yaw) * 0.03 * k;
      for (const a of agents) {
        place(a, t);
        if (drag === a) {
          a.x += (mouse.tx - a.x) * 0.5; a.y += (Math.min(mouse.ty, hy - 8) - a.y) * 0.5; a.vx = 0; a.vy = 0;
        } else {
          const stiff = a.state === "snapped" ? 0.012 : 0.06;
          a.vx = (a.vx + (a.hx - a.x) * stiff * k) * 0.84; a.vy = (a.vy + (a.hy - a.y) * stiff * k) * 0.84;
          a.x += a.vx * k; a.y += a.vy * k;
          // The rope's rest length follows the orbit, so a resting agent always reads Slack.
          if (a.state === "tied") a.seg += ((Math.hypot(a.hx - a.ax, a.hy - a.ay) * 1.035) / SEGS - a.seg) * 0.2;
        }
        a.hidden = a.hz > 0 && drag !== a && a.y < hy && Math.hypot(a.x - cx, a.y - hy) < R + radius(a) * 0.4;
        const pts = a.rope;
        if (a.state === "tied" && drag === a && tension(a) >= LIMITS.snapped) snap(a);
        for (let i = 1; i < pts.length; i++) {
          const p = pts[i];
          const vx = (p.x - p.px) * 0.92, vy = (p.y - p.py) * 0.92;
          p.px = p.x; p.py = p.y;
          p.x += vx; p.y += vy + (a.state === "snapped" ? 0.35 : 0.1) * k;
        }
        pts[0].x = a.ax; pts[0].y = a.ay;
        for (let it = 0; it < 7; it++) {
          for (let i = 0; i < SEGS; i++) {
            const p = pts[i], q = pts[i + 1];
            const dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy) || 1;
            const len = a.state === "retie" ? Math.max(0.5, a.seg * Math.min(1, a.t / 900)) : a.seg;
            const f = (d - len) / d;
            if (i === 0) { q.x -= dx * f; q.y -= dy * f; } else { p.x += dx * f * 0.5; p.y += dy * f * 0.5; q.x -= dx * f * 0.5; q.y -= dy * f * 0.5; }
          }
          if (a.state !== "snapped") {
            const e = pts[SEGS];
            const f = a.state === "tied" ? 1 : Math.min(1, a.t / 900);
            e.x = a.ax + (a.x - a.ax) * f; e.y = a.ay + (a.y - a.ay) * f;
          }
          pts[0].x = a.ax; pts[0].y = a.ay;
        }
        a.t += dt;
        if (a.state === "snapped" && a.t > 1500) {
          a.state = "retie"; a.t = 0;
          for (const p of pts) { p.x = p.px = a.ax; p.y = p.py = a.ay; }
        } else if (a.state === "retie" && a.t > 1100) { a.state = "tied"; a.label = 1600; }
        a.label = Math.max(0, a.label - dt);
        const near = !a.hidden && Math.hypot(mouse.x - a.x, mouse.y - a.y) < radius(a) + 20;
        a.hover += ((near || drag === a ? 1 : 0) - a.hover) * 0.18;
      }
      for (let i = pulses.length - 1; i >= 0; i--) {
        const p = pulses[i];
        p.k -= dt / 1400;
        if (p.a.state !== "tied") pulses.splice(i, 1);
        else if (p.k <= 0) { pulses.splice(i, 1); anchorPulse = 1; if (!p.a.hidden) p.a.label = Math.max(p.a.label, 1800); }
      }
      anchorPulse = Math.max(0, anchorPulse - dt / 900);
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i]; s.t += dt; s.x += s.vx * k; s.y += s.vy * k; s.vy += 0.05 * k; s.vx *= 0.97;
        if (s.t > 900) sparks.splice(i, 1);
      }
      for (const r of ripples) r.t += dt;
      for (let i = ripples.length - 1; i >= 0; i--) if (ripples[i].t > 2600) ripples.splice(i, 1);
    }

    const near01 = (a: Agent) => (rz - a.hz) / (2 * rz || 1); // 1 at the front of the orbit, 0 at the back
    const ropePoint = (a: Agent, k: number) => {
      const f = k * SEGS, i = Math.min(SEGS - 1, Math.floor(f)), r = f - i;
      const p = a.rope[i], q = a.rope[i + 1];
      return { x: p.x + (q.x - p.x) * r, y: p.y + (q.y - p.y) * r };
    };
    const strokeRope = (a: Agent, col: string, al: number, w: number) => {
      const pts = a.rope;
      x.strokeStyle = `rgba(${col},${Math.max(0, al).toFixed(3)})`; x.lineWidth = w; x.lineCap = "round";
      x.beginPath(); x.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length - 1; i++) { const mx = (pts[i].x + pts[i + 1].x) / 2, my = (pts[i].y + pts[i + 1].y) / 2; x.quadraticCurveTo(pts[i].x, pts[i].y, mx, my); }
      x.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y); x.stroke();
    };
    const pill = (text: string, px: number, py: number, dusk: boolean, accent: string) => {
      x.font = `600 11.5px ${FONT()}`;
      const w = x.measureText(text).width + 26, h = 24;
      const lx = Math.min(Math.max(8, px - w / 2), W - w - 8), ly = py - h;
      x.shadowColor = "rgba(11,26,36,.18)"; x.shadowBlur = 16; x.shadowOffsetY = 6;
      x.fillStyle = dusk ? "rgba(22,40,50,.96)" : "rgba(255,255,255,.97)";
      x.beginPath(); x.roundRect(lx, ly, w, h, 12); x.fill();
      x.shadowColor = "transparent"; x.shadowBlur = 0; x.shadowOffsetY = 0;
      x.fillStyle = `rgb(${accent})`; x.beginPath(); x.arc(lx + 11, ly + h / 2, 3, 0, 7); x.fill();
      x.fillStyle = dusk ? "#EAF4F1" : "#0B1A24"; x.fillText(text, lx + 19, ly + 16);
    };

    // One agent: rope, proof beads on it, and a glossy orb lit from the upper left.
    const drawAgent = (a: Agent, t: number, dusk: boolean, sky: RGB) => {
      const n = near01(a), depth = 0.45 + 0.55 * n;
      if (a.state === "snapped") strokeRope(a, COL.snapped, Math.max(0, 0.7 - a.t / 1500), 1.4);
      else {
        const tn = tension(a), b = drag === a ? band(tn) : "slack";
        const al = (a.state === "retie" ? 0.6 : 0.42 + a.hover * 0.4) * depth;
        strokeRope(a, COL[b], al * 0.25, (3.2 + a.hover * 3) * a.hs);
        strokeRope(a, COL[b], al, (1.1 + a.hover * 1 + (b === "strained" ? 0.8 : 0)) * a.hs);
      }
      for (const p of pulses) {
        if (p.a !== a) continue;
        const q = ropePoint(a, p.k), r = 9 * a.hs;
        const pg = x.createRadialGradient(q.x, q.y, 0, q.x, q.y, r);
        pg.addColorStop(0, rgba(WHITE, 0.95 * depth)); pg.addColorStop(0.35, `rgba(111,230,203,${(0.85 * depth).toFixed(3)})`); pg.addColorStop(1, "rgba(111,230,203,0)");
        x.fillStyle = pg; x.beginPath(); x.arc(q.x, q.y, r, 0, 7); x.fill();
      }
      const r = radius(a);
      const tn = tension(a), b = drag === a ? band(tn) : null;
      if (b && b !== "slack") {
        x.strokeStyle = `rgba(${COL[b]},.55)`; x.lineWidth = 1.5;
        x.beginPath(); x.arc(a.x, a.y, r * 1.9 + Math.sin(t / 90) * (b === "strained" ? 1.5 : 0), 0, 7); x.stroke();
      }
      // soft glow
      const gl = x.createRadialGradient(a.x, a.y, r * 0.6, a.x, a.y, r * 2.8);
      gl.addColorStop(0, rgba(a.c, (dusk ? 0.38 : 0.32) * depth)); gl.addColorStop(1, rgba(a.c, 0));
      x.fillStyle = gl; x.beginPath(); x.arc(a.x, a.y, r * 2.8, 0, 7); x.fill();
      // body: light from the upper left, a soft darker rim
      const bg = x.createRadialGradient(a.x - r * 0.38, a.y - r * 0.42, r * 0.05, a.x, a.y, r * 1.12);
      bg.addColorStop(0, rgba(mix(a.c, WHITE, 0.82), 1)); bg.addColorStop(0.42, rgba(a.c, 1)); bg.addColorStop(1, rgba(mix(a.c, INK, 0.32), 1));
      x.fillStyle = bg; x.beginPath(); x.arc(a.x, a.y, r, 0, 7); x.fill();
      // bounce light from the water, then a specular highlight
      const bl = x.createRadialGradient(a.x + r * 0.25, a.y + r * 0.7, 0, a.x + r * 0.25, a.y + r * 0.7, r * 0.7);
      bl.addColorStop(0, "rgba(160,245,222,.35)"); bl.addColorStop(1, "rgba(160,245,222,0)");
      x.fillStyle = bl; x.beginPath(); x.arc(a.x, a.y, r, 0, 7); x.fill();
      const sp = x.createRadialGradient(a.x - r * 0.4, a.y - r * 0.45, 0, a.x - r * 0.4, a.y - r * 0.45, r * 0.42);
      sp.addColorStop(0, "rgba(255,255,255,.9)"); sp.addColorStop(1, "rgba(255,255,255,0)");
      x.fillStyle = sp; x.beginPath(); x.arc(a.x, a.y, r, 0, 7); x.fill();
      // distance haze
      if (n < 0.5) { x.fillStyle = rgba(sky, (0.5 - n) * 0.7); x.beginPath(); x.arc(a.x, a.y, r + 0.5, 0, 7); x.fill(); }
    };

    const drawSun = (dusk: boolean) => {
      x.save(); x.beginPath(); x.rect(0, 0, W, hy); x.clip();
      x.beginPath(); x.arc(cx, hy, R, 0, 7); x.clip();
      const body = x.createRadialGradient(cx - R * 0.32, hy - R * 0.6, R * 0.04, cx, hy - R * 0.12, R * 1.18);
      const stops: [number, string][] = dusk
        ? [[0, "#E8FFF8"], [0.3, "#A3F0DB"], [0.66, "#4FD1B1"], [1, "#1B7C69"]]
        : [[0, "#ECFFF9"], [0.24, "#A9F2DE"], [0.6, "#5EDCBE"], [1, "#22A386"]];
      for (const [o, c] of stops) body.addColorStop(o, c);
      x.fillStyle = body; x.fillRect(cx - R, hy - R, R * 2, R);
      // the logo's lines, curved round the sphere
      for (let i = 0; i < 6; i++) {
        const yy = hy - R * (0.08 + i * 0.085), hw = Math.sqrt(Math.max(0, R * R - (hy - yy) ** 2));
        x.strokeStyle = `rgba(255,255,255,${(0.26 - i * 0.035).toFixed(3)})`; x.lineWidth = 1.4;
        x.beginPath(); x.ellipse(cx, yy, hw, hw * 0.07, 0, 0, Math.PI); x.stroke();
      }
      const rim = x.createRadialGradient(cx, hy, R * 0.8, cx, hy, R);
      rim.addColorStop(0, "rgba(255,255,255,0)"); rim.addColorStop(1, `rgba(255,255,255,${dusk ? 0.24 : 0.42})`);
      x.fillStyle = rim; x.fillRect(cx - R, hy - R, R * 2, R);
      const ao = x.createLinearGradient(0, hy - R * 0.38, 0, hy);
      ao.addColorStop(0, "rgba(14,122,98,0)"); ao.addColorStop(1, `rgba(14,122,98,${dusk ? 0.34 : 0.26})`);
      x.fillStyle = ao; x.fillRect(cx - R, hy - R * 0.38, R * 2, R * 0.38);
      const sp = x.createRadialGradient(cx - R * 0.36, hy - R * 0.62, 0, cx - R * 0.36, hy - R * 0.62, R * 0.34);
      sp.addColorStop(0, "rgba(255,255,255,.6)"); sp.addColorStop(1, "rgba(255,255,255,0)");
      x.fillStyle = sp; x.fillRect(cx - R, hy - R, R * 2, R);
      x.restore();
      if (anchorPulse > 0) {
        x.strokeStyle = `rgba(111,230,203,${(anchorPulse * 0.55).toFixed(3)})`; x.lineWidth = 2;
        x.beginPath(); x.arc(cx, hy, R * (1 + (1 - anchorPulse) * 0.32), Math.PI, 0); x.stroke();
      }
    };

    const draw = (t: number) => {
      const dusk = document.body.classList.contains("dusk");
      const sky: RGB = dusk ? [16, 40, 48] : [228, 245, 238];
      // sky
      const g = x.createLinearGradient(0, 0, 0, hy);
      if (dusk) { g.addColorStop(0, "#0B1820"); g.addColorStop(1, "#17393F"); } else { g.addColorStop(0, "#F4F7F3"); g.addColorStop(0.55, "#E7F6F0"); g.addColorStop(1, "#D6F2E9"); }
      x.fillStyle = g; x.fillRect(0, 0, W, hy);
      ([[0.15, 0.22, "201,198,242"], [0.5, 0.1, "246,201,168"], [0.88, 0.3, "111,230,203"]] as const).forEach(([px, py, c], i) => {
        const bx = W * px + Math.sin(t / 4200 + i) * 50, by = H * py + Math.cos(t / 5200 + i) * 30;
        const rg = x.createRadialGradient(bx, by, 0, bx, by, W * 0.34);
        rg.addColorStop(0, `rgba(${c},${dusk ? 0.12 : 0.32})`); rg.addColorStop(1, `rgba(${c},0)`);
        x.fillStyle = rg; x.fillRect(0, 0, W, hy);
      });
      // soft floating motes
      for (const m of motes) {
        const my = ((m.y * H - (t / 1000) * m.v * 6) % (hy * 0.95) + hy * 0.95) % (hy * 0.95);
        const mx = m.x * W + Math.sin(t / 3000 + m.p) * 12;
        const al = (dusk ? 0.22 : 0.16) * (0.6 + 0.4 * Math.sin(t / 1400 + m.p));
        x.fillStyle = dusk ? `rgba(200,255,240,${al.toFixed(3)})` : `rgba(43,181,150,${al.toFixed(3)})`;
        x.beginPath(); x.arc(mx, my, m.r, 0, 7); x.fill();
      }
      // sun bloom, stronger on each proof
      const sg = x.createRadialGradient(cx, hy, R * 0.6, cx, hy, R * (2.9 + anchorPulse * 0.5));
      sg.addColorStop(0, `rgba(111,230,203,${(0.4 + anchorPulse * 0.25).toFixed(3)})`); sg.addColorStop(1, "rgba(111,230,203,0)");
      x.fillStyle = sg; x.fillRect(0, 0, W, hy);
      // depth order: the far side of the orbit, the sun, then the near side
      const order = [...agents].sort((p, q) => q.hz - p.hz);
      for (const a of order) if (a.hz > 0 && drag !== a) drawAgent(a, t, dusk, sky);
      drawSun(dusk);
      for (const a of order) if (a.hz <= 0 || drag === a) drawAgent(a, t, dusk, sky);
      for (const s of sparks) { x.fillStyle = `rgba(${s.c},${(1 - s.t / 900).toFixed(3)})`; x.beginPath(); x.arc(s.x, s.y, 1.8, 0, 7); x.fill(); }
      // water
      const wg = x.createLinearGradient(0, hy, 0, H);
      if (dusk) { wg.addColorStop(0, "#164149"); wg.addColorStop(0.5, "#11303A"); wg.addColorStop(1, "#0D2029"); } else { wg.addColorStop(0, "#CCEEE3"); wg.addColorStop(1, "#F1F7F3"); }
      x.fillStyle = wg; x.fillRect(0, hy, W, H - hy);
      // the sun's reflection: a soft squashed glow and gentle ripple lines
      x.save(); x.translate(cx, hy); x.scale(1, 0.6);
      const rf = x.createRadialGradient(0, 0, 0, 0, 0, R * 1.3);
      rf.addColorStop(0, `rgba(111,230,203,${dusk ? 0.5 : 0.55})`); rf.addColorStop(1, "rgba(111,230,203,0)");
      x.fillStyle = rf; x.beginPath(); x.arc(0, 0, R * 1.3, 0, Math.PI); x.fill();
      x.restore();
      const rows = mobile ? 18 : 28;
      for (let i = 0; i < rows; i++) {
        const kk = i / rows, yy = hy + 6 + Math.pow(kk, 1.35) * (H - hy - 12);
        let w = R * 1.9 * (1 - kk * 0.8) * (0.9 + 0.1 * Math.sin(t / 800 + i * 0.9));
        let off = Math.sin(t / 1000 + i * 0.7) * 7 * kk + Math.sin(t / 520 + i) * 2.5;
        const dy = Math.abs(mouse.y - yy);
        if (dy < 60 && mouse.inside) { const f = 1 - dy / 60; off += (mouse.x - cx) * 0.06 * f; w *= 1 + 0.1 * f * Math.sin(t / 140 + i); }
        for (const r of ripples) { const d = Math.abs(Math.hypot(r.x - cx, r.y - yy) - r.t * 0.35); if (d < 30) off += Math.sin(d / 4) * 6 * (1 - r.t / 2600); }
        const hgt = Math.max(1.2, 3.4 * (1 - kk) + 1);
        const al = (dusk ? 0.5 : 0.62) * Math.pow(1 - kk, 1.2) + anchorPulse * 0.08;
        const lg = x.createLinearGradient(cx - w / 2 + off, 0, cx + w / 2 + off, 0);
        lg.addColorStop(0, "rgba(79,216,182,0)"); lg.addColorStop(0.5, `rgba(${dusk ? "111,230,203" : "79,216,182"},${al.toFixed(3)})`); lg.addColorStop(1, "rgba(79,216,182,0)");
        x.fillStyle = lg; x.beginPath(); x.roundRect(cx - w / 2 + off, yy, w, hgt, hgt / 2); x.fill();
      }
      for (const a of agents) {
        if (a.hidden) continue;
        const ry = hy + (hy - a.y) * 0.3 + 4, r = radius(a);
        if (ry > H - 6) continue;
        x.save(); x.translate(a.x + Math.sin(t / 600 + a.ph) * 2, ry); x.scale(1, 0.35);
        const og = x.createRadialGradient(0, 0, 0, 0, 0, r * 1.8);
        og.addColorStop(0, rgba(a.c, (dusk ? 0.3 : 0.4) * (0.45 + 0.55 * near01(a)))); og.addColorStop(1, rgba(a.c, 0));
        x.fillStyle = og; x.beginPath(); x.arc(0, 0, r * 1.8, 0, 7); x.fill();
        x.restore();
      }
      // a soft haze where sky meets water
      const hz = x.createLinearGradient(0, hy - 16, 0, hy + 16);
      hz.addColorStop(0, "rgba(255,255,255,0)"); hz.addColorStop(0.5, dusk ? "rgba(111,230,203,.12)" : "rgba(255,255,255,.6)"); hz.addColorStop(1, "rgba(255,255,255,0)");
      x.fillStyle = hz; x.fillRect(0, hy - 16, W, 32);
      x.fillStyle = dusk ? "rgba(111,230,203,.16)" : "rgba(43,181,150,.16)"; x.fillRect(0, hy, W, 1);
      for (const r of ripples) {
        const rad = r.t * 0.35;
        x.strokeStyle = `rgba(43,181,150,${(0.45 * (1 - r.t / 2600)).toFixed(3)})`; x.lineWidth = 1.2;
        x.beginPath(); x.ellipse(r.x, r.y, rad, rad * 0.22, 0, 0, 7); x.stroke();
      }
      // legibility fade under the copy
      if (mobile) {
        const tf = x.createLinearGradient(0, 0, 0, H * 0.62);
        tf.addColorStop(0, dusk ? "rgba(11,21,29,.9)" : "rgba(243,246,242,.88)"); tf.addColorStop(1, dusk ? "rgba(11,21,29,0)" : "rgba(243,246,242,0)");
        x.fillStyle = tf; x.fillRect(0, 0, W, H * 0.62);
      } else {
        const lf = x.createLinearGradient(0, 0, W * 0.58, 0);
        lf.addColorStop(0, dusk ? "rgba(11,21,29,.86)" : "rgba(243,246,242,.84)"); lf.addColorStop(1, dusk ? "rgba(11,21,29,0)" : "rgba(243,246,242,0)");
        x.fillStyle = lf; x.fillRect(0, 0, W * 0.58, H);
      }
      // names: centred above the orb, front of the orbit only, kept clear of the copy and the edges
      const pills: (() => void)[] = [];
      for (const a of order) {
        if (a.hidden && drag !== a) continue;
        const r = radius(a), top = a.y - r - 12;
        if (drag === a) {
          const tn = tension(a), b = band(tn);
          pills.push(() => pill(`${a.name} · ${bandLabels[b]} · ${Math.min(tn, 9.99).toFixed(2)}`, a.x, top, dusk, COL[b]));
        } else if (a.state === "retie" || (a.state === "snapped" && a.t < 1500)) {
          pills.push(() => pill(`${a.name} · ${bandLabels.snapped}`, a.x, top, dusk, COL.snapped));
        } else if (a.label > 0 || a.hover > 0.5) {
          const al = Math.min(1, Math.max(a.hover, a.label / 400));
          pills.push(() => { x.globalAlpha = al; pill(`${a.name} · ${proofLabel}`, a.x, top, dusk, COL.slack); x.globalAlpha = 1; });
        } else if (!mobile) {
          const n = near01(a);
          if (n < 0.3) continue;
          x.font = `600 11px ${FONT()}`;
          const tw = x.measureText(a.name).width;
          const lx = a.x - tw / 2;
          if (lx < minLX || lx + tw > W - 8) continue;
          x.fillStyle = dusk ? `rgba(234,244,241,${(0.3 + 0.4 * n).toFixed(3)})` : `rgba(30,47,58,${(0.3 + 0.4 * n).toFixed(3)})`;
          x.fillText(a.name, lx, a.y - r - 8);
        }
      }
      for (const p of pills) p();
    };

    // input
    const pos = (e: { clientX: number; clientY: number }) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const hit = (p: { x: number; y: number }) => {
      let best: Agent | undefined, bd = Infinity;
      for (const a of agents) {
        if (a.state !== "tied" || a.hidden) continue;
        const d = Math.hypot(p.x - a.x, p.y - a.y);
        if (d < radius(a) + (mobile ? 24 : 16) && d < bd) { best = a; bd = d; }
      }
      return best;
    };
    const onMove = (e: PointerEvent) => {
      const p = pos(e); mouse.tx = p.x; mouse.ty = p.y; mouse.inside = true;
      if (!drag) host.style.cursor = hit(p) ? "grab" : "";
    };
    const onLeave = () => { mouse.inside = false; mouse.tx = -999; mouse.ty = -999; };
    const onDown = (e: PointerEvent) => {
      if ((e.target as HTMLElement).closest("a,button,input")) return;
      const p = pos(e);
      const a = hit(p);
      if (a) {
        drag = a; mouse.tx = p.x; mouse.ty = p.y; host.style.cursor = "grabbing";
        host.setPointerCapture?.(e.pointerId);
        e.preventDefault();
      } else if (p.y > hy) ripples.push({ x: p.x, y: p.y, t: 0 });
    };
    const onUp = () => { if (drag) { drag = null; host.style.cursor = ""; } };
    const onTouch = (e: TouchEvent) => {
      const tt = e.touches[0];
      if (tt && hit(pos(tt))) e.preventDefault();
    };
    host.addEventListener("pointermove", onMove);
    host.addEventListener("pointerleave", onLeave);
    host.addEventListener("pointerdown", onDown);
    addEventListener("pointerup", onUp);
    addEventListener("pointercancel", onUp);
    host.addEventListener("touchstart", onTouch, { passive: false });

    layout();
    let raf = 0, last = performance.now(), visible = true, nextPulse = 900, ready = false, clock = 0;
    const frame = (now: number) => {
      const dt = Math.min(40, now - last); last = now;
      clock += dt; // scene time only runs while the loop runs, so the orbit never jumps after a pause
      mouse.x += (mouse.tx - mouse.x) * 0.12; mouse.y += (mouse.ty - mouse.y) * 0.12;
      if (!mouse.inside) { mouse.x = mouse.tx; mouse.y = mouse.ty; }
      nextPulse -= dt;
      if (nextPulse <= 0) {
        const tied = agents.filter((a) => a.state === "tied" && a !== drag);
        if (tied.length) pulses.push({ a: tied[Math.floor(Math.random() * tied.length)], k: 1 });
        nextPulse = 1100 + Math.random() * 900;
      }
      step(dt, clock);
      draw(clock);
      if (visible) raf = requestAnimationFrame(frame);
    };
    const start = () => { cancelAnimationFrame(raf); last = performance.now(); raf = requestAnimationFrame(frame); };
    // First frame now; the loop starts once the page has loaded and the main thread is idle.
    draw(0);
    let idle = 0;
    const kick = () => { ready = true; if (!reduced && visible) start(); };
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    const later = () => { idle = ric ? ric(kick, { timeout: 2500 }) : window.setTimeout(kick, 1200); };
    if (document.readyState === "complete") later(); else addEventListener("load", later, { once: true });
    const io = new IntersectionObserver(([en]) => {
      const v = en.isIntersecting && !document.hidden;
      if (v && !visible && !reduced) { visible = true; if (ready) start(); } else if (!v) { visible = false; cancelAnimationFrame(raf); }
    });
    io.observe(cv);
    const onVis = () => { if (document.hidden) { visible = false; cancelAnimationFrame(raf); } else if (!reduced) { visible = true; if (ready) start(); } };
    document.addEventListener("visibilitychange", onVis);
    const onResize = () => { layout(); if (reduced || !ready) draw(clock); };
    addEventListener("resize", onResize);
    const mo = new MutationObserver(() => { if (reduced || !ready) draw(clock); });
    mo.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    return () => {
      cancelAnimationFrame(raf); io.disconnect(); mo.disconnect();
      removeEventListener("load", later);
      const cic = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      if (cic) cic(idle); else clearTimeout(idle);
      document.removeEventListener("visibilitychange", onVis);
      removeEventListener("resize", onResize);
      host.removeEventListener("pointermove", onMove);
      host.removeEventListener("pointerleave", onLeave);
      host.removeEventListener("pointerdown", onDown);
      removeEventListener("pointerup", onUp);
      removeEventListener("pointercancel", onUp);
      host.removeEventListener("touchstart", onTouch);
    };
  }, [names, bandLabels, proofLabel]);
  return <canvas ref={ref} aria-hidden />;
}

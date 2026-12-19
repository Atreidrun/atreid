# 09. Design system

## 1. Character

Calm, maritime, precise. Think of a harbor at night: dark water, ropes you can clearly see, signal lights that tell the truth. Not neon, not cyberpunk, no purple gradients.

## 2. Color (tokens in `packages/shared/src/design/tokens.ts` and the Tailwind config)

| Token | Hex | Use |
|---|---|---|
| `bg` | `#0B1220` | Main background (deep harbor) |
| `bg-raised` | `#111A2E` | Cards |
| `bg-sunken` | `#070C16` | Inputs, charts |
| `line` | `#1E2A44` | Lines and dividers |
| `rope` | `#D9B77E` | Brand color, the rope. Primary buttons, accents, logo |
| `rope-hover` | `#E6C793` | |
| `rope-pressed` | `#C29E62` | |
| `text` | `#E8EDF7` | Headings |
| `text-body` | `#B6C0D4` | Body |
| `text-muted` | `#7A879F` | Hints |
| `tide-high` | `#3CCB8F` | High tide, healthy |
| `tide-low` | `#5B8DEF` | Low tide |
| `taut` | `#F2C14E` | Taut band |
| `strained` | `#F28C38` | Strained band |
| `snapped` | `#EF5A5A` | Lapsed, reel-in, errors |
| `veil` | `#8E9BB8` | Shielded values, the "hidden" state. Used with a fine hatch pattern. |

No light mode in the MVP.

## 3. Type

- Headings: **Space Grotesk**, 600 to 700.
- Body and UI: **Inter**, 400 to 600.
- Numbers, addresses, hashes: **JetBrains Mono** with tabular figures.
- Scale: hero 56 to 64 px, page titles 32 to 40, body 15 to 16, labels 13.

## 4. Shape

- Card radius 16 px, buttons and inputs 12 px, badges fully round.
- 1 px borders in `line`. Very soft shadows, one layer at most.
- 8 px grid. Max content width 1240 px.

## 5. Icons and illustration

- 1.5 px line icons (Lucide), plus a custom set: rope, knot, anchor, snapped rope, high wave, low wave, veil (a light cloth over a dot), proof (a knot with a check).
- Agent avatars are generated from `avatar_seed` (a hash of the Lease ID) as rope knot patterns in the palette above. No faces, no known characters.
- Hidden values are shown as a hatched `veil` block with a lock-free label "Proven, not shown". Never as asterisks.

## 6. Logo

- Mark: a single rope line tied in a simple knot around a dot (the agent), ending in a straight line (the tether). Monoline, in `rope`.
- Wordmark: "atreid" in lowercase, Space Grotesk 700, letter spacing -2%.
- The logo files live in `apps/web/public/brand/`.

## 7. Motion

- 150 to 250 ms, standard easing.
- The hero rope and the health band respect `prefers-reduced-motion` and go static when it's on.
- Nothing loops forever outside the hero, except the proving progress indicator while a proof is being built.

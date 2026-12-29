# Hearth Lanes

A quiet, cozy evening of ten-pin bowling. One lane, ten pins, warm maple, amber lamps and a little late-night hush — built as a real, physically simulated game rather than a scripted animation.

- **Stack:** TypeScript, Vite, Three.js (`WebGLRenderer`), cannon-es, Web Audio
- **No external art or audio:** every texture, sign, poster, sound and score is generated at runtime
- **Real ten-pin rules:** strikes, spares, open frames, bonus rolls and a correct tenth frame, verified by unit tests

## Run it

```bash
npm install
npm run dev       # local dev server
npm run build     # type-check + production bundle in dist/
npm run preview   # serve the production bundle
npm test          # Vitest: scoring + physics
```

The game is a single static page; `dist/` can be served from any folder.

## How to play

| Action | Keyboard | Pointer / touch |
| --- | --- | --- |
| Aim | `A` / `D` or `←` / `→` (hold to slide) | Drag across the lane, drag the aim ruler, or tap the arrow buttons |
| Hook | `Q` / `E` (or the hook buttons) | Hook buttons |
| Charge and throw | Hold `Space`, release near the top of the swing | Press and hold **Hold to bowl**, release to throw |
| Pause | `Esc` | Pause button |

- Aim for the **right pocket** (the starting line) and release around **three-quarters power** for lively carry. The sweet band is marked on the power meter.
- On a **second ball**, the pins still standing are a fresh problem: slide the line over until it points at them. The console and the first few tips after a first ball will remind you.
- `0` to `9` pins are shown as digits, a miss as `–`, a spare as `/` and a strike as `X`. Pending bonus balls show a dot and a blank running total until they resolve.

### Modes and screens

- **Main menu** over the live 3D alley, with the local house best.
- **In-game HUD:** frame, ball, running score, best, the full ten-frame scorecard, aim ruler, power meter, hook selector and pause.
- **Pause sheet:** resume, restart, settings, main menu.
- **Results sheet:** final score, strikes / spares / open frames / pins knocked, the official ten-frame score sheet, frame-by-frame breakdown, a best-score comparison and play again.
- **Settings drawer:** master volume, lane & pin sounds, quality (Low / Medium / High) and aim sensitivity.
- **House rules drawer:** the compact illustrated instructions.

Scores and settings are kept locally (`localStorage` keys `hearth-lanes-best-v1` and `hearth-lanes-settings-v1`). Nothing leaves the device.

## How it works

### Real physics (`src/physics/BowlingPhysics.ts`)

- A cannon-es world at a fixed **120 Hz** step (with an accumulator, so slow frames never cause tunnelling or time dilation).
- Ten compound pin bodies with a low centre of mass, a 6.35 kg resin ball, lane friction, gutters, rails, kickbacks and hidden containment walls.
- The aim line sets the launch direction at the headpin; the hook applies a lateral force only while the ball is rolling on the lane, so it bends late like a real release.
- Impacts (`ball-pin`, `pin-pin`, `pin-lane`, `pin-wall` …) are reported to the audio engine with their strength. A pin counts as down once it tilts past 0.55 rad, drops 13 cm or is displaced 29 cm.
- A delivery settles only when the ball is in the pit and the rack is quiet; the sweep sequence then either re-racks or keeps the standing pins.

### Authentic scoring (`src/game/scoring.ts`)

- The game stores only raw rolls per frame and derives every view from them: marks, per-frame scores, cumulative totals, standings.
- Strikes earn the next two rolls, spares the next one; the tenth frame handles all bonus-ball cases (including the tricky `0 + 10` spare versus a strike on a full rack).
- The HUD's running score counts pending strikes and spares as their base ten so it never feels stuck.

### The room (`src/render/AlleyScene.ts`, `src/render/textures.ts`)

- A single handcrafted lane set: panelled walls, overhead beams, maple boards and pine deck, gutters and rails, pit and masking hood, backlit **Hearth Lanes** sign, framed posters, leaded dusk windows, a ball return with house balls, pendants with warm bulbs and glow cards, a bench, and an animated pinsetter sweep bar.
- Every texture is drawn to a canvas at load time (wood grain, resin swirl, painted signs, window, shadows) once the Fraunces and Karla variable fonts are ready.
- Pins and their contact shadows are drawn with two `InstancedMesh` objects; the ball, aim strip, ring and chevrons are simple shared meshes.
- Three camera poses (menu establishing shot, aim over-shoulder, follow-through) are damped smoothly towards each other; changing aim slides the camera a little in sympathy.

### Sound (`src/audio/AudioEngine.ts`)

- 100% procedural Web Audio: a shared noise buffer through filters for rolling rumble and hiss, synthesised body thumps, clacks and lane thuds for impacts, a low motor and brush for the pinsetter, a soft minor phrase for a gutter, restrained bell phrases for strikes and spares, a closing cadence at the results sheet, and quiet ticks for the UI.
- Master and SFX buses sit behind a dynamics compressor; both are controlled from Settings.
- Audio unlocks on the first gesture and is suspended while paused or hidden. There are no audio files.

### Rendering on demand and performance

- **Nothing renders when nothing changes.** `requestAnimationFrame` stays scheduled, but the scene draws only while the camera is easing, the power meter is charging, the ball is rolling, pins are moving or the sweeper is running. An idle aim screen draws zero frames.
- **Adaptive resolution.** Render cost is measured only over frames that actually drew during play; the pixel ratio eases down to 0.62× if frames run slower than ~42 fps and back up when there is headroom.
- **Capped DPR** per quality tier, with real differences:

  | | Low | Medium | High |
  | --- | --- | --- | --- |
  | Max pixel ratio | 0.86 | 1.2 | 1.75 |
  | Anisotropy | 1× | 2× | 8× |
  | Accent point lights & glow cards | off | on | on |
  | Small decor group | hidden | shown | shown |
  | Pin spot shadow map | – | – | 1024² PCF |
  | Contact shadows | stronger blobs | blobs | blobs + real shadow |

- Shared unit geometry and materials throughout; cap of 3 for device pixel ratio before quality capping; no post-processing chain (just tone mapping, fog and CSS grain).
- Physics is fixed-step and only advances while a ball is in play. All DOM updates are event-driven; the scorecard is only rebuilt when a roll resolves.
- Quality is chosen automatically on first run (coarse-pointer devices start Low/Medium; desktops with 8+ logical cores start High) and can be changed at any time.

## Verification

- `npm test` — **18 passing tests**: 14 scoring cases (all-strike 300, all-spare 150, open games, pending bonuses, tenth-frame bonus scenarios, strike classification, marks and rack modes) plus 4 physics cases (pocket carry, gutter, hook bend, finite/bounded pin motion).
- `npm run build` — strict TypeScript check plus Vite production build (single bundle ≈ 761 kB, ≈ 197 kB gzipped; a single chunk is intentional for a small offline-friendly game).
- Browser passes with Chromium (Playwright, software WebGL) covered:
  - a complete ten-frame game with real keyboard throws, final score sheet and stored house best;
  - play again, pause/resume/restart, drawer focus restore, settings persistence;
  - pointer drag-to-aim, ruler aiming, hook buttons, gutter ball and kept-rack spare conversion;
  - quality switching (pixel ratio, shadow map), idle rendering (`0` frames drawn while idle) and adaptive down-scaling under software rendering;
  - phone layout at 390 × 844, tablet at 820 × 1180, a 1024 × 600 laptop window and a landscape phone at 844 × 390, with no horizontal overflow and the pause sheet, results sheet and settings drawer all reachable;
  - the production bundle served from `dist/` — fonts load, a real keyboard throw scores, no console or network errors, and the development handle is stripped.

## Project map

```
index.html                  DOM for all screens, HUD and drawers
src/main.ts                 font warm-up, bootstrap, fatal fallback
src/BowlingApp.ts           state machine, input, HUD, loop, scoring flow
src/styles.css              responsive art direction
src/game/constants.ts       lane, pin, ball and aim dimensions
src/game/scoring.ts         rules, derived view, marks, strike helper
src/physics/BowlingPhysics.ts  cannon-es world and delivery lifecycle
src/render/AlleyScene.ts    room, lights, camera, pins, ball, helpers, quality
src/render/textures.ts      procedural canvas textures
src/audio/AudioEngine.ts    procedural Web Audio soundscape
src/ui/Scorecard.ts         scorecard, breakdown, date formatting
src/settings.ts             local settings/best persistence, quality detection
tests/                      Vitest suites
```

## Notes and limitations

- Single player against your own local best; there is no online leaderboard or saved game in progress.
- Physics is tuned for the lane and ball dimensions in `constants.ts` — it is a compact, playable model (fixed lane friction, one hook force, ten rigid bodies), not a full pro-shop lane-oil simulation. Pin carry is deliberately lively on the pocket line at three-quarter power.
- All sound is synthesised and only starts after a user gesture, per browser autoplay rules; there is no music track. Volume sliders control the synthesised mix.
- Best score and settings live in `localStorage`; clearing site data resets them.
- Adaptive resolution can make the picture slightly softer on very slow machines, including software-rendered WebGL; the world, physics and rules are identical at every quality level.
- The reference URL for this brief was a placeholder, so the identity — **Hearth Lanes**, Lane No. 3, est. 1962 — its editorial layout, palette (deep pine, cream paper, amber/brass, oak) and typography (Fraunces & Karla via Fontsource, SIL OFL) were designed from scratch.

Built with [Three.js](https://threejs.org/) and [cannon-es](https://github.com/pmndrs/cannon-es). Fonts by [Fontsource](https://fontsource.org/).

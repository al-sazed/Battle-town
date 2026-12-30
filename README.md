<img width="1364" height="766" alt="image" src="https://github.com/user-attachments/assets/2a2e208d-fbfb-409c-93dd-b2d06ebaacd3" /># Hearth Lanes

A quiet, cozy evening of ten-pin bowling. One lane, ten pins, warm maple, amber lamps and a little late-night hush — built as a real, physically simulated game rather than a scripted animation. You bowl from the bowler's own eyes, rigged hands cradling a house ball through a real backswing.

- **Stack:** TypeScript, Vite, Three.js (`WebGLRenderer`), cannon-es, Web Audio
- **First-person bowling:** anatomically rigged hands (MIT-licensed WebXR hand models) hold the ball through prep, backswing, release and follow-through, at eye level
- **Almost no external art or audio:** the only shipped assets are the two hand models (plus their license); every texture, sign, poster, sound and score is generated at runtime
- **Real ten-pin rules:** strikes, spares, open frames, bonus rolls and a correct tenth frame, verified by unit tests

## Playable Link

https://hearth-lanes-bowling.netlify.app/
---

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
| Swing and throw | Hold `Space` to swing, release as the ball passes your ankle | Press and hold **Hold to swing**, let go at the bottom |
| Pause | `Esc` | Pause button |

- The swing is tactile: the ball rides in your hand through the backswing. Let go in the **sweet band** (marked on the meter) for a lively, full-power delivery. Release early and the ball comes off a high, soft hand; hang on late and the throw loses power and pulls toward the gutter. Let go before the downswing starts and the ball simply settles back into your hands.
- Aim for the **right pocket** (the starting line). With the oak bumper rails in place you can drag the amber guide wide and watch it reflect off the rail — bank shots are real physics, right down to the spin. Switch to open gutters in Settings for a purist's lane.
- On a **second ball**, the pins still standing are a fresh problem: slide the line over until it points at them. The console and the first few tips after a first ball will remind you.
- `0` to `9` pins are shown as digits, a miss as `–`, a spare as `/` and a strike as `X`. Pending bonus balls show a dot and a blank running total until they resolve.

### Modes and screens

- **Main menu** over the live 3D alley, with the local house best.
- **In-game HUD:** frame, ball, running score, best, the full ten-frame scorecard, aim ruler, swing meter with sweet band, hook selector and pause.
- **Pause sheet:** resume, restart, settings, main menu.
- **Results sheet:** final score, strikes / spares / open frames / pins knocked, the official ten-frame score sheet, frame-by-frame breakdown, a best-score comparison and play again.
- **Settings drawer:** master volume, lane & pin sounds, quality (Low / Medium / High), lane rails (bumpers or open gutters), motion blur and aim sensitivity.
- **House rules drawer:** the compact illustrated instructions.

Scores and settings are kept locally (`localStorage` keys `hearth-lanes-best-v1` and `hearth-lanes-settings-v1`). Nothing leaves the device.

## How it works

### First-person bowler (`src/render/PlayerHands.ts`, `src/render/HandRig.ts`)

- The hands are the generic **WebXR input profiles** hand models (MIT; see `public/hands/LICENSE-webxr-input-profiles.md`), 25 skeletal joints each. They are posed with a small forward-kinematics layer rather than canned animations, so the grip can blend continuously between cradle, release and balance poses.
- The raw models stop at the wrist, so a lathed forearm, rolled cream cuff and pine-green flannel sleeve are parented to each wrist bone and follow every pose.
- The ball is parented to the right hand until release: three finger holes are derived from the actual fingertip positions in the grip pose, so thumb, middle and ring fingers visibly enter the holes. The left hand cradles the near face at address and swings out for balance through the delivery.
- At release the game hands the ball to physics at the hand's exact position and velocity — no teleporting — and the right hand carries on into a natural follow-through.

### Real physics (`src/physics/BowlingPhysics.ts`)

- A cannon-es world at a fixed **120 Hz** step (with an accumulator, so slow frames never cause tunnelling or time dilation).
- Ten compound pin bodies with a low centre of mass, a 6.35 kg resin ball, lane friction, gutters, kickbacks and hidden containment walls.
- **Bumper rails** are real static collision bodies with their own contact material (springy oak-and-brass feel): bank shots, multi-rail ricochets and spin off the rail all emerge from the solver, and the audible knock differs from a pin or gutter hit. Toggle them for classic open gutters.
- The aim line sets the launch direction at the headpin; the hook applies a lateral force only while the ball is rolling on the lane, so it bends late like a real release.
- Impacts (`ball-pin`, `pin-pin`, `pin-lane`, `ball-bumper`, `pin-wall` …) are reported to the audio engine with their strength. A pin counts as down once it tilts past 0.55 rad, drops 13 cm or is displaced 29 cm.
- A delivery settles only when the ball is in the pit and the rack is quiet. The pinsetter then either lifts and re-seats the standing pins (keeping the deck) or racks a fresh set — and the ball takes a separate trip through the return cabinet back to your hand.

### Authentic scoring (`src/game/scoring.ts`)

- The game stores only raw rolls per frame and derives every view from them: marks, per-frame scores, cumulative totals, standings.
- Strikes earn the next two rolls, spares the next one; the tenth frame handles all bonus-ball cases (including the tricky `0 + 10` spare versus a strike on a full rack).
- The HUD's running score counts pending strikes and spares as their base ten so it never feels stuck.

### The room (`src/render/AlleyScene.ts`, `src/render/textures.ts`)

- A single handcrafted lane set: panelled walls, overhead beams, maple boards and pine deck, gutters and oak bumper rails, pit and masking hood, backlit **Hearth Lanes** sign, framed posters, leaded dusk windows, a separate ball-return cabinet with house balls and a hooded portal, pendants with warm bulbs and glow cards, a bench, and a two-part pinsetter (sweep rake plus overhead pin table with ten gripper cups).
- Every texture is drawn to a canvas at load time (wood grain, resin swirl, painted signs, window, shadows) once the Fraunces and DM Mono fonts are ready.
- Pins, their contact shadows and the spare house balls are drawn with `InstancedMesh` objects; the aim guide is a pool of shared strip meshes so it can bend through bank-shot reflections without allocations.
- The camera sits at the bowler's eyes (~1.56 m): a gentle breathing sway that fades out after a few idle seconds, a small rock into the backswing, a dip of the gaze through the downswing and release, then a settled follow-through. It never shakes; the optional motion blur is a CSS smear capped just over a pixel.

### Sound (`src/audio/AudioEngine.ts`)

- 100% procedural Web Audio: a shared noise buffer through filters for rolling rumble and hiss, synthesised body thumps, clacks and lane thuds for impacts, a wood knock with a brass ring for bumper hits, a low motor and brush for the pinsetter, a subway whirr for the ball return, a soft minor phrase for a gutter, restrained bell phrases for strikes and spares, a closing cadence at the results sheet, and quiet ticks for the UI.
- Master and SFX buses sit behind a dynamics compressor; both are controlled from Settings.
- Audio unlocks on the first gesture and is suspended while paused or hidden. There are no audio files.

### Rendering on demand and performance

- **Nothing renders when nothing changes.** `requestAnimationFrame` stays scheduled, but the scene draws only while the camera is easing, the swing is moving, the ball is rolling, pins are moving or the pinsetter is running. An idle aim screen draws zero frames.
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

- The hand skeletons are cheap: two skinned meshes with low-poly forearms, posed by writing joint quaternions directly (no animation mixer, no skinning pass per finger).
- Shared unit geometry and materials throughout; cap of 3 for device pixel ratio before quality capping; no post-processing chain (just tone mapping, fog and CSS grain), and motion blur is a CSS `filter` rather than a render pass.
- Physics is fixed-step and only advances while a ball is in play. All DOM updates are event-driven; the scorecard is only rebuilt when a roll resolves.
- Quality is chosen automatically on first run (coarse-pointer devices start Low/Medium; desktops with 8+ logical cores start High) and can be changed at any time.

## Verification

- `npm test` — **20 passing tests**: 14 scoring cases (all-strike 300, all-spare 150, open games, pending bonuses, tenth-frame bonus scenarios, strike classification, marks and rack modes) plus 6 physics cases (pocket carry, open-gutter ball, hook bend, bumper bank shot, keep-rack sweep leaving standing pins, finite/bounded pin motion).
- `npm run build` — strict TypeScript check plus Vite production build (single bundle, a single chunk is intentional for a small offline-friendly game).
- Browser passes with Chromium (Playwright, software WebGL) covered:
  - a complete ten-frame game with real keyboard swings, final score sheet and stored house best;
  - hand/ball alignment at address, through the backswing and at release (fingertips verified against the ball surface numerically);
  - early-release cancel, sweet-spot release, late pull and auto-release timings;
  - keep-rack sweeps that lift and re-seat standing pins, full re-racks, and the separate ball return with hand-off back to address;
  - left and right bumper bank shots (verified rail reflection in the ball trajectory) and open-gutter balls with rails off;
  - play again, pause/resume/restart, drawer focus restore, settings persistence (rails, motion blur, quality);
  - idle rendering (frames drawn go to zero once the breathing sway fades) and adaptive down-scaling under software rendering;
  - the production bundle served from `dist/` — fonts load, a real keyboard throw scores, no console or network errors, and the development handle is stripped.

## Project map

```
index.html                  DOM for all screens, HUD and drawers
src/main.ts                 font warm-up, hand pre-load, bootstrap, fatal fallback
src/BowlingApp.ts           state machine, input, HUD, loop, scoring flow
src/styles.css              responsive art direction
src/game/constants.ts       lane, pin, ball, swing and rail dimensions
src/game/scoring.ts         rules, derived view, marks, strike helper
src/physics/BowlingPhysics.ts  cannon-es world, bumper rails, delivery lifecycle
src/render/AlleyScene.ts    room, lights, eye-level camera, pinsetter, ball return
src/render/PlayerHands.ts    rigged hands, forearms, grip poses, ball holes
src/render/HandRig.ts        hand glTF loading, FK posing, pose blending
src/render/textures.ts       procedural canvas textures
src/audio/AudioEngine.ts    procedural Web Audio soundscape
src/ui/Scorecard.ts          scorecard, breakdown, date formatting
src/settings.ts             local settings/best persistence, quality detection
public/hands/               WebXR input profiles hand models (MIT) + license
tests/                      Vitest suites
```

## Notes and limitations

- Single player against your own local best; there is no online leaderboard or saved game in progress.
- Physics is tuned for the lane and ball dimensions in `constants.ts` — it is a compact, playable model (fixed lane friction, one hook force, ten rigid bodies), not a full pro-shop lane-oil simulation. Pin carry is deliberately lively on the pocket line at a sweet-band release.
- All sound is synthesised and only starts after a user gesture, per browser autoplay rules; there is no music track. Volume sliders control the synthesised mix.
- Best score and settings live in `localStorage`; clearing site data resets them.
- Adaptive resolution can make the picture slightly softer on very slow machines, including software-rendered WebGL; the world, physics and rules are identical at every quality level.
- The identity — **Hearth Lanes**, Lane No. 3, est. 1962 — its editorial layout, palette (deep pine, cream paper, amber/brass, oak) and typography (**Fraunces** display serif + **DM Mono**, both SIL OFL via Fontsource) were designed from scratch. The hand models are the generic profiles from the [WebXR input profiles](https://github.com/immersive-web/webxr-input-profiles) project, MIT licensed; see `public/hands/LICENSE-webxr-input-profiles.md`.

Built with [Three.js](https://threejs.org/) and [cannon-es](https://github.com/pmndrs/cannon-es). Fonts by [Fontsource](https://fontsource.org/).


Thank you so much "ghostingdeternity" for your commit💙

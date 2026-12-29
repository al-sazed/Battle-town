import { AudioEngine } from './audio/AudioEngine';
import { AIM, BALL, LANE, PIN } from './game/constants';
import { BowlingGame, isStrikeDelivery } from './game/scoring';
import type { ScoreView } from './game/scoring';
import { BowlingPhysics } from './physics/BowlingPhysics';
import type { ImpactEvent } from './physics/BowlingPhysics';
import { AlleyScene } from './render/AlleyScene';
import { loadBestScore, loadSettings, saveBestScore, saveSettings } from './settings';
import type { Quality, Settings } from './settings';
import { formatHouseDate, renderBreakdown, renderScorecard } from './ui/Scorecard';

type Mode = 'boot' | 'menu' | 'playing' | 'paused' | 'results';
type Phase = 'aim' | 'charging' | 'rolling' | 'sweeping' | 'ending';
type DrawerKind = 'settings' | 'help';
type ChargingSource = 'key' | 'pointer';

// Sweeper timing (progress 0→1 over SWEEP_DURATION seconds).
const SWEEP_DURATION = 1.42;
const SWEEP_CLEAR_AT = 0.36;
const SWEEP_RACK_AT = 0.8;
const PIN_DROP_TIME = 0.27;
const PIN_DROP_HEIGHT = 0.09;

// Aiming feel.
const AIM_KEY_RATE = 0.46;
const AIM_HOLD_DELAY = 0.2;
const AIM_GUTTER_RISK = 0.4;

// Starting aim: the right pocket between the headpin and the 3-pin.
const START_AIM = 0.066;

interface DragState {
  pointerId: number;
  startX: number;
  startAim: number;
}

interface Dom {
  app: HTMLDivElement;
  canvas: HTMLCanvasElement;
  boot: HTMLDivElement;
  bootStatus: HTMLParagraphElement;
  menu: HTMLElement;
  menuBest: HTMLElement;
  btnPlay: HTMLButtonElement;
  btnHow: HTMLButtonElement;
  btnSettings: HTMLButtonElement;
  hud: HTMLDivElement;
  hudFrame: HTMLElement;
  hudBall: HTMLElement;
  hudScore: HTMLElement;
  hudBest: HTMLElement;
  btnPause: HTMLButtonElement;
  scorecard: HTMLDivElement;
  toast: HTMLDivElement;
  toastKicker: HTMLParagraphElement;
  toastTitle: HTMLParagraphElement;
  aimRuler: HTMLDivElement;
  aimMarker: HTMLSpanElement;
  aimValue: HTMLElement;
  aimHint: HTMLParagraphElement;
  btnAimLeft: HTMLButtonElement;
  btnAimRight: HTMLButtonElement;
  powerMeter: HTMLDivElement;
  powerFill: HTMLDivElement;
  powerKnob: HTMLDivElement;
  powerTicks: HTMLElement[];
  powerValue: HTMLElement;
  btnBowl: HTMLButtonElement;
  bowlMain: HTMLElement;
  bowlSub: HTMLElement;
  hookDots: HTMLElement[];
  hookValue: HTMLElement;
  btnHookLeft: HTMLButtonElement;
  btnHookRight: HTMLButtonElement;
  pauseScreen: HTMLElement;
  pauseNote: HTMLParagraphElement;
  btnResume: HTMLButtonElement;
  btnPauseRestart: HTMLButtonElement;
  btnPauseSettings: HTMLButtonElement;
  btnPauseMenu: HTMLButtonElement;
  resultsScreen: HTMLElement;
  resultTagline: HTMLParagraphElement;
  resultScore: HTMLElement;
  resultBest: HTMLElement;
  resultBestLine: HTMLParagraphElement;
  resultStrikes: HTMLElement;
  resultSpares: HTMLElement;
  resultOpen: HTMLElement;
  resultPins: HTMLElement;
  resultScorecard: HTMLDivElement;
  resultDate: HTMLParagraphElement;
  resultBreakdown: HTMLOListElement;
  btnAgain: HTMLButtonElement;
  btnResultsMenu: HTMLButtonElement;
  backdrop: HTMLDivElement;
  settingsDrawer: HTMLElement;
  helpDrawer: HTMLElement;
  btnSettingsClose: HTMLButtonElement;
  btnSettingsDone: HTMLButtonElement;
  btnHelpClose: HTMLButtonElement;
  btnHelpDone: HTMLButtonElement;
  setMaster: HTMLInputElement;
  valMaster: HTMLOutputElement;
  setSfx: HTMLInputElement;
  valSfx: HTMLOutputElement;
  setSensitivity: HTMLInputElement;
  valSensitivity: HTMLOutputElement;
  qualityGroup: HTMLElement;
  qualityButtons: HTMLButtonElement[];
  qualityNote: HTMLParagraphElement;
  fatal: HTMLDivElement;
  srStatus: HTMLDivElement;
}

function req<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing required element #${id}`);
  return node as T;
}

function queryDom(): Dom {
  return {
    app: req<HTMLDivElement>('app'),
    canvas: req<HTMLCanvasElement>('scene'),
    boot: req<HTMLDivElement>('boot'),
    bootStatus: req<HTMLParagraphElement>('boot-status'),
    menu: req<HTMLElement>('screen-menu'),
    menuBest: req('menu-best'),
    btnPlay: req<HTMLButtonElement>('btn-play'),
    btnHow: req<HTMLButtonElement>('btn-how'),
    btnSettings: req<HTMLButtonElement>('btn-settings'),
    hud: req<HTMLDivElement>('hud'),
    hudFrame: req('hud-frame'),
    hudBall: req('hud-ball'),
    hudScore: req('hud-score'),
    hudBest: req('hud-best'),
    btnPause: req<HTMLButtonElement>('btn-pause'),
    scorecard: req<HTMLDivElement>('scorecard'),
    toast: req<HTMLDivElement>('toast'),
    toastKicker: req<HTMLParagraphElement>('toast-kicker'),
    toastTitle: req<HTMLParagraphElement>('toast-title'),
    aimRuler: req<HTMLDivElement>('aim-ruler'),
    aimMarker: req<HTMLSpanElement>('aim-marker'),
    aimValue: req('aim-value'),
    aimHint: req<HTMLParagraphElement>('aim-hint'),
    btnAimLeft: req<HTMLButtonElement>('btn-aim-left'),
    btnAimRight: req<HTMLButtonElement>('btn-aim-right'),
    powerMeter: req<HTMLDivElement>('power-meter'),
    powerFill: req<HTMLDivElement>('power-fill'),
    powerKnob: req<HTMLDivElement>('power-knob'),
    powerTicks: Array.from(document.querySelectorAll<HTMLElement>('#power-meter .power-ticks i')),
    powerValue: req('power-value'),
    btnBowl: req<HTMLButtonElement>('btn-bowl'),
    bowlMain: document.querySelector<HTMLElement>('#btn-bowl .bowl-btn-main') ?? req('btn-bowl'),
    bowlSub: document.querySelector<HTMLElement>('#btn-bowl .bowl-btn-sub') ?? req('btn-bowl'),
    hookDots: Array.from(document.querySelectorAll<HTMLElement>('#hook-dots i')),
    hookValue: req('hook-value'),
    btnHookLeft: req<HTMLButtonElement>('btn-hook-left'),
    btnHookRight: req<HTMLButtonElement>('btn-hook-right'),
    pauseScreen: req<HTMLElement>('screen-pause'),
    pauseNote: req<HTMLParagraphElement>('pause-note'),
    btnResume: req<HTMLButtonElement>('btn-resume'),
    btnPauseRestart: req<HTMLButtonElement>('btn-pause-restart'),
    btnPauseSettings: req<HTMLButtonElement>('btn-pause-settings'),
    btnPauseMenu: req<HTMLButtonElement>('btn-pause-menu'),
    resultsScreen: req<HTMLElement>('screen-results'),
    resultTagline: req<HTMLParagraphElement>('result-tagline'),
    resultScore: req('result-score'),
    resultBest: req('result-best'),
    resultBestLine: req<HTMLParagraphElement>('result-best-line'),
    resultStrikes: req('result-strikes'),
    resultSpares: req('result-spares'),
    resultOpen: req('result-open'),
    resultPins: req('result-pins'),
    resultScorecard: req<HTMLDivElement>('result-scorecard'),
    resultDate: req<HTMLParagraphElement>('result-date'),
    resultBreakdown: req<HTMLOListElement>('result-breakdown'),
    btnAgain: req<HTMLButtonElement>('btn-again'),
    btnResultsMenu: req<HTMLButtonElement>('btn-results-menu'),
    backdrop: req<HTMLDivElement>('drawer-backdrop'),
    settingsDrawer: req<HTMLElement>('drawer-settings'),
    helpDrawer: req<HTMLElement>('drawer-help'),
    btnSettingsClose: req<HTMLButtonElement>('btn-settings-close'),
    btnSettingsDone: req<HTMLButtonElement>('btn-settings-done'),
    btnHelpClose: req<HTMLButtonElement>('btn-help-close'),
    btnHelpDone: req<HTMLButtonElement>('btn-help-done'),
    setMaster: req<HTMLInputElement>('set-master'),
    valMaster: req<HTMLOutputElement>('val-master'),
    setSfx: req<HTMLInputElement>('set-sfx'),
    valSfx: req<HTMLOutputElement>('val-sfx'),
    setSensitivity: req<HTMLInputElement>('set-sensitivity'),
    valSensitivity: req<HTMLOutputElement>('val-sensitivity'),
    qualityGroup: req<HTMLElement>('quality-group'),
    qualityButtons: Array.from(document.querySelectorAll<HTMLButtonElement>('#quality-group .segmented-btn')),
    qualityNote: req<HTMLParagraphElement>('quality-note'),
    fatal: req<HTMLDivElement>('fatal'),
    srStatus: req<HTMLDivElement>('sr-status'),
  };
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x));
}

function pinWord(n: number): string {
  return `${n} ${n === 1 ? 'pin' : 'pins'}`;
}

function describeAim(aim: number): string {
  const abs = Math.abs(aim);
  const side = aim >= 0 ? 'Right' : 'Left';
  if (abs <= 0.03) return 'Head on';
  if (abs > AIM_GUTTER_RISK) return `${side} gutter`;
  if (abs <= 0.13) return `${side} pocket`;
  if (abs <= 0.27) return `${side} side`;
  return `${side} edge`;
}

function describeHook(hook: number): string {
  if (hook <= -0.75) return 'Strong left';
  if (hook <= -0.25) return 'Bends left';
  if (hook < 0.25) return 'Straight';
  if (hook < 0.75) return 'Bends right';
  return 'Strong right';
}

function describePower(power: number): string {
  if (power < 0.34) return 'Gentle';
  if (power < 0.58) return 'Easy';
  if (power < 0.74) return 'Lively';
  if (power < 0.9) return 'Firm';
  return 'Hard';
}

const QUALITY_NOTES: Record<Quality, string> = {
  low: 'Lighter render buffer, baked-style contact shadows, no extra lamps or shadow maps. Same physics.',
  medium: 'Balanced resolution, contact shadows and the key pendant lights. A good default for laptops.',
  high: 'Sharper render up to 1.75×, real-time pin shadows and the full set of accent lamps.',
};

/**
 * Hearth Lanes application controller.
 *
 * Owns the game state machine, input, scoring flow, HUD, drawers and the
 * demand-driven render loop. Physics only steps while a ball is rolling and
 * the scene is only redrawn when something visible has changed.
 */
export class BowlingApp {
  private readonly el: Dom;
  private readonly scene: AlleyScene;
  private readonly physics: BowlingPhysics;
  private readonly audio = new AudioEngine();

  private settings: Settings;
  private best: number | null;
  private game = new BowlingGame();

  private mode: Mode = 'boot';
  private phase: Phase = 'aim';
  private activeDrawer: DrawerKind | null = null;
  private drawerTrigger: HTMLElement | null = null;

  // Aiming / throwing state
  private aim = START_AIM;
  private hook = 0;
  private power = 0;
  private powerDir = 1;
  private chargingSource: ChargingSource | null = null;
  /** Set for single-action (assistive click) throws that release themselves. */
  private autoReleaseAt: number | null = null;
  private heldLeft = false;
  private heldRight = false;
  private aimHoldDir: -1 | 0 | 1 = 0;
  private aimHoldPointer: number | null = null;
  private aimHoldTime = 0;
  private aimTickAccum = 0;
  private drag: DragState | null = null;
  private rulerPointerId: number | null = null;

  // Roll / reset sequencing
  private preRollAvailable = 10;
  private rollElapsed = 0;
  private quietTime = 0;
  private sweepT = 0;
  private sweepMode: 'full' | 'keep' = 'full';
  private sweepStanding: number[] = [];
  private sweepCleared = false;
  private sweepRacked = false;
  private endTimer = 0;
  private pinDropRemaining = 0;
  private suppressFinale = false;
  private spareTipShown = 0;
  private aimHintShown = false;
  private readonly quatBuffer = new Float32Array(PIN.count * 4);

  // Toast timers
  private toastHoldTimer = 0;
  private toastLeaveTimer = 0;

  // Loop / rendering
  private readonly compactQuery: MediaQueryList;
  private compact: boolean;
  private dirty = true;
  private lastFrame = 0;
  private perfTime = 0;
  private perfFrames = 0;
  private adaptiveScale = 1;

  constructor() {
    this.el = queryDom();
    this.settings = loadSettings();
    this.best = loadBestScore();
    this.compactQuery = window.matchMedia('(max-width: 780px)');
    this.compact = this.compactQuery.matches;

    this.audio.setVolumes(this.settings.master, this.settings.sfx);

    this.scene = new AlleyScene(this.el.canvas);
    this.scene.setCompact(this.compact);
    this.scene.setQuality(this.settings.quality);
    this.scene.setPinDropOffset(0);

    this.physics = new BowlingPhysics(this.handleImpact);

    this.bindUi();
    this.bindInput();
    this.syncSettingsUi();
    this.goMenu(true);
    this.handleResize();
  }

  /** Start the render loop and lift the boot curtain. */
  start(): void {
    this.scene.render();
    this.dirty = false;
    this.lastFrame = performance.now();
    requestAnimationFrame(this.frame);
    requestAnimationFrame(() => {
      this.el.boot.classList.add('is-leaving');
      window.setTimeout(() => {
        this.el.boot.hidden = true;
      }, 650);
    });
  }

  /** Show an unrecoverable error in the built-in fallback card. */
  static showFatal(detail: string): void {
    const fatal = document.getElementById('fatal');
    const boot = document.getElementById('boot');
    const detailEl = document.getElementById('fatal-detail');
    if (boot) boot.hidden = true;
    if (detailEl) detailEl.textContent = detail;
    if (fatal) fatal.hidden = false;
  }

  // ===========================================================================
  // Render loop
  // ===========================================================================

  private readonly frame = (now: number): void => {
    requestAnimationFrame(this.frame);
    if (this.lastFrame === 0) this.lastFrame = now;
    let dt = (now - this.lastFrame) / 1000;
    this.lastFrame = now;
    if (dt > 0.1) dt = 0.1;
    if (dt <= 0) dt = 1 / 60;

    this.tick(dt);
    if (this.dirty) {
      this.scene.render();
      this.dirty = false;
      // Only frames that actually drew a picture say anything about GPU cost.
      if (this.mode === 'playing') this.measurePerformance(dt);
    }
  };

  private tick(dt: number): void {
    if (this.mode === 'boot' || this.mode === 'paused' || this.mode === 'results') return;

    if (this.mode === 'menu') {
      if (this.scene.updateCamera(dt)) this.dirty = true;
      return;
    }

    // ---- Playing ----------------------------------------------------------
    const canAim = this.phase === 'aim' || this.phase === 'charging';

    if (canAim) {
      const dir = clamp((this.heldRight ? 1 : 0) - (this.heldLeft ? 1 : 0) + this.aimHoldDir, -1, 1);
      if (dir !== 0) {
        this.aimHoldTime += dt;
        if (this.aimHoldTime > AIM_HOLD_DELAY) {
          this.applyAim(this.aim + dir * AIM_KEY_RATE * this.settings.sensitivity * dt);
        }
      } else {
        this.aimHoldTime = 0;
      }
    }

    if (this.phase === 'charging') {
      this.power += this.powerDir * dt * BALL.chargeRate;
      if (this.autoReleaseAt !== null && this.power >= this.autoReleaseAt) {
        this.releaseThrow();
      } else if (this.power >= 1) {
        this.power = 1;
        this.powerDir = -1;
        this.audio.ui('tick');
      } else if (this.power <= 0 && this.powerDir < 0) {
        this.power = 0;
        this.powerDir = 1;
      }
      this.updatePowerUi();
      this.dirty = true;
    } else if (this.phase === 'rolling') {
      this.updateRolling(dt);
    } else if (this.phase === 'sweeping') {
      this.updateSweeping(dt);
    } else if (this.phase === 'ending') {
      this.endTimer -= dt;
      if (this.endTimer <= 0) {
        this.showResults();
        return;
      }
    }

    if (this.pinDropRemaining > 0) {
      this.pinDropRemaining = Math.max(0, this.pinDropRemaining - dt);
      const k = this.pinDropRemaining / PIN_DROP_TIME;
      this.scene.setPinDropOffset(PIN_DROP_HEIGHT * k * k);
      if (this.pinDropRemaining === 0) {
        this.scene.setPinDropOffset(0);
        this.syncScenePins();
      }
      this.dirty = true;
    }

    if (this.mode === 'playing' && this.scene.updateCamera(dt)) {
      this.dirty = true;
    }
  }

  private updateRolling(dt: number): void {
    this.physics.step(dt);
    this.rollElapsed += dt;

    this.syncScenePins();
    this.syncSceneBall();

    const ball = this.physics.ball;
    const speed = ball.velocity.length();
    const inGutter = this.physics.ballIsInGutter();
    const onLane = ball.position.y > -0.2 && Math.abs(ball.position.y - BALL.radius) < 0.12;
    this.audio.updateRoll(speed, onLane, inGutter);

    const total = BALL.startZ - (LANE.headPinZ - 0.35);
    const progress = clamp((BALL.startZ - ball.position.z) / total, 0, 1);
    this.scene.setDesiredCamera(this.scene.getFollowPose(this.aim, progress), false, 4.6);

    const ballDownfield = ball.position.z < LANE.deckEndZ + 0.08;
    const quiet = this.physics.isQuiet(0.13);
    const stoppedEarly = this.rollElapsed > 4.2 && quiet && speed < 0.35;
    if ((ballDownfield && quiet) || stoppedEarly) {
      this.quietTime += dt;
    } else {
      this.quietTime = 0;
    }

    if (this.quietTime >= 0.5 || this.rollElapsed > 13.5) {
      this.finishRoll();
    }
    this.dirty = true;
  }

  private updateSweeping(dt: number): void {
    this.sweepT += dt / SWEEP_DURATION;
    const t = Math.min(1, this.sweepT);
    this.scene.setSweep(t);

    if (!this.sweepCleared && t >= SWEEP_CLEAR_AT) {
      this.sweepCleared = true;
      this.physics.removeAllPins();
      this.syncScenePins();
    }

    if (!this.sweepRacked && t >= SWEEP_RACK_AT) {
      this.sweepRacked = true;
      this.physics.rackAllPins();
      if (this.sweepMode === 'keep') {
        this.physics.removeStandingPinsExcept(this.sweepStanding);
      }
      this.pinDropRemaining = PIN_DROP_TIME;
      this.scene.setPinDropOffset(PIN_DROP_HEIGHT);
      this.syncScenePins();
    }

    if (t >= 1) {
      this.finishSweep();
    }
    this.dirty = true;
  }

  private measurePerformance(dt: number): void {
    this.perfTime += dt;
    this.perfFrames++;
    if (this.perfTime < 2.4) return;
    const avg = this.perfTime / this.perfFrames;
    this.perfTime = 0;
    this.perfFrames = 0;

    let next = this.adaptiveScale;
    if (avg > 0.0235) next = Math.max(0.62, next - 0.08);
    else if (avg < 0.018 && next < 1) next = Math.min(1, next + 0.04);
    if (Math.abs(next - this.adaptiveScale) > 0.001) {
      this.adaptiveScale = next;
      if (this.scene.setAdaptiveScale(next)) this.dirty = true;
    }
  }

  // ===========================================================================
  // Scene sync
  // ===========================================================================

  private readonly handleImpact = (event: ImpactEvent): void => {
    this.audio.impact(event.kind, event.strength);
  };

  private syncScenePins(): void {
    this.physics.getPinQuaternions(this.quatBuffer);
    this.scene.syncPins(this.physics.pins, this.quatBuffer);
  }

  private syncSceneBall(): void {
    const ball = this.physics.ball;
    this.scene.syncBall(ball.position, ball.quaternion);
  }

  private isGutterRisk(): boolean {
    return Math.abs(this.aim) > AIM_GUTTER_RISK;
  }

  // ===========================================================================
  // Aim / hook / power controls
  // ===========================================================================

  private applyAim(next: number): void {
    const clamped = Math.round(clamp(next, -AIM.limit, AIM.limit) * 10000) / 10000;
    if (Math.abs(clamped - this.aim) < 0.00005) return;
    this.aim = clamped;
    this.updateAimUi();
    if (this.mode === 'playing' && (this.phase === 'aim' || this.phase === 'charging')) {
      this.scene.setAim(true, this.aim, this.isGutterRisk());
      this.scene.setDesiredCamera(this.scene.getAimPose(this.aim), false, 5.5);
    }
    this.dirty = true;
  }

  private nudgeAim(delta: number): void {
    this.aimTickAccum = 0;
    this.aimedByDrag(this.aim + delta);
  }

  private aimedByDrag(next: number): void {
    const before = this.aim;
    this.applyAim(next);
    this.aimTickAccum += Math.abs(this.aim - before);
    if (this.aimTickAccum > 0.044) {
      this.aimTickAccum = 0;
      this.audio.ui('tick');
    }
  }

  private updateAimUi(): void {
    const pct = ((this.aim + AIM.limit) / (AIM.limit * 2)) * 100;
    this.el.aimMarker.style.left = `${clamp(pct, 0, 100).toFixed(2)}%`;
    const warning = this.isGutterRisk();
    this.el.aimMarker.classList.toggle('is-warning', warning);
    this.el.aimValue.textContent = describeAim(this.aim);
  }

  private changeHook(delta: number): void {
    if (this.mode !== 'playing' || this.phase !== 'aim') return;
    const next = clamp(Math.round((this.hook + delta) * 2) / 2, -1, 1);
    if (next === this.hook) return;
    this.hook = next;
    this.updateHookUi();
    this.audio.ui('tick');
    this.dirty = true;
  }

  private updateHookUi(): void {
    const activeIndex = Math.round(this.hook / 0.5) + 2;
    this.el.hookDots.forEach((dot, i) => {
      dot.classList.toggle('is-on', i === activeIndex);
    });
    this.el.hookValue.textContent = describeHook(this.hook);
  }

  private startCharging(source: ChargingSource): void {
    if (this.mode !== 'playing' || this.phase !== 'aim') return;
    this.audio.unlock();
    this.phase = 'charging';
    this.chargingSource = source;
    this.autoReleaseAt = null;
    this.power = 0;
    this.powerDir = 1;
    this.heldLeft = false;
    this.heldRight = false;
    this.aimHoldDir = 0;
    this.aimHoldPointer = null;
    this.aimHoldTime = 0;
    this.updatePowerUi();
    this.updateBowlButton();
    this.dirty = true;
  }

  private cancelCharge(): void {
    if (this.phase !== 'charging') return;
    this.phase = 'aim';
    this.power = 0;
    this.powerDir = 1;
    this.chargingSource = null;
    this.autoReleaseAt = null;
    this.updatePowerUi();
    this.updateBowlButton();
    this.dirty = true;
  }

  private releaseThrow(): void {
    if (this.mode !== 'playing' || this.phase !== 'charging') return;
    const power = clamp(Math.max(this.power, BALL.minPower), BALL.minPower, 1);
    const speed = BALL.minSpeed + (BALL.maxSpeed - BALL.minSpeed) * power;

    this.phase = 'rolling';
    this.chargingSource = null;
    this.autoReleaseAt = null;
    this.power = 0;
    this.powerDir = 1;
    this.heldLeft = false;
    this.heldRight = false;
    this.aimHoldDir = 0;
    this.aimHoldPointer = null;
    this.drag = null;
    this.rulerPointerId = null;

    this.preRollAvailable = this.game.pinsAvailable;
    this.rollElapsed = 0;
    this.quietTime = 0;

    this.el.hud.classList.add('is-busy');
    this.scene.setAim(false, this.aim);
    this.physics.launchBall(speed, this.aim, this.hook);

    this.audio.playRelease(power);
    this.audio.startRoll();
    this.scene.setDesiredCamera(this.scene.getFollowPose(this.aim, 0), false, 6.0);

    this.updatePowerUi();
    this.updateBowlButton();
    this.dirty = true;
  }

  private updatePowerUi(): void {
    const power = clamp(this.power, 0, 1);
    const charging = this.phase === 'charging';
    this.el.powerMeter.classList.toggle('is-charging', charging);
    this.el.powerFill.style.width = `${(power * 100).toFixed(1)}%`;
    this.el.powerKnob.style.left = `${(power * 100).toFixed(1)}%`;
    this.el.powerMeter.setAttribute('aria-valuenow', String(Math.round(power * 100)));

    const onCount = Math.round(power * this.el.powerTicks.length);
    this.el.powerTicks.forEach((tick, i) => {
      const on = i < onCount;
      tick.classList.toggle('is-on', on);
      // The two ticks under the sweet bracket glow a little brighter.
      tick.classList.toggle('is-hot', on && (i === 7 || i === 8));
    });

    if (charging) {
      this.el.powerValue.textContent = `${Math.round(power * 100)}% · ${describePower(power)}`;
    } else if (this.phase === 'aim') {
      this.el.powerValue.textContent = 'Hold to charge';
    } else if (this.phase === 'rolling') {
      this.el.powerValue.textContent = 'In play';
    } else if (this.phase === 'sweeping') {
      this.el.powerValue.textContent = 'Setting pins';
    } else {
      this.el.powerValue.textContent = 'Frame complete';
    }
  }

  private updateBowlButton(): void {
    const charging = this.phase === 'charging';
    this.el.btnBowl.classList.toggle('is-charging', charging);
    if (this.phase === 'aim') {
      this.el.bowlMain.textContent = 'Hold to bowl';
      this.el.bowlSub.innerHTML = '<kbd>Space</kbd> release at the top';
    } else if (charging) {
      this.el.bowlMain.textContent = 'Release to throw';
      this.el.bowlSub.textContent = 'Let go near the top of the swing';
    } else {
      this.el.bowlMain.textContent = 'Ball in play';
      this.el.bowlSub.textContent = 'Let the pins settle';
    }
  }

  private clearAimInput(): void {
    this.heldLeft = false;
    this.heldRight = false;
    this.aimHoldDir = 0;
    this.aimHoldPointer = null;
    this.aimHoldTime = 0;
    this.drag = null;
    this.rulerPointerId = null;
  }

  // ===========================================================================
  // Roll resolution & scoring
  // ===========================================================================

  private finishRoll(): void {
    this.physics.stopRolling();
    this.audio.stopRoll();

    const frameIndex = this.game.currentFrame;
    const ballInFrame = this.game.ballInFrame;
    const available = this.preRollAvailable;
    const rawDown = this.physics.evaluatePins();
    const knocked = clamp(rawDown, 0, available);
    const inGutter = this.physics.ballIsInGutter();

    const priorRolls = [...this.game.frames[frameIndex].rolls];
    const gameEnded = this.game.roll(knocked);
    const view = this.game.score();

    const isStrike = isStrikeDelivery(frameIndex, priorRolls, knocked);
    const isSpare = !isStrike && knocked > 0 && knocked === available;

    const frameRolls = this.game.frames[frameIndex].rolls;
    const frameClosedOpen =
      frameIndex < 9 && frameRolls.length === 2 && frameRolls[0] + frameRolls[1] < 10;

    this.suppressFinale = isStrike || isSpare;

    if (gameEnded) {
      this.endTimer = isStrike || isSpare ? 1.5 : 1.15;
      this.phase = 'ending';
      this.clearAimInput();
      this.el.hud.classList.add('is-busy');
    } else {
      // Sweep the deck, then either re-rack or keep the standing pins.
      this.sweepStanding = this.physics.pins.filter((p) => p.standing).map((p) => p.num);
      this.sweepMode = this.game.nextRackMode;
      this.phase = 'sweeping';
      this.sweepT = 0;
      this.sweepCleared = false;
      this.sweepRacked = false;
      this.clearAimInput();
      this.el.hud.classList.add('is-busy');
      this.scene.setDesiredCamera(this.scene.getAimPose(this.aim), false, 2.6);
      this.audio.playSweep();
    }

    this.updateHud(view);

    const kicker = `Frame ${frameIndex + 1} · Ball ${ballInFrame}`;
    if (isStrike) {
      this.showToast(kicker, 'Strike!', false, 2100);
      this.audio.playCelebration('strike');
    } else if (isSpare) {
      // In the tenth, a spare after a first-ball strike uses the last two rolls.
      const pair =
        frameRolls.length >= 3 && frameRolls[0] === 10
          ? [frameRolls[1], frameRolls[2]]
          : [frameRolls[0], frameRolls[1]];
      this.showToast(`Frame ${frameIndex + 1} · ${pair[0]} + ${pair[1]}`, 'Spare!', false, 2100);
      this.audio.playCelebration('spare');
    } else if (inGutter && knocked === 0) {
      this.showToast(kicker, 'Gutter ball.', true, 1600);
      this.audio.playGutter();
    } else if (knocked === 0) {
      this.showToast(kicker, 'Nothing down.', true, 1500);
    } else if (frameClosedOpen) {
      this.showToast(`${kicker} · ${frameRolls[0]} + ${frameRolls[1]}`, 'Open frame.', true, 1500);
    } else if (ballInFrame === 1 && knocked > 0 && knocked < available && this.spareTipShown < 3) {
      // A gentle nudge the first few times a frame is left open for a spare:
      // the second ball has to be aimed at the pins still standing.
      this.spareTipShown += 1;
      this.showToast(`${kicker} · Spare chance`, 'Slide your line to the pins left.', true, 2300);
    }

    let spoken = isStrike ? 'Strike! ' : isSpare ? 'Spare! ' : `${pinWord(knocked)} down. `;
    if (ballInFrame === 1 && knocked > 0 && knocked < available && !gameEnded) {
      spoken += 'Slide your aim line to the pins still standing. ';
    }
    spoken += gameEnded
      ? `Game complete. Final score ${view.total}.`
      : `Score ${view.provisionalTotal}.`;

    this.updatePowerUi();
    this.updateBowlButton();
    this.announce(spoken);
    this.dirty = true;
  }

  private finishSweep(): void {
    this.scene.setSweep(null);
    this.phase = 'aim';
    this.power = 0;
    this.powerDir = 1;
    this.chargingSource = null;
    this.autoReleaseAt = null;
    this.hook = 0;

    this.physics.resetBall();
    this.syncScenePins();
    this.syncSceneBall();
    this.scene.setBallVisible(true);

    this.el.hud.classList.remove('is-busy');
    this.scene.setAim(true, this.aim, this.isGutterRisk());
    this.scene.setDesiredCamera(this.scene.getAimPose(this.aim), false, 4.0);

    this.updateHud();
    this.updateAimUi();
    this.updateHookUi();
    this.updatePowerUi();
    this.updateBowlButton();
    this.announce(`Frame ${this.game.currentFrame + 1}, ball ${this.game.ballInFrame}.`);
    this.dirty = true;
  }

  private showResults(): void {
    this.audio.stopRoll();
    this.physics.stopRolling();
    this.hideToast();
    this.clearAimInput();

    const view = this.game.score();
    const finalScore = view.total;
    const previousBest = this.best;
    const newBest = previousBest === null || finalScore > previousBest;
    if (newBest) {
      this.best = finalScore;
      saveBestScore(finalScore);
    }

    this.mode = 'results';
    this.syncOverlays();

    this.el.resultScore.textContent = String(finalScore);
    this.el.resultBest.textContent = this.best === null ? '—' : String(this.best);
    this.el.resultStrikes.textContent = String(view.strikes);
    this.el.resultSpares.textContent = String(view.spares);
    this.el.resultOpen.textContent = String(view.openFrames);
    const pins = view.frames.flatMap((f) => f.rolls).reduce((sum, n) => sum + n, 0);
    this.el.resultPins.textContent = String(pins);

    this.el.resultTagline.textContent = resultTagline(finalScore);
    this.el.resultBestLine.classList.toggle('is-new', newBest);
    if (previousBest === null) {
      this.el.resultBestLine.textContent = 'First card on the house board — a mark to beat.';
    } else if (finalScore > previousBest) {
      this.el.resultBestLine.textContent = `A new house best — ${finalScore - previousBest} past your old mark of ${previousBest}.`;
    } else if (finalScore === previousBest) {
      this.el.resultBestLine.textContent = `You matched your house best of ${previousBest}. The board stays as it is.`;
    } else {
      this.el.resultBestLine.textContent = `${previousBest - finalScore} short of your best of ${previousBest}. There is always the next game.`;
    }

    renderScorecard(this.el.resultScorecard, view, null);
    renderBreakdown(this.el.resultBreakdown, view);
    this.el.resultDate.textContent = formatHouseDate(new Date());

    this.audio.setSuspended(false);
    if (!this.suppressFinale) this.audio.playFinale(finalScore);
    this.suppressFinale = false;

    this.requestFocus(this.el.btnAgain);
    this.dirty = true;
  }

  // ===========================================================================
  // Mode transitions
  // ===========================================================================

  private goMenu(initial = false): void {
    this.mode = 'menu';
    this.phase = 'aim';
    this.chargingSource = null;
    this.autoReleaseAt = null;
    this.power = 0;
    this.powerDir = 1;
    this.hook = 0;
    this.aim = START_AIM;
    this.clearAimInput();
    this.hideToast();
    this.audio.setSuspended(false);
    this.audio.stopRoll();
    this.physics.stopRolling();
    this.game = new BowlingGame();

    this.scene.setSweep(null);
    this.scene.setAim(false, this.aim);
    this.scene.setPinDropOffset(0);
    this.pinDropRemaining = 0;
    this.physics.resetBall();
    this.physics.rackAllPins();
    this.syncScenePins();
    this.syncSceneBall();
    this.scene.setBallVisible(true);

    this.el.hud.classList.remove('is-busy');
    this.syncOverlays();
    this.refreshMenuBest();
    this.scene.setDesiredCamera(this.scene.getMenuPose(), initial, 3.2);
    if (!initial) this.requestFocus(this.el.btnPlay);
    this.dirty = true;
  }

  private startGame(): void {
    this.audio.unlock();
    this.audio.setSuspended(false);
    this.audio.stopRoll();
    this.physics.stopRolling();
    this.clearAimInput();
    this.hideToast();

    this.game = new BowlingGame();
    this.mode = 'playing';
    this.phase = 'aim';
    this.aim = START_AIM;
    this.hook = 0;
    this.power = 0;
    this.powerDir = 1;
    this.chargingSource = null;
    this.autoReleaseAt = null;
    this.preRollAvailable = 10;
    this.rollElapsed = 0;
    this.quietTime = 0;
    this.endTimer = 0;
    this.suppressFinale = false;
    this.spareTipShown = 0;

    this.physics.resetBall();
    this.physics.rackAllPins();
    this.scene.setSweep(null);
    this.scene.setPinDropOffset(0);
    this.pinDropRemaining = 0;
    this.scene.setBallVisible(true);
    this.syncScenePins();
    this.syncSceneBall();

    this.el.hud.classList.remove('is-busy');
    this.scene.setAim(true, this.aim, this.isGutterRisk());
    this.scene.setDesiredCamera(this.scene.getAimPose(this.aim), true, 5.0);
    this.syncOverlays();

    this.updateHud();
    this.updateAimUi();
    this.updateHookUi();
    this.updatePowerUi();
    this.updateBowlButton();
    this.announce('Game started. Frame 1, ball 1.');
    this.dirty = true;
  }

  private pauseGame(): void {
    if (this.mode !== 'playing') return;
    if (this.phase === 'charging') this.cancelCharge();
    this.clearAimInput();
    this.mode = 'paused';
    this.el.pauseNote.textContent =
      this.phase === 'rolling' || this.phase === 'sweeping'
        ? 'The ball and pins will wait exactly where they are.'
        : 'The lamps will wait.';
    this.syncOverlays();
    this.audio.setSuspended(true);
    this.requestFocus(this.el.btnResume);
  }

  private resumeGame(): void {
    if (this.mode !== 'paused') return;
    this.mode = 'playing';
    this.syncOverlays();
    this.audio.setSuspended(false);
    this.audio.ui('tick');
    this.lastFrame = performance.now();
    this.dirty = true;
  }

  private syncOverlays(): void {
    this.el.app.dataset.mode = this.mode;
    this.el.menu.hidden = this.mode !== 'menu';
    this.el.hud.hidden = !(this.mode === 'playing' || this.mode === 'paused');
    this.el.pauseScreen.hidden = this.mode !== 'paused';
    this.el.resultsScreen.hidden = this.mode !== 'results';
  }

  private refreshMenuBest(): void {
    this.el.menuBest.textContent = this.best === null ? '—' : String(this.best);
  }

  // ===========================================================================
  // HUD
  // ===========================================================================

  private updateHud(view?: ScoreView): void {
    const v = view ?? this.game.score();
    this.el.hudFrame.textContent = String(this.game.currentFrame + 1);
    this.el.hudBall.textContent = String(Math.min(this.game.ballInFrame, 3));
    this.el.hudScore.textContent = String(v.provisionalTotal);
    this.el.hudBest.textContent = this.best === null ? '—' : String(this.best);
    const settled = this.phase === 'sweeping' || this.phase === 'ending';
    const highlight = settled || this.game.gameOver ? null : this.game.currentFrame;
    renderScorecard(this.el.scorecard, v, highlight);

    // The console hint teaches the spare line on a kept rack.
    const secondBall = !this.game.gameOver && this.game.pinsAvailable < 10;
    if (secondBall !== this.aimHintShown) {
      this.aimHintShown = secondBall;
      this.el.aimHint.innerHTML = secondBall
        ? '<kbd>A</kbd><kbd>D</kbd> aim at the pins left'
        : '<kbd>A</kbd><kbd>D</kbd> or drag';
    }
  }

  private showToast(kicker: string, title: string, minor: boolean, holdMs: number): void {
    window.clearTimeout(this.toastHoldTimer);
    window.clearTimeout(this.toastLeaveTimer);
    const toast = this.el.toast;
    this.el.toastKicker.textContent = kicker;
    this.el.toastTitle.textContent = title;
    toast.classList.toggle('toast--minor', minor);
    toast.classList.remove('is-visible', 'is-leaving');
    // Force a reflow so the entrance animation restarts for back-to-back toasts.
    void toast.offsetWidth;
    toast.classList.add('is-visible');

    this.toastHoldTimer = window.setTimeout(() => {
      toast.classList.remove('is-visible');
      toast.classList.add('is-leaving');
      this.toastLeaveTimer = window.setTimeout(() => {
        toast.classList.remove('is-leaving');
      }, 400);
    }, holdMs);
  }

  private hideToast(): void {
    window.clearTimeout(this.toastHoldTimer);
    window.clearTimeout(this.toastLeaveTimer);
    this.el.toast.classList.remove('is-visible', 'is-leaving');
  }

  private announce(message: string): void {
    this.el.srStatus.textContent = message;
  }

  private requestFocus(target: HTMLElement | null): void {
    if (!target || !target.isConnected) return;
    try {
      target.focus({ preventScroll: true });
    } catch {
      // Older browsers: focus without options.
      target.focus();
    }
  }

  // ===========================================================================
  // Settings & drawers
  // ===========================================================================

  private syncSettingsUi(): void {
    const s = this.settings;
    this.el.setMaster.value = String(Math.round(s.master * 100));
    this.el.valMaster.textContent = String(Math.round(s.master * 100));
    this.el.setSfx.value = String(Math.round(s.sfx * 100));
    this.el.valSfx.textContent = String(Math.round(s.sfx * 100));
    this.el.setSensitivity.value = String(Math.round(s.sensitivity * 100));
    this.el.valSensitivity.textContent = `${s.sensitivity.toFixed(1)}×`;
    this.syncQualityUi();
  }

  private syncQualityUi(): void {
    const quality = this.settings.quality;
    for (const btn of this.el.qualityButtons) {
      const active = btn.dataset.quality === quality;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    }
    this.el.qualityNote.textContent = QUALITY_NOTES[quality];
  }

  private applyQuality(quality: Quality): void {
    if (this.settings.quality !== quality) {
      this.settings.quality = quality;
      saveSettings(this.settings);
    }
    this.adaptiveScale = 1;
    this.perfTime = 0;
    this.perfFrames = 0;
    this.scene.setAdaptiveScale(1);
    this.scene.setQuality(quality);
    this.syncQualityUi();
    this.dirty = true;
  }

  private openDrawer(kind: DrawerKind): void {
    if (this.activeDrawer) return;
    this.activeDrawer = kind;
    this.drawerTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.audio.unlock();
    this.audio.ui('open');
    this.el.backdrop.hidden = false;
    this.el.settingsDrawer.hidden = kind !== 'settings';
    this.el.helpDrawer.hidden = kind !== 'help';
    this.el.app.dataset.drawer = kind;
    if (kind === 'settings') this.syncSettingsUi();
    this.requestFocus(kind === 'settings' ? this.el.btnSettingsClose : this.el.btnHelpClose);
  }

  private closeDrawer(playSound = true): void {
    if (!this.activeDrawer) return;
    this.activeDrawer = null;
    delete this.el.app.dataset.drawer;
    this.el.backdrop.hidden = true;
    this.el.settingsDrawer.hidden = true;
    this.el.helpDrawer.hidden = true;
    if (playSound) this.audio.ui('back');
    const trigger = this.drawerTrigger;
    this.drawerTrigger = null;
    if (trigger && trigger.isConnected) this.requestFocus(trigger);
  }

  // ===========================================================================
  // Event wiring
  // ===========================================================================

  private bindUi(): void {
    const el = this.el;

    el.btnPlay.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.ui('open');
      this.startGame();
    });
    el.btnHow.addEventListener('click', () => this.openDrawer('help'));
    el.btnSettings.addEventListener('click', () => this.openDrawer('settings'));

    el.btnPause.addEventListener('click', () => this.pauseGame());
    el.btnResume.addEventListener('click', () => this.resumeGame());
    el.btnPauseRestart.addEventListener('click', () => {
      this.audio.ui('tap');
      this.startGame();
    });
    el.btnPauseSettings.addEventListener('click', () => this.openDrawer('settings'));
    el.btnPauseMenu.addEventListener('click', () => {
      this.audio.setSuspended(false);
      this.audio.ui('back');
      this.goMenu();
    });

    el.btnAgain.addEventListener('click', () => {
      this.audio.ui('open');
      this.startGame();
    });
    el.btnResultsMenu.addEventListener('click', () => {
      this.audio.ui('back');
      this.goMenu();
    });

    el.backdrop.addEventListener('click', () => this.closeDrawer());
    el.btnSettingsClose.addEventListener('click', () => this.closeDrawer());
    el.btnSettingsDone.addEventListener('click', () => this.closeDrawer());
    el.btnHelpClose.addEventListener('click', () => this.closeDrawer());
    el.btnHelpDone.addEventListener('click', () => this.closeDrawer());

    // Volume sliders
    el.setMaster.addEventListener('input', () => {
      const v = Number(el.setMaster.value);
      this.settings.master = clamp(v / 100, 0, 1);
      el.valMaster.textContent = String(Math.round(v));
      this.audio.setVolumes(this.settings.master, this.settings.sfx);
      saveSettings(this.settings);
    });
    el.setMaster.addEventListener('change', () => {
      this.audio.unlock();
      this.audio.ui('tick');
    });
    el.setSfx.addEventListener('input', () => {
      const v = Number(el.setSfx.value);
      this.settings.sfx = clamp(v / 100, 0, 1);
      el.valSfx.textContent = String(Math.round(v));
      this.audio.setVolumes(this.settings.master, this.settings.sfx);
      saveSettings(this.settings);
    });
    el.setSfx.addEventListener('change', () => {
      this.audio.unlock();
      this.audio.ui('tick');
    });
    el.setSensitivity.addEventListener('input', () => {
      const v = Number(el.setSensitivity.value);
      this.settings.sensitivity = clamp(v / 100, 0.5, 1.8);
      el.valSensitivity.textContent = `${this.settings.sensitivity.toFixed(1)}×`;
      saveSettings(this.settings);
    });
    el.setSensitivity.addEventListener('change', () => {
      this.audio.unlock();
      this.audio.ui('tick');
    });

    for (const btn of el.qualityButtons) {
      btn.addEventListener('click', () => {
        const q = btn.dataset.quality;
        if (q !== 'low' && q !== 'medium' && q !== 'high') return;
        this.applyQuality(q);
        this.audio.unlock();
        this.audio.ui('tap');
      });
    }

    // On-screen aim buttons: click steps once, press-and-hold repeats in tick().
    const beginAimHold = (dir: -1 | 1, e: PointerEvent): void => {
      if (this.mode !== 'playing' || (this.phase !== 'aim' && this.phase !== 'charging')) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      this.audio.unlock();
      const btn = dir < 0 ? el.btnAimLeft : el.btnAimRight;
      try {
        btn.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic events may not have an active pointer to capture.
      }
      this.aimHoldPointer = e.pointerId;
      this.aimHoldDir = dir;
      this.aimHoldTime = 0;
      this.nudgeAim(dir * AIM.step);
    };
    const endAimHold = (e: PointerEvent): void => {
      if (this.aimHoldPointer === e.pointerId) {
        this.aimHoldPointer = null;
        this.aimHoldDir = 0;
      }
    };
    el.btnAimLeft.addEventListener('pointerdown', (e) => beginAimHold(-1, e));
    el.btnAimRight.addEventListener('pointerdown', (e) => beginAimHold(1, e));
    for (const btn of [el.btnAimLeft, el.btnAimRight]) {
      btn.addEventListener('pointerup', endAimHold);
      btn.addEventListener('pointercancel', endAimHold);
      btn.addEventListener('lostpointercapture', endAimHold);
    }
    // Keyboard / assistive activation (click without a pointer) steps once.
    el.btnAimLeft.addEventListener('click', (e) => {
      if (e.detail === 0) this.nudgeAim(-AIM.step);
    });
    el.btnAimRight.addEventListener('click', (e) => {
      if (e.detail === 0) this.nudgeAim(AIM.step);
    });

    el.btnHookLeft.addEventListener('click', () => this.changeHook(-0.5));
    el.btnHookRight.addEventListener('click', () => this.changeHook(0.5));

    // Hold-to-bowl button
    el.btnBowl.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      if (this.mode !== 'playing' || this.phase !== 'aim') return;
      try {
        el.btnBowl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointers.
      }
      this.startCharging('pointer');
    });
    el.btnBowl.addEventListener('pointerup', (e) => {
      e.preventDefault();
      if (this.chargingSource === 'pointer') this.releaseThrow();
    });
    el.btnBowl.addEventListener('pointercancel', () => {
      if (this.chargingSource === 'pointer') this.cancelCharge();
    });
    el.btnBowl.addEventListener('lostpointercapture', () => {
      if (this.chargingSource === 'pointer' && this.phase === 'charging') this.cancelCharge();
    });
    // Keyboard / assistive activation of the focused button: pause charge
    // through one full swing and throw, so Enter still bowls a ball.
    el.btnBowl.addEventListener('click', (e) => {
      if (e.detail !== 0) return; // pointer clicks are already handled above
      if (this.mode !== 'playing' || this.phase !== 'aim') return;
      this.startCharging('key');
      // A single activation (keyboard or assistive tech) still throws a
      // sensible pocket-weight ball instead of charging forever.
      this.autoReleaseAt = 0.7;
    });

    // Aim ruler: drag directly to place the line.
    el.aimRuler.addEventListener('pointerdown', (e) => {
      if (this.mode !== 'playing' || (this.phase !== 'aim' && this.phase !== 'charging')) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      this.audio.unlock();
      this.rulerPointerId = e.pointerId;
      try {
        el.aimRuler.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointers.
      }
      this.applyRulerPointer(e.clientX);
    });
    el.aimRuler.addEventListener('pointermove', (e) => {
      if (this.rulerPointerId !== e.pointerId) return;
      this.applyRulerPointer(e.clientX);
    });
    const endRuler = (e: PointerEvent): void => {
      if (this.rulerPointerId === e.pointerId) this.rulerPointerId = null;
    };
    el.aimRuler.addEventListener('pointerup', endRuler);
    el.aimRuler.addEventListener('pointercancel', endRuler);
    el.aimRuler.addEventListener('lostpointercapture', endRuler);

    // Canvas drag-to-aim
    el.canvas.addEventListener('pointerdown', (e) => {
      if (this.mode !== 'playing' || (this.phase !== 'aim' && this.phase !== 'charging')) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      this.audio.unlock();
      this.drag = { pointerId: e.pointerId, startX: e.clientX, startAim: this.aim };
      this.aimTickAccum = 0;
      try {
        el.canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointers.
      }
    });
    el.canvas.addEventListener('pointermove', (e) => {
      const drag = this.drag;
      if (!drag || drag.pointerId !== e.pointerId) return;
      const span = Math.min(window.innerWidth, 1000) * 0.5;
      const delta = ((e.clientX - drag.startX) / span) * (AIM.limit * 2) * this.settings.sensitivity;
      this.aimedByDrag(drag.startAim + delta);
    });
    const endDrag = (e: PointerEvent): void => {
      if (this.drag && this.drag.pointerId === e.pointerId) this.drag = null;
    };
    el.canvas.addEventListener('pointerup', endDrag);
    el.canvas.addEventListener('pointercancel', endDrag);
    el.canvas.addEventListener('lostpointercapture', endDrag);

    // First interaction anywhere unlocks audio for the whole session.
    const unlock = (): void => this.audio.unlock();
    window.addEventListener('pointerdown', unlock, { capture: true, passive: true });
    window.addEventListener('keydown', unlock, { capture: true });

    this.compactQuery.addEventListener('change', () => this.handleResize());
    window.addEventListener('resize', () => this.handleResize());
    window.addEventListener('orientationchange', () => this.handleResize());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        if (this.mode === 'playing') this.pauseGame();
      } else {
        this.lastFrame = performance.now();
      }
    });
    window.addEventListener('blur', () => {
      this.clearAimInput();
      this.cancelCharge();
    });
  }

  private applyRulerPointer(clientX: number): void {
    const rect = this.el.aimRuler.getBoundingClientRect();
    if (rect.width <= 0) return;
    const norm = clamp((clientX - rect.left) / rect.width, 0, 1);
    this.aimedByDrag((norm * 2 - 1) * AIM.limit);
  }

  private handleResize(): void {
    const width = this.el.app.clientWidth || window.innerWidth;
    const height = this.el.app.clientHeight || window.innerHeight;
    const compact = this.compactQuery.matches;
    if (compact !== this.compact) {
      this.compact = compact;
      this.scene.setCompact(compact);
      if (this.mode === 'menu') {
        this.scene.setDesiredCamera(this.scene.getMenuPose(), true, 3.2);
      } else if (this.mode === 'playing' && (this.phase === 'aim' || this.phase === 'charging')) {
        this.scene.setDesiredCamera(this.scene.getAimPose(this.aim), true, 5.5);
      }
    }
    this.scene.resize(width, height);
    this.dirty = true;
  }

  // ===========================================================================
  // Keyboard input
  // ===========================================================================

  private bindInput(): void {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.defaultPrevented) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    if (this.activeDrawer) {
      if (e.code === 'Escape') {
        e.preventDefault();
        this.closeDrawer();
      }
      return;
    }

    if (e.code === 'Escape') {
      if (this.mode === 'playing') {
        e.preventDefault();
        this.pauseGame();
      } else if (this.mode === 'paused') {
        e.preventDefault();
        this.resumeGame();
      }
      return;
    }

    if (this.mode !== 'playing') return;

    const canAim = this.phase === 'aim' || this.phase === 'charging';

    switch (e.code) {
      case 'KeyA':
      case 'ArrowLeft':
        if (!canAim) return;
        e.preventDefault();
        this.heldLeft = true;
        this.aimHoldTime = 0;
        if (!e.repeat) this.nudgeAim(-AIM.step);
        break;
      case 'KeyD':
      case 'ArrowRight':
        if (!canAim) return;
        e.preventDefault();
        this.heldRight = true;
        this.aimHoldTime = 0;
        if (!e.repeat) this.nudgeAim(AIM.step);
        break;
      case 'KeyQ':
        if (this.phase !== 'aim') return;
        e.preventDefault();
        if (!e.repeat) this.changeHook(-0.5);
        break;
      case 'KeyE':
        if (this.phase !== 'aim') return;
        e.preventDefault();
        if (!e.repeat) this.changeHook(0.5);
        break;
      case 'Space':
        if (!canAim) return;
        e.preventDefault();
        if (!e.repeat && this.phase === 'aim') this.startCharging('key');
        break;
      case 'Enter':
        if (document.activeElement !== this.el.btnBowl || !canAim) return;
        e.preventDefault();
        if (!e.repeat && this.phase === 'aim') this.startCharging('key');
        break;
      default:
        break;
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    if (e.code === 'KeyA' || e.code === 'ArrowLeft') this.heldLeft = false;
    if (e.code === 'KeyD' || e.code === 'ArrowRight') this.heldRight = false;
    if (
      (e.code === 'Space' || e.code === 'Enter') &&
      this.phase === 'charging' &&
      this.chargingSource === 'key'
    ) {
      e.preventDefault();
      this.releaseThrow();
    }
  };
}

function resultTagline(score: number): string {
  if (score >= 220) return 'The pins barely stood a chance. A night to tell people about.';
  if (score >= 170) return 'A fine night’s work — clean releases, good carry, and a score worth circling.';
  if (score >= 120) return 'Steady hands and a few bright moments. The lane rewarded your patience.';
  if (score >= 70) return 'A respectable evening at the lanes. The pocket will open up with practice.';
  if (score >= 30) return 'A quiet first lap around the lane. The lamps are still warm for another game.';
  return 'The pins were stoic tonight. A spare here and a strike there will turn the card around.';
}

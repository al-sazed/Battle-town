import type { ImpactKind } from '../physics/BowlingPhysics';

/**
 * Hearth Lanes' entire soundscape is synthesised with the Web Audio API:
 * no audio files to download, nothing to buffer, and every level is
 * controlled by the in-game volume settings.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private masterVolume = 0.8;
  private sfxVolume = 0.85;
  private suspended = false;
  private disposed = false;

  // Continuous layers
  private rollSource: AudioBufferSourceNode | null = null;
  private rollFilter: BiquadFilterNode | null = null;
  private rollGain: GainNode | null = null;
  private rollHissGain: GainNode | null = null;
  private rollHissFilter: BiquadFilterNode | null = null;

  // Throttle collision triggers so a busy rack does not turn into static.
  private lastImpactAt: Record<string, number> = {};
  private voices = 0;

  get isReady(): boolean {
    return this.ctx !== null;
  }

  /** Must be called from a user gesture the first time. Safe to call often. */
  unlock(): void {
    if (this.disposed) return;
    if (!this.ctx) this.createContext();
    if (!this.ctx) return;
    if (this.ctx.state === 'suspended' && !this.suspended) {
      void this.ctx.resume().catch(() => undefined);
    }
  }

  private createContext(): void {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    try {
      const ctx = new Ctor({ latencyHint: 'interactive' });
      this.ctx = ctx;

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 22;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.22;
      compressor.connect(ctx.destination);

      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = this.masterVolume;
      this.masterGain.connect(compressor);

      this.sfxGain = ctx.createGain();
      this.sfxGain.gain.value = this.sfxVolume;
      this.sfxGain.connect(this.masterGain);

      // 2 seconds of deterministic, soft noise shared by every effect.
      const length = Math.floor(ctx.sampleRate * 2);
      const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      let last = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        last = (last + 0.02 * white) / 1.02;
        data[i] = last * 3.2 + white * 0.18;
      }
      this.noiseBuffer = buffer;

      this.startAmbience();
    } catch {
      this.ctx = null;
    }
  }

  private startAmbience(): void {
    if (!this.ctx || !this.noiseBuffer || !this.sfxGain) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 320;
    filter.Q.value = 0.4;
    const gain = this.ctx.createGain();
    gain.gain.value = 0.032;
    src.connect(filter).connect(gain).connect(this.sfxGain);
    src.start();
  }

  setVolumes(master: number, sfx: number): void {
    this.masterVolume = clamp(master, 0, 1);
    this.sfxVolume = clamp(sfx, 0, 1);
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.masterGain?.gain.setTargetAtTime(this.masterVolume, t, 0.03);
    this.sfxGain?.gain.setTargetAtTime(this.sfxVolume, t, 0.03);
  }

  setSuspended(suspended: boolean): void {
    this.suspended = suspended;
    if (!this.ctx) return;
    if (suspended) {
      void this.ctx.suspend().catch(() => undefined);
    } else {
      void this.ctx.resume().catch(() => undefined);
    }
  }

  // ---------------------------------------------------------------------------
  // Tiny synthesised helpers
  // ---------------------------------------------------------------------------

  private canPlay(): boolean {
    return !!this.ctx && !!this.sfxGain && !!this.noiseBuffer && this.ctx.state === 'running' && this.voices < 34;
  }

  private tone(
    freq: number,
    duration: number,
    gainPeak: number,
    opts: {
      type?: OscillatorType;
      endFreq?: number;
      attack?: number;
      delay?: number;
      destination?: AudioNode;
    } = {},
  ): void {
    if (!this.ctx || !this.sfxGain) return;
    const t0 = this.ctx.currentTime + (opts.delay ?? 0);
    const osc = this.ctx.createOscillator();
    osc.type = opts.type ?? 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    if (opts.endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.endFreq), t0 + duration);
    }
    const g = this.ctx.createGain();
    const attack = opts.attack ?? 0.004;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gainPeak), t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(g).connect(opts.destination ?? this.sfxGain);
    osc.start(t0);
    osc.stop(t0 + duration + 0.03);
  }

  private noise(
    duration: number,
    gainPeak: number,
    opts: {
      type?: BiquadFilterType;
      freq?: number;
      freqEnd?: number;
      q?: number;
      attack?: number;
      delay?: number;
    } = {},
  ): void {
    if (!this.ctx || !this.sfxGain || !this.noiseBuffer) return;
    const t0 = this.ctx.currentTime + (opts.delay ?? 0);
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    // Start from a random point for a natural grain.
    const offset = Math.random() * 1.2;
    src.loop = true;
    src.loopStart = 0;
    src.loopEnd = 2;

    const filter = this.ctx.createBiquadFilter();
    filter.type = opts.type ?? 'bandpass';
    const f0 = opts.freq ?? 1200;
    filter.frequency.setValueAtTime(f0, t0);
    if (opts.freqEnd !== undefined) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(30, opts.freqEnd), t0 + duration);
    }
    filter.Q.value = opts.q ?? 1;

    const g = this.ctx.createGain();
    const attack = opts.attack ?? 0.003;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gainPeak), t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    src.connect(filter).connect(g).connect(this.sfxGain);
    src.start(t0, offset);
    src.stop(t0 + duration + 0.05);
    this.voices++;
    src.onended = () => {
      this.voices = Math.max(0, this.voices - 1);
    };
  }

  // ---------------------------------------------------------------------------
  // Interface sounds
  // ---------------------------------------------------------------------------

  ui(kind: 'tap' | 'open' | 'back' | 'tick' = 'tap'): void {
    this.unlock();
    if (!this.canPlay()) return;
    if (kind === 'tap') {
      this.tone(520, 0.07, 0.055, { type: 'triangle', endFreq: 380 });
      this.noise(0.03, 0.025, { type: 'bandpass', freq: 2400, q: 2 });
    } else if (kind === 'open') {
      this.tone(392, 0.09, 0.045, { type: 'sine', endFreq: 523.25 });
      this.tone(783.99, 0.12, 0.025, { type: 'sine', delay: 0.05 });
    } else if (kind === 'back') {
      this.tone(392, 0.1, 0.045, { type: 'sine', endFreq: 293.66 });
    } else {
      this.tone(1100, 0.025, 0.022, { type: 'sine', endFreq: 900 });
    }
  }

  // ---------------------------------------------------------------------------
  // Bowling sounds
  // ---------------------------------------------------------------------------

  playRelease(power: number): void {
    if (!this.canPlay()) return;
    this.noise(0.42, 0.07 + power * 0.05, {
      type: 'bandpass',
      freq: 240,
      freqEnd: 620,
      q: 0.8,
      attack: 0.05,
    });
    this.tone(72, 0.22, 0.13, { type: 'sine', endFreq: 42, attack: 0.01 });
  }

  startRoll(): void {
    if (!this.ctx || !this.sfxGain || !this.noiseBuffer) return;
    this.stopRoll(0.05);
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 180;
    filter.Q.value = 0.7;

    const gain = ctx.createGain();
    gain.gain.value = 0.0001;

    const hiss = ctx.createBufferSource();
    hiss.buffer = this.noiseBuffer;
    hiss.loop = true;
    hiss.loopStart = 0.3;
    const hissFilter = ctx.createBiquadFilter();
    hissFilter.type = 'bandpass';
    hissFilter.frequency.value = 460;
    hissFilter.Q.value = 0.5;
    const hissGain = ctx.createGain();
    hissGain.gain.value = 0.0001;

    src.connect(filter).connect(gain).connect(this.sfxGain);
    hiss.connect(hissFilter).connect(hissGain).connect(this.sfxGain);
    src.start();
    hiss.start(ctx.currentTime, 0.4);

    this.rollSource = src;
    this.rollFilter = filter;
    this.rollGain = gain;
    this.rollHissGain = hissGain;
    this.rollHissFilter = hissFilter;
    // Stash the second source on the first for cleanup.
    (src as AudioBufferSourceNode & { _hiss?: AudioBufferSourceNode })._hiss = hiss;
  }

  updateRoll(speed: number, onLane: boolean, inGutter: boolean): void {
    if (!this.ctx || !this.rollGain || !this.rollFilter) return;
    const t = this.ctx.currentTime;
    const v = clamp(speed / 9, 0, 1.1);
    const laneLevel = onLane && !inGutter ? v * 0.34 : v * 0.09;
    const hissLevel = onLane && !inGutter ? v * 0.075 : 0.0001;
    this.rollGain.gain.setTargetAtTime(Math.max(0.0001, laneLevel), t, 0.035);
    this.rollFilter.frequency.setTargetAtTime(110 + v * 210, t, 0.05);
    if (this.rollHissGain && this.rollHissFilter) {
      this.rollHissGain.gain.setTargetAtTime(Math.max(0.0001, hissLevel), t, 0.04);
      this.rollHissFilter.frequency.setTargetAtTime(320 + v * 480, t, 0.05);
    }
  }

  stopRoll(fade = 0.18): void {
    if (!this.ctx || !this.rollGain) return;
    const t = this.ctx.currentTime;
    this.rollGain.gain.setTargetAtTime(0.0001, t, fade);
    this.rollHissGain?.gain.setTargetAtTime(0.0001, t, fade);
    const src = this.rollSource as (AudioBufferSourceNode & { _hiss?: AudioBufferSourceNode }) | null;
    const hiss = src?._hiss;
    const stopAt = t + fade * 4 + 0.06;
    try {
      src?.stop(stopAt);
      hiss?.stop(stopAt);
    } catch {
      // Already stopped.
    }
    this.rollSource = null;
    this.rollFilter = null;
    this.rollGain = null;
    this.rollHissGain = null;
    this.rollHissFilter = null;
  }

  impact(kind: ImpactKind, strength: number): void {
    if (!this.ctx || !this.canPlay()) return;
    const now = performance.now();
    const gaps: Record<string, number> = {
      'ball-pin': 30,
      'pin-pin': 26,
      'pin-lane': 58,
      'pin-wall': 70,
      'ball-wall': 90,
      'ball-bumper': 70,
      'ball-gutter': 250,
    };
    const gap = gaps[kind] ?? 40;
    if (now - (this.lastImpactAt[kind] ?? 0) < gap) return;
    this.lastImpactAt[kind] = now;

    const s = clamp(strength, 0.2, 9);
    const jitter = (Math.random() - 0.5) * 0.14;

    if (kind === 'ball-pin') {
      // A heavy, woody knock: body thump + resonant clack.
      const level = Math.min(0.5, 0.16 + s * 0.055);
      this.tone(158, 0.15, level * 0.75, { type: 'sine', endFreq: 78, attack: 0.002 });
      this.tone(410 * (1 + jitter), 0.1, level * 0.32, { type: 'triangle', endFreq: 230, attack: 0.002 });
      this.noise(0.085, level * 0.75, { type: 'bandpass', freq: 1320 * (1 + jitter), q: 1.1 });
      this.noise(0.06, level * 0.28, { type: 'highpass', freq: 2600, q: 0.6 });
    } else if (kind === 'pin-pin') {
      const level = Math.min(0.28, 0.04 + s * 0.036);
      this.noise(0.05, level, { type: 'bandpass', freq: 2350 * (1 + jitter), q: 1.6 });
      this.tone(720 * (1 + jitter), 0.055, level * 0.28, { type: 'triangle', endFreq: 460, attack: 0.001 });
      if (s > 3.2) this.tone(190, 0.08, level * 0.35, { type: 'sine', endFreq: 100 });
    } else if (kind === 'pin-lane') {
      const level = Math.min(0.26, 0.05 + s * 0.032);
      this.noise(0.11, level, { type: 'lowpass', freq: 420, q: 0.8 });
      this.tone(96, 0.12, level * 0.8, { type: 'sine', endFreq: 54, attack: 0.003 });
    } else if (kind === 'pin-wall' || kind === 'ball-wall') {
      this.noise(0.12, 0.1, { type: 'lowpass', freq: 300, q: 0.7 });
      this.tone(82, 0.14, 0.1, { type: 'sine', endFreq: 46 });
    } else if (kind === 'ball-bumper') {
      // Oak rail with a brass cap: dull knock plus a short metallic ring.
      const level = Math.min(0.34, 0.1 + s * 0.05);
      this.tone(132, 0.12, level * 0.8, { type: 'sine', endFreq: 72, attack: 0.002 });
      this.noise(0.07, level * 0.6, { type: 'bandpass', freq: 820 * (1 + jitter), q: 1.3 });
      this.tone(1180 * (1 + jitter), 0.2, level * 0.16, { type: 'triangle', endFreq: 1010, attack: 0.001 });
      this.noise(0.14, level * 0.2, { type: 'lowpass', freq: 340, q: 0.7 });
    } else if (kind === 'ball-gutter') {
      this.noise(0.2, 0.12, { type: 'lowpass', freq: 260, q: 0.7 });
      this.tone(64, 0.24, 0.12, { type: 'sine', endFreq: 40 });
    }
  }

  /** Ball-return subway: a short motor whirr followed by the ball rolling home. */
  playReturn(): void {
    if (!this.ctx || !this.sfxGain || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.05;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(240, t0);
    filter.frequency.linearRampToValueAtTime(420, t0 + 0.28);
    filter.frequency.linearRampToValueAtTime(180, t0 + 0.9);
    filter.Q.value = 1.4;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(0.075, t0 + 0.12);
    g.gain.setValueAtTime(0.075, t0 + 0.35);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.95);
    src.connect(filter).connect(g).connect(this.sfxGain);
    src.start(t0);
    src.stop(t0 + 1.0);

    const motor = ctx.createOscillator();
    motor.type = 'triangle';
    motor.frequency.setValueAtTime(58, t0);
    motor.frequency.linearRampToValueAtTime(74, t0 + 0.3);
    motor.frequency.linearRampToValueAtTime(50, t0 + 0.85);
    const mg = ctx.createGain();
    mg.gain.setValueAtTime(0.0001, t0);
    mg.gain.linearRampToValueAtTime(0.035, t0 + 0.1);
    mg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.9);
    motor.connect(mg).connect(this.sfxGain);
    motor.start(t0);
    motor.stop(t0 + 0.95);

    // Soft roll into the cradle stop.
    this.tone(96, 0.16, 0.09, { type: 'sine', endFreq: 54, delay: 0.62, attack: 0.004 });
    this.noise(0.08, 0.06, { type: 'lowpass', freq: 280, q: 0.7, delay: 0.62 });
  }

  playGutter(): void {
    if (!this.canPlay()) return;
    this.tone(220, 0.32, 0.06, { type: 'sine', endFreq: 174, attack: 0.02 });
    this.tone(164.81, 0.36, 0.045, { type: 'sine', endFreq: 130.81, delay: 0.14, attack: 0.02 });
  }

  playSweep(): void {
    if (!this.ctx || !this.sfxGain || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 240;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    // spin up, hold, spool down
    g.gain.linearRampToValueAtTime(0.055, t0 + 0.14);
    g.gain.setValueAtTime(0.055, t0 + 0.78);
    g.gain.linearRampToValueAtTime(0.0001, t0 + 1.02);
    src.connect(filter).connect(g).connect(this.sfxGain);
    src.start(t0);
    src.stop(t0 + 1.08);

    const motor = ctx.createOscillator();
    motor.type = 'sawtooth';
    motor.frequency.setValueAtTime(64, t0);
    motor.frequency.linearRampToValueAtTime(72, t0 + 0.35);
    motor.frequency.linearRampToValueAtTime(60, t0 + 1.0);
    const mf = ctx.createBiquadFilter();
    mf.type = 'lowpass';
    mf.frequency.value = 170;
    const mg = ctx.createGain();
    mg.gain.setValueAtTime(0.0001, t0);
    mg.gain.linearRampToValueAtTime(0.028, t0 + 0.15);
    mg.gain.setValueAtTime(0.028, t0 + 0.78);
    mg.gain.linearRampToValueAtTime(0.0001, t0 + 1.02);
    motor.connect(mf).connect(mg).connect(this.sfxGain);
    motor.start(t0);
    motor.stop(t0 + 1.08);
  }

  /** Warm, restrained bell phrase. `kind` decides the melody. */
  playCelebration(kind: 'strike' | 'spare'): void {
    if (!this.canPlay()) return;
    const notes =
      kind === 'strike' ? [523.25, 659.25, 783.99, 1046.5] : [392.0, 523.25, 659.25];
    const delays = kind === 'strike' ? [0, 0.095, 0.19, 0.34] : [0, 0.12, 0.25];
    notes.forEach((freq, i) => {
      const delay = delays[i];
      const dur = kind === 'strike' && i === notes.length - 1 ? 1.25 : 0.8;
      this.tone(freq, dur, 0.075, { type: 'sine', delay, attack: 0.012 });
      this.tone(freq * 2.003, dur * 0.6, 0.022, { type: 'sine', delay, attack: 0.01 });
      this.tone(freq, dur * 0.8, 0.026, { type: 'triangle', delay, attack: 0.014 });
    });
    this.tone(kind === 'strike' ? 130.81 : 98, 1.05, 0.05, { type: 'sine', delay: 0.02, attack: 0.04 });
  }

  playFinale(score: number): void {
    if (!this.canPlay()) return;
    const base = score >= 180 ? [261.63, 329.63, 392.0, 523.25, 659.25] : [261.63, 329.63, 392.0, 493.88];
    base.forEach((freq, i) => {
      this.tone(freq, 2.2, 0.055, { type: 'sine', delay: i * 0.11, attack: 0.05 });
      this.tone(freq * 2, 1.3, 0.016, { type: 'triangle', delay: i * 0.11, attack: 0.04 });
    });
  }

  dispose(): void {
    this.disposed = true;
    this.stopRoll(0.02);
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx) void ctx.close().catch(() => undefined);
  }
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x));
}

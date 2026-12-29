import type { Quality } from './render/AlleyScene';

export type { Quality };

export interface Settings {
  /** 0–1 master volume. */
  master: number;
  /** 0–1 sound-effect volume. */
  sfx: number;
  quality: Quality;
  /** Aim / drag multiplier, 0.5–1.8. */
  sensitivity: number;
  /** True = physical oak bumper rails (bank shots); false = open gutters. */
  rails: boolean;
  /** Subtle velocity-driven motion blur on fast swings and rolls. */
  motionBlur: boolean;
}

const SETTINGS_KEY = 'hearth-lanes-settings-v1';
const BEST_KEY = 'hearth-lanes-best-v1';

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Private mode or full storage: the game still plays, it just forgets.
  }
}

/** Pick a sensible default quality for the device we are running on. */
export function detectQuality(): Quality {
  const cores = typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 4;
  const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  if (coarse) return cores >= 8 && memory >= 6 ? 'medium' : 'low';
  if (cores >= 8 && memory >= 4) return 'high';
  return 'medium';
}

export function defaultSettings(): Settings {
  const quality = detectQuality();
  return {
    master: 0.8,
    sfx: 0.85,
    quality,
    sensitivity: 1,
    rails: true,
    motionBlur: quality === 'high',
  };
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x));
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function loadSettings(): Settings {
  const defaults = defaultSettings();
  const raw = readStorage(SETTINGS_KEY);
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as Partial<Settings>;
    const quality: Quality =
      parsed.quality === 'low' || parsed.quality === 'medium' || parsed.quality === 'high'
        ? parsed.quality
        : defaults.quality;
    return {
      master: clamp(finiteNumber(parsed.master, defaults.master), 0, 1),
      sfx: clamp(finiteNumber(parsed.sfx, defaults.sfx), 0, 1),
      quality,
      sensitivity: clamp(finiteNumber(parsed.sensitivity, defaults.sensitivity), 0.5, 1.8),
      rails: typeof parsed.rails === 'boolean' ? parsed.rails : defaults.rails,
      motionBlur: typeof parsed.motionBlur === 'boolean' ? parsed.motionBlur : defaults.motionBlur,
    };
  } catch {
    return defaults;
  }
}

export function saveSettings(settings: Settings): void {
  writeStorage(SETTINGS_KEY, JSON.stringify(settings));
}

export function loadBestScore(): number | null {
  const raw = readStorage(BEST_KEY);
  if (raw === null) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

export function saveBestScore(score: number): void {
  writeStorage(BEST_KEY, String(Math.max(0, Math.floor(score))));
}

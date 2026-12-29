/** Shared world dimensions (metres). The lane is lightly compressed for playability. */
export const LANE = {
  halfWidth: 0.527,
  gutterWidth: 0.29,
  /** Inner face of the kickback wall. */
  outerWallX: 0.817,
  gutterTopY: -0.15,
  railHeight: 0.26,
  approachStartZ: 4.85,
  foulZ: 0,
  headPinZ: -13.55,
  deckEndZ: -14.7,
  pitEndZ: -16.7,
  pitFloorY: -0.56,
} as const;

export const PIN = {
  count: 10,
  height: 0.38,
  mass: 1.55,
  /** Centre of mass height above the base. */
  com: 0.18,
  lateralSpacing: 0.3048,
  rowSpacing: 0.2639,
  /** A pin is down when it tilts past this angle from upright. */
  downTilt: 0.55,
  downDrop: 0.13,
  downDisplacement: 0.29,
} as const;

export const BALL = {
  radius: 0.108,
  mass: 6.35,
  startZ: 0.62,
  minSpeed: 5.4,
  maxSpeed: 9.1,
  minPower: 0.18,
  chargeRate: 0.72,
  hookAcceleration: 0.155,
} as const;

export const BUMPER = {
  /** Horizontal half-thickness of each oak bumper rail (metres). */
  halfWidth: 0.045,
  /** Height of the rail body above the lane surface. */
  height: 0.18,
  /** Reflection radius for the aim guide (ball-centre limit). */
  ballLimitX: LANE.halfWidth - 0.108,
} as const;

/** Three lanes side by side: index 0 = left, 1 = centre, 2 = right. */
export const LANE_SPAN = {
  count: 3,
  /** Centre-to-centre distance between neighbouring lanes (one lane plus its gutters). */
  step: LANE.halfWidth * 2 + LANE.gutterWidth,
  /** World X centre of a lane index. */
  centerX(index: number): number {
    return (index - 1) * LANE_SPAN.step;
  },
  /** Ball centre limit at the bumper's inner face for a given lane. */
  ballLimitX(index: number): number {
    return LANE_SPAN.centerX(index) + BUMPER.ballLimitX;
  },
  /** Outermost kickback wall of a lane. */
  outerWallX(index: number): number {
    return LANE_SPAN.centerX(index) + LANE.outerWallX;
  },
} as const;

export const AIM = {
  /** Maximum lateral offset at the headpin with open gutters, in metres. */
  limit: 0.66,
  /** Wider aim range with bumper rails, for genuine one- and multi-rail bank shots. */
  bankLimit: 2.3,
  step: 0.022,
  hookStep: 0.2,
} as const;

/** Swing timings in seconds from the start of the backswing. */
export const SWING = {
  backEnd: 0.30,
  topEnd: 0.34,
  sweetStart: 0.63,
  sweetEnd: 0.73,
  autoEnd: 0.86,
  /** Ball leaves the hand near the bottom of the downswing. */
  releaseT: 0.68,
  followEnd: 1.02,
} as const;

/** Where the ball is let go on the approach (shared by the guide, hand-off and physics). */
export const RELEASE = {
  z: 0.95,
  y: BALL.radius + 0.03,
  x: 0.06,
  /** The hand drifts sideways with the aim line. */
  aimShiftX: 0.055,
} as const;

/** Power (0.18–1) implied by the moment the ball is released. */
export function swingPower(t: number): number {
  if (t <= SWING.topEnd) return BALL.minPower;
  if (t < SWING.sweetStart) {
    const u = Math.max(0, Math.min(1, (t - SWING.topEnd) / (SWING.sweetStart - SWING.topEnd)));
    const s = u * u * (3 - 2 * u);
    return 0.42 + 0.58 * s;
  }
  if (t <= SWING.sweetEnd) return 1;
  const u = Math.max(0, Math.min(1, (t - SWING.sweetEnd) / (SWING.autoEnd - SWING.sweetEnd)));
  const s = u * u * (3 - 2 * u);
  return 1 - 0.54 * s;
}

/** Late releases drag across the body (negative = left for a right-hander), in metres. */
export function swingPull(t: number): number {
  if (t <= SWING.sweetEnd) return 0;
  const u = Math.max(0, Math.min(1, (t - SWING.sweetEnd) / (SWING.autoEnd - SWING.sweetEnd)));
  return -0.22 * (u * u * (3 - 2 * u));
}

export interface PinHome {
  num: number;
  x: number;
  z: number;
  row: number;
  col: number;
}

const baseZ = LANE.headPinZ;

/** Standard ten-pin triangle, numbered 1–10 from the headpin back. */
export const PIN_HOMES: PinHome[] = [
  { num: 1, x: 0, z: baseZ, row: 0, col: 0 },
  { num: 2, x: -PIN.lateralSpacing * 0.5, z: baseZ - PIN.rowSpacing, row: 1, col: -2 },
  { num: 3, x: PIN.lateralSpacing * 0.5, z: baseZ - PIN.rowSpacing, row: 1, col: 2 },
  { num: 4, x: -PIN.lateralSpacing, z: baseZ - PIN.rowSpacing * 2, row: 2, col: -2 },
  { num: 5, x: 0, z: baseZ - PIN.rowSpacing * 2, row: 2, col: 0 },
  { num: 6, x: PIN.lateralSpacing, z: baseZ - PIN.rowSpacing * 2, row: 2, col: 2 },
  { num: 7, x: -PIN.lateralSpacing * 1.5, z: baseZ - PIN.rowSpacing * 3, row: 3, col: -2 },
  { num: 8, x: -PIN.lateralSpacing * 0.5, z: baseZ - PIN.rowSpacing * 3, row: 3, col: 0 },
  { num: 9, x: PIN.lateralSpacing * 0.5, z: baseZ - PIN.rowSpacing * 3, row: 3, col: 2 },
  { num: 10, x: PIN.lateralSpacing * 1.5, z: baseZ - PIN.rowSpacing * 3, row: 3, col: 4 },
];

export const LANE_LENGTH = LANE.foulZ - LANE.headPinZ;

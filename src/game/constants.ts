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

export const AIM = {
  /** Maximum lateral offset at the headpin, in metres. */
  limit: 0.66,
  step: 0.022,
  hookStep: 0.2,
} as const;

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

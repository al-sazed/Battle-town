import { describe, expect, it } from 'vitest';
import { BowlingPhysics } from '../src/physics/BowlingPhysics';
import { LANE, LANE_SPAN, PIN_HOMES } from '../src/game/constants';

interface RollOutcome {
  physics: BowlingPhysics;
  down: number;
  standing: number[];
  settledAt: number;
  quiet: boolean;
}

/** Advance a roll until the simulation settles (or a safety limit). */
function simulateRoll(
  speed: number,
  aim: number,
  hook = 0,
  maxSeconds = 9,
  rails = true,
): RollOutcome {
  const physics = new BowlingPhysics(() => {}, 1, { rails });
  physics.launchBall(speed, aim, hook);
  let quietTime = 0;
  let settledAt = 0;
  for (let i = 0; i < maxSeconds * 60; i++) {
    physics.step(1 / 60);
    const ballPast = physics.ball.position.z < LANE.deckEndZ;
    if (ballPast && physics.isQuiet(0.14)) {
      quietTime += 1 / 60;
      if (quietTime >= 0.45) {
        settledAt = (i + 1) / 60;
        break;
      }
    } else {
      quietTime = 0;
    }
  }
  const down = physics.evaluatePins();
  return {
    physics,
    down,
    standing: physics.pins.filter((p) => p.standing).map((p) => p.num),
    settledAt,
    quiet: quietTime >= 0.45,
  };
}

describe('bowling physics', () => {
  it('spawns a complete, correctly spaced rack on each of the three lanes', () => {
    for (const laneIndex of [0, 1, 2]) {
      const physics = new BowlingPhysics(() => {}, laneIndex);
      expect(physics.pins).toHaveLength(10);
      expect(physics.pins.every((pin) => pin.active && pin.standing)).toBe(true);

      for (const home of PIN_HOMES) {
        const pin = physics.pins.find((candidate) => candidate.num === home.num);
        expect(pin).toBeDefined();
        expect(pin!.x).toBeCloseTo(LANE_SPAN.centerX(laneIndex) + home.x, 5);
        expect(pin!.z).toBeCloseTo(home.z, 5);
      }
    }
  });

  it(
    'rolls a pocket ball into the rack with real pin action',
    () => {
      const result = simulateRoll(8.2, 0.07);
      expect(result.quiet).toBe(true);
      expect(result.down).toBeGreaterThanOrEqual(8);
      expect(result.physics.ballIsInGutter()).toBe(false);
      expect(result.settledAt).toBeLessThan(9);
    },
    20000,
  );

  it(
    'drops a wide ball into the gutter without touching a single pin',
    () => {
      const result = simulateRoll(8.0, 0.66, 0, 9, false);
      expect(result.physics.ballIsInGutter()).toBe(true);
      expect(result.down).toBe(0);
      expect(result.quiet).toBe(true);
    },
    20000,
  );

  it(
    'curves the ball when hook is applied',
    () => {
      const straight = new BowlingPhysics(() => {}, 1);
      straight.launchBall(8.2, 0.3, 0);
      const hooked = new BowlingPhysics(() => {}, 1);
      hooked.launchBall(8.2, 0.3, -0.8);
      let straightX = 0;
      let hookedX = 0;
      for (let i = 0; i < 60 * 3; i++) {
        straight.step(1 / 60);
        hooked.step(1 / 60);
        if (straight.ball.position.z < -12.9 && straightX === 0) straightX = straight.ball.position.x;
        if (hooked.ball.position.z < -12.9 && hookedX === 0) hookedX = hooked.ball.position.x;
      }
      // The hook bends the ball toward the pocket by roughly 10–15 cm.
      expect(hookedX).toBeLessThan(straightX - 0.08);
      expect(hookedX).toBeGreaterThan(straightX - 0.2);
    },
    20000,
  );

  it(
    'bank shots bounce off the bumper rails and still reach the rack',
    () => {
      // A wide aim with rails up should rebound rather than gutter.
      const result = simulateRoll(8.4, 1.9);
      expect(result.quiet).toBe(true);
      expect(result.physics.ballIsInGutter()).toBe(false);
      expect(result.down).toBeGreaterThan(0);
      expect(result.standing.length).toBeLessThan(10);
    },
    20000,
  );

  it(
    'keeps only standing pins after a keep-rack sweep',
    () => {
      // A wide ball into the rack leaves wood standing.
      const result = simulateRoll(8.0, 0.5);
      expect(result.down).toBeGreaterThan(0);
      const standingBefore = result.standing.slice();
      expect(standingBefore.length).toBeGreaterThan(0);
      result.physics.removeFallenPins();
      const after = result.physics.pins.filter((p) => p.active);
      expect(after.map((p) => p.num).sort((a, b) => a - b)).toEqual(
        standingBefore.slice().sort((a, b) => a - b),
      );
      // The kept pins have not moved off their spots.
      for (const pin of after) {
        expect(pin.standing).toBe(true);
      }
    },
    20000,
  );

  it(
    'keeps every pin inside the world and produces finite positions',
    () => {
      const result = simulateRoll(9.1, 0.12);
      for (const pin of result.physics.pins) {
        expect(Number.isFinite(pin.x)).toBe(true);
        expect(Number.isFinite(pin.y)).toBe(true);
        expect(Number.isFinite(pin.z)).toBe(true);
        expect(Math.abs(pin.x)).toBeLessThan(1.2);
        expect(pin.y).toBeGreaterThan(LANE.pitFloorY - 0.1);
      }
    },
    20000,
  );
});

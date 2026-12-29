import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { solveTwoBoneArm } from '../src/render/ArmRig';

describe('rigid first-person arm solver', () => {
  const upper = 0.47;
  const forearm = 0.46;

  it.each([0, 0.04, 0.3, 0.72, 0.92, 1.2, 1.8])(
    'keeps both segment lengths fixed for a requested reach of %s m',
    (distance) => {
      const shoulder = new THREE.Vector3(0.42, -0.55, -0.24);
      const wrist = new THREE.Vector3(shoulder.x + distance, shoulder.y - 0.08, shoulder.z - 0.1);
      const solution = solveTwoBoneArm(
        shoulder,
        wrist,
        upper,
        forearm,
        new THREE.Vector3(0, -0.3, 1),
      );

      expect(solution.shoulder.distanceTo(solution.elbow)).toBeCloseTo(upper, 6);
      expect(solution.elbow.distanceTo(solution.wrist)).toBeCloseTo(forearm, 6);
      expect(solution.wrist.distanceTo(wrist)).toBeLessThan(1e-9);
      expect(solution.shoulderCorrection).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(solution.reachRatio)).toBe(true);
      expect(solution.reachRatio).toBeLessThanOrEqual(1);
    },
  );

  it('slides the shoulder anchor rather than changing bone lengths when overreached', () => {
    const shoulder = new THREE.Vector3(0, 0, 0);
    const wrist = new THREE.Vector3(0, 0, -4);
    const solution = solveTwoBoneArm(
      shoulder,
      wrist,
      upper,
      forearm,
      new THREE.Vector3(0.6, 0.2, 0),
    );

    expect(solution.shoulderCorrection).toBeGreaterThan(2);
    expect(solution.shoulder.distanceTo(solution.elbow)).toBeCloseTo(upper, 6);
    expect(solution.elbow.distanceTo(solution.wrist)).toBeCloseTo(forearm, 6);
  });

  it('returns finite joints for a collapsed target and rejects invalid lengths', () => {
    const point = new THREE.Vector3(1, 2, 3);
    const solution = solveTwoBoneArm(
      point,
      point,
      upper,
      forearm,
      new THREE.Vector3(0, 1, 0),
    );

    for (const vector of [solution.shoulder, solution.elbow, solution.wrist]) {
      expect([vector.x, vector.y, vector.z].every(Number.isFinite)).toBe(true);
    }
    expect(() => solveTwoBoneArm(point, point, 0, forearm, point)).toThrow(RangeError);
  });
});

import * as THREE from 'three';

export interface TwoBoneArmSolution {
  /** Solved shoulder; may slide slightly toward/away from the wrist to keep both bones rigid. */
  shoulder: THREE.Vector3;
  elbow: THREE.Vector3;
  wrist: THREE.Vector3;
  requestedDistance: number;
  solvedDistance: number;
  shoulderCorrection: number;
  reachRatio: number;
}

/**
 * Solve a rigid two-segment arm in the plane suggested by bendHint.
 *
 * The upper-arm and forearm lengths are never scaled. If the requested wrist
 * is outside the reachable annulus, the shoulder anchor is slid just enough
 * to make the target reachable. This avoids stretchy forearms when the ball
 * moves with aim, hook, or follow-through.
 */
export function solveTwoBoneArm(
  shoulderAnchor: THREE.Vector3,
  wristTarget: THREE.Vector3,
  upperLength: number,
  forearmLength: number,
  bendHint: THREE.Vector3,
): TwoBoneArmSolution {
  if (
    !Number.isFinite(upperLength) ||
    !Number.isFinite(forearmLength) ||
    upperLength <= 0 ||
    forearmLength <= 0
  ) {
    throw new RangeError('Arm segment lengths must be finite positive numbers.');
  }

  const minimumReach = Math.abs(upperLength - forearmLength) + 0.008;
  const maximumReach = upperLength + forearmLength - 0.008;
  const shoulder = shoulderAnchor.clone();
  const wrist = wristTarget.clone();
  const direction = new THREE.Vector3().subVectors(wrist, shoulder);
  const requestedDistance = direction.length();

  if (!Number.isFinite(requestedDistance)) {
    throw new RangeError('Arm anchors must contain finite coordinates.');
  }

  if (requestedDistance < 1e-6) direction.set(0, 0, -1);
  else direction.multiplyScalar(1 / requestedDistance);

  const solvedDistance = THREE.MathUtils.clamp(
    requestedDistance,
    minimumReach,
    maximumReach,
  );
  const shoulderCorrection = Math.abs(requestedDistance - solvedDistance);
  if (shoulderCorrection > 0) {
    // Keep the wrist exact and move the shoulder anchor along the arm axis.
    shoulder.copy(wrist).addScaledVector(direction, -solvedDistance);
  }

  const along = THREE.MathUtils.clamp(
    (upperLength * upperLength - forearmLength * forearmLength + solvedDistance * solvedDistance) /
      (2 * solvedDistance),
    0,
    upperLength,
  );
  const height = Math.sqrt(Math.max(0, upperLength * upperLength - along * along));

  const bend = bendHint.clone().addScaledVector(direction, -bendHint.dot(direction));
  if (bend.lengthSq() < 1e-8) {
    const fallback = Math.abs(direction.y) < 0.88
      ? new THREE.Vector3(0, 1, 0)
      : new THREE.Vector3(1, 0, 0);
    bend.copy(fallback).addScaledVector(direction, -fallback.dot(direction));
  }
  bend.normalize();

  const elbow = shoulder
    .clone()
    .addScaledVector(direction, along)
    .addScaledVector(bend, height);

  return {
    shoulder,
    elbow,
    wrist,
    requestedDistance,
    solvedDistance,
    shoulderCorrection,
    reachRatio: solvedDistance / maximumReach,
  };
}

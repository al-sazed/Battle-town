import * as THREE from 'three';
import { solveTwoBoneArm } from './ArmRig';
import {
  HandModel,
  blendPoseSpec,
  getHandScenes,
  loadHandScenes,
  type HandPoseSpec,
  type HandSide,
} from './HandRig';

/** Hand-root offsets calibrated against the ball's three finger wells. */
export const RIGHT_BALL_CENTER = new THREE.Vector3(-0.1, -0.05, 0.004);
export const LEFT_BALL_CENTER = new THREE.Vector3(0.015, -0.07, 0.06);
const LEFT_HAND_ROLL = new THREE.Quaternion(0.6791, -0.4654, 0.4882, -0.2897).normalize();
const ARM_UP = new THREE.Vector3(0, 1, 0);

const GRIP_POSE: HandPoseSpec = {
  wrist: [2, -3, 4],
  index: { mc: 4, p1: 24, p2: 31, p3: 21, spread: 5 },
  middle: { mc: 5, p1: 29, p2: 37, p3: 24 },
  ring: { mc: 5, p1: 31, p2: 39, p3: 25 },
  pinky: { mc: 3, p1: 30, p2: 36, p3: 23, spread: 7 },
  thumb: { mc: [-18, 12, -16], p1: [1, 0, -2], p2: [0, 0, -8] },
};

/** The support palm cups the lower-front quadrant with a soft finger curl. */
const SUPPORT_GRIP_POSE: HandPoseSpec = {
  wrist: [4, 6, -3],
  index: { mc: 1, p1: 24, p2: 31, p3: 20, spread: 2 },
  middle: { mc: 2, p1: 28, p2: 35, p3: 23 },
  ring: { mc: 2, p1: 30, p2: 36, p3: 24 },
  pinky: { mc: 1, p1: 27, p2: 33, p3: 21, spread: 4 },
  thumb: { mc: [-17, 13, -15], p1: [1, 0, -1], p2: [0, 0, -5] },
};

const OPEN_POSE: HandPoseSpec = {
  wrist: [-2, 0, 1],
  index: { mc: 0, p1: 8, p2: 10, p3: 6, spread: 14 },
  middle: { mc: 0, p1: 8, p2: 10, p3: 6 },
  ring: { mc: 0, p1: 10, p2: 12, p3: 6 },
  pinky: { mc: 0, p1: 12, p2: 14, p3: 8, spread: 16 },
  thumb: { mc: [-16, 4, 0], p1: [0, 0, 0], p2: [0, 0, 0] },
};

const REST_POSE: HandPoseSpec = {
  wrist: [2, 0, -3],
  index: { mc: 0, p1: 22, p2: 26, p3: 16, spread: 4 },
  middle: { mc: 0, p1: 26, p2: 30, p3: 18 },
  ring: { mc: 0, p1: 28, p2: 32, p3: 18 },
  pinky: { mc: 0, p1: 30, p2: 32, p3: 20, spread: 4 },
  thumb: { mc: [-12, 4, -4], p1: [0, 0, 0], p2: [0, 0, -6] },
};

const BALANCE_POSE: HandPoseSpec = {
  wrist: [5, 1, -3],
  index: { mc: 0, p1: 14, p2: 18, p3: 10, spread: 8 },
  middle: { mc: 0, p1: 18, p2: 20, p3: 12 },
  ring: { mc: 0, p1: 20, p2: 22, p3: 12 },
  pinky: { mc: 0, p1: 22, p2: 24, p3: 14, spread: 10 },
  thumb: { mc: [-14, 2, 0], p1: [0, 0, 0], p2: [0, 0, 0] },
};

export interface HandHole {
  /** Direction from the ball centre toward the hole, in ball-local space. */
  dir: THREE.Vector3;
  radius: number;
}

type FingerName = 'thumb' | 'index' | 'middle' | 'ring' | 'pinky';
type TipJoint =
  | 'thumb-tip'
  | 'index-finger-tip'
  | 'middle-finger-tip'
  | 'ring-finger-tip'
  | 'pinky-finger-tip';

const FINGER_NAMES: FingerName[] = ['thumb', 'index', 'middle', 'ring', 'pinky'];
const TIP_JOINT: Record<FingerName, TipJoint> = {
  thumb: 'thumb-tip',
  index: 'index-finger-tip',
  middle: 'middle-finger-tip',
  ring: 'ring-finger-tip',
  pinky: 'pinky-finger-tip',
};

interface ArmChain {
  side: HandSide;
  sideSign: number;
  model: HandModel;
  /** Shoulder → upper-arm sleeve → elbow/cuff → forearm → wrist → palm/fingers. */
  shoulder: THREE.Group;
  elbow: THREE.Group;
  forearm: THREE.Group;
  wrist: THREE.Group;
  palm: THREE.Group;
  targetPosition: THREE.Vector3;
  targetQuaternion: THREE.Quaternion;
  bindWrist: THREE.Vector3;
  upperLength: number;
  forearmLength: number;
  debugGroup: THREE.Group;
  debugLine: THREE.LineSegments;
  debugJoints: THREE.Mesh[];
  poseLabel: string;
}

interface ArmCheck {
  finite: boolean;
  stretch: number;
  shoulderShift: number;
  endpointError: number;
  nearClearance: number;
}

function isFiniteVector(v: THREE.Vector3): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

function isFiniteQuaternion(q: THREE.Quaternion): boolean {
  return Number.isFinite(q.x) && Number.isFinite(q.y) &&
    Number.isFinite(q.z) && Number.isFinite(q.w);
}

/**
 * First-person bowler rig. The imported WebXR assets provide the palm and
 * articulated finger skeletons; this class supplies real shoulder, elbow,
 * forearm and wrist joints with fixed lengths and camera-relative anchors.
 */
export class PlayerHands {
  readonly root = new THREE.Group();
  readonly right: HandModel;
  readonly left: HandModel;
  readonly holes: HandHole[] = [];

  private readonly skinMat: THREE.MeshPhysicalMaterial;
  private readonly sleeveMat: THREE.MeshStandardMaterial;
  private readonly cuffMat: THREE.MeshStandardMaterial;
  private readonly knitTexture: THREE.CanvasTexture;
  private readonly rightArm: ArmChain;
  private readonly leftArm: ArmChain;
  private visible = true;
  private debugEnabled = false;
  private debugPanel: HTMLOutputElement | null = null;
  private lastCamera: THREE.PerspectiveCamera | null = null;
  private readonly tmpQ = new THREE.Quaternion();
  private readonly tmpRootQ = new THREE.Quaternion();
  private readonly tmpInvRootQ = new THREE.Quaternion();
  private readonly tmpHandQ = new THREE.Quaternion();

  constructor() {
    const scenes = getHandScenes();
    this.knitTexture = this.makeKnitTexture();
    this.skinMat = new THREE.MeshPhysicalMaterial({
      color: 0xc99574,
      roughness: 0.58,
      metalness: 0,
      clearcoat: 0.025,
      clearcoatRoughness: 0.72,
      sheen: 0.14,
      sheenColor: new THREE.Color(0x98644f),
      sheenRoughness: 0.82,
    });
    this.sleeveMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.knitTexture,
      roughness: 0.96,
      metalness: 0,
    });
    this.cuffMat = new THREE.MeshStandardMaterial({
      color: 0x394a40,
      map: this.knitTexture,
      roughness: 0.99,
      metalness: 0,
    });

    this.right = new HandModel(scenes.right, 'right', this.skinMat);
    this.left = new HandModel(scenes.left, 'left', this.skinMat);
    this.right.root.name = 'palm-right-webxr';
    this.left.root.name = 'palm-left-webxr';
    this.right.applyPose(GRIP_POSE);
    this.left.applyPose(SUPPORT_GRIP_POSE);
    this.computeHoles();

    this.rightArm = this.createArmChain(this.right, 'right', 0.47, 0.46);
    this.leftArm = this.createArmChain(this.left, 'left', 0.47, 0.46);
    this.root.add(this.rightArm.shoulder, this.leftArm.shoulder);
    this.root.add(this.rightArm.debugGroup, this.leftArm.debugGroup);
    this.setVisible(false);
  }

  private makeKnitTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 96;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to create the sleeve knit texture.');

    ctx.fillStyle = '#394d41';
    ctx.fillRect(0, 0, 96, 96);
    for (let x = -96; x < 192; x += 5) {
      ctx.strokeStyle = 'rgba(205, 218, 201, 0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + 20, 96);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(9, 19, 14, 0.18)';
      ctx.beginPath();
      ctx.moveTo(x + 2, 0);
      ctx.lineTo(x + 22, 96);
      ctx.stroke();
    }
    for (let y = 2; y < 96; y += 4) {
      ctx.strokeStyle = 'rgba(7, 15, 11, 0.10)';
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(96, y);
      ctx.stroke();
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(2.5, 2.2);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    return texture;
  }

  private makeLathe(
    length: number,
    profile: ReadonlyArray<readonly [number, number]>,
    radialSegments = 24,
  ): THREE.LatheGeometry {
    return new THREE.LatheGeometry(
      profile.map(([radius, fraction]) => new THREE.Vector2(radius, fraction * length)),
      radialSegments,
    );
  }

  private createArmChain(
    model: HandModel,
    side: HandSide,
    upperLength: number,
    forearmLength: number,
  ): ArmChain {
    const sideSign = side === 'right' ? 1 : -1;
    const shoulder = new THREE.Group();
    shoulder.name = `upper-arm-${side}`;

    // Both sleeve ends taper to a closed cap; the shoulder cap stays outside
    // the viewport while the sleeve travels naturally toward the elbow.
    const sleeve = new THREE.Mesh(
      this.makeLathe(upperLength, [
        [0, 0],
        [0.075, 0.012],
        [0.086, 0.08],
        [0.084, 0.34],
        [0.076, 0.78],
        [0.069, 0.97],
        [0, 1],
      ]),
      this.sleeveMat,
    );
    sleeve.name = `tapered-knit-sleeve-${side}`;
    sleeve.castShadow = false;
    sleeve.receiveShadow = false;
    sleeve.frustumCulled = false;
    shoulder.add(sleeve);

    const elbow = new THREE.Group();
    elbow.name = `elbow-cuff-joint-${side}`;
    elbow.position.y = upperLength;
    shoulder.add(elbow);

    const forearm = new THREE.Group();
    forearm.name = `forearm-${side}`;
    elbow.add(forearm);

    // The WebXR hand mesh already contains the wrist: its wrist-weighted
    // vertices extend only about 22 mm above the wrist pivot. Overlapping it
    // by 75 mm buries the palm and makes the whole arm read as one tube.
    // Keep the overlap inside that real wrist envelope and taper to a narrower
    // 28 mm radius at the pivot, so the hand emerges from a natural wrist.
    const wristBlend = 0.024;
    const forearmLengthWithBlend = forearmLength + wristBlend;
    const wristFraction = forearmLength / forearmLengthWithBlend;
    const forearmMesh = new THREE.Mesh(
      this.makeLathe(forearmLengthWithBlend, [
        [0, 0],
        [0.052, 0.03],
        [0.060, 0.14],
        [0.058, 0.34],
        [0.052, 0.56],
        [0.046, 0.72],
        [0.039, 0.84],
        [0.033, 0.91],
        [0.028, wristFraction],
        [0.024, (forearmLength + 0.007) / forearmLengthWithBlend],
        [0.014, (forearmLength + 0.016) / forearmLengthWithBlend],
        [0, 1],
      ]),
      this.skinMat,
    );
    forearmMesh.name = `anatomical-forearm-${side}`;
    forearmMesh.castShadow = false;
    forearmMesh.receiveShadow = false;
    forearmMesh.frustumCulled = false;
    forearm.add(forearmMesh);

    const cuff = new THREE.Mesh(
      new THREE.CylinderGeometry(0.073, 0.068, 0.074, 24, 1, false),
      this.cuffMat,
    );
    cuff.name = `knit-elbow-cuff-${side}`;
    cuff.position.y = 0.035;
    cuff.frustumCulled = false;
    elbow.add(cuff);
    for (let i = 0; i < 4; i++) {
      const ribGeo = new THREE.TorusGeometry(0.069 + i * 0.0005, 0.0022, 6, 24);
      ribGeo.rotateX(Math.PI / 2);
      const rib = new THREE.Mesh(ribGeo, this.cuffMat);
      rib.position.y = 0.009 + i * 0.017;
      rib.frustumCulled = false;
      elbow.add(rib);
    }

    const wrist = new THREE.Group();
    wrist.name = `wrist-${side}`;
    wrist.position.y = forearmLength;
    forearm.add(wrist);

    const palm = new THREE.Group();
    palm.name = `palm-anchor-${side}`;
    const bindWrist = model.getBindPosition('wrist', new THREE.Vector3());
    palm.position.copy(bindWrist).negate();
    wrist.add(palm);
    palm.add(model.root);

    const debugGroup = new THREE.Group();
    debugGroup.name = `arm-debug-${side}`;
    debugGroup.visible = false;
    const positionArray = new Float32Array(14 * 3);
    const debugGeometry = new THREE.BufferGeometry();
    debugGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(positionArray, 3).setUsage(THREE.DynamicDrawUsage),
    );
    const debugLine = new THREE.LineSegments(
      debugGeometry,
      new THREE.LineBasicMaterial({
        color: side === 'right' ? 0x58e0b0 : 0xffc56b,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
      }),
    );
    debugLine.frustumCulled = false;
    debugGroup.add(debugLine);

    const jointMat = new THREE.MeshBasicMaterial({
      color: side === 'right' ? 0x58e0b0 : 0xffc56b,
      depthTest: false,
    });
    const debugJoints = Array.from({ length: 3 }, (_, index) => {
      const node = new THREE.Mesh(
        new THREE.SphereGeometry(index === 1 ? 0.024 : 0.018, 10, 8),
        jointMat,
      );
      node.name = `debug-${side}-joint-${index}`;
      node.frustumCulled = false;
      debugGroup.add(node);
      return node;
    });

    return {
      side,
      sideSign,
      model,
      shoulder,
      elbow,
      forearm,
      wrist,
      palm,
      targetPosition: new THREE.Vector3(),
      targetQuaternion: new THREE.Quaternion(),
      bindWrist,
      upperLength,
      forearmLength,
      debugGroup,
      debugLine,
      debugJoints,
      poseLabel: 'idle/support',
    };
  }

  private computeHoles(): void {
    this.holes.length = 0;
    const defs: Array<{ joint: 'thumb-tip' | 'middle-finger-tip' | 'ring-finger-tip'; radius: number }> = [
      { joint: 'thumb-tip', radius: 0.0105 },
      { joint: 'middle-finger-tip', radius: 0.0088 },
      { joint: 'ring-finger-tip', radius: 0.0088 },
    ];
    for (const def of defs) {
      const tip = this.right.jointLocal(def.joint, new THREE.Vector3());
      this.holes.push({ dir: tip.sub(RIGHT_BALL_CENTER).normalize(), radius: def.radius });
    }
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.root.visible = visible;
  }

  /** Toggle skeleton lines plus NaN, segment-length and near-plane checks (F8). */
  toggleDebug(force?: boolean): void {
    this.debugEnabled = force ?? !this.debugEnabled;
    this.rightArm.debugGroup.visible = this.debugEnabled;
    this.leftArm.debugGroup.visible = this.debugEnabled;
    if (!this.debugEnabled) {
      if (this.debugPanel) this.debugPanel.hidden = true;
      return;
    }
    this.ensureDebugPanel();
    if (this.debugPanel) {
      this.debugPanel.hidden = false;
      this.debugPanel.textContent = 'HAND RIG CHECK · waiting for first-person pose…';
    }
    if (this.lastCamera) this.updateArmRig(this.lastCamera);
  }

  private ensureDebugPanel(): void {
    if (this.debugPanel) return;
    const panel = document.createElement('output');
    panel.setAttribute('aria-live', 'polite');
    panel.setAttribute('aria-label', 'First-person hand rig bounds diagnostics');
    panel.style.cssText = [
      'position:fixed',
      'left:12px',
      'top:12px',
      'z-index:10000',
      'display:block',
      'max-width:min(480px,calc(100vw - 24px))',
      'padding:10px 12px',
      'border:1px solid rgba(119,210,177,.52)',
      'border-radius:8px',
      'background:rgba(5,16,12,.88)',
      'color:#d9f2e5',
      'font:11px/1.55 ui-monospace,SFMono-Regular,monospace',
      'white-space:pre-wrap',
      'pointer-events:none',
      'backdrop-filter:blur(8px)',
    ].join(';');
    panel.hidden = true;
    document.body.appendChild(panel);
    this.debugPanel = panel;
  }

  /** Camera-relative shoulder anchors and fixed-length two-bone IK. */
  updateArmRig(camera: THREE.PerspectiveCamera): void {
    this.lastCamera = camera;
    camera.updateWorldMatrix(true, false);
    this.root.updateWorldMatrix(true, false);
    camera.getWorldQuaternion(this.tmpQ);
    this.root.getWorldQuaternion(this.tmpRootQ);
    this.tmpInvRootQ.copy(this.tmpRootQ).invert();

    const cameraRight = new THREE.Vector3(1, 0, 0).applyQuaternion(this.tmpQ);
    const cameraUp = new THREE.Vector3(0, 1, 0).applyQuaternion(this.tmpQ);
    this.solveArm(this.rightArm, camera, cameraRight, cameraUp);
    this.solveArm(this.leftArm, camera, cameraRight, cameraUp);

    this.root.updateMatrixWorld(true);
    if (this.debugEnabled) this.updateDebugReadout(camera);
  }

  private solveArm(
    arm: ArmChain,
    camera: THREE.PerspectiveCamera,
    cameraRight: THREE.Vector3,
    cameraUp: THREE.Vector3,
  ): void {
    // This anchor is outside the lower/side viewport edge, not in front of
    // the near plane. The sleeve therefore enters cleanly without a cut end.
    const shoulderWorld = camera.localToWorld(
      new THREE.Vector3(arm.sideSign * 0.49, -0.70, -0.24),
    );
    const shoulderAnchor = this.root.worldToLocal(shoulderWorld);
    const wristWorld = arm.targetPosition.clone().add(
      arm.bindWrist.clone().applyQuaternion(arm.targetQuaternion),
    );
    const wristTarget = this.root.worldToLocal(wristWorld);
    const bendHint = cameraRight.clone().multiplyScalar(arm.sideSign)
      .addScaledVector(cameraUp, 0.22)
      .applyQuaternion(this.tmpInvRootQ);

    const solution = solveTwoBoneArm(
      shoulderAnchor,
      wristTarget,
      arm.upperLength,
      arm.forearmLength,
      bendHint,
    );

    const upperDirection = solution.elbow.clone().sub(solution.shoulder).normalize();
    const forearmDirection = solution.wrist.clone().sub(solution.elbow).normalize();
    const upperQuaternion = new THREE.Quaternion().setFromUnitVectors(ARM_UP, upperDirection);
    const forearmQuaternion = new THREE.Quaternion().setFromUnitVectors(ARM_UP, forearmDirection);
    const handQuaternionLocal = this.tmpHandQ.copy(this.tmpInvRootQ)
      .multiply(arm.targetQuaternion)
      .normalize();

    arm.shoulder.position.copy(solution.shoulder);
    arm.shoulder.quaternion.copy(upperQuaternion);
    arm.elbow.position.set(0, arm.upperLength, 0);
    arm.elbow.quaternion.copy(upperQuaternion).invert().multiply(forearmQuaternion);
    arm.forearm.position.set(0, 0, 0);
    arm.forearm.quaternion.identity();
    arm.wrist.position.set(0, arm.forearmLength, 0);
    arm.wrist.quaternion.copy(forearmQuaternion).invert().multiply(handQuaternionLocal);
    arm.palm.position.copy(arm.bindWrist).negate();
  }

  private checkArm(arm: ArmChain, camera: THREE.PerspectiveCamera): ArmCheck {
    this.root.updateMatrixWorld(true);
    const shoulder = arm.shoulder.getWorldPosition(new THREE.Vector3());
    const elbow = arm.elbow.getWorldPosition(new THREE.Vector3());
    const wrist = arm.wrist.getWorldPosition(new THREE.Vector3());
    const handRoot = arm.model.root.getWorldPosition(new THREE.Vector3());
    const actualUpper = shoulder.distanceTo(elbow);
    const actualForearm = elbow.distanceTo(wrist);
    const stretch = Math.max(
      actualUpper / arm.upperLength,
      arm.upperLength / Math.max(actualUpper, 1e-8),
      actualForearm / arm.forearmLength,
      arm.forearmLength / Math.max(actualForearm, 1e-8),
    );
    let finite = [
      arm.targetPosition.x, arm.targetPosition.y, arm.targetPosition.z,
      arm.targetQuaternion.x, arm.targetQuaternion.y, arm.targetQuaternion.z, arm.targetQuaternion.w,
      ...shoulder.toArray(), ...elbow.toArray(), ...wrist.toArray(), ...handRoot.toArray(),
      actualUpper, actualForearm, stretch,
    ].every(Number.isFinite);

    let nearClearance = Number.POSITIVE_INFINITY;
    const testPoint = (point: THREE.Vector3, radius: number): void => {
      const inCamera = point.clone();
      camera.worldToLocal(inCamera);
      const clearance = -inCamera.z - radius - camera.near;
      nearClearance = Math.min(nearClearance, clearance);
      if (!isFiniteVector(inCamera) || !Number.isFinite(clearance)) finite = false;
    };

    testPoint(shoulder, 0.088);
    testPoint(elbow, 0.074);
    testPoint(wrist, 0.038);
    testPoint(handRoot, 0.07);
    for (const finger of FINGER_NAMES) {
      const local = arm.model.jointLocal(TIP_JOINT[finger], new THREE.Vector3());
      testPoint(arm.model.root.localToWorld(local), 0.014);
    }

    const endpointError = handRoot.distanceTo(arm.targetPosition);
    finite = finite && Number.isFinite(endpointError);
    const shoulderAnchorWorld = camera.localToWorld(
      new THREE.Vector3(arm.sideSign * 0.49, -0.70, -0.24),
    );
    const shoulderShift = shoulder.distanceTo(shoulderAnchorWorld);
    return { finite, stretch, shoulderShift, endpointError, nearClearance };
  }

  private updateDebugReadout(camera: THREE.PerspectiveCamera): void {
    const right = this.checkArm(this.rightArm, camera);
    const left = this.checkArm(this.leftArm, camera);
    const checks = [right, left];
    const okay = checks.every((c) =>
      c.finite && c.stretch <= 1.025 && c.endpointError <= 0.004 &&
      c.nearClearance >= 0.02 && c.shoulderShift <= 0.25,
    );
    const line = (name: string, label: string, c: ArmCheck): string =>
      `${name} · ${label} · ${c.finite && c.stretch <= 1.025 && c.endpointError <= 0.004 && c.nearClearance >= 0.02 && c.shoulderShift <= 0.25 ? 'PASS' : 'CHECK'}
  segment ratio ${c.stretch.toFixed(3)}× · shoulder slide ${(c.shoulderShift * 100).toFixed(1)}cm
  near-plane margin ${(c.nearClearance * 100).toFixed(1)}cm · wrist error ${(c.endpointError * 100).toFixed(2)}cm`;
    if (this.debugPanel) {
      this.debugPanel.textContent = [
        `HAND RIG CHECK · ${okay ? 'ALL CLEAR' : 'CHECK POSE'} · F8 to hide`,
        line('RIGHT', this.rightArm.poseLabel, right),
        line('LEFT', this.leftArm.poseLabel, left),
      ].join('\n');
      this.debugPanel.style.borderColor = okay
        ? 'rgba(119,210,177,.52)'
        : 'rgba(255,151,111,.75)';
    }
    this.updateDebugLines(this.rightArm);
    this.updateDebugLines(this.leftArm);
  }

  private updateDebugLines(arm: ArmChain): void {
    const shoulder = arm.shoulder.getWorldPosition(new THREE.Vector3());
    const elbow = arm.elbow.getWorldPosition(new THREE.Vector3());
    const wrist = arm.wrist.getWorldPosition(new THREE.Vector3());
    const segments: Array<[THREE.Vector3, THREE.Vector3]> = [
      [shoulder, elbow],
      [elbow, wrist],
    ];
    for (const finger of FINGER_NAMES) {
      const tip = arm.model.root.localToWorld(
        arm.model.jointLocal(TIP_JOINT[finger], new THREE.Vector3()),
      );
      segments.push([wrist, tip]);
    }

    const positions = segments.flatMap(([a, b]) => [
      this.root.worldToLocal(a.clone()),
      this.root.worldToLocal(b.clone()),
    ]);
    const attribute = arm.debugLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    const array = attribute.array as Float32Array;
    let offset = 0;
    for (const point of positions) {
      array[offset++] = point.x;
      array[offset++] = point.y;
      array[offset++] = point.z;
    }
    attribute.needsUpdate = true;

    const joints = [shoulder, elbow, wrist];
    for (let i = 0; i < joints.length; i++) {
      arm.debugJoints[i].position.copy(this.root.worldToLocal(joints[i].clone()));
    }
  }

  /** Right hand gripping the ball; fingertips are calibrated to the hole wells. */
  setRightHeld(ballPos: THREE.Vector3, ballQuat: THREE.Quaternion, openness = 0): void {
    this.setTarget(
      this.rightArm,
      ballPos.clone().sub(RIGHT_BALL_CENTER.clone().applyQuaternion(ballQuat)),
      ballQuat,
      openness > 0.04 ? 'release/follow' : 'held/aim/hook',
    );
    const blend = THREE.MathUtils.clamp(openness, 0, 1);
    this.right.applyPose(blend > 0 ? blendPoseSpec(GRIP_POSE, OPEN_POSE, blend) : GRIP_POSE);
  }

  /** Left palm and heel cradle the lower-front/side of the ball. */
  setLeftHeld(ballPos: THREE.Vector3, ballQuat: THREE.Quaternion, blend = 0): void {
    const quaternion = ballQuat.clone().multiply(LEFT_HAND_ROLL);
    this.setTarget(
      this.leftArm,
      ballPos.clone().sub(LEFT_BALL_CENTER.clone().applyQuaternion(quaternion)),
      quaternion,
      'idle/support',
    );
    const amount = THREE.MathUtils.clamp(blend, 0, 1);
    this.left.applyPose(
      amount > 0 ? blendPoseSpec(SUPPORT_GRIP_POSE, BALANCE_POSE, amount) : SUPPORT_GRIP_POSE,
    );
  }

  getLeftHeldTransform(
    ballPos: THREE.Vector3,
    ballQuat: THREE.Quaternion,
    outPos: THREE.Vector3,
    outQuat: THREE.Quaternion,
  ): void {
    outQuat.copy(ballQuat).multiply(LEFT_HAND_ROLL);
    outPos.copy(LEFT_BALL_CENTER).applyQuaternion(outQuat).sub(ballPos).multiplyScalar(-1);
  }

  /** Place the left hand directly, blending between support and balance. */
  setLeftPose(position: THREE.Vector3, quaternion: THREE.Quaternion, blend: number): void {
    const amount = THREE.MathUtils.clamp(blend, 0, 1);
    this.setTarget(
      this.leftArm,
      position,
      quaternion,
      amount > 0.65 ? 'balance/release' : 'support/aim',
    );
    if (amount <= 0.001) this.left.applyPose(SUPPORT_GRIP_POSE);
    else if (amount >= 0.999) this.left.applyPose(BALANCE_POSE);
    else this.left.applyPose(blendPoseSpec(SUPPORT_GRIP_POSE, BALANCE_POSE, amount));
  }

  setRightFree(position: THREE.Vector3, quaternion: THREE.Quaternion, openness: number): void {
    this.setTarget(this.rightArm, position, quaternion, 'return/reach');
    this.right.applyPose(blendPoseSpec(GRIP_POSE, OPEN_POSE, THREE.MathUtils.clamp(openness, 0, 1)));
  }

  setLeftFree(
    position: THREE.Vector3,
    quaternion: THREE.Quaternion,
    style: 'balance' | 'rest' | 'balance-to-rest' = 'balance',
    blend = 1,
  ): void {
    this.setTarget(this.leftArm, position, quaternion, style === 'rest' ? 'rest' : 'balance/release');
    if (style === 'rest') this.left.applyPose(REST_POSE);
    else this.left.applyPose(
      blendPoseSpec(SUPPORT_GRIP_POSE, BALANCE_POSE, THREE.MathUtils.clamp(blend, 0, 1)),
    );
  }

  private setTarget(
    arm: ArmChain,
    position: THREE.Vector3,
    quaternion: THREE.Quaternion,
    label: string,
  ): void {
    if (!isFiniteVector(position) || !isFiniteQuaternion(quaternion)) {
      console.warn(`Hearth Lanes: ignored non-finite ${arm.side} hand transform.`);
      return;
    }
    arm.targetPosition.copy(position);
    arm.targetQuaternion.copy(quaternion).normalize();
    arm.poseLabel = label;
  }

  setSideVisible(side: HandSide, visible: boolean): void {
    (side === 'right' ? this.rightArm.shoulder : this.leftArm.shoulder).visible = visible;
  }

  getTipWorld(side: HandSide, finger: FingerName): THREE.Vector3 {
    const arm = side === 'right' ? this.rightArm : this.leftArm;
    this.root.updateMatrixWorld(true);
    return arm.model.root.localToWorld(
      arm.model.jointLocal(TIP_JOINT[finger], new THREE.Vector3()),
    );
  }

  setRightRest(position: THREE.Vector3, quaternion: THREE.Quaternion): void {
    this.setTarget(this.rightArm, position, quaternion, 'rest');
    this.right.applyPose(REST_POSE);
  }

  setLeftRest(position: THREE.Vector3, quaternion: THREE.Quaternion): void {
    this.setTarget(this.leftArm, position, quaternion, 'rest');
    this.left.applyPose(REST_POSE);
  }

  dispose(): void {
    this.root.traverse((object) => {
      if ((object as THREE.Mesh).geometry) (object as THREE.Mesh).geometry.dispose();
      if ((object as THREE.LineSegments).isLineSegments) {
        const line = object as THREE.LineSegments;
        line.geometry.dispose();
        (line.material as THREE.Material).dispose();
      }
    });
    this.skinMat.dispose();
    this.sleeveMat.dispose();
    this.cuffMat.dispose();
    this.knitTexture.dispose();
    this.debugPanel?.remove();
    this.debugPanel = null;
  }
}

let preloadPromise: Promise<void> | null = null;

/** Fetch the hand glTF assets once during boot. */
export function preloadHands(): Promise<void> {
  if (!preloadPromise) {
    const base = import.meta.env.BASE_URL || '/';
    preloadPromise = loadHandScenes({
      left: `${base}hands/left.glb`,
      right: `${base}hands/right.glb`,
    }).then(() => undefined);
  }
  return preloadPromise;
}

export { getHandScenes };

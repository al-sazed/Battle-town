import * as THREE from 'three';
import {
  HandModel,
  blendPoseSpec,
  getHandScenes,
  loadHandScenes,
  type HandPoseSpec,
  type HandSide,
} from './HandRig';

/**
 * The first-person bowler's two rigged hands and forearms.
 *
 * Hand meshes are the MIT-licensed generic WebXR hands (see
 * public/hands/LICENSE-webxr-input-profiles.md). The raw hands stop at the
 * wrist, so soft skin forearms + rolled flannel sleeves are built here and
 * parented to each wrist bone.
 */

export const RIGHT_BALL_CENTER = new THREE.Vector3(-0.1, -0.05, 0.004);
/**
 * Left hand cradling the ball from below-left, fingers spread across the near
 * face. The transform was solved from the rig's bind joints: the palm sits
 * against the ball's lower-left surface and the forearm enters from below-left
 * toward the bowler, mirroring how a two-handed address really looks.
 */
export const LEFT_BALL_CENTER = new THREE.Vector3(0.015, -0.07, 0.06);
const LEFT_HAND_ROLL = new THREE.Quaternion(0.6791, -0.4654, 0.4882, -0.2897).normalize();

/** Right hand in the ball: thumb + middle + ring sit in the holes, index and pinky wrap. */
const GRIP_POSE: HandPoseSpec = {
  index: { mc: 3, p1: 25, p2: 32, p3: 21, spread: 6 },
  middle: { mc: 5, p1: 29, p2: 37, p3: 24 },
  ring: { mc: 5, p1: 31, p2: 39, p3: 25 },
  pinky: { mc: 3, p1: 30, p2: 36, p3: 23, spread: 8 },
  thumb: { mc: [-15, 9, -13], p1: [0, 0, 0], p2: [0, 0, -8] },
};

/** The support hand cups the lower hemisphere instead of mirroring the hole grip. */
const SUPPORT_GRIP_POSE: HandPoseSpec = {
  index: { mc: 2, p1: 27, p2: 34, p3: 21, spread: 4 },
  middle: { mc: 3, p1: 31, p2: 38, p3: 24 },
  ring: { mc: 3, p1: 31, p2: 38, p3: 24 },
  pinky: { mc: 2, p1: 28, p2: 34, p3: 22, spread: 5 },
  thumb: { mc: [-17, 11, -12], p1: [0, 0, 0], p2: [0, 0, -5] },
};

/** Released hand: fingers relax open and fan out. */
const OPEN_POSE: HandPoseSpec = {
  index: { mc: 0, p1: 8, p2: 10, p3: 6, spread: 14 },
  middle: { mc: 0, p1: 8, p2: 10, p3: 6 },
  ring: { mc: 0, p1: 10, p2: 12, p3: 6 },
  pinky: { mc: 0, p1: 12, p2: 14, p3: 8, spread: 16 },
  thumb: { mc: [-16, 4, 0], p1: [0, 0, 0], p2: [0, 0, 0] },
};

/** Relaxed hand hanging at the side. */
const REST_POSE: HandPoseSpec = {
  index: { mc: 0, p1: 22, p2: 26, p3: 16, spread: 4 },
  middle: { mc: 0, p1: 26, p2: 30, p3: 18 },
  ring: { mc: 0, p1: 28, p2: 32, p3: 18 },
  pinky: { mc: 0, p1: 30, p2: 32, p3: 20, spread: 4 },
  thumb: { mc: [-12, 4, -4], p1: [0, 0, 0], p2: [0, 0, -6] },
};

/** Arm loosely extended for balance while the right hand swings. */
const BALANCE_POSE: HandPoseSpec = {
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

export class PlayerHands {
  readonly root = new THREE.Group();
  readonly right: HandModel;
  readonly left: HandModel;
  readonly holes: HandHole[] = [];

  private readonly skinMat: THREE.MeshStandardMaterial;
  private readonly sleeveMat: THREE.MeshStandardMaterial;
  private readonly cuffMat: THREE.MeshStandardMaterial;
  private visible = true;
  private readonly tmpVec = new THREE.Vector3();

  constructor() {
    const scenes = getHandScenes();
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
      color: 0x354a3d,
      roughness: 0.95,
      metalness: 0,
    });
    this.cuffMat = new THREE.MeshStandardMaterial({
      color: 0xd6c096,
      roughness: 0.9,
      metalness: 0,
    });

    this.right = new HandModel(scenes.right, 'right', this.skinMat);
    this.left = new HandModel(scenes.left, 'left', this.skinMat);
    this.right.root.name = 'player-hand-right';
    this.left.root.name = 'player-hand-left';
    this.root.add(this.right.root, this.left.root);
    this.attachForearm(this.right, 'right');
    this.attachForearm(this.left, 'left');

    this.right.applyPose(GRIP_POSE);
    this.computeHoles();
    this.left.applyPose(SUPPORT_GRIP_POSE);
    this.setVisible(false);
  }

  /** The forearm and rolled sleeve are parented to the wrist bone so they follow every pose. */
  private attachForearm(model: HandModel, side: HandSide): void {
    const wrist = model.getBone('wrist');
    const wristX = side === 'right' ? 0.039 : -0.037;
    const wristZ = 0.009;
    const holder = new THREE.Group();
    holder.name = `forearm-${side}`;
    // Undo the wrist's bind transform so meshes inside live in canonical model space.
    const invBind = model.getBindMatrix('wrist').clone().invert();
    holder.matrixAutoUpdate = false;
    holder.matrix.copy(invBind);
    wrist.add(holder);

    // A lathed forearm profile: slim at the wrist, swelling into the muscle
    // belly, then disappearing into the rolled cuff. Low segment counts keep
    // this cheap on integrated GPUs.
    const profile: Array<[number, number]> = [
      [0.0, 0.02],
      [0.0285, 0.025],
      [0.0315, 0.05],
      [0.035, 0.115],
      [0.044, 0.2],
      [0.0505, 0.29],
      [0.048, 0.365],
      [0.03, 0.375],
    ];
    const skinGeo = new THREE.LatheGeometry(
      profile.map(([r, y]) => new THREE.Vector2(r, y)),
      16,
    );
    const skin = new THREE.Mesh(skinGeo, this.skinMat);
    skin.position.set(wristX * 0.9, 0.02, wristZ);
    skin.rotation.z = side === 'right' ? 0.045 : -0.045;

    const cuffGeo = new THREE.CylinderGeometry(0.061, 0.0575, 0.085, 16, 1);
    const cuff = new THREE.Mesh(cuffGeo, this.cuffMat);
    cuff.position.set(wristX * 0.86, 0.39, wristZ);
    cuff.rotation.z = skin.rotation.z;

    const rollGeo = new THREE.TorusGeometry(0.059, 0.012, 8, 16);
    rollGeo.rotateX(Math.PI / 2);
    const roll = new THREE.Mesh(rollGeo, this.cuffMat);
    roll.position.set(wristX * 0.85, 0.425, wristZ);
    roll.rotation.z = skin.rotation.z;

    // The sleeve continues beyond the camera's visible frustum. The cylinder
    // stays capped, so there is no exposed hollow/open end when the arm moves.
    const sleeveGeo = new THREE.CylinderGeometry(0.09, 0.061, 2.8, 24, 6, false);
    const sleeve = new THREE.Mesh(sleeveGeo, this.sleeveMat);
    sleeve.position.set(wristX * 0.76, 1.83, wristZ);
    sleeve.rotation.z = skin.rotation.z;

    for (const mesh of [skin, cuff, roll, sleeve]) {
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = false;
      holder.add(mesh);
    }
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
      const dir = tip.sub(RIGHT_BALL_CENTER).normalize();
      this.holes.push({ dir, radius: def.radius });
    }
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.root.visible = visible;
  }

  /** Right hand gripping the ball; hand transform is derived from the ball. */
  setRightHeld(ballPos: THREE.Vector3, ballQuat: THREE.Quaternion, openness = 0): void {
    this.right.root.quaternion.copy(ballQuat);
    this.tmpVec.copy(RIGHT_BALL_CENTER).applyQuaternion(ballQuat);
    this.right.root.position.copy(ballPos).sub(this.tmpVec);
    if (openness > 0) {
      this.right.applyPose(blendPoseSpec(GRIP_POSE, OPEN_POSE, openness));
    } else {
      this.right.applyPose(GRIP_POSE);
    }
  }

  /** Left hand cradling the underside of the ball at address. */
  setLeftHeld(ballPos: THREE.Vector3, ballQuat: THREE.Quaternion, blend = 0): void {
    this.left.root.quaternion.copy(ballQuat).multiply(LEFT_HAND_ROLL);
    this.tmpVec.copy(LEFT_BALL_CENTER).applyQuaternion(this.left.root.quaternion);
    this.left.root.position.copy(ballPos).sub(this.tmpVec);
    this.left.applyPose(
      blend > 0 ? blendPoseSpec(SUPPORT_GRIP_POSE, BALANCE_POSE, blend) : SUPPORT_GRIP_POSE,
    );
  }

  /** World transform the left hand would have while cradling the ball. */
  getLeftHeldTransform(
    ballPos: THREE.Vector3,
    ballQuat: THREE.Quaternion,
    outPos: THREE.Vector3,
    outQuat: THREE.Quaternion,
  ): void {
    outQuat.copy(ballQuat).multiply(LEFT_HAND_ROLL);
    outPos.copy(LEFT_BALL_CENTER).applyQuaternion(outQuat).sub(ballPos).multiplyScalar(-1);
  }

  /** Place the left hand directly, blending between the ball grip (0) and balance pose (1). */
  setLeftPose(position: THREE.Vector3, quaternion: THREE.Quaternion, blend: number): void {
    this.left.root.position.copy(position);
    this.left.root.quaternion.copy(quaternion);
    const b = Math.max(0, Math.min(1, blend));
    if (b <= 0.001) this.left.applyPose(SUPPORT_GRIP_POSE);
    else if (b >= 0.999) this.left.applyPose(BALANCE_POSE);
    else this.left.applyPose(blendPoseSpec(SUPPORT_GRIP_POSE, BALANCE_POSE, b));
  }

  /** Free right hand: takes an explicit world transform and blends from grip to open. */
  setRightFree(
    position: THREE.Vector3,
    quaternion: THREE.Quaternion,
    openness: number,
  ): void {
    this.right.root.position.copy(position);
    this.right.root.quaternion.copy(quaternion);
    this.right.applyPose(blendPoseSpec(GRIP_POSE, OPEN_POSE, openness));
  }

  /** Free left hand: blends from cradle pose toward relaxed balance. */
  setLeftFree(
    position: THREE.Vector3,
    quaternion: THREE.Quaternion,
    style: 'balance' | 'rest' | 'balance-to-rest' = 'balance',
    blend = 1,
  ): void {
    this.left.root.position.copy(position);
    this.left.root.quaternion.copy(quaternion);
    if (style === 'rest') {
      this.left.applyPose(REST_POSE);
    } else {
      this.left.applyPose(blendPoseSpec(SUPPORT_GRIP_POSE, BALANCE_POSE, blend));
    }
  }

  /** Hide one side while its arm is behind the camera or out of view. */
  setSideVisible(side: HandSide, visible: boolean): void {
    (side === 'right' ? this.right.root : this.left.root).visible = visible;
  }

  /** Visible fingertips in world space (diagnostics and tests). */
  getTipWorld(side: HandSide, finger: 'thumb' | 'index' | 'middle' | 'ring' | 'pinky'): THREE.Vector3 {
    const model = side === 'right' ? this.right : this.left;
    const joint = `${finger}-${finger === 'thumb' ? 'tip' : 'finger-tip'}` as
      | 'thumb-tip'
      | 'index-finger-tip'
      | 'middle-finger-tip'
      | 'ring-finger-tip'
      | 'pinky-finger-tip';
    const local = model.jointLocal(joint, new THREE.Vector3());
    this.root.updateMatrixWorld(true);
    return model.root.localToWorld(local);
  }

  /** Drive a neutral, relaxed pose for the right hand (used during ball return). */
  setRightRest(position: THREE.Vector3, quaternion: THREE.Quaternion): void {
    this.right.root.position.copy(position);
    this.right.root.quaternion.copy(quaternion);
    this.right.applyPose(REST_POSE);
  }

  setLeftRest(position: THREE.Vector3, quaternion: THREE.Quaternion): void {
    this.left.root.position.copy(position);
    this.left.root.quaternion.copy(quaternion);
    this.left.applyPose(REST_POSE);
  }

  dispose(): void {
    this.root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
    });
    this.skinMat.dispose();
    this.sleeveMat.dispose();
    this.cuffMat.dispose();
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

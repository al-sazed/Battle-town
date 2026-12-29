import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * Rigged hand + forearm support for Hearth Lanes.
 *
 * The hand meshes are the MIT-licensed generic WebXR hands from
 * immersive-web/webxr-input-profiles. They ship as skinned glTF with 25 joints
 * but a flat joint hierarchy (each joint is a sibling), so this module runs its
 * own forward kinematics over the real bind pose and drives every joint's
 * transform directly. Fingers therefore curl, wrap and release with a proper
 * skeleton instead of moving rigid mesh parts around.
 */

export type HandSide = 'left' | 'right';
export type FingerName = 'thumb' | 'index' | 'middle' | 'ring' | 'pinky';

/** Angles are in degrees. Positive curl bends a finger toward the palm. */
export interface FingerPose {
  mc?: number;
  p1?: number;
  p2?: number;
  p3?: number;
  /** Positive spreads the finger away from the middle finger. */
  spread?: number;
}

export interface ThumbPose {
  mc?: [number, number, number];
  p1?: [number, number, number];
  p2?: [number, number, number];
}

/** A hand pose in canonical (right-hand) model axes: +Y up the arm, -Y toward fingertips, palm faces -X. */
export interface HandPoseSpec {
  wrist?: [number, number, number];
  index?: FingerPose;
  middle?: FingerPose;
  ring?: FingerPose;
  pinky?: FingerPose;
  thumb?: ThumbPose;
}

type JointName =
  | 'wrist'
  | 'thumb-metacarpal'
  | 'thumb-phalanx-proximal'
  | 'thumb-phalanx-distal'
  | 'thumb-tip'
  | 'index-finger-metacarpal'
  | 'index-finger-phalanx-proximal'
  | 'index-finger-phalanx-intermediate'
  | 'index-finger-phalanx-distal'
  | 'index-finger-tip'
  | 'middle-finger-metacarpal'
  | 'middle-finger-phalanx-proximal'
  | 'middle-finger-phalanx-intermediate'
  | 'middle-finger-phalanx-distal'
  | 'middle-finger-tip'
  | 'ring-finger-metacarpal'
  | 'ring-finger-phalanx-proximal'
  | 'ring-finger-phalanx-intermediate'
  | 'ring-finger-phalanx-distal'
  | 'ring-finger-tip'
  | 'pinky-finger-metacarpal'
  | 'pinky-finger-phalanx-proximal'
  | 'pinky-finger-phalanx-intermediate'
  | 'pinky-finger-phalanx-distal'
  | 'pinky-finger-tip';

const FINGERS: Array<Exclude<FingerName, 'thumb'>> = ['index', 'middle', 'ring', 'pinky'];

const THUMB_CHAIN: JointName[] = [
  'thumb-metacarpal',
  'thumb-phalanx-proximal',
  'thumb-phalanx-distal',
  'thumb-tip',
];

interface JointInfo {
  name: JointName;
  bone: THREE.Bone;
  parent: JointName | null;
  bind: THREE.Matrix4;
  bindQuat: THREE.Quaternion;
  /** Parent-bind inverse times this joint's bind, for non-root joints. */
  rel: THREE.Matrix4;
  /** Set to true when this joint has a pose delta of its own. */
  driven: boolean;
}

const JOINT_NAMES: JointName[] = [
  'wrist',
  ...THUMB_CHAIN,
  ...FINGERS.flatMap((f) => [
    `${f}-finger-metacarpal` as JointName,
    `${f}-finger-phalanx-proximal` as JointName,
    `${f}-finger-phalanx-intermediate` as JointName,
    `${f}-finger-phalanx-distal` as JointName,
    `${f}-finger-tip` as JointName,
  ]),
];

function parentOf(name: JointName): JointName | null {
  if (name === 'wrist') return null;
  if (name === 'thumb-tip') return 'thumb-phalanx-distal';
  if (name === 'thumb-phalanx-distal') return 'thumb-phalanx-proximal';
  if (name === 'thumb-phalanx-proximal') return 'thumb-metacarpal';
  if (name === 'thumb-metacarpal') return 'wrist';
  if (name.endsWith('-metacarpal')) return 'wrist';
  if (name.endsWith('-phalanx-proximal')) return name.replace('-phalanx-proximal', '-metacarpal') as JointName;
  if (name.endsWith('-phalanx-intermediate')) return name.replace('-phalanx-intermediate', '-phalanx-proximal') as JointName;
  if (name.endsWith('-phalanx-distal')) return name.replace('-phalanx-distal', '-phalanx-intermediate') as JointName;
  return name.replace('-tip', '-phalanx-distal') as JointName;
}

const _m1 = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();

function axisAngleQuat(x: number, y: number, z: number, degrees: number, out: THREE.Quaternion): THREE.Quaternion {
  const len = Math.hypot(x, y, z);
  if (len === 0 || degrees === 0) return out.identity();
  const rad = THREE.MathUtils.degToRad(degrees) * 0.5;
  const s = Math.sin(rad) / len;
  return out.set(x * s, y * s, z * s, Math.cos(rad));
}

/**
 * Compile a pose spec into canonical-space rotation quaternions per driven
 * joint. Mirrors the rotations for the left hand (reflection across X maps a
 * rotation quaternion (x, y, z, w) to (x, -y, -z, w)).
 */
function compilePose(spec: HandPoseSpec, side: HandSide, out: Map<JointName, THREE.Quaternion>): void {
  out.clear();
  const put = (joint: JointName, q: THREE.Quaternion) => {
    if (side === 'left') q.set(q.x, -q.y, -q.z, q.w);
    out.set(joint, q.clone());
  };

  if (spec.wrist) {
    const [rx, ry, rz] = spec.wrist;
    const q = new THREE.Quaternion()
      .multiply(axisAngleQuat(1, 0, 0, rx, _q1))
      .multiply(axisAngleQuat(0, 1, 0, ry, _q2))
      .multiply(axisAngleQuat(0, 0, 1, rz, _q1));
    put('wrist', q);
  }

  for (const finger of FINGERS) {
    const fp = spec[finger];
    if (!fp) continue;
    // Spread: modest rotation about the palm normal axis, outward from the middle finger.
    const spread = fp.spread ?? 0;
    const spreadSign = finger === 'index' ? 1 : finger === 'pinky' ? -1 : finger === 'ring' ? -0.35 : 0;
    const mc = new THREE.Quaternion();
    if (spread !== 0) mc.multiply(axisAngleQuat(1, 0, 0, spread * spreadSign, _q1));
    if (fp.mc) mc.multiply(axisAngleQuat(0, 0, 1, -(fp.mc ?? 0), _q2));
    if (spread !== 0 || fp.mc) put(`${finger}-finger-metacarpal`, mc);
    if (fp.p1) put(`${finger}-finger-phalanx-proximal`, axisAngleQuat(0, 0, 1, -fp.p1, _q1));
    if (fp.p2) put(`${finger}-finger-phalanx-intermediate`, axisAngleQuat(0, 0, 1, -fp.p2, _q1));
    if (fp.p3) put(`${finger}-finger-phalanx-distal`, axisAngleQuat(0, 0, 1, -fp.p3, _q1));
  }

  const tp = spec.thumb;
  if (tp) {
    const build = (euler: [number, number, number] | undefined): THREE.Quaternion | null => {
      if (!euler) return null;
      const [rx, ry, rz] = euler;
      if (rx === 0 && ry === 0 && rz === 0) return null;
      return new THREE.Quaternion()
        .multiply(axisAngleQuat(1, 0, 0, rx, _q1))
        .multiply(axisAngleQuat(0, 1, 0, ry, _q2))
        .multiply(axisAngleQuat(0, 0, 1, rz, _q1));
    };
    const mc = build(tp.mc);
    if (mc) put('thumb-metacarpal', mc);
    const p1 = build(tp.p1);
    if (p1) put('thumb-phalanx-proximal', p1);
    const p2 = build(tp.p2);
    if (p2) put('thumb-phalanx-distal', p2);
  }
}

/** Linear blend of two numeric pose specs (degrees). */
export function blendPoseSpec(a: HandPoseSpec, b: HandPoseSpec, t: number): HandPoseSpec {
  const k = Math.max(0, Math.min(1, t));
  const mix = (x: number | undefined, y: number | undefined, fallback = 0): number =>
    (x ?? fallback) + ((y ?? fallback) - (x ?? fallback)) * k;
  const mix3 = (
    x: [number, number, number] | undefined,
    y: [number, number, number] | undefined,
  ): [number, number, number] => [
    mix(x?.[0], y?.[0]),
    mix(x?.[1], y?.[1]),
    mix(x?.[2], y?.[2]),
  ];
  const out: HandPoseSpec = {};
  if (a.wrist || b.wrist) out.wrist = mix3(a.wrist, b.wrist);
  for (const finger of FINGERS) {
    const fa = a[finger];
    const fb = b[finger];
    if (!fa && !fb) continue;
    out[finger] = {
      mc: mix(fa?.mc, fb?.mc),
      p1: mix(fa?.p1, fb?.p1),
      p2: mix(fa?.p2, fb?.p2),
      p3: mix(fa?.p3, fb?.p3),
      spread: mix(fa?.spread, fb?.spread),
    };
  }
  if (a.thumb || b.thumb) {
    out.thumb = {
      mc: mix3(a.thumb?.mc, b.thumb?.mc),
      p1: mix3(a.thumb?.p1, b.thumb?.p1),
      p2: mix3(a.thumb?.p2, b.thumb?.p2),
    };
  }
  return out;
}

export class HandModel {
  readonly root: THREE.Group;
  private readonly joints: JointInfo[];
  private readonly jointByName = new Map<JointName, JointInfo>();
  private readonly compiled = new Map<JointName, THREE.Quaternion>();
  private readonly posed = new Map<JointName, THREE.Matrix4>();

  constructor(gltfScene: THREE.Object3D, readonly side: HandSide, material: THREE.Material) {
    this.root = new THREE.Group();
    this.root.name = `hand-${side}`;
    // Keep the glTF scene intact; it is re-parented with an identity transform.
    gltfScene.updateMatrixWorld(true);
    this.root.add(gltfScene);

    const bones = new Map<string, THREE.Bone>();
    gltfScene.traverse((obj) => {
      if ((obj as THREE.Bone).isBone) {
        bones.set(obj.name, obj as THREE.Bone);
      }
      const mesh = obj as THREE.SkinnedMesh;
      if (mesh.isSkinnedMesh) {
        mesh.material = material;
        mesh.frustumCulled = false;
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        // Render after opaque world geometry; helps avoid sorting pops.
        mesh.renderOrder = 1;
      }
    });

    this.joints = JOINT_NAMES.map((name) => {
      const bone = bones.get(name);
      if (!bone) throw new Error(`Hand rig is missing joint "${name}" (${side}).`);
      // Bind world transform relative to the glTF root (which sits at identity).
      const bind = bone.matrixWorld.clone();
      const bindQuat = new THREE.Quaternion().setFromRotationMatrix(bind);
      const parent = parentOf(name);
      const info: JointInfo = {
        name,
        bone,
        parent,
        bind,
        bindQuat,
        rel: new THREE.Matrix4(),
        driven: name === 'wrist' || !name.endsWith('-tip'),
      };
      return info;
    });
    for (const info of this.joints) {
      this.jointByName.set(info.name, info);
      if (info.parent) {
        const parent = this.jointByName.get(info.parent);
        if (!parent) throw new Error(`Hand rig joint order problem at ${info.name}.`);
        info.rel.copy(parent.bind).invert().multiply(info.bind);
      }
    }
    // Children must inherit the skeleton transforms we write directly.
    for (const info of this.joints) {
      info.bone.matrixAutoUpdate = true;
    }
    this.applyPose({});
  }

  /** Bind-pose world position of a joint, in the hand model's local space. */
  getBindPosition(joint: JointName, out = new THREE.Vector3()): THREE.Vector3 {
    const info = this.jointByName.get(joint);
    if (!info) throw new Error(`Unknown joint ${joint}`);
    return out.setFromMatrixPosition(info.bind);
  }

  getJointPosition(joint: JointName, out = new THREE.Vector3()): THREE.Vector3 {
    const info = this.jointByName.get(joint);
    if (!info) throw new Error(`Unknown joint ${joint}`);
    out.setFromMatrixPosition(info.bone.matrixWorld);
    // Convert back into hand-root local space.
    return this.root.worldToLocal(out);
  }

  applyPose(spec: HandPoseSpec): void {
    compilePose(spec, this.side, this.compiled);
    const roots: JointInfo[] = [];
    this.posed.clear();
    for (const info of this.joints) {
      const target = this.posed.get(info.name) ?? new THREE.Matrix4();
      let deltaLocal: THREE.Quaternion | null = null;
      const deltaCanonical = this.compiled.get(info.name);
      if (deltaCanonical) {
        // R_local = Q_bind^-1 * delta * Q_bind
        deltaLocal = _q1.copy(info.bindQuat).invert().multiply(deltaCanonical).multiply(info.bindQuat);
      }
      if (!info.parent) {
        target.copy(info.bind);
        if (deltaLocal) {
          _m1.makeRotationFromQuaternion(deltaLocal);
          target.multiply(_m1);
        }
        roots.push(info);
      } else {
        const parentPosed = this.posed.get(info.parent);
        if (!parentPosed) throw new Error(`Parent ${info.parent} not posed before ${info.name}.`);
        target.multiplyMatrices(parentPosed, info.rel);
        if (deltaLocal) {
          _m1.makeRotationFromQuaternion(deltaLocal);
          target.multiply(_m1);
        }
      }
      this.posed.set(info.name, target);
      const e = target.elements;
      info.bone.position.set(e[12], e[13], e[14]);
      _m2.copy(target);
      _q2.setFromRotationMatrix(_m2);
      info.bone.quaternion.copy(_q2);
      info.bone.scale.set(1, 1, 1);
    }
    // Touch roots so tree-shakers do not drop the reference; all joints are driven.
    void roots;
  }

  getBone(name: JointName): THREE.Bone {
    const info = this.jointByName.get(name);
    if (!info) throw new Error(`Unknown joint ${name}`);
    return info.bone;
  }

  getBindMatrix(name: JointName): THREE.Matrix4 {
    const info = this.jointByName.get(name);
    if (!info) throw new Error(`Unknown joint ${name}`);
    return info.bind;
  }

  /** Joint position in the hand model's local (bind) space for the current pose. */
  jointLocal(joint: JointName, out = new THREE.Vector3()): THREE.Vector3 {
    const m = this.posed.get(joint);
    if (!m) throw new Error(`Joint ${joint} not posed.`);
    return out.setFromMatrixPosition(m);
  }
}

export interface HandRigFiles {
  left: string;
  right: string;
}

let cachedScenes: { left: THREE.Object3D; right: THREE.Object3D } | null = null;

export async function loadHandScenes(files: HandRigFiles): Promise<{ left: THREE.Object3D; right: THREE.Object3D }> {
  const loader = new GLTFLoader();
  const [left, right] = await Promise.all([loader.loadAsync(files.left), loader.loadAsync(files.right)]);
  cachedScenes = { left: left.scene, right: right.scene };
  return cachedScenes;
}

/** Scenes fetched during boot; PlayerHands constructs after this resolves. */
export function getHandScenes(): { left: THREE.Object3D; right: THREE.Object3D } {
  if (!cachedScenes) throw new Error('Hand assets have not finished loading.');
  return cachedScenes;
}

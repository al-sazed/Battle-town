import * as THREE from 'three';
import { BALL, BUMPER, LANE, LANE_SPAN, PIN, PIN_HOMES, RELEASE, SWING } from '../game/constants';
import type { PinSnapshot } from '../physics/BowlingPhysics';
import { predictTrajectory } from '../physics/BowlingPhysics';
import { PlayerHands, RIGHT_BALL_CENTER } from './PlayerHands';
import {
  makeApproachWoodTexture,
  makeBallTexture,
  makeGlowTexture,
  makeLaneWoodTexture,
  makeLanePlaqueTexture,
  makePanelingTexture,
  makePosterTexture,
  makeShadowTexture,
  makeSignTexture,
  makeWindowTexture,
} from './textures';

export type Quality = 'low' | 'medium' | 'high';

export interface CameraPose {
  pos: THREE.Vector3;
  target: THREE.Vector3;
  fov: number;
}

interface PinVisual {
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  active: boolean;
  fallen: boolean;
  standing: boolean;
}

const ROOM_HALF = 4.55;
const WALL_Z_BACK = -17.05;
const WALL_Z_FRONT = 5.9;
const CEILING_Y = 4.65;
const PIN_Y = PIN.com;

/** Ball-return station (world metres) shared by decor, glance camera and return animation. */
export const RETURN = {
  x: 2.71,
  centerZ: 1.2,
  length: 2.3,
  troughY: 0.655,
  emergeZ: 0.34,
  pickupZ: 1.3,
  spareZ: [1.82, 2.04, 2.26],
} as const;

/** Faster pinsetter and return beats keep the next delivery moving. */
export const SWEEP_DURATION = 1.38;
export const RETURN_DURATION = 0.9;

/** How far the pin table lifts standing pins clear of the sweeping rake. */
export const PIN_LIFT_HEIGHT = 0.42;
/** Ball release arm path key points in world space. */
const HOLD_POS = new THREE.Vector3(0.21, 1.3, 1.6);
const BACK_POS = new THREE.Vector3(0.27, 1.37, 1.8);
const REL_POS = new THREE.Vector3(0.06, 0.142, 0.96);
const FOLLOW_POS = new THREE.Vector3(0.02, 0.56, 0.62);
const LEFT_BALANCE_POS = new THREE.Vector3(-0.36, 0.92, 1.52);
const RIGHT_REST_POS = new THREE.Vector3(0.34, 0.92, 1.58);

/**
 * The whole visible alley: geometry, procedural materials, lights, camera
 * rig, pin/ball instancing and lightweight playfield helpers.
 *
 * Rendering is deliberately separate from physics and rules. The scene is
 * only asked to draw when something actually changes.
 */
export class AlleyScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;

  private width = 1;
  private height = 1;
  private compact = false;
  private quality: Quality = 'medium';
  private adaptiveScale = 1;
  private dpr = 1;

  // Camera rig
  private readonly camPos = new THREE.Vector3();
  private readonly camTarget = new THREE.Vector3();
  private camFov = 36;
  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredTarget = new THREE.Vector3();
  private desiredFov = 36;
  private camSnap = true;
  private camStiffness = 4.4;

  // Shared geometry / materials
  private readonly unitBox = new THREE.BoxGeometry(1, 1, 1);
  private readonly tempObj = new THREE.Object3D();

  // Lights
  private hemi!: THREE.HemisphereLight;
  private keyLight!: THREE.DirectionalLight;
  private pointA!: THREE.PointLight;
  private pointB!: THREE.PointLight;
  private pointC!: THREE.PointLight;
  private pinSpot!: THREE.SpotLight;
  private glowSprites: THREE.Sprite[] = [];

  // Textures needing anisotropy
  private worldTextures: THREE.Texture[] = [];

  // Dynamic visuals
  private pinMesh!: THREE.InstancedMesh;
  private pinShadows!: THREE.InstancedMesh;
  private pinBlobMat!: THREE.MeshBasicMaterial;
  private pinShadowTex!: THREE.CanvasTexture;
  private ballGroup!: THREE.Group;
  private ballBlob!: THREE.Mesh;
  private ballBlobMat!: THREE.MeshBasicMaterial;

  // Helpers
  private aimGroup!: THREE.Group;
  private aimStrips: THREE.Mesh[] = [];
  private aimRing!: THREE.Mesh;
  private aimChevrons: THREE.Mesh[] = [];
  private aimRingMat!: THREE.MeshBasicMaterial;
  private aimStripMat!: THREE.MeshBasicMaterial;
  private sweeper!: THREE.Group;
  private sweepBarMat!: THREE.MeshStandardMaterial;
  private pinTable!: THREE.Group;
  private ghostMesh!: THREE.InstancedMesh;
  private pinLifts = new Float32Array(PIN.count * LANE_SPAN.count);
  private sweepMode: 'full' | 'keep' = 'full';
  private railsGroup!: THREE.Group;
  private railsEnabled = true;
  private decorGroup!: THREE.Group;
  private lowDetailGroup!: THREE.Group;

  private pinSnapshots: PinVisual[] = [];

  // First-person player
  private hands!: PlayerHands;
  private firstPerson = false;
  /** Active lane index (0 = left, 1 = centre, 2 = right). */
  private laneIndex = 1;
  private idleTime = 0;
  private swayEnergy = 0;
  private impactEnergy = 0;
  private impactTime = 0;
  /** Ball centre while held in the rigged hand (world space). */
  private readonly heldPos = new THREE.Vector3().copy(HOLD_POS);
  private readonly heldQuat = new THREE.Quaternion();
  private swingAim = 0;
  private swingActive = false;
  private followActive = false;
  private followTime = 0;
  private followReleaseT: number = SWING.releaseT;
  private abortActive = false;
  private abortTime = 0;
  private readonly abortPos = new THREE.Vector3();
  private readonly abortQuat = new THREE.Quaternion();
  private readonly returnPos = new THREE.Vector3();
  private readonly returnQuat = new THREE.Quaternion();
  private readonly rigBaseQuat = new THREE.Quaternion();
  private readonly leftBalanceQuat = new THREE.Quaternion();
  private readonly rightRestQuat = new THREE.Quaternion();

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      stencil: false,
      powerPreference: 'high-performance',
    });
    this.dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.enabled = false;
    this.renderer.setClearColor(0x07110d, 1);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x07110d);
    this.scene.fog = new THREE.FogExp2(0x0a1611, 0.015);

    this.camera = new THREE.PerspectiveCamera(36, 1, 0.08, 70);
    this.camPos.set(-2.7, 2.7, 4.3);
    this.camTarget.set(-2.2, 0.5, -10.5);

    // Canonical hand axes: +X out of the back of the right hand, +Y up the
    // forearm, +Z toward the pinky. Map that so the right palm rests on top of
    // the ball, fingers point down-lane and the thumb sits toward the body's left.
    this.rigBaseQuat.setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(
        new THREE.Vector3(0, 1, 0),
        new THREE.Vector3(0, 0, 1),
        new THREE.Vector3(1, 0, 0),
      ),
    );
    this.leftBalanceQuat
      .copy(this.rigBaseQuat)
      .premultiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.25, 0.35, -0.85)));
    this.rightRestQuat
      .copy(this.rigBaseQuat)
      .premultiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0.25, -0.2, -0.35)));

    this.buildLights();
    this.buildRoom();
    this.buildLanes();
    this.buildPinSetter();
    this.buildPendants();
    this.buildDecor();
    this.buildPins();
    this.hands = new PlayerHands();
    this.scene.add(this.hands.root);
    this.buildBall();
    this.buildAimHelpers();
    this.buildSweeper();
    this.buildPinTable();

    this.applyResolution();
    this.applyQualityState();
  }

  // ===========================================================================
  // Public scene API
  // ===========================================================================

  resize(width: number, height: number): void {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.applyResolution();
  }

  setCompact(compact: boolean): void {
    this.compact = compact;
  }

  setQuality(quality: Quality): void {
    if (this.quality === quality) return;
    this.quality = quality;
    this.applyQualityState();
    this.applyResolution();
    this.markMaterialsForShadowChange();
  }

  /** Adaptive resolution scale in [0.62, 1]. Returns true if it changed. */
  setAdaptiveScale(scale: number): boolean {
    const next = Math.max(0.62, Math.min(1, scale));
    if (Math.abs(next - this.adaptiveScale) < 0.005) return false;
    this.adaptiveScale = next;
    this.applyResolution();
    return true;
  }

  getQuality(): Quality {
    return this.quality;
  }

  getRenderPixelRatio(): number {
    return this.renderer.getPixelRatio();
  }

  private qualityCap(): number {
    if (this.quality === 'low') return 0.86;
    if (this.quality === 'medium') return 1.2;
    return 1.75;
  }

  private applyResolution(): void {
    const ratio = Math.max(0.55, Math.min(this.dpr, this.qualityCap()) * this.adaptiveScale);
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(this.width, this.height, false);
  }

  private applyQualityState(): void {
    const high = this.quality === 'high';
    const low = this.quality === 'low';

    this.renderer.shadowMap.enabled = high;
    this.pinSpot.castShadow = high;
    if (high) {
      this.pinSpot.shadow.mapSize.set(1024, 1024);
      this.pinSpot.shadow.camera.near = 1.2;
      this.pinSpot.shadow.camera.far = 15;
      this.pinSpot.shadow.bias = -0.0007;
      this.pinSpot.shadow.normalBias = 0.018;
      this.pinSpot.shadow.radius = 2;
    }

    // Low drops the two outer accent lights and all glow sprites.
    this.pointA.visible = !low;
    this.pointC.visible = !low;
    this.pointB.visible = true;
    this.pinSpot.visible = true;
    this.keyLight.visible = true;
    for (const sprite of this.glowSprites) sprite.visible = !low;
    this.lowDetailGroup.visible = !low;

    // Blob shadows back up the real shadow map on high, and carry the
    // contact shading alone on low/medium.
    this.pinBlobMat.opacity = high ? 0.26 : low ? 0.58 : 0.5;
    this.ballBlobMat.opacity = high ? 0.32 : 0.55;

    const anisotropy =
      this.quality === 'high'
        ? Math.min(8, this.renderer.capabilities.getMaxAnisotropy())
        : this.quality === 'medium'
          ? Math.min(2, this.renderer.capabilities.getMaxAnisotropy())
          : 1;
    for (const tex of this.worldTextures) {
      tex.anisotropy = anisotropy;
      tex.needsUpdate = true;
    }
  }

  private markMaterialsForShadowChange(): void {
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        if (mat && (mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
          mat.needsUpdate = true;
        }
      }
    });
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  // ===========================================================================
  // Camera rig
  // ===========================================================================

  getMenuPose(): CameraPose {
    if (this.compact) {
      return {
        pos: new THREE.Vector3(-0.55, 2.55, 4.75),
        target: new THREE.Vector3(0.22, 0.52, -10.0),
        fov: 42,
      };
    }
    return {
      pos: new THREE.Vector3(-2.72, 2.74, 4.28),
      target: new THREE.Vector3(-2.22, 0.5, -10.4),
      fov: 36.5,
    };
  }

  getAimPose(aim: number): CameraPose {
    const cx = LANE_SPAN.centerX(this.laneIndex);
    if (this.firstPerson) {
      return {
        pos: new THREE.Vector3(cx + aim * 0.16, 1.54, 2.52),
        target: new THREE.Vector3(cx + aim * 0.5, -0.42, -8.8),
        fov: this.compact ? 49 : 46,
      };
    }
    if (this.compact) {
      return {
        pos: new THREE.Vector3(cx + aim * 0.22, 2.46, 4.62),
        target: new THREE.Vector3(cx + aim * 0.8, 0.03, -9.2),
        fov: 37,
      };
    }
    return {
      pos: new THREE.Vector3(cx + aim * 0.32, 2.3, 4.6),
      target: new THREE.Vector3(cx + aim * 0.8, 0.12, -10.0),
      fov: 34,
    };
  }

  getFollowPose(aim: number, progress: number): CameraPose {
    const cx = LANE_SPAN.centerX(this.laneIndex);
    if (this.firstPerson) {
      const t = smoothstep(clamp01(progress));
      return {
        pos: new THREE.Vector3(cx + aim * 0.13, 1.52 - 0.04 * t, 2.14 - 0.14 * t),
        target: new THREE.Vector3(cx + aim * 0.46, 0.05, -9.4),
        fov: this.compact ? 50 : 47,
      };
    }
    const aimPose = this.getAimPose(aim);
    const end = this.compact
      ? {
          pos: new THREE.Vector3(cx + aim * 0.26, 2.05, -7.75),
          target: new THREE.Vector3(cx + aim * 0.82, 0.46, -13.8),
          fov: 38,
        }
      : {
          pos: new THREE.Vector3(cx + aim * 0.34, 1.92, -8.1),
          target: new THREE.Vector3(cx + aim * 0.82, 0.48, -14.15),
          fov: 36,
        };
    const t = smoothstep(clamp01(progress));
    return {
      pos: aimPose.pos.lerp(end.pos, t),
      target: aimPose.target.lerp(end.target, t),
      fov: aimPose.fov + (end.fov - aimPose.fov) * t,
    };
  }

  /** Camera pose that watches the pinsetter work at the active lane. */
  getSweepPose(): CameraPose {
    const cx = LANE_SPAN.centerX(this.laneIndex);
    if (this.compact) {
      return {
        pos: new THREE.Vector3(cx + 0.02, 1.72, -6.5),
        target: new THREE.Vector3(cx, 0.5, -13.95),
        fov: 39,
      };
    }
    return {
      pos: new THREE.Vector3(cx + 0.02, 1.62, -7.1),
      target: new THREE.Vector3(cx, 0.48, -13.95),
      fov: 34,
    };
  }

  /** Camera pose that glances right toward the separate ball-return cabinet. */
  getReturnPose(): CameraPose {
    const cx = LANE_SPAN.centerX(this.laneIndex);
    return {
      pos: new THREE.Vector3(cx + 0.02, 1.52, 2.38),
      target: new THREE.Vector3(RETURN.x - 0.08, 0.84, 0.86),
      fov: this.compact ? 50 : 46,
    };
  }

  // ---- First-person player rig -------------------------------------------

  /** Start or stop the first-person presentation (hands + eye-level camera). */
  setFirstPerson(on: boolean): void {
    this.firstPerson = on;
    this.swingActive = false;
    this.followActive = false;
    this.abortActive = false;
    this.swayEnergy = on ? 1 : 0;
    this.hands.setVisible(on);
    if (!on) {
      this.ballBlob.visible = true;
    }
  }

  /** Switch the active lane (0 = left, 1 = centre, 2 = right). */
  setActiveLane(index: number): void {
    this.laneIndex = Math.max(0, Math.min(LANE_SPAN.count - 1, index));
  }

  getLaneIndex(): number {
    return this.laneIndex;
  }

  /** Toggle the live first-person arm skeleton and bounds diagnostics. */
  toggleHandsDebug(): void {
    this.hands.toggleDebug();
    if (this.firstPerson) this.applyCamera();
  }

  /** Nudge the subtle breathing sway back awake after player input. */
  pulseSway(amount = 1): void {
    if (!this.firstPerson) return;
    this.swayEnergy = Math.max(this.swayEnergy, Math.min(1, amount));
  }

  /** A short, restrained camera impulse for a strong pin impact. */
  pulseImpact(strength = 1): void {
    this.impactEnergy = Math.max(this.impactEnergy, clamp01(strength));
    this.impactTime = 0;
  }

  /** Current held-ball transform (the last pre-release pose for a throw). */
  getHeldBall(outPos: THREE.Vector3, outQuat: THREE.Quaternion): void {
    outPos.copy(this.heldPos);
    outQuat.copy(this.heldQuat);
  }

  private sampleSwing(t: number, aim: number, outPos: THREE.Vector3, outQuat: THREE.Quaternion): void {
    const cx = LANE_SPAN.centerX(this.laneIndex);
    const shift = aim * RELEASE.aimShiftX;
    _vA.set(HOLD_POS.x + shift + cx, HOLD_POS.y, HOLD_POS.z);
    _vB.set(BACK_POS.x + shift + cx, BACK_POS.y, BACK_POS.z);
    _vC.set(REL_POS.x + shift + cx, REL_POS.y, REL_POS.z);
    _vD.set(FOLLOW_POS.x + shift + cx, FOLLOW_POS.y, FOLLOW_POS.z);
    let tilt = 0;
    if (t <= SWING.backEnd) {
      const s = easeInOut(clamp01(t / SWING.backEnd));
      outPos.lerpVectors(_vA, _vB, s);
      outPos.y += Math.sin(Math.PI * s) * 0.022;
      tilt = -0.26 * s;
    } else if (t <= SWING.topEnd) {
      outPos.copy(_vB);
      tilt = -0.28;
    } else if (t <= SWING.releaseT) {
      const u = (t - SWING.topEnd) / (SWING.releaseT - SWING.topEnd);
      const s = Math.pow(clamp01(u), 1.62);
      outPos.lerpVectors(_vB, _vC, s);
      // A little out-swing arc away from the hip.
      outPos.x += Math.sin(Math.PI * s) * 0.035;
      tilt = -0.28 + 0.86 * s;
    } else if (t <= SWING.followEnd) {
      const u = clamp01((t - SWING.releaseT) / (SWING.followEnd - SWING.releaseT));
      const s = 1 - Math.pow(1 - u, 2);
      outPos.lerpVectors(_vC, _vD, s);
      outPos.x += Math.sin(Math.PI * s) * 0.02;
      tilt = 0.58 - 0.5 * s;
    } else {
      outPos.copy(_vD);
      tilt = 0.08;
    }
    _qA.setFromAxisAngle(_axisX, tilt);
    outQuat.copy(_qA).multiply(this.rigBaseQuat);
  }

  private animateLeftSwingHand(t: number, aim: number): void {
    this.hands.getLeftHeldTransform(this.heldPos, this.heldQuat, _vE, _qB);
    const shift = aim * RELEASE.aimShiftX;
    const cx = LANE_SPAN.centerX(this.laneIndex);
    _vF.set(LEFT_BALANCE_POS.x + shift + cx, LEFT_BALANCE_POS.y, LEFT_BALANCE_POS.z);
    const blend = smoothstep(clamp01((t - SWING.topEnd) / 0.22));
    _vE.lerp(_vF, blend);
    _qB.slerp(this.leftBalanceQuat, blend);
    this.hands.setLeftPose(_vE, _qB, blend);
  }

  private placeHeldBall(pos: THREE.Vector3, quat: THREE.Quaternion): void {
    this.ballGroup.position.copy(pos);
    this.ballGroup.quaternion.copy(quat);
    this.ballGroup.visible = true;
    this.ballBlob.visible = false;
  }

  /** Put the ball and both hands at the address position. */
  holdAtAddress(aim: number, snapCamera = false): void {
    this.swingActive = false;
    this.followActive = false;
    this.abortActive = false;
    this.swingAim = aim;
    const cx = LANE_SPAN.centerX(this.laneIndex);
    const shift = aim * RELEASE.aimShiftX;
    this.heldPos.set(HOLD_POS.x + shift + cx, HOLD_POS.y, HOLD_POS.z);
    this.heldQuat.copy(this.rigBaseQuat);
    this.placeHeldBall(this.heldPos, this.heldQuat);
    this.hands.setRightHeld(this.heldPos, this.heldQuat, 0);
    this.hands.setLeftHeld(this.heldPos, this.heldQuat, 0);
    if (this.firstPerson) this.setDesiredCamera(this.getAimPose(aim), snapCamera, 5.2);
    this.pulseSway(1);
  }

  /** Begin a tactile swing at address. */
  startSwing(aim: number): void {
    this.swingAim = aim;
    this.swingActive = true;
    this.followActive = false;
    this.abortActive = false;
    this.setSwingTime(0, aim);
  }

  /** Pose the rig and eye camera for a point in the swing (seconds). */
  setSwingTime(t: number, aim: number): void {
    this.swingAim = aim;
    this.swingActive = true;
    this.sampleSwing(t, aim, this.heldPos, this.heldQuat);
    this.hands.setRightHeld(this.heldPos, this.heldQuat, 0);
    this.animateLeftSwingHand(t, aim);
    this.placeHeldBall(this.heldPos, this.heldQuat);

    // Eye camera: small rocking backswing, a step into the downswing, then the
    // gaze dips with the ball before opening back up to watch the lane.
    const base = this.getAimPose(aim);
    const basePitch = Math.atan2(base.pos.y - base.target.y, base.pos.z - base.target.z);
    let ez = base.pos.z;
    let ex = base.pos.x;
    let ey = base.pos.y;
    let pitch = basePitch;
    let fov = base.fov;
    if (t <= SWING.backEnd) {
      const s = easeInOut(clamp01(t / SWING.backEnd));
      ez += 0.07 * s;
      ex += 0.035 * s;
      ey += 0.005 * s;
      pitch += 0.03 * s;
      fov += 1.2 * s;
    } else if (t <= SWING.topEnd) {
      ez += 0.07;
      ex += 0.035;
      ey += 0.005;
      pitch += 0.03;
      fov += 1.2;
    } else if (t <= SWING.releaseT) {
      const u = clamp01((t - SWING.topEnd) / (SWING.releaseT - SWING.topEnd));
      const step = easeInOut(u);
      ez = base.pos.z + 0.07 - 0.44 * step;
      ex = base.pos.x + 0.035 * (1 - step) + 0.005 * step;
      ey = base.pos.y + 0.005 - 0.095 * step;
      if (u < 0.42) pitch = basePitch + 0.03 + 0.39 * easeInOut(u / 0.42);
      else if (u < 0.82) pitch = basePitch + 0.42 + 0.02 * Math.sin((Math.PI * (u - 0.42)) / 0.4);
      else pitch = basePitch + 0.42 - 0.32 * easeInOut((u - 0.82) / 0.18);
      fov += 1.2 * (1 - step) + 2.2 * Math.sin(Math.PI * u);
    } else {
      const u = clamp01((t - SWING.releaseT) / (SWING.followEnd - SWING.releaseT));
      const e = 1 - Math.pow(1 - u, 2);
      ez = base.pos.z - 0.37 + 0.23 * e;
      ex = base.pos.x + 0.005;
      ey = base.pos.y - 0.09 + 0.06 * e;
      pitch = basePitch + 0.1 * (1 - e);
      fov += 1.5 * Math.sin(Math.PI * u);
    }
    _vA.set(ex, ey, ez);
    _vB.set(aim * 0.5, ey - Math.tan(pitch) * 10, ez - 10);
    this.setDesiredCamera({ pos: _vA.clone(), target: _vB.clone(), fov }, false, 9);
    this.swayEnergy = Math.max(this.swayEnergy, 0.35);
  }

  /** Let go of the ball: the hand carries on into a natural follow-through. */
  releaseSwing(aim: number, t: number): void {
    this.swingAim = aim;
    this.swingActive = false;
    this.followActive = true;
    this.followTime = 0;
    this.followReleaseT = t;
    this.pulseSway(0.6);
  }

  /** Abort a backswing before the release window and settle back at address. */
  abortSwing(): void {
    if (!this.swingActive) return;
    this.swingActive = false;
    this.abortActive = true;
    this.abortTime = 0;
    this.abortPos.copy(this.heldPos);
    this.abortQuat.copy(this.heldQuat);
  }

  /**
   * Ball-return animation. t in [0,1] over RETURN_DURATION:
   * 0.00–0.32 the ball rolls out of the portal to the return cradle;
   * 0.32–0.66 it travels through the hidden channel to the bowler-side pickup;
   * 0.66–0.82 both hands reach and close around the reachable ball;
   * 0.82–1.00 both hands lift it to the address position.
   */
  setReturn(t: number, aim: number): void {
    this.swingAim = aim;
    const cx = LANE_SPAN.centerX(this.laneIndex);
    const shift = aim * RELEASE.aimShiftX;
    const rollEnd = 0.32;
    const transferEnd = 0.66;
    const liftStart = 0.82;
    const cradleY = RETURN.troughY + BALL.radius + 0.012;

    // The ball first appears at the cabinet, then follows the hidden return
    // channel to a reachable pickup point. Hands never stretch across the
    // full distance to the ball-return cabinet.
    _vA.set(RETURN.x, cradleY, 0.16);
    _vB.set(RETURN.x, cradleY, RETURN.pickupZ);
    _vC.set(cx + 0.14 + shift, 0.91, 1.08);
    this.hands.setVisible(this.firstPerson && t >= transferEnd);

    if (t < rollEnd) {
      const u = clamp01(t / rollEnd);
      const eased = 1 - Math.pow(1 - u, 2.15);
      this.returnPos.lerpVectors(_vA, _vB, eased);
      const travel = (RETURN.pickupZ - 0.16) * eased;
      _qA.setFromAxisAngle(_axisX, travel / BALL.radius);
      this.returnQuat.copy(_qA).multiply(this.rigBaseQuat);
      this.placeHeldBall(this.returnPos, this.returnQuat);
      if (t > 0.12) this.setDesiredCamera(this.getReturnPose(), false, 5.4);
      this.pulseSway(0.4);
      return;
    }

    if (t < transferEnd) {
      const u = smoothstep(clamp01((t - rollEnd) / (transferEnd - rollEnd)));
      this.returnPos.lerpVectors(_vB, _vC, u);
      this.returnPos.y += Math.sin(Math.PI * u) * 0.055;
      _qA.setFromAxisAngle(_axisX, (RETURN.pickupZ - 0.16) / BALL.radius);
      _qB.copy(_qA).multiply(this.rigBaseQuat);
      this.heldQuat.slerpQuaternions(_qB, this.rigBaseQuat, u);
      this.placeHeldBall(this.returnPos, this.heldQuat);
      const trackingPose = this.getReturnPose();
      trackingPose.target.copy(this.returnPos);
      this.setDesiredCamera(trackingPose, false, 5.4);
      this.pulseSway(0.4);
      return;
    }

    const reach = smoothstep(clamp01((t - transferEnd) / (liftStart - transferEnd)));
    const rightRest = _vD.set(
      RIGHT_REST_POS.x + shift + cx,
      RIGHT_REST_POS.y,
      RIGHT_REST_POS.z,
    );
    _vE.copy(RIGHT_BALL_CENTER).applyQuaternion(this.rigBaseQuat);
    const rightOnBall = _vF.copy(_vC).sub(_vE);

    if (t < liftStart) {
      const rightHandPos = _vA.lerpVectors(rightRest, rightOnBall, reach);
      this.hands.setRightFree(rightHandPos, this.rigBaseQuat, 1 - reach);

      this.hands.getLeftHeldTransform(_vC, this.rigBaseQuat, _vE, _qB);
      const leftStart = _vD.set(
        LEFT_BALANCE_POS.x + shift + cx,
        LEFT_BALANCE_POS.y,
        LEFT_BALANCE_POS.z,
      );
      _vF.copy(leftStart).lerp(_vE, reach);
      this.hands.setLeftPose(_vF, _qB, 1 - reach);
      this.placeHeldBall(_vC, this.rigBaseQuat);
      const trackingPose = this.getReturnPose();
      trackingPose.target.copy(_vC);
      this.setDesiredCamera(trackingPose, false, 5.2);
      this.pulseSway(0.5);
      return;
    }

    // Once both hands reach the ball, drive them from the same transform.
    const lift = easeInOut(clamp01((t - liftStart) / (1 - liftStart)));
    _vD.set(HOLD_POS.x + shift + cx, HOLD_POS.y, HOLD_POS.z);
    this.heldPos.lerpVectors(_vC, _vD, lift);
    this.heldPos.y += Math.sin(Math.PI * lift) * 0.04;
    this.heldQuat.copy(this.rigBaseQuat);
    this.placeHeldBall(this.heldPos, this.heldQuat);

    this.hands.setRightHeld(this.heldPos, this.heldQuat, 0);
    this.hands.getLeftHeldTransform(this.heldPos, this.heldQuat, _vE, _qB);
    this.hands.setLeftPose(_vE, _qB, 0);
    this.setDesiredCamera(this.getAimPose(aim), false, 5.2);
    this.pulseSway(0.6);
  }

  /** Finish the return with the ball settled in the hands at address. */
  endReturn(aim: number): void {
    this.holdAtAddress(aim, false);
  }

  setDesiredCamera(pose: CameraPose, snap = false, stiffness = 4.4): void {
    this.desiredPos.copy(pose.pos);
    this.desiredTarget.copy(pose.target);
    this.desiredFov = pose.fov;
    this.camStiffness = stiffness;
    if (snap) {
      this.camPos.copy(this.desiredPos);
      this.camTarget.copy(this.desiredTarget);
      this.camFov = this.desiredFov;
      this.camSnap = true;
      this.applyCamera();
    }
  }

  /**
   * Advance the damped camera and first-person animation. Returns true while
   * anything is still moving so the render loop can sleep when idle.
   */
  updateCamera(dt: number): boolean {
    let active = this.firstPerson ? this.stepPlayer(dt) : false;
    this.impactTime += dt;
    this.impactEnergy = Math.max(0, this.impactEnergy - dt * 3.2);
    if (this.impactEnergy > 0.001) active = true;
    if (this.camSnap) {
      this.camSnap = false;
      this.applyCamera();
      return true;
    }
    const alpha = 1 - Math.exp(-this.camStiffness * Math.min(dt, 0.05));
    this.camPos.lerp(this.desiredPos, alpha);
    this.camTarget.lerp(this.desiredTarget, alpha);
    this.camFov += (this.desiredFov - this.camFov) * alpha;
    const moved =
      this.camPos.distanceToSquared(this.desiredPos) > 1e-6 ||
      this.camTarget.distanceToSquared(this.desiredTarget) > 1e-6 ||
      Math.abs(this.camFov - this.desiredFov) > 0.015;
    if (!moved) {
      this.camPos.copy(this.desiredPos);
      this.camTarget.copy(this.desiredTarget);
      this.camFov = this.desiredFov;
    }
    if (this.firstPerson && this.swayEnergy > 0.0005) active = true;
    this.applyCamera();
    return moved || active;
  }

  /** Advance breathing sway, follow-through and backswing-abort poses. */
  private stepPlayer(dt: number): boolean {
    const cx = LANE_SPAN.centerX(this.laneIndex);
    this.idleTime += dt;
    this.swayEnergy = Math.max(0, this.swayEnergy - dt * 0.34);
    let active = this.swayEnergy > 0.0005;
    if (this.swayEnergy <= 0.0005) this.swayEnergy = 0;

    if (this.followActive) {
      this.followTime += dt;
      const t = this.followReleaseT + this.followTime;
      const open = clamp01(this.followTime / 0.14);
      this.sampleSwing(t, this.swingAim, _vA, _qA);
      if (t < SWING.followEnd) {
        this.hands.setRightHeld(_vA, _qA, open);
        this.animateLeftSwingHand(t, this.swingAim);
      } else {
        const k = clamp01((t - SWING.followEnd) / 0.36);
        const s = smoothstep(k);
        _vB.set(RIGHT_REST_POS.x + this.swingAim * RELEASE.aimShiftX + cx, RIGHT_REST_POS.y, RIGHT_REST_POS.z);
        _vA.lerp(_vB, s);
        _qA.slerp(this.rightRestQuat, s);
        this.hands.setRightHeld(_vA, _qA, 1);
        _vC.set(LEFT_BALANCE_POS.x + this.swingAim * RELEASE.aimShiftX + cx, LEFT_BALANCE_POS.y, LEFT_BALANCE_POS.z);
        this.hands.setLeftPose(_vC, this.leftBalanceQuat, 1);
        if (k >= 1) {
          this.followActive = false;
          void this.hands.setRightRest(_vA, _qA);
        }
      }
      active = true;
    }

    if (this.abortActive) {
      this.abortTime += dt;
      const u = clamp01(this.abortTime / 0.26);
      const s = u * u * (3 - 2 * u);
      _vA.set(HOLD_POS.x + this.swingAim * RELEASE.aimShiftX + cx, HOLD_POS.y, HOLD_POS.z);
      this.heldPos.lerpVectors(this.abortPos, _vA, s);
      this.heldQuat.slerpQuaternions(this.abortQuat, this.rigBaseQuat, s);
      this.placeHeldBall(this.heldPos, this.heldQuat);
      this.hands.setRightHeld(this.heldPos, this.heldQuat, 0);
      this.hands.getLeftHeldTransform(this.heldPos, this.heldQuat, _vB, _qB);
      _vC.set(LEFT_BALANCE_POS.x + this.swingAim * RELEASE.aimShiftX + cx, LEFT_BALANCE_POS.y, LEFT_BALANCE_POS.z);
      _vB.lerp(_vC, 1 - s);
      _qB.slerp(this.leftBalanceQuat, 1 - s);
      this.hands.setLeftPose(_vB, _qB, 1 - s);
      if (u >= 1) this.abortActive = false;
      active = true;
    }
    return active;
  }

  private applyCamera(): void {
    this.camera.position.copy(this.camPos);
    _vA.copy(this.camTarget);
    if (this.firstPerson && this.swayEnergy > 0) {
      // Very small breathing / weight-shift sway, in metres and radians-scale
      // target offsets. It fades out after a few idle seconds so the scene can
      // stop drawing when untouched.
      const e = this.swayEnergy;
      const t = this.idleTime;
      this.camera.position.x += Math.sin(t * 0.82) * 0.0045 * e + Math.sin(t * 0.31) * 0.003 * e;
      this.camera.position.y += Math.sin(t * 1.22) * 0.0038 * e;
      _vA.x += Math.sin(t * 0.47 + 0.6) * 0.016 * e;
      _vA.y += Math.sin(t * 1.02 + 0.3) * 0.012 * e;
    }
    if (this.impactEnergy > 0.001) {
      const energy = this.impactEnergy;
      const t = this.impactTime;
      this.camera.position.x += Math.sin(t * 52) * 0.0065 * energy;
      this.camera.position.y += Math.sin(t * 67) * 0.004 * energy;
      _vA.x += Math.sin(t * 41 + 0.7) * 0.0045 * energy;
    }
    this.camera.lookAt(_vA);
    if (Math.abs(this.camera.fov - this.camFov) > 0.001) {
      this.camera.fov = this.camFov;
      this.camera.updateProjectionMatrix();
    }
    this.camera.updateMatrixWorld(true);
    if (this.firstPerson) this.hands.updateArmRig(this.camera);
  }

  // ===========================================================================
  // Materials & mesh helpers
  // ===========================================================================

  private box(
    w: number,
    h: number,
    d: number,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
    opts: { cast?: boolean; receive?: boolean } = {},
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(this.unitBox, material);
    mesh.scale.set(w, h, d);
    mesh.position.set(x, y, z);
    mesh.castShadow = opts.cast ?? false;
    mesh.receiveShadow = opts.receive ?? true;
    return mesh;
  }

  private std(params: THREE.MeshStandardMaterialParameters): THREE.MeshStandardMaterial {
    return new THREE.MeshStandardMaterial(params);
  }

  // ===========================================================================
  // Lighting
  // ===========================================================================

  private buildLights(): void {
    this.hemi = new THREE.HemisphereLight(0xffe4bf, 0x1a2a21, 0.62);
    this.scene.add(this.hemi);

    this.keyLight = new THREE.DirectionalLight(0xffd3a0, 1.18);
    this.keyLight.position.set(2.4, 5.8, 2.6);
    this.keyLight.target.position.set(-0.4, 0, -8.0);
    this.scene.add(this.keyLight, this.keyLight.target);

    this.pointA = new THREE.PointLight(0xffb266, 15, 9.5, 2);
    this.pointA.position.set(0, 3.0, 1.35);
    this.scene.add(this.pointA);

    this.pointB = new THREE.PointLight(0xffb266, 26, 12, 2);
    this.pointB.position.set(0, 3.0, -4.4);
    this.scene.add(this.pointB);

    this.pointC = new THREE.PointLight(0xffb266, 24, 11.5, 2);
    this.pointC.position.set(0, 3.0, -9.0);
    this.scene.add(this.pointC);

    this.pinSpot = new THREE.SpotLight(0xffd0a0, 70, 18, 0.52, 0.72, 2);
    this.pinSpot.position.set(0, 4.35, -9.5);
    this.pinSpot.target.position.set(0, 0, -13.65);
    this.scene.add(this.pinSpot, this.pinSpot.target);
  }

  // ===========================================================================
  // Room shell
  // ===========================================================================

  private buildRoom(): void {
    const roomLength = WALL_Z_FRONT - WALL_Z_BACK;
    const roomCenterZ = (WALL_Z_FRONT + WALL_Z_BACK) / 2;

    // Deep green plaster + warm paneled wainscot.
    const wallGreen = this.std({ color: 0x16352b, roughness: 0.94, metalness: 0.0 });
    const wainscotTex = makePanelingTexture();
    wainscotTex.repeat.set(22, 1);
    this.worldTextures.push(wainscotTex);
    const wainscotMat = this.std({ map: wainscotTex, color: 0xffffff, roughness: 0.72 });
    const walnut = this.std({ color: 0x4a2d1b, roughness: 0.58 });
    const darkWalnut = this.std({ color: 0x2f1d12, roughness: 0.62 });

    // Floor of the room (approach wood runs wall to wall for a generous feel).
    const approachTex = makeApproachWoodTexture();
    approachTex.repeat.set(4.6, 2.3);
    this.worldTextures.push(approachTex);
    const approachMat = this.std({ map: approachTex, color: 0xc7a27d, roughness: 0.5 });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(ROOM_HALF * 2, 6.4), approachMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, -0.01, 2.75);
    floor.receiveShadow = true;
    this.scene.add(floor);

    // A darker rear floor beyond the foul line to ground the side areas.
    const sideFloorTex = approachTex.clone();
    sideFloorTex.repeat.set(4.6, 5.5);
    sideFloorTex.offset.set(0.2, 0.3);
    sideFloorTex.needsUpdate = true;
    this.worldTextures.push(sideFloorTex);
    const sideFloorMat = this.std({ map: sideFloorTex, color: 0x6f5039, roughness: 0.66 });
    for (const side of [-1, 1]) {
      const w = ROOM_HALF - LANE.outerWallX - 0.06;
      const sf = new THREE.Mesh(new THREE.PlaneGeometry(w, 19.6), sideFloorMat);
      sf.rotation.x = -Math.PI / 2;
      sf.position.set(side * (LANE.outerWallX + 0.06 + w / 2), -0.02, -6.65);
      sf.receiveShadow = true;
      this.scene.add(sf);
    }

    // Side walls with wainscot panels, chair rail and baseboard.
    for (const side of [-1, 1]) {
      const x = side * ROOM_HALF;
      const upper = this.box(0.12, 3.36, roomLength, wallGreen, x, 1.25 + 1.68, roomCenterZ);
      this.scene.add(upper);
      const lower = this.box(0.15, 1.25, roomLength, wainscotMat, x - side * 0.01, 0.625, roomCenterZ);
      this.scene.add(lower);
      this.scene.add(this.box(0.22, 0.09, roomLength, walnut, x - side * 0.04, 1.26, roomCenterZ));
      this.scene.add(this.box(0.2, 0.16, roomLength, darkWalnut, x - side * 0.04, 0.08, roomCenterZ));
      this.scene.add(this.box(0.26, 0.1, roomLength, darkWalnut, x - side * 0.04, 4.6, roomCenterZ));
    }

    // Back wall behind the pinsetter hood.
    const backWainscot = wainscotTex.clone();
    backWainscot.repeat.set(9, 1);
    backWainscot.needsUpdate = true;
    this.worldTextures.push(backWainscot);
    const backLower = this.box(
      ROOM_HALF * 2,
      1.25,
      0.15,
      this.std({ map: backWainscot, roughness: 0.72 }),
      0,
      0.625,
      WALL_Z_BACK,
    );
    this.scene.add(backLower);
    this.scene.add(this.box(ROOM_HALF * 2, 3.36, 0.12, wallGreen, 0, 1.25 + 1.68, WALL_Z_BACK));
    this.scene.add(this.box(ROOM_HALF * 2, 0.1, 0.22, darkWalnut, 0, 1.26, WALL_Z_BACK + 0.06));

    // Ceiling and heavy exposed beams.
    const ceilingMat = this.std({ color: 0x1b1410, roughness: 0.9 });
    const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(ROOM_HALF * 2, roomLength), ceilingMat);
    ceiling.rotation.x = Math.PI / 2;
    ceiling.position.set(0, CEILING_Y, roomCenterZ);
    this.scene.add(ceiling);
    const beamMat = this.std({ color: 0x2a1b12, roughness: 0.8 });
    for (let z = 4.5; z > -16.5; z -= 2.75) {
      this.scene.add(this.box(ROOM_HALF * 2, 0.24, 0.17, beamMat, 0, CEILING_Y - 0.13, z, { receive: false }));
    }

    // A low dark skirting along the front wall behind the menu camera.
    this.scene.add(this.box(ROOM_HALF * 2, 4.65, 0.12, wallGreen, 0, 2.32, WALL_Z_FRONT + 0.05));
  }

  // ===========================================================================
  // Lane, gutters, markings, pit
  // ===========================================================================

  private buildLanes(): void {
    const laneLen = LANE.foulZ - LANE.deckEndZ;
    const laneCenterZ = (LANE.foulZ + LANE.deckEndZ) / 2;
    const railLen = LANE.approachStartZ - LANE.deckEndZ;
    const railCenterZ = (LANE.approachStartZ + LANE.deckEndZ) / 2;
    const railZStart = 0.34;
    const railZEnd = LANE.deckEndZ + 0.04;
    const bumperLen = railZStart - railZEnd;

    // Shared textures (one lane look, used by every lane so the block reads
    // as a single alley).
    const laneTex = makeLaneWoodTexture();
    laneTex.repeat.set(1, 1.02);
    laneTex.offset.set(0, 0.005);
    this.worldTextures.push(laneTex);
    const laneMat = this.std({
      map: laneTex,
      color: 0xfff5e6,
      roughness: 0.28,
      metalness: 0.0,
    });
    const deckTex = laneTex.clone();
    deckTex.repeat.set(0.92, 0.094);
    deckTex.offset.set(0.04, 0.02);
    deckTex.needsUpdate = true;
    this.worldTextures.push(deckTex);
    const deckMat = this.std({ map: deckTex, color: 0xfff6e5, roughness: 0.24 });
    const deckLen = 1.36;
    const gutterMat = this.std({ color: 0x15120f, roughness: 0.34, metalness: 0.25 });
    const railMat = this.std({ color: 0x3a2214, roughness: 0.5 });
    const capMat = this.std({ color: 0x6b4529, roughness: 0.46 });
    const brassLine = this.std({ color: 0x8f683a, roughness: 0.35, metalness: 0.55 });
    const markingMat = this.std({ color: 0x4a2a15, roughness: 0.48 });
    const deckEdge = this.std({ color: 0x412716, roughness: 0.55 });

    // Marking geometry, built once and instanced per lane.
    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(-0.026, 0);
    arrowShape.lineTo(0.026, 0);
    arrowShape.lineTo(0, 0.165);
    arrowShape.closePath();
    const arrowGeo = new THREE.ShapeGeometry(arrowShape);
    arrowGeo.rotateX(-Math.PI / 2);
    arrowGeo.translate(0, 0.0075, 0);
    const dotGeo = new THREE.CircleGeometry(0.0115, 12);
    dotGeo.rotateX(-Math.PI / 2);
    dotGeo.translate(0, 0.0075, 0);

    // Outermost kickback wall of the block, for the side floor areas.
    const outermost = LANE_SPAN.outerWallX(LANE_SPAN.count - 1);

    // Side floors: the approach runs wall to wall outside the outer kickbacks.
    const sideFloorTex = makeApproachWoodTexture();
    sideFloorTex.repeat.set(4.6, 5.5);
    sideFloorTex.offset.set(0.2, 0.3);
    sideFloorTex.needsUpdate = true;
    this.worldTextures.push(sideFloorTex);
    const sideFloorMat = this.std({ map: sideFloorTex, color: 0x6f5039, roughness: 0.66 });
    for (const side of [-1, 1]) {
      const w = ROOM_HALF - outermost - 0.06;
      const sf = new THREE.Mesh(new THREE.PlaneGeometry(w, 19.6), sideFloorMat);
      sf.rotation.x = -Math.PI / 2;
      sf.position.set(side * (outermost + 0.06 + w / 2), -0.02, -6.65);
      sf.receiveShadow = true;
      this.scene.add(sf);
    }

    // One continuous foul line across the whole block.
    const foulWidth = outermost * 2 + LANE.halfWidth * 2 + 0.2;
    const foul = this.box(foulWidth, 0.002, 0.032, this.std({ color: 0x6f2c1f, roughness: 0.5 }), 0, 0.006, -0.035, {
      receive: false,
    });
    this.scene.add(foul);

    this.railsGroup = new THREE.Group();
    this.railsGroup.name = 'bumper-rails';

    for (let li = 0; li < LANE_SPAN.count; li++) {
      const cx = LANE_SPAN.centerX(li);

      // The lane itself.
      const lane = new THREE.Mesh(new THREE.PlaneGeometry(LANE.halfWidth * 2, laneLen), laneMat);
      lane.rotation.x = -Math.PI / 2;
      lane.position.set(cx, 0.001, laneCenterZ);
      lane.receiveShadow = true;
      this.scene.add(lane);

      // Thick dark bed under the lane.
      this.scene.add(
        this.box(LANE.halfWidth * 2 + 0.04, 0.18, laneLen, this.std({ color: 0x2b1a10, roughness: 0.75 }), cx, -0.1, laneCenterZ, {
          receive: false,
        }),
      );

      // Pin deck insert.
      const deck = new THREE.Mesh(new THREE.PlaneGeometry(0.955, deckLen), deckMat);
      deck.rotation.x = -Math.PI / 2;
      deck.position.set(cx, 0.004, LANE.headPinZ - 0.47);
      deck.receiveShadow = true;
      this.scene.add(deck);
      this.scene.add(this.box(0.007, 0.002, deckLen, deckEdge, cx - 0.478, 0.0055, LANE.headPinZ - 0.47, { receive: false }));
      this.scene.add(this.box(0.007, 0.002, deckLen, deckEdge, cx + 0.478, 0.0055, LANE.headPinZ - 0.47, { receive: false }));
      this.scene.add(this.box(0.963, 0.002, 0.008, deckEdge, cx, 0.0055, LANE.headPinZ + 0.21, { receive: false }));

      // Gutters: deep, dark and slightly glossy.
      const gutterCenterX = LANE.halfWidth + LANE.gutterWidth / 2;
      for (const side of [-1, 1]) {
        this.scene.add(
          this.box(
            LANE.gutterWidth,
            0.12,
            laneLen,
            gutterMat,
            cx + side * gutterCenterX,
            LANE.gutterTopY - 0.06,
            laneCenterZ,
            { receive: true },
          ),
        );
        // Dark inner face between lane edge and gutter bed.
        this.scene.add(
          this.box(0.016, 0.19, laneLen, gutterMat, cx + side * (LANE.halfWidth + 0.008), -0.085, laneCenterZ, {
            receive: false,
          }),
        );
      }

      // Kickback / outer rail only on the outside of the block; between
      // lanes two gutters sit back to back, just like a real alley.
      const outerSide = li === 0 ? -1 : li === LANE_SPAN.count - 1 ? 1 : 0;
      if (outerSide !== 0) {
        const x = cx + outerSide * (LANE.outerWallX + 0.036);
        this.scene.add(this.box(0.072, 0.44, railLen, railMat, x, 0.0, railCenterZ));
        this.scene.add(this.box(0.092, 0.045, railLen + 0.04, capMat, x, 0.235, railCenterZ));
        this.scene.add(
          this.box(0.076, 0.014, railLen, brassLine, x, 0.19, railCenterZ, { receive: false }),
        );
      }

      // Approach arrows, a chevron pointing at this lane's head pin.
      const arrows = new THREE.InstancedMesh(arrowGeo, markingMat, 7);
      for (let k = -3; k <= 3; k++) {
        this.tempObj.position.set(cx + k * 0.108, 0, -5.12 + Math.abs(k) * 0.36);
        this.tempObj.rotation.set(0, 0, 0);
        this.tempObj.scale.set(1, 1, 1);
        this.tempObj.updateMatrix();
        arrows.setMatrixAt(k + 3, this.tempObj.matrix);
      }
      arrows.instanceMatrix.needsUpdate = true;
      arrows.frustumCulled = false;
      this.scene.add(arrows);

      // Approach dots.
      const dots = new THREE.InstancedMesh(dotGeo, markingMat, 7);
      for (let k = -3; k <= 3; k++) {
        this.tempObj.position.set(cx + k * 0.132, 0, -2.25);
        this.tempObj.updateMatrix();
        dots.setMatrixAt(k + 3, this.tempObj.matrix);
      }
      dots.instanceMatrix.needsUpdate = true;
      dots.frustumCulled = false;
      this.scene.add(dots);

      // Bumper rails for this lane (visual only; physics lives in BowlingPhysics).
      const bumperWood = this.std({ color: 0x8a5530, roughness: 0.46 });
      const bumperBrass = this.std({ color: 0xb68b4d, roughness: 0.3, metalness: 0.62 });
      const bumperStripe = this.std({ color: 0xe7d7b6, roughness: 0.55 });
    const bumperLen = railZStart - railZEnd;
    const bumperCenterZ = (railZStart + railZEnd) / 2;
      for (const side of [-1, 1]) {
        const bx = cx + side * (LANE.halfWidth + BUMPER.halfWidth);
        this.railsGroup.add(this.box(BUMPER.halfWidth * 2, 0.132, bumperLen, bumperWood, bx, 0.066, bumperCenterZ));
        this.railsGroup.add(
          this.box(BUMPER.halfWidth * 2 + 0.012, 0.048, bumperLen + 0.02, bumperBrass, bx, 0.156, bumperCenterZ, {
            receive: false,
          }),
        );
        this.railsGroup.add(
          this.box(0.01, 0.018, bumperLen, bumperStripe, cx + side * (LANE.halfWidth + 0.004), 0.08, bumperCenterZ, {
            receive: false,
          }),
        );
        this.railsGroup.add(this.box(BUMPER.halfWidth * 1.6, 0.07, 0.10, bumperWood, bx, 0.035, railZEnd - 0.03));
      }
    }
    this.scene.add(this.railsGroup);

    // Pit: dark falling-off place under the whole block.
    const pitFloor = this.box(
      outermost * 2 + 0.18,
      0.04,
      LANE.deckEndZ - LANE.pitEndZ + 0.12,
      this.std({ color: 0x0c1210, roughness: 0.9 }),
      0,
      LANE.pitFloorY - 0.02,
      (LANE.deckEndZ + LANE.pitEndZ) / 2,
      { receive: false },
    );
    this.scene.add(pitFloor);
    // Pit back curtain.
    const pitCurtain = this.box(
      outermost * 2 + 0.18,
      1.1,
      0.04,
      this.std({ color: 0x0a1511, roughness: 0.95 }),
      0,
      0.15,
      LANE.pitEndZ - 0.02,
      { receive: false },
    );
    this.scene.add(pitCurtain);
  }

  // ===========================================================================
  // Pinsetter hood and illuminated sign
  // ===========================================================================

  private buildPinSetter(): void {
    const hoodZ = -15.42;
    const hoodGreen = this.std({ color: 0x112c23, roughness: 0.62, metalness: 0.05 });
    const walnut = this.std({ color: 0x4b2e1b, roughness: 0.52 });
    const brass = this.std({ color: 0x9f7742, roughness: 0.34, metalness: 0.65 });

    // Main hood body with a dark inset panel.
    this.scene.add(this.box(3.92, 2.08, 0.34, this.std({ color: 0x0c211a, roughness: 0.7 }), 0, 2.42, hoodZ, { receive: true }));
    this.scene.add(this.box(3.62, 1.84, 0.06, hoodGreen, 0, 2.4, hoodZ + 0.18));

    // Timber frame around the hood.
    this.scene.add(this.box(0.15, 2.22, 0.42, walnut, -1.98, 2.4, hoodZ + 0.04));
    this.scene.add(this.box(0.15, 2.22, 0.42, walnut, 1.98, 2.4, hoodZ + 0.04));
    this.scene.add(this.box(4.1, 0.15, 0.42, walnut, 0, 3.43, hoodZ + 0.04));
    this.scene.add(this.box(4.1, 0.12, 0.44, walnut, 0, 1.37, hoodZ + 0.05));

    // Brass trim line under the sign.
    this.scene.add(this.box(3.48, 0.018, 0.03, brass, 0, 1.66, hoodZ + 0.22, { receive: false }));

    // Illuminated house sign.
    const signTex = makeSignTexture();
    this.worldTextures.push(signTex);
    const signMat = new THREE.MeshStandardMaterial({
      map: signTex,
      emissiveMap: signTex,
      emissive: new THREE.Color(0xffd8a0),
      emissiveIntensity: 0.28,
      roughness: 0.5,
      metalness: 0.0,
    });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(3.16, 0.93), signMat);
    sign.position.set(0, 2.66, hoodZ + 0.22);
    this.scene.add(sign);

    // Small maker's plaque on the lower right of the hood.
    const plaqueTex = makeLanePlaqueTexture();
    this.worldTextures.push(plaqueTex);
    const plaque = new THREE.Mesh(
      new THREE.PlaneGeometry(0.56, 0.28),
      new THREE.MeshStandardMaterial({ map: plaqueTex, roughness: 0.65, color: 0xd8c8a8 }),
    );
    plaque.position.set(1.24, 1.93, hoodZ + 0.22);
    this.scene.add(plaque);

    // A warm strip under the hood edge, just above the pin deck.
    this.scene.add(
      this.box(
        2.9,
        0.025,
        0.03,
        new THREE.MeshStandardMaterial({
          color: 0xffd08a,
          emissive: new THREE.Color(0xffb765),
          emissiveIntensity: 1.7,
          roughness: 0.4,
        }),
        0,
        1.34,
        hoodZ + 0.26,
        { receive: false },
      ),
    );

    // Side wings that soften the transition to the back wall.
    const wingMat = this.std({ color: 0x0d231c, roughness: 0.75 });
    for (const side of [-1, 1]) {
      this.scene.add(this.box(0.62, 2.04, 0.16, wingMat, side * 2.22, 2.38, hoodZ - 0.08));
      this.scene.add(this.box(0.07, 2.12, 0.22, walnut, side * 2.52, 2.39, hoodZ - 0.02));
    }
  }

  // ===========================================================================
  // Pendant lamps
  // ===========================================================================

  private buildPendants(): void {
    const shadeMat = this.std({ color: 0x153a2d, roughness: 0.42, metalness: 0.35, side: THREE.DoubleSide });
    const cordMat = this.std({ color: 0x16110d, roughness: 0.8 });
    const brass = this.std({ color: 0x9e7a45, roughness: 0.32, metalness: 0.6 });
    const bulbMat = new THREE.MeshStandardMaterial({
      color: 0xffe1b5,
      emissive: new THREE.Color(0xffb566),
      emissiveIntensity: 3.2,
      roughness: 0.35,
    });
    const shadeGeo = new THREE.ConeGeometry(0.27, 0.26, 22, 1, true);
    const bulbGeo = new THREE.SphereGeometry(0.06, 14, 10);
    const cordGeo = new THREE.CylinderGeometry(0.009, 0.009, 1, 6);
    const capGeo = new THREE.CylinderGeometry(0.035, 0.05, 0.055, 12);
    const glowTex = makeGlowTexture();
    this.worldTextures.push(glowTex);

    const lampZ = [1.35, -3.05, -7.45, -11.55];
    for (const z of lampZ) {
      const group = new THREE.Group();
      const shadeY = 3.28;
      const shade = new THREE.Mesh(shadeGeo, shadeMat);
      shade.position.y = shadeY;
      shade.castShadow = false;
      group.add(shade);
      const cap = new THREE.Mesh(capGeo, brass);
      cap.position.y = shadeY + 0.16;
      group.add(cap);
      const bulb = new THREE.Mesh(bulbGeo, bulbMat);
      bulb.position.y = shadeY - 0.105;
      group.add(bulb);
      const cordH = CEILING_Y - (shadeY + 0.18);
      const cord = new THREE.Mesh(cordGeo, cordMat);
      cord.scale.y = cordH;
      cord.position.y = shadeY + 0.18 + cordH / 2;
      group.add(cord);
      group.position.set(0, 0, z);
      this.scene.add(group);

      const glowMat = new THREE.SpriteMaterial({
        map: glowTex,
        color: 0xffb56a,
        transparent: true,
        opacity: 0.48,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const glow = new THREE.Sprite(glowMat);
      glow.position.set(0, shadeY - 0.12, z);
      glow.scale.set(1.75, 1.75, 1);
      this.scene.add(glow);
      this.glowSprites.push(glow);
    }
  }

  // ===========================================================================
  // Quiet environmental storytelling on the side walls
  // ===========================================================================

  private buildDecor(): void {
    this.decorGroup = new THREE.Group();
    this.scene.add(this.decorGroup);
    this.lowDetailGroup = new THREE.Group();
    this.scene.add(this.lowDetailGroup);

    const walnut = this.std({ color: 0x4a2e1c, roughness: 0.55 });
    const darkWood = this.std({ color: 0x2d1c12, roughness: 0.62 });
    const brass = this.std({ color: 0x9f7742, roughness: 0.34, metalness: 0.65 });
    const wallX = ROOM_HALF - 0.08;

    // -- Framed prints & dusk windows on the right wall ----------------------
    const posterDefs: Array<{ tex: THREE.Texture; z: number; w: number; h: number }> = [
      { tex: makePosterTexture('cider'), z: -3.5, w: 0.92, h: 1.3 },
      { tex: makePosterTexture('league'), z: -5.35, w: 0.92, h: 1.3 },
    ];
    for (const def of posterDefs) {
      const art = new THREE.Mesh(
        new THREE.PlaneGeometry(def.w, def.h),
        new THREE.MeshStandardMaterial({ map: def.tex, roughness: 0.82, color: 0xf2e5cb }),
      );
      art.position.set(wallX - 0.035, 2.26, def.z);
      art.rotation.y = -Math.PI / 2;
      this.decorGroup.add(art);
      // Slim timber frame
      const frameW = def.w + 0.08;
      const frameH = def.h + 0.08;
      this.decorGroup.add(this.box(0.045, 0.045, frameW, darkWood, wallX - 0.03, 2.26 + frameH / 2, def.z, { receive: false }));
      this.decorGroup.add(this.box(0.045, 0.045, frameW, darkWood, wallX - 0.03, 2.26 - frameH / 2, def.z, { receive: false }));
      this.decorGroup.add(this.box(0.045, frameH, 0.045, darkWood, wallX - 0.03, 2.26, def.z - frameW / 2, { receive: false }));
      this.decorGroup.add(this.box(0.045, frameH, 0.045, darkWood, wallX - 0.03, 2.26, def.z + frameW / 2, { receive: false }));
    }

    const windowTex = makeWindowTexture();
    this.worldTextures.push(windowTex);
    const windowMat = new THREE.MeshBasicMaterial({ map: windowTex, color: 0xcfe4e6, toneMapped: true });
    const windowDefs: Array<{ z: number; w: number; h: number }> = [
      { z: -7.55, w: 0.82, h: 1.55 },
      { z: -9.05, w: 0.82, h: 1.55 },
    ];
    for (const def of windowDefs) {
      const win = new THREE.Mesh(new THREE.PlaneGeometry(def.w, def.h), windowMat);
      win.position.set(wallX - 0.035, 2.38, def.z);
      win.rotation.y = -Math.PI / 2;
      this.decorGroup.add(win);
      // Curtain-like timber reveal + mullions
      const frameT = 0.055;
      this.decorGroup.add(this.box(0.055, frameT, def.w + 0.1, walnut, wallX - 0.035, 2.38 + def.h / 2, def.z, { receive: false }));
      this.decorGroup.add(this.box(0.07, frameT, def.w + 0.14, walnut, wallX - 0.05, 2.38 - def.h / 2, def.z, { receive: false }));
      this.decorGroup.add(this.box(0.05, frameT, def.w + 0.1, walnut, wallX - 0.035, 2.38 - def.h / 2, def.z, { receive: false }));
      this.decorGroup.add(this.box(0.04, def.h, 0.04, darkWood, wallX - 0.055, 2.38, def.z, { receive: false }));
      this.decorGroup.add(this.box(0.04, 0.035, def.w, darkWood, wallX - 0.055, 2.38, def.z, { receive: false }));
    }

    // -- Upholstered bench against the right wall -----------------------------
    const benchZ = 0.45;
    const cushion = this.std({ color: 0x4c6b59, roughness: 0.86 });
    this.lowDetailGroup.add(this.box(0.62, 0.1, 1.72, walnut, wallX - 0.48, 0.48, benchZ));
    this.lowDetailGroup.add(this.box(0.56, 0.14, 1.64, cushion, wallX - 0.48, 0.6, benchZ));
    this.lowDetailGroup.add(this.box(0.12, 0.95, 1.72, cushion, wallX - 0.16, 0.92, benchZ));
    this.lowDetailGroup.add(this.box(0.58, 0.07, 0.12, darkWood, wallX - 0.48, 0.24, benchZ - 0.74, { receive: false }));
    this.lowDetailGroup.add(this.box(0.58, 0.07, 0.12, darkWood, wallX - 0.48, 0.24, benchZ + 0.74, { receive: false }));
    // A folded plaid throw left on the bench.
    const throwA = this.std({ color: 0x9c4f35, roughness: 0.95 });
    const throwB = this.std({ color: 0xd4b485, roughness: 0.95 });
    this.lowDetailGroup.add(this.box(0.44, 0.055, 0.52, throwA, wallX - 0.48, 0.695, benchZ + 0.42));
    this.lowDetailGroup.add(this.box(0.46, 0.02, 0.07, throwB, wallX - 0.48, 0.722, benchZ + 0.23));
    this.lowDetailGroup.add(this.box(0.46, 0.02, 0.07, throwB, wallX - 0.48, 0.722, benchZ + 0.42));
    this.lowDetailGroup.add(this.box(0.46, 0.02, 0.07, throwB, wallX - 0.48, 0.722, benchZ + 0.61));

    // -- House ball return near the player -----------------------------------
    const returnX = RETURN.x;
    const returnZ = RETURN.centerZ;
    const returnLen = RETURN.length;
    this.lowDetailGroup.add(this.box(0.62, 0.6, returnLen, darkWood, returnX, 0.3, returnZ));
    this.lowDetailGroup.add(this.box(0.68, 0.055, returnLen + 0.06, walnut, returnX, 0.628, returnZ));
    this.lowDetailGroup.add(this.box(0.7, 0.04, returnLen + 0.08, brass, returnX, 0.13, returnZ, { receive: false }));
    // Twin polished trough rails running the length of the cabinet.
    const troughRailMat = this.std({ color: 0x8e8a7c, roughness: 0.32, metalness: 0.6 });
    for (const side of [-1, 1]) {
      this.lowDetailGroup.add(
        this.box(0.028, 0.028, returnLen - 0.08, troughRailMat, returnX + side * 0.17, RETURN.troughY - 0.004, returnZ, {
          receive: false,
        }),
      );
    }
    // Return portal: an arched timber-and-brass hood at the pin-end of the
    // cabinet where the underground subway lifts the ball into view.
    const portalZ = 0.27;
    const portalMat = this.std({ color: 0x3b2618, roughness: 0.52 });
    const portalInner = this.std({ color: 0x050a08, roughness: 0.96 });
    // A real open tunnel, not a painted panel: side cheeks, lintel and a deep
    // dark back wall so the ball can roll out from under cover.
    for (const side of [-1, 1]) {
      this.lowDetailGroup.add(this.box(0.075, 0.52, 0.4, portalMat, returnX + side * 0.275, 0.87, portalZ));
    }
    this.lowDetailGroup.add(this.box(0.63, 0.09, 0.42, portalMat, returnX, 1.155, portalZ));
    this.lowDetailGroup.add(this.box(0.5, 0.5, 0.03, portalInner, returnX, 0.9, 0.06, { receive: false }));
    // Arch top: a half cylinder laid across the trough.
    const arch = new THREE.Mesh(
      new THREE.CylinderGeometry(0.25, 0.25, 0.42, 16, 1, false, 0, Math.PI),
      portalMat,
    );
    arch.rotation.z = Math.PI / 2;
    arch.rotation.y = Math.PI / 2;
    arch.position.set(returnX, 1.185, portalZ);
    this.lowDetailGroup.add(arch);
    this.lowDetailGroup.add(this.box(0.55, 0.04, 0.45, brass, returnX, 1.2, portalZ, { receive: false }));
    // Brass cradle ring at the player end where the ball comes to rest.
    const cradleGeo = new THREE.TorusGeometry(0.132, 0.018, 8, 22);
    const cradle = new THREE.Mesh(cradleGeo, brass);
    cradle.rotation.x = Math.PI / 2;
    cradle.position.set(returnX, RETURN.troughY + 0.012, RETURN.pickupZ);
    this.lowDetailGroup.add(cradle);
    // Low leather stop just past the cradle so the ball settles in the ring.
    this.lowDetailGroup.add(this.box(0.36, 0.07, 0.045, walnut, returnX, 0.69, RETURN.pickupZ + 0.17));

    const spareGeo = new THREE.SphereGeometry(BALL.radius, 22, 14);
    const spareDefs: Array<{ z: number; color: number; tex?: boolean }> = [
      { z: RETURN.spareZ[0], color: 0x7a2d22 },
      { z: RETURN.spareZ[1], color: 0xb98645 },
      { z: RETURN.spareZ[2], color: 0xffffff, tex: true },
    ];
    const houseTex = makeBallTexture();
    this.worldTextures.push(houseTex);
    for (const def of spareDefs) {
      const ball = new THREE.Mesh(
        spareGeo,
        new THREE.MeshPhysicalMaterial({
          map: def.tex ? houseTex : null,
          color: def.color,
          roughness: 0.17,
          clearcoat: 0.9,
          clearcoatRoughness: 0.1,
        }),
      );
      ball.position.set(returnX, RETURN.troughY + BALL.radius, def.z);
      ball.castShadow = false;
      const spareMat = new THREE.MeshPhysicalMaterial({
        map: def.tex ? houseTex : null,
        color: def.color,
        roughness: 0.26,
        clearcoat: 0.5,
        clearcoatRoughness: 0.28,
      });
      ball.material = spareMat;
      this.lowDetailGroup.add(ball);
    }

    // A small table candle on the cabinet (pure ambience, no extra light).
    const candleMat = new THREE.MeshStandardMaterial({
      color: 0xffd6a0,
      emissive: new THREE.Color(0xffa95c),
      emissiveIntensity: 2.2,
      roughness: 0.4,
    });
    const candle = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.038, 0.11, 10), candleMat);
    candle.position.set(returnX - 0.25, 0.71, returnZ + 0.96);
    this.lowDetailGroup.add(candle);

    // Plaque on the left wall (seen from the follow-camera edge and in menu).
    const plaque = new THREE.Mesh(
      new THREE.PlaneGeometry(1.25, 0.625),
      new THREE.MeshStandardMaterial({ map: makeLanePlaqueTexture(), roughness: 0.7, color: 0xe2d0ae }),
    );
    plaque.position.set(-wallX + 0.035, 2.42, -6.2);
    plaque.rotation.y = Math.PI / 2;
    this.decorGroup.add(plaque);
    this.decorGroup.add(this.box(0.05, 0.07, 1.36, darkWood, -wallX + 0.03, 2.77, -6.2, { receive: false }));
    this.decorGroup.add(this.box(0.05, 0.07, 1.36, darkWood, -wallX + 0.03, 2.07, -6.2, { receive: false }));

  }

  // ===========================================================================
  // Pins (instanced mesh + instanced contact shadows)
  // ===========================================================================

  private buildPinGeometry(): { geometry: THREE.BufferGeometry; material: THREE.MeshStandardMaterial } {
    // Profile: [radius, height above base]
    const profile: Array<[number, number]> = [
      [0.001, 0],
      [0.036, 0],
      [0.04, 0.008],
      [0.046, 0.03],
      [0.053, 0.06],
      [0.058, 0.09],
      [0.0605, 0.12],
      [0.0605, 0.136],
      [0.057, 0.158],
      [0.052, 0.181],
      [0.044, 0.205],
      [0.035, 0.224],
      [0.029, 0.238],
      [0.0262, 0.2435],
      [0.0252, 0.246],
      [0.0248, 0.258],
      [0.0252, 0.262],
      [0.0264, 0.2645],
      [0.0272, 0.278],
      [0.029, 0.283],
      [0.0325, 0.298],
      [0.037, 0.316],
      [0.039, 0.333],
      [0.038, 0.346],
      [0.034, 0.358],
      [0.027, 0.369],
      [0.017, 0.377],
      [0.006, 0.381],
      [0.0005, 0.382],
    ];
    const points = profile.map(([r, y]) => new THREE.Vector2(r, y));
    const geometry = new THREE.LatheGeometry(points, 22);
    geometry.translate(0, -PIN.com, 0);

    const pos = geometry.getAttribute('position');
    const colors = new Float32Array(pos.count * 3);
    const cream = new THREE.Color(0xf3e8d2);
    const creamShade = new THREE.Color(0xe5d5b8);
    const red = new THREE.Color(0xb6402e);
    const redDeep = new THREE.Color(0x8f2f22);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i) + PIN.com;
      const angle = Math.atan2(pos.getX(i), pos.getZ(i));
      const inStripe = (y >= 0.246 && y <= 0.258) || (y >= 0.2645 && y <= 0.278);
      if (inStripe) {
        c.copy(angle > 0.6 ? red : redDeep);
      } else {
        // A touch of warmth around the belly, subtle ambient shading below.
        const shade = Math.max(0, Math.min(1, (y - 0.02) / 0.2));
        c.copy(creamShade).lerp(cream, shade);
      }
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.26,
      metalness: 0.0,
    });
    return { geometry, material };
  }

  private buildPins(): void {
    const { geometry, material } = this.buildPinGeometry();
    // Three lanes × ten pins, laid out per lane at each lane's centre X.
    this.pinMesh = new THREE.InstancedMesh(geometry, material, PIN.count * LANE_SPAN.count);
    this.pinMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.pinMesh.frustumCulled = false;
    this.pinMesh.castShadow = true;
    this.pinMesh.receiveShadow = true;
    this.pinMesh.count = PIN.count * LANE_SPAN.count;
    this.scene.add(this.pinMesh);

    this.pinShadowTex = makeShadowTexture();
    this.worldTextures.push(this.pinShadowTex);
    this.pinBlobMat = new THREE.MeshBasicMaterial({
      map: this.pinShadowTex,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      color: 0x000000,
    });
    const shadowGeo = new THREE.PlaneGeometry(0.36, 0.36);
    shadowGeo.rotateX(-Math.PI / 2);
    this.pinShadows = new THREE.InstancedMesh(shadowGeo, this.pinBlobMat, PIN.count * LANE_SPAN.count);
    this.pinShadows.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.pinShadows.frustumCulled = false;
    this.pinShadows.renderOrder = 2;
    this.scene.add(this.pinShadows);

    // Start with a full rack on every lane so the menu preview is complete.
    this.pinSnapshots = [];
    for (let li = 0; li < LANE_SPAN.count; li++) {
      const cx = LANE_SPAN.centerX(li);
      for (let i = 0; i < PIN.count; i++) {
        const home = PIN_HOMES[i];
        this.pinSnapshots.push({
          x: cx + home.x,
          y: PIN_Y,
          z: home.z,
          qx: 0,
          qy: 0,
          qz: 0,
          qw: 1,
          active: true,
          fallen: false,
          standing: true,
        });
      }
    }
    this.writePinInstances();
    this.logPinRackSummary();
  }

  /** Log each lane's centre X and pin count once on build/reset so racks can be verified. */
  private logPinRackSummary(): void {
    const perLane = PIN.count * LANE_SPAN.count;
    if (this.pinSnapshots.length !== perLane) {
      console.error(
        `Hearth Lanes: expected ${perLane} pin snapshots (${LANE_SPAN.count} lanes × ${PIN.count} pins), got ${this.pinSnapshots.length}`,
      );
      return;
    }
    for (let li = 0; li < LANE_SPAN.count; li++) {
      const cx = LANE_SPAN.centerX(li);
      const base = li * PIN.count;
      let standing = 0;
      for (let i = 0; i < PIN.count; i++) {
        if (this.pinSnapshots[base + i].active) standing++;
      }
      console.info(
        `Hearth Lanes: lane ${li} centreX=${cx.toFixed(3)} pins=${standing}/${PIN.count} active`,
      );
    }
  }

  // ===========================================================================
  // House ball
  // ===========================================================================

  private buildBall(): void {
    this.ballGroup = new THREE.Group();
    const tex = makeBallTexture();
    this.worldTextures.push(tex);
    const mat = new THREE.MeshPhysicalMaterial({
      color: 0xf4f5f5,
      map: tex,
      roughness: 0.36,
      metalness: 0.035,
      clearcoat: 0.24,
      clearcoatRoughness: 0.42,
      envMapIntensity: 0.46,
    });
    const sphere = new THREE.Mesh(new THREE.SphereGeometry(BALL.radius, 36, 24), mat);
    sphere.castShadow = true;
    sphere.receiveShadow = false;
    this.ballGroup.add(sphere);

    // Three small recessed wells: a thumb hole and two finger holes.
    const holeMat = new THREE.MeshStandardMaterial({ color: 0x080d0b, roughness: 0.98 });
    const rimMat = new THREE.MeshStandardMaterial({ color: 0x292e31, roughness: 0.78 });
    for (const holeDef of this.hands.holes) {
      const dir = holeDef.dir;
      const hole = new THREE.Mesh(
        new THREE.CylinderGeometry(
          holeDef.radius * 0.9,
          holeDef.radius * 0.76,
          0.012,
          20,
        ),
        holeMat,
      );
      hole.position.copy(dir).multiplyScalar(BALL.radius - 0.004);
      hole.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      this.ballGroup.add(hole);

      const rim = new THREE.Mesh(
        new THREE.TorusGeometry(holeDef.radius * 1.02, holeDef.radius * 0.12, 7, 20),
        rimMat,
      );
      rim.position.copy(dir).multiplyScalar(BALL.radius + 0.00015);
      rim.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
      this.ballGroup.add(rim);
    }
    this.ballGroup.position.set(0, BALL.radius, BALL.startZ);
    this.scene.add(this.ballGroup);

    // Soft contact shadow under the ball.
    this.ballBlobMat = new THREE.MeshBasicMaterial({
      map: this.pinShadowTex,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      color: 0x000000,
    });
    const blobGeo = new THREE.PlaneGeometry(0.44, 0.44);
    blobGeo.rotateX(-Math.PI / 2);
    this.ballBlob = new THREE.Mesh(blobGeo, this.ballBlobMat);
    this.ballBlob.renderOrder = 2;
    this.ballBlob.position.set(0, 0.012, BALL.startZ);
    this.scene.add(this.ballBlob);
  }

  // ===========================================================================
  // Aiming rail
  // ===========================================================================

  private buildAimHelpers(): void {
    this.aimGroup = new THREE.Group();
    this.aimGroup.visible = false;

    this.aimStripMat = new THREE.MeshBasicMaterial({
      color: 0xf0b45d,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      toneMapped: false,
    });
    const stripGeo = new THREE.PlaneGeometry(0.026, 1);
    stripGeo.translate(0, 0.5, 0); // origin at ball; +Y maps to -Z once laid flat
    // Several segments share one geometry/material so the guide can bend off
    // the bumper rails without allocating anything at runtime.
    for (let i = 0; i < 9; i++) {
      const strip = new THREE.Mesh(stripGeo, this.aimStripMat);
      strip.position.y = 0.009;
      strip.renderOrder = 4;
      strip.visible = i === 0;
      this.aimStrips.push(strip);
      this.aimGroup.add(strip);
    }

    this.aimRingMat = new THREE.MeshBasicMaterial({
      color: 0xf3be6d,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    });
    const ringGeo = new THREE.RingGeometry(0.055, 0.072, 28);
    ringGeo.rotateX(-Math.PI / 2);
    this.aimRing = new THREE.Mesh(ringGeo, this.aimRingMat);
    this.aimRing.renderOrder = 5;
    this.aimGroup.add(this.aimRing);

    const chevronGeo = new THREE.BufferGeometry();
    const verts = new Float32Array([
      -0.045, 0, 0.035, 0.045, 0, 0.035, 0, 0, -0.048,
    ]);
    chevronGeo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    chevronGeo.computeVertexNormals();
    const chevMat = new THREE.MeshBasicMaterial({
      color: 0xf7c77a,
      transparent: true,
      opacity: 0.8,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    });
    for (let i = 0; i < 4; i++) {
      const chev = new THREE.Mesh(chevronGeo, chevMat);
      chev.position.y = 0.012;
      chev.renderOrder = 5;
      this.aimChevrons.push(chev);
      this.aimGroup.add(chev);
    }

    this.scene.add(this.aimGroup);
  }

  // ===========================================================================
  // Sweep bar
  // ===========================================================================

  private buildSweeper(): void {
    this.sweeper = new THREE.Group();
    this.sweepBarMat = this.std({ color: 0x3c2517, roughness: 0.48 });
    const brass = this.std({ color: 0xb58a4d, roughness: 0.35, metalness: 0.6 });
    const steel = this.std({ color: 0x2b2b27, roughness: 0.45, metalness: 0.55 });
    const bar = this.box(1.34, 0.095, 0.075, this.sweepBarMat, 0, 0, 0, { receive: false });
    const lip = this.box(1.38, 0.022, 0.09, brass, 0, 0.055, 0, { receive: false });
    const pad = this.box(1.26, 0.04, 0.085, this.std({ color: 0x1c130e, roughness: 0.9 }), 0, -0.058, 0, {
      receive: false,
    });
    // Sliding carriage shoes on each end of the rake bar.
    const shoeL = this.box(0.12, 0.15, 0.13, steel, -0.7, 0.05, 0, { receive: false });
    const shoeR = this.box(0.12, 0.15, 0.13, steel, 0.7, 0.05, 0, { receive: false });
    // Support arms reaching up toward the hood.
    const armGeo = new THREE.BoxGeometry(0.045, 1, 0.045);
    const armL = new THREE.Mesh(armGeo, this.sweepBarMat);
    armL.position.set(-0.64, 0.52, -0.02);
    const armR = armL.clone();
    armR.position.x = 0.64;
    this.sweeper.add(bar, lip, pad, shoeL, shoeR, armL, armR);
    this.sweeper.position.set(0, 1.62, -15.2);
    this.sweeper.visible = false;
    this.scene.add(this.sweeper);

    // A static overhead guide rail is unnecessary: the arms telescope into
    // the hood, and the shoes ride the low runner strips beside the deck.
    const runner = this.std({ color: 0x51402d, roughness: 0.5, metalness: 0.35 });
    for (const side of [-1, 1]) {
      this.scene.add(this.box(0.045, 0.035, 2.15, runner, side * 0.7, 0.345, -14.05, { receive: false }));
    }
  }

  /**
   * Mechanical pinsetter: a low sweep rake for fallen wood, plus a separate
   * overhead pin table with ten gripper cups that lifts standing pins clear
   * during a keep-rack, or carries a fresh full rack down to the deck.
   */
  private buildPinTable(): void {
    this.pinTable = new THREE.Group();
    const walnut = this.std({ color: 0x4a2d1b, roughness: 0.55 });
    const steel = this.std({ color: 0x343733, roughness: 0.42, metalness: 0.6 });
    const brass = this.std({ color: 0xb18a4f, roughness: 0.34, metalness: 0.62 });
    const rubber = this.std({ color: 0x1b1713, roughness: 0.92 });

    // Guide rails fixed to the hood frame, outside the sign.
    for (const side of [-1, 1]) {
      this.scene.add(this.box(0.055, 2.25, 0.055, steel, side * 1.78, 2.58, -15.14, { receive: false }));
      this.scene.add(this.box(0.09, 0.09, 0.09, brass, side * 1.78, 3.72, -15.14, { receive: false }));
      this.scene.add(this.box(0.09, 0.09, 0.09, brass, side * 1.78, 1.44, -15.14, { receive: false }));
    }

    // Everything below rides vertically with the table.
    this.pinTable.add(this.box(1.2, 0.062, 0.98, walnut, 0, 0, -13.94));
    this.pinTable.add(this.box(0.07, 0.1, 1.02, steel, -0.58, 0.005, -13.94, { receive: false }));
    this.pinTable.add(this.box(0.07, 0.1, 1.02, steel, 0.58, 0.005, -13.94, { receive: false }));
    this.pinTable.add(this.box(1.03, 0.028, 0.04, brass, 0, -0.045, -13.47, { receive: false }));
    // Rear yoke and carriages that travel on the vertical guides.
    this.pinTable.add(this.box(3.58, 0.065, 0.085, steel, 0, 0.13, -14.94, { receive: false }));
    for (const side of [-1, 1]) {
      this.pinTable.add(this.box(0.11, 0.2, 0.12, brass, side * 1.78, 0.13, -15.05, { receive: false }));
      this.pinTable.add(this.box(0.07, 0.06, 0.86, steel, side * 0.62, 0.075, -14.62, { receive: false }));
    }

    // Ten gripper cups under the table plate, aligned with the pin homes.
    const cupGeo = new THREE.CylinderGeometry(0.058, 0.042, 0.115, 10, 1);
    const cupMesh = new THREE.InstancedMesh(cupGeo, rubber, PIN.count);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < PIN.count; i++) {
      const home = PIN_HOMES[i];
      dummy.position.set(home.x * 0.88, -0.092, home.z);
      dummy.scale.set(0.82, 1, 0.82);
      dummy.updateMatrix();
      cupMesh.setMatrixAt(i, dummy.matrix);
    }
    cupMesh.instanceMatrix.needsUpdate = true;
    cupMesh.frustumCulled = false;
    this.pinTable.add(cupMesh);

    // Ghost rack carried down by the table on a full re-rack.
    this.ghostMesh = new THREE.InstancedMesh(this.pinMesh.geometry, this.pinMesh.material, PIN.count);
    this.ghostMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.ghostMesh.frustumCulled = false;
    this.ghostMesh.visible = false;
    this.scene.add(this.ghostMesh);

    this.pinTable.position.y = 1.66;
    this.pinTable.visible = false;
    this.scene.add(this.pinTable);
  }

  /** Show or hide the physical bumper rails. */
  setRails(enabled: boolean): void {
    this.railsEnabled = enabled;
    if (this.railsGroup) this.railsGroup.visible = enabled;
  }

  /**
   * Place the pinsetter for a progress value in [0,1], or hide it with null.
   * mode 'full' racks a fresh set; 'keep' lifts and replaces the standing pins
   * while the rake clears only the fallen ones.
   */
  setSweep(progress: number | null, mode: 'full' | 'keep' = this.sweepMode): void {
    if (progress === null) {
      this.sweeper.visible = false;
      this.pinTable.visible = false;
      this.ghostMesh.visible = false;
      if (this.pinLifts.some((v) => v !== 0)) {
        this.pinLifts.fill(0);
        if (this.pinMesh) this.writePinInstances();
      }
      return;
    }
    this.sweepMode = mode;
    const t = clamp01(progress);

    // ---- Sweep rake ------------------------------------------------------
    this.sweeper.visible = true;
    const frontZ = LANE.headPinZ + 0.44;
    const backZ = LANE.deckEndZ - 0.32;
    const restY = 1.66;
    const restZ = -15.36;
    const rakeY = 0.3;
    let y = restY;
    let z = restZ;
    if (t < 0.1) {
      const k = easeInOut(t / 0.1);
      z = lerp(restZ, frontZ, k);
    } else if (t < 0.2) {
      const k = easeInOut((t - 0.1) / 0.1);
      z = frontZ;
      y = lerp(restY, rakeY, k);
    } else if (t < 0.56) {
      const k = easeInOut((t - 0.2) / 0.36);
      z = lerp(frontZ, backZ, k);
      y = rakeY;
    } else if (t < 0.68) {
      const k = easeInOut((t - 0.56) / 0.12);
      z = backZ;
      y = lerp(rakeY, restY, k);
    } else if (t < 0.86) {
      const k = easeInOut((t - 0.68) / 0.18);
      z = lerp(backZ, restZ, k);
      y = restY;
    } else {
      z = restZ;
      y = restY;
    }
    this.sweeper.position.set(0, y, z);
    const arms = this.sweeper.children.slice(5) as THREE.Mesh[];
    const armHeight = Math.max(0.2, 3.3 - y);
    for (const arm of arms) {
      arm.scale.y = armHeight;
      arm.position.y = armHeight / 2 + 0.03;
    }

    // ---- Pin table -------------------------------------------------------
    const REST_Y = 1.66;
    const GRAB_Y = 0.53;
    let tableY = REST_Y;
    // Pins only leave the deck while the table is actually carrying them:
    // the descent from rest height must not lift anything.
    let pinLift = 0;
    if (mode === 'keep') {
      // The grab is quick and the lift finishes before the rake reaches the
      // front row (t≈0.33), so the standing wood is always clear of the bar.
      if (t < 0.1) tableY = REST_Y;
      else if (t < 0.2) tableY = lerp(REST_Y, GRAB_Y, easeInOut((t - 0.1) / 0.1));
      else if (t < 0.34) {
        const u = easeInOut((t - 0.2) / 0.14);
        tableY = lerp(GRAB_Y, GRAB_Y + PIN_LIFT_HEIGHT, u);
        pinLift = PIN_LIFT_HEIGHT * u;
      } else if (t < 0.6) {
        tableY = GRAB_Y + PIN_LIFT_HEIGHT;
        pinLift = PIN_LIFT_HEIGHT;
      } else if (t < 0.78) {
        const u = easeInOut((t - 0.6) / 0.18);
        tableY = lerp(GRAB_Y + PIN_LIFT_HEIGHT, GRAB_Y, u);
        pinLift = PIN_LIFT_HEIGHT * (1 - u);
      } else if (t < 0.88) tableY = GRAB_Y;
      else tableY = lerp(GRAB_Y, REST_Y, easeInOut((t - 0.88) / 0.12));
    } else {
      if (t < 0.1) tableY = REST_Y;
      else if (t < 0.24) tableY = lerp(REST_Y, GRAB_Y, easeInOut((t - 0.1) / 0.14));
      else if (t < 0.34) tableY = lerp(GRAB_Y, 1.34, easeInOut((t - 0.24) / 0.1));
      else if (t < 0.64) tableY = 1.34;
      else if (t < 0.82) tableY = lerp(1.34, GRAB_Y, easeInOut((t - 0.64) / 0.18));
      else if (t < 0.88) tableY = GRAB_Y;
      else tableY = lerp(GRAB_Y, REST_Y, easeInOut((t - 0.88) / 0.12));
    }
    this.pinTable.visible = true;
    this.pinTable.position.y = tableY;

    // Pins: lift standing wood in keep mode, and carry the ghost rack down
    // for a full re-rack.
    const lift = pinLift;
    const laneOf = (i: number) => Math.floor(i / PIN.count);
    let changed = false;
    for (let i = 0; i < PIN.count * LANE_SPAN.count; i++) {
      const snap = this.pinSnapshots[i];
      const active = laneOf(i) === this.laneIndex;
      const target = active && mode === 'keep' && snap && snap.standing && snap.active ? lift : 0;
      if (Math.abs(this.pinLifts[i] - target) > 1e-4) {
        this.pinLifts[i] = target;
        changed = true;
      }
    }
    if (changed) this.writePinInstances();

    const showGhost = mode === 'full' && t >= 0.64 && t < 0.82;
    if (showGhost) {
      const baseOffset = tableY - GRAB_Y;
      const cx = LANE_SPAN.centerX(this.laneIndex);
      const dummy = this.tempObj;
      for (let i = 0; i < PIN.count; i++) {
        const home = PIN_HOMES[i];
        dummy.position.set(cx + home.x, PIN.com + baseOffset, home.z);
        dummy.quaternion.identity();
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        this.ghostMesh.setMatrixAt(i, dummy.matrix);
      }
      this.ghostMesh.instanceMatrix.needsUpdate = true;
    }
    this.ghostMesh.visible = showGhost;
  }

  // ===========================================================================
  // Dynamic sync
  // ===========================================================================

  syncPins(pins: PinSnapshot[], laneIndex: number = 0, quats?: ArrayLike<number>): void {
    const target = this.pinSnapshots;
    const base = laneIndex * PIN.count;
    for (let i = 0; i < PIN.count; i++) {
      const src = pins[i];
      const dst = target[base + i];
      if (!src || !dst) continue;
      dst.x = src.x;
      dst.y = src.y;
      dst.z = src.z;
      dst.active = src.active;
      dst.fallen = src.fallen;
      dst.standing = src.standing;
      if (quats && quats.length >= (i + 1) * 4) {
        dst.qx = quats[i * 4];
        dst.qy = quats[i * 4 + 1];
        dst.qz = quats[i * 4 + 2];
        dst.qw = quats[i * 4 + 3];
      }
    }
    this.writePinInstances();
  }

  writePinInstances(): void {
    const obj = this.tempObj;
    for (let i = 0; i < PIN.count * LANE_SPAN.count; i++) {
      const p = this.pinSnapshots[i];
      if (!p.active) {
        obj.position.set(0, -50, 0);
        obj.scale.setScalar(0.0001);
        obj.quaternion.identity();
        obj.updateMatrix();
        this.pinMesh.setMatrixAt(i, obj.matrix);
        this.pinShadows.setMatrixAt(i, obj.matrix);
        continue;
      }
      obj.position.set(p.x, p.y + (this.pinLifts[i] ?? 0), p.z);
      obj.quaternion.set(p.qx, p.qy, p.qz, p.qw);
      obj.scale.set(1, 1, 1);
      obj.updateMatrix();
      this.pinMesh.setMatrixAt(i, obj.matrix);

      // Grounded blob shadow only while the pin is on the lane/deck.
      const onDeck = p.z > LANE.deckEndZ - 0.02 && p.y > -0.05;
      if (onDeck) {
        const height = Math.max(0, p.y - 0.08);
        const spread = 1 + Math.min(0.55, height * 0.9);
        obj.position.set(p.x, 0.011, p.z);
        obj.quaternion.identity();
        // The shadow plane geometry is already laid flat in XZ.
        obj.scale.set(spread, 1, spread);
      } else {
        obj.position.set(0, -50, 0);
        obj.quaternion.identity();
        obj.scale.set(0.0001, 1, 0.0001);
      }
      obj.updateMatrix();
      this.pinShadows.setMatrixAt(i, obj.matrix);
    }
    this.pinMesh.instanceMatrix.needsUpdate = true;
    this.pinShadows.instanceMatrix.needsUpdate = true;
  }

  syncBall(
    position: { x: number; y: number; z: number },
    quaternion: { x: number; y: number; z: number; w: number },
    laneIndex: number = 0,
  ): void {
    this.ballGroup.position.set(position.x, position.y, position.z);
    this.ballGroup.quaternion.set(quaternion.x, quaternion.y, quaternion.z, quaternion.w);
    this.ballGroup.visible = true;

    // Contact shadow sits on whichever surface is under the ball.
    const onLane = position.z > LANE.deckEndZ + 0.02 && position.y > -0.12;
    const cx = LANE_SPAN.centerX(laneIndex);
    let supportY = 0;
    if (Math.abs(position.x - cx) > LANE.halfWidth && position.y < BALL.radius - 0.02) {
      supportY = LANE.gutterTopY;
    }
    const gap = Math.max(0, position.y - BALL.radius - supportY);
    const spread = 0.92 + Math.min(0.75, gap * 0.85);
    this.ballBlob.visible = onLane;
    this.ballBlob.position.set(position.x, supportY + 0.012, position.z);
    this.ballBlob.scale.set(spread, spread, 1);
    this.ballBlobMat.opacity = (this.quality === 'high' ? 0.3 : 0.55) / spread;
  }

  setBallVisible(visible: boolean): void {
    this.ballGroup.visible = visible;
    this.ballBlob.visible = visible;
  }

  /**
   * Show and aim the guide rail. The preview is stepped through the same
   * contact physics as a real throw (lane friction, hook, bumper rebounds),
   * bounded by the active lane's playable geometry, so it never suggests a
   * path outside the lane and its rails.
   */
  setAim(visible: boolean, lateralTarget: number, hook: number, inGutterWarning = false): void {
    this.aimGroup.visible = visible;
    if (!visible) return;

    const cx = LANE_SPAN.centerX(this.laneIndex);
    const speed = BALL.minSpeed + (BALL.maxSpeed - BALL.minSpeed) * 0.62;
    const startX = cx + RELEASE.x + lateralTarget * RELEASE.aimShiftX;
    const points = predictTrajectory(this.laneIndex, speed, lateralTarget, hook, {
      position: { x: startX, y: RELEASE.y, z: RELEASE.z },
    });

    let arc = 0;
    const dists: number[] = [0];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      dists.push(dists[dists.length - 1] + Math.hypot(b.x - a.x, b.z - a.z));
    }
    const totalArc = dists[dists.length - 1];
    const chevronDists = [0.28, 0.52, 0.76, 0.92].map((f) => f * totalArc).filter((d) => d > 0.35);

    let segIndex = 0;
    let chevronIndex = 0;
    for (let i = 0; i < points.length - 1 && segIndex < this.aimStrips.length; i++) {
      const a = points[i];
      const b = points[i + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const segLen = Math.hypot(dx, dz);
      if (segLen < 0.02) continue;
      const strip = this.aimStrips[segIndex];
      strip.visible = true;
      const yaw = Math.atan2(-dx, -dz);
      strip.position.set(a.x, 0.01, a.z);
      strip.rotation.order = 'YXZ';
      strip.rotation.set(-Math.PI / 2, yaw, 0);
      strip.scale.set(1, segLen, 1);

      while (chevronIndex < chevronDists.length && chevronDists[chevronIndex] <= arc + segLen) {
        const d = chevronDists[chevronIndex] - arc;
        const chev = this.aimChevrons[chevronIndex];
        chev.position.set(a.x + (dx / segLen) * d, 0.014, a.z + (dz / segLen) * d);
        chev.rotation.y = yaw;
        chev.visible = true;
        chevronIndex++;
      }
      arc += segLen;
      segIndex++;
    }
    for (let i = segIndex; i < this.aimStrips.length; i++) this.aimStrips[i].visible = false;
    for (let i = chevronIndex; i < this.aimChevrons.length; i++) this.aimChevrons[i].visible = false;

    // The ring marks where the ball is expected to reach the pins.
    const end = points[points.length - 1];
    this.aimRing.position.set(end.x, 0.013, end.z);
    this.aimRing.visible = true;

    const warnColor = inGutterWarning ? 0xd86945 : 0xf3be6d;
    this.aimRingMat.color.setHex(warnColor);
    this.aimStripMat.color.setHex(warnColor);
    this.aimStripMat.opacity = inGutterWarning ? 0.28 : 0.36;
  }

  dispose(): void {
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
      for (const mat of mats) mat.dispose();
    });
    this.unitBox.dispose();
    for (const tex of this.worldTextures) tex.dispose();
    this.renderer.dispose();
  }
}

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _vD = new THREE.Vector3();
const _vE = new THREE.Vector3();
const _vF = new THREE.Vector3();
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _axisX = new THREE.Vector3(1, 0, 0);

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

function easeInOut(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

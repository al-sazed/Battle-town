import * as THREE from 'three';
import { BALL, LANE, PIN } from '../game/constants';
import type { PinSnapshot } from '../physics/BowlingPhysics';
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
}

const ROOM_HALF = 4.55;
const WALL_Z_BACK = -17.05;
const WALL_Z_FRONT = 5.9;
const CEILING_Y = 4.65;
const PIN_Y = PIN.com;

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
  private aimStrip!: THREE.Mesh;
  private aimRing!: THREE.Mesh;
  private aimChevrons: THREE.Mesh[] = [];
  private aimRingMat!: THREE.MeshBasicMaterial;
  private aimStripMat!: THREE.MeshBasicMaterial;
  private sweeper!: THREE.Group;
  private sweepBarMat!: THREE.MeshStandardMaterial;
  private decorGroup!: THREE.Group;
  private lowDetailGroup!: THREE.Group;

  private pinSnapshots: PinVisual[] = [];
  private pinDropOffset = 0;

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
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.enabled = false;
    this.renderer.setClearColor(0x07110d, 1);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x07110d);
    this.scene.fog = new THREE.FogExp2(0x0a1611, 0.015);

    this.camera = new THREE.PerspectiveCamera(36, 1, 0.08, 70);
    this.camPos.set(-2.7, 2.7, 4.3);
    this.camTarget.set(-2.2, 0.5, -10.5);

    this.buildLights();
    this.buildRoom();
    this.buildLane();
    this.buildPinSetter();
    this.buildPendants();
    this.buildDecor();
    this.buildPins();
    this.buildBall();
    this.buildAimHelpers();
    this.buildSweeper();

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
    if (this.compact) {
      return {
        pos: new THREE.Vector3(aim * 0.22, 2.46, 4.62),
        target: new THREE.Vector3(aim * 0.8, 0.03, -9.2),
        fov: 37,
      };
    }
    return {
      pos: new THREE.Vector3(aim * 0.32, 2.3, 4.6),
      target: new THREE.Vector3(aim * 0.8, 0.12, -10.0),
      fov: 34,
    };
  }

  getFollowPose(aim: number, progress: number): CameraPose {
    const aimPose = this.getAimPose(aim);
    const end = this.compact
      ? {
          pos: new THREE.Vector3(aim * 0.26, 2.05, -7.75),
          target: new THREE.Vector3(aim * 0.82, 0.46, -13.8),
          fov: 38,
        }
      : {
          pos: new THREE.Vector3(aim * 0.34, 1.92, -8.1),
          target: new THREE.Vector3(aim * 0.82, 0.48, -14.15),
          fov: 36,
        };
    const t = smoothstep(clamp01(progress));
    return {
      pos: aimPose.pos.lerp(end.pos, t),
      target: aimPose.target.lerp(end.target, t),
      fov: aimPose.fov + (end.fov - aimPose.fov) * t,
    };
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

  /** Advance the damped camera move. Returns true while still in motion. */
  updateCamera(dt: number): boolean {
    if (this.camSnap) {
      this.camSnap = false;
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
    this.applyCamera();
    return moved;
  }

  private applyCamera(): void {
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camTarget);
    if (Math.abs(this.camera.fov - this.camFov) > 0.001) {
      this.camera.fov = this.camFov;
      this.camera.updateProjectionMatrix();
    }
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

  private buildLane(): void {
    const laneLen = LANE.foulZ - LANE.deckEndZ;
    const laneCenterZ = (LANE.foulZ + LANE.deckEndZ) / 2;

    // Invisible physical lane is described by these visual slabs.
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
    const lane = new THREE.Mesh(new THREE.PlaneGeometry(LANE.halfWidth * 2, laneLen), laneMat);
    lane.rotation.x = -Math.PI / 2;
    lane.position.set(0, 0.001, laneCenterZ);
    lane.receiveShadow = true;
    this.scene.add(lane);

    // Thick dark bed under the lane so the lane reads as a real built object.
    const laneBed = this.box(LANE.halfWidth * 2 + 0.04, 0.18, laneLen, this.std({ color: 0x2b1a10, roughness: 0.75 }), 0, -0.1, laneCenterZ, {
      receive: false,
    });
    this.scene.add(laneBed);

    // Pin deck insert: a little lighter, smoother, and visibly separate.
    const deckTex = laneTex.clone();
    deckTex.repeat.set(0.92, 0.094);
    deckTex.offset.set(0.04, 0.02);
    deckTex.needsUpdate = true;
    this.worldTextures.push(deckTex);
    const deckMat = this.std({ map: deckTex, color: 0xfff6e5, roughness: 0.24 });
    const deckLen = 1.36;
    const deck = new THREE.Mesh(new THREE.PlaneGeometry(0.955, deckLen), deckMat);
    deck.rotation.x = -Math.PI / 2;
    deck.position.set(0, 0.004, LANE.headPinZ - 0.47);
    deck.receiveShadow = true;
    this.scene.add(deck);
    const deckEdge = this.std({ color: 0x412716, roughness: 0.55 });
    this.scene.add(this.box(0.007, 0.002, deckLen, deckEdge, -0.478, 0.0055, LANE.headPinZ - 0.47, { receive: false }));
    this.scene.add(this.box(0.007, 0.002, deckLen, deckEdge, 0.478, 0.0055, LANE.headPinZ - 0.47, { receive: false }));
    this.scene.add(this.box(0.963, 0.002, 0.008, deckEdge, 0, 0.0055, LANE.headPinZ + 0.21, { receive: false }));

    // Gutters: deep, dark and slightly glossy.
    const gutterMat = this.std({ color: 0x15120f, roughness: 0.34, metalness: 0.25 });
    const gutterCenterX = LANE.halfWidth + LANE.gutterWidth / 2;
    for (const side of [-1, 1]) {
      this.scene.add(
        this.box(
          LANE.gutterWidth,
          0.12,
          laneLen,
          gutterMat,
          side * gutterCenterX,
          LANE.gutterTopY - 0.06,
          laneCenterZ,
          { receive: true },
        ),
      );
      // Dark inner face between lane edge and gutter bed.
      this.scene.add(
        this.box(0.016, 0.19, laneLen, gutterMat, side * (LANE.halfWidth + 0.008), -0.085, laneCenterZ, {
          receive: false,
        }),
      );
    }

    // Kickbacks / outer rails with a warm capping strip.
    const railMat = this.std({ color: 0x3a2214, roughness: 0.5 });
    const capMat = this.std({ color: 0x6b4529, roughness: 0.46 });
    const railLen = LANE.approachStartZ - LANE.deckEndZ;
    const railCenterZ = (LANE.approachStartZ + LANE.deckEndZ) / 2;
    for (const side of [-1, 1]) {
      const x = side * (LANE.outerWallX + 0.036);
      this.scene.add(this.box(0.072, 0.44, railLen, railMat, x, 0.0, railCenterZ));
      this.scene.add(this.box(0.092, 0.045, railLen + 0.04, capMat, x, 0.235, railCenterZ));
      // A slim aged-brass line under the cap.
      this.scene.add(
        this.box(0.076, 0.014, railLen, this.std({ color: 0x8f683a, roughness: 0.35, metalness: 0.55 }), x, 0.19, railCenterZ, {
          receive: false,
        }),
      );
    }

    // Foul line.
    const foul = this.box(LANE.halfWidth * 2, 0.002, 0.032, this.std({ color: 0x6f2c1f, roughness: 0.5 }), 0, 0.006, -0.035, {
      receive: false,
    });
    this.scene.add(foul);

    // Seven approach arrows arranged as a chevron pointing at the pins.
    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(-0.026, 0);
    arrowShape.lineTo(0.026, 0);
    arrowShape.lineTo(0, 0.165);
    arrowShape.closePath();
    const arrowGeo = new THREE.ShapeGeometry(arrowShape);
    arrowGeo.rotateX(-Math.PI / 2);
    arrowGeo.translate(0, 0.0075, 0);
    const markingMat = this.std({ color: 0x4a2a15, roughness: 0.48 });
    const arrows = new THREE.InstancedMesh(arrowGeo, markingMat, 7);
    for (let k = -3; k <= 3; k++) {
      this.tempObj.position.set(k * 0.108, 0, -5.12 + Math.abs(k) * 0.36);
      this.tempObj.rotation.set(0, 0, 0);
      this.tempObj.scale.set(1, 1, 1);
      this.tempObj.updateMatrix();
      arrows.setMatrixAt(k + 3, this.tempObj.matrix);
    }
    arrows.instanceMatrix.needsUpdate = true;
    arrows.frustumCulled = false;
    this.scene.add(arrows);

    // Approach dots.
    const dotGeo = new THREE.CircleGeometry(0.0115, 12);
    dotGeo.rotateX(-Math.PI / 2);
    dotGeo.translate(0, 0.0075, 0);
    const dots = new THREE.InstancedMesh(dotGeo, markingMat, 7);
    for (let k = -3; k <= 3; k++) {
      this.tempObj.position.set(k * 0.132, 0, -2.25);
      this.tempObj.updateMatrix();
      dots.setMatrixAt(k + 3, this.tempObj.matrix);
    }
    dots.instanceMatrix.needsUpdate = true;
    dots.frustumCulled = false;
    this.scene.add(dots);

    // Pit: dark falling-off place under the pinsetter.
    const pitFloor = this.box(
      LANE.outerWallX * 2 + 0.1,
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
      LANE.outerWallX * 2 + 0.1,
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
    const returnX = 1.24;
    const returnZ = 2.82;
    this.lowDetailGroup.add(this.box(0.62, 0.6, 2.28, darkWood, returnX, 0.3, returnZ));
    this.lowDetailGroup.add(this.box(0.66, 0.055, 2.34, walnut, returnX, 0.635, returnZ));
    this.lowDetailGroup.add(this.box(0.67, 0.04, 2.36, brass, returnX, 0.13, returnZ, { receive: false }));
    // Trough lip at the front end.
    this.lowDetailGroup.add(this.box(0.66, 0.2, 0.08, walnut, returnX, 0.72, returnZ - 1.17));

    const spareGeo = new THREE.SphereGeometry(BALL.radius, 22, 14);
    const spareDefs: Array<{ z: number; color: number; tex?: boolean }> = [
      { z: returnZ - 0.63, color: 0x7a2d22 },
      { z: returnZ - 0.29, color: 0xb98645 },
      { z: returnZ + 0.05, color: 0xffffff, tex: true },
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
      ball.position.set(returnX, 0.663 + BALL.radius, def.z);
      ball.castShadow = false;
      this.lowDetailGroup.add(ball);
    }

    // A small table candle on the bench arm (pure ambience, no extra light).
    const candleMat = new THREE.MeshStandardMaterial({
      color: 0xffd6a0,
      emissive: new THREE.Color(0xffa95c),
      emissiveIntensity: 2.2,
      roughness: 0.4,
    });
    this.lowDetailGroup.add(new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.038, 0.11, 10), candleMat));
    const candle = this.lowDetailGroup.children[this.lowDetailGroup.children.length - 1] as THREE.Mesh;
    candle.position.set(returnX - 0.26, 0.72, returnZ + 0.92);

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
    this.pinMesh = new THREE.InstancedMesh(geometry, material, PIN.count);
    this.pinMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.pinMesh.frustumCulled = false;
    this.pinMesh.castShadow = true;
    this.pinMesh.receiveShadow = true;
    this.pinMesh.count = PIN.count;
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
    this.pinShadows = new THREE.InstancedMesh(shadowGeo, this.pinBlobMat, PIN.count);
    this.pinShadows.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.pinShadows.frustumCulled = false;
    this.pinShadows.renderOrder = 2;
    this.scene.add(this.pinShadows);

    // Start with a full rack so the menu preview is complete before any sync.
    this.pinSnapshots = Array.from({ length: PIN.count }, () => ({
      x: 0,
      y: PIN_Y,
      z: LANE.headPinZ,
      qx: 0,
      qy: 0,
      qz: 0,
      qw: 1,
      active: true,
      fallen: false,
    }));
  }

  // ===========================================================================
  // House ball
  // ===========================================================================

  private buildBall(): void {
    this.ballGroup = new THREE.Group();
    const tex = makeBallTexture();
    this.worldTextures.push(tex);
    const mat = new THREE.MeshPhysicalMaterial({
      map: tex,
      roughness: 0.16,
      metalness: 0.04,
      clearcoat: 1.0,
      clearcoatRoughness: 0.07,
      envMapIntensity: 0.9,
    });
    const sphere = new THREE.Mesh(new THREE.SphereGeometry(BALL.radius, 36, 24), mat);
    sphere.castShadow = true;
    sphere.receiveShadow = false;
    this.ballGroup.add(sphere);

    // Three finger holes near the top at address, tucked into the resin.
    const holeMat = new THREE.MeshBasicMaterial({ color: 0x06100c });
    const baseDir = new THREE.Vector3(0.26, 0.78, 0.56).normalize();
    const side = new THREE.Vector3(1, 0, 0);
    const up = new THREE.Vector3().crossVectors(baseDir, side).normalize();
    const side2 = new THREE.Vector3().crossVectors(up, baseDir).normalize();
    const holeDefs: Array<{ offX: number; offY: number; r: number }> = [
      { offX: -0.36, offY: -0.04, r: 0.019 },
      { offX: 0.02, offY: 0.34, r: 0.016 },
      { offX: 0.26, offY: -0.22, r: 0.0175 },
    ];
    const holeGeo = new THREE.CircleGeometry(1, 14);
    for (const def of holeDefs) {
      const dir = baseDir
        .clone()
        .addScaledVector(side2, def.offX * 0.42)
        .addScaledVector(up, def.offY * 0.42)
        .normalize();
      const hole = new THREE.Mesh(holeGeo, holeMat);
      hole.position.copy(dir).multiplyScalar(BALL.radius + 0.0008);
      hole.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
      hole.scale.setScalar(def.r);
      this.ballGroup.add(hole);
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
    this.aimStrip = new THREE.Mesh(stripGeo, this.aimStripMat);
    this.aimStrip.position.y = 0.009;
    this.aimStrip.renderOrder = 4;
    this.aimGroup.add(this.aimStrip);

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
    const bar = this.box(1.34, 0.095, 0.075, this.sweepBarMat, 0, 0, 0, { receive: false });
    const lip = this.box(1.38, 0.022, 0.09, brass, 0, 0.055, 0, { receive: false });
    const pad = this.box(1.26, 0.04, 0.085, this.std({ color: 0x1c130e, roughness: 0.9 }), 0, -0.058, 0, {
      receive: false,
    });
    // Support arms reaching up toward the hood.
    const armGeo = new THREE.BoxGeometry(0.045, 1, 0.045);
    const armL = new THREE.Mesh(armGeo, this.sweepBarMat);
    armL.position.set(-0.64, 0.52, -0.02);
    const armR = armL.clone();
    armR.position.x = 0.64;
    this.sweeper.add(bar, lip, pad, armL, armR);
    this.sweeper.position.set(0, 1.62, -15.2);
    this.sweeper.visible = false;
    this.scene.add(this.sweeper);
  }

  /**
   * Place the sweep bar for a progress value in [0,1], or hide it with null.
   * The path: slide out above the deck, drop, rake back through the pins,
   * lift, and tuck away behind the hood.
   */
  setSweep(progress: number | null): void {
    if (progress === null) {
      this.sweeper.visible = false;
      return;
    }
    this.sweeper.visible = true;
    const t = clamp01(progress);
    const frontZ = LANE.headPinZ + 0.44;
    const backZ = LANE.deckEndZ - 0.36;
    let y = 1.66;
    let z = -15.36;
    const restY = 1.66;
    // The tucked position sits behind the hood's front face so the bar
    // disappears into the masking unit.
    const restZ = -15.36;
    if (t < 0.12) {
      const k = easeInOut(t / 0.12);
      z = lerp(restZ, frontZ, k);
      y = restY;
    } else if (t < 0.28) {
      const k = easeInOut((t - 0.12) / 0.16);
      z = frontZ;
      y = lerp(restY, 0.56, k);
    } else if (t < 0.64) {
      const k = easeInOut((t - 0.28) / 0.36);
      z = lerp(frontZ, backZ, k);
      y = 0.56;
    } else if (t < 0.8) {
      const k = easeInOut((t - 0.64) / 0.16);
      z = backZ;
      y = lerp(0.56, restY, k);
    } else {
      const k = easeInOut((t - 0.8) / 0.2);
      z = lerp(backZ, restZ, k);
      y = restY;
    }
    this.sweeper.position.set(0, y, z);
    // Keep the arm tops anchored near the hood: scale arms down as bar drops.
    const arms = this.sweeper.children.slice(3) as THREE.Mesh[];
    const armHeight = Math.max(0.2, 3.25 - y);
    for (const arm of arms) {
      arm.scale.y = armHeight;
      arm.position.y = armHeight / 2 + 0.03;
    }
  }

  // ===========================================================================
  // Dynamic sync
  // ===========================================================================

  syncPins(pins: PinSnapshot[], quats?: ArrayLike<number>): void {
    const target = this.pinSnapshots;
    for (let i = 0; i < PIN.count; i++) {
      const src = pins[i];
      const dst = target[i];
      if (!src) continue;
      dst.x = src.x;
      dst.y = src.y;
      dst.z = src.z;
      dst.active = src.active;
      dst.fallen = src.fallen;
      if (quats && quats.length >= (i + 1) * 4) {
        dst.qx = quats[i * 4];
        dst.qy = quats[i * 4 + 1];
        dst.qz = quats[i * 4 + 2];
        dst.qw = quats[i * 4 + 3];
      }
    }
    this.writePinInstances();
  }

  /** Optional drop-in offset for freshly racked pins (metres above home). */
  setPinDropOffset(offset: number): void {
    const next = Math.max(0, offset);
    if (Math.abs(next - this.pinDropOffset) < 0.00001) return;
    this.pinDropOffset = next;
    if (this.pinMesh) this.writePinInstances();
  }

  writePinInstances(): void {
    const obj = this.tempObj;
    for (let i = 0; i < PIN.count; i++) {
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
      obj.position.set(p.x, p.y + this.pinDropOffset, p.z);
      obj.quaternion.set(p.qx, p.qy, p.qz, p.qw);
      obj.scale.set(1, 1, 1);
      obj.updateMatrix();
      this.pinMesh.setMatrixAt(i, obj.matrix);

      // Grounded blob shadow only while the pin is on the lane/deck.
      const onDeck = p.z > LANE.deckEndZ - 0.02 && p.y > -0.05;
      if (onDeck) {
        const height = Math.max(0, p.y + this.pinDropOffset - 0.08);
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

  syncBall(position: { x: number; y: number; z: number }, quaternion: { x: number; y: number; z: number; w: number }): void {
    this.ballGroup.position.set(position.x, position.y, position.z);
    this.ballGroup.quaternion.set(quaternion.x, quaternion.y, quaternion.z, quaternion.w);
    this.ballGroup.visible = true;

    // Contact shadow sits on whichever surface is under the ball.
    const onLane = position.z > LANE.deckEndZ + 0.02 && position.y > -0.12;
    let supportY = 0;
    if (Math.abs(position.x) > LANE.halfWidth && position.y < BALL.radius - 0.02) {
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
   * Show and aim the guide rail. lateralTarget is the aim offset (metres) at
   * the headpin; power only modulates the brightness slightly.
   */
  setAim(visible: boolean, lateralTarget: number, inGutterWarning = false): void {
    this.aimGroup.visible = visible;
    if (!visible) return;

    const startX = 0;
    const startZ = BALL.startZ - 0.12;
    const endX = lateralTarget;
    const endZ = LANE.headPinZ + 0.26;
    const dx = endX - startX;
    const dz = endZ - startZ; // negative
    const dist = Math.hypot(dx, dz);
    const dirX = dx / dist;
    const dirZ = dz / dist;

    // Strip: geometry extends along local +Y, which becomes forward (-Z)
    // once laid flat and then yawed toward the aim target.
    const yaw = Math.atan2(-dirX, -dirZ);
    this.aimStrip.position.set(startX, 0.01, startZ);
    this.aimStrip.rotation.order = 'YXZ';
    this.aimStrip.rotation.set(-Math.PI / 2, yaw, 0);
    this.aimStrip.scale.set(1, dist, 1);

    const warnColor = inGutterWarning ? 0xd86945 : 0xf3be6d;
    this.aimRingMat.color.setHex(warnColor);
    this.aimStripMat.color.setHex(warnColor);
    this.aimStripMat.opacity = inGutterWarning ? 0.28 : 0.36;

    this.aimRing.position.set(endX, 0.013, endZ);
    // Subtle pulse-free double ring: second thin ring inside for clarity.
    for (let i = 0; i < this.aimChevrons.length; i++) {
      const d = 0.62 + i * 0.42;
      const chev = this.aimChevrons[i];
      chev.position.set(startX + dirX * d, 0.013, startZ + dirZ * d);
      chev.rotation.y = yaw;
    }
  }

  getBallScreenPoint(): { x: number; y: number } {
    const v = new THREE.Vector3(0, BALL.radius, BALL.startZ).project(this.camera);
    return { x: (v.x * 0.5 + 0.5) * this.width, y: (-v.y * 0.5 + 0.5) * this.height };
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

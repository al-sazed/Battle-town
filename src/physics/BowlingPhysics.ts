import * as CANNON from 'cannon-es';
import { BALL, BUMPER, LANE, LANE_SPAN, PIN, PIN_HOMES } from '../game/constants';

export type ImpactKind =
  | 'ball-pin'
  | 'pin-pin'
  | 'pin-lane'
  | 'pin-wall'
  | 'ball-wall'
  | 'ball-bumper'
  | 'ball-gutter';

export interface ImpactEvent {
  kind: ImpactKind;
  /** Closing speed in metres per second. */
  strength: number;
  pin?: number;
}

export type ImpactHandler = (event: ImpactEvent) => void;

export interface BallLaunch {
  /** Release position (world space). */
  position?: { x: number; y: number; z: number };
  /** Release orientation; the visual ball keeps its holes aligned through release. */
  quaternion?: { x: number; y: number; z: number; w: number };
  /** Explicit release velocity; when omitted the ball is aimed at `lateralTarget`. */
  velocity?: { x: number; y: number; z: number };
  /** Extra angular velocity (rad/s) added on top of true rolling. */
  angularVelocity?: { x: number; y: number; z: number };
}

export interface TrajectoryPoint {
  x: number;
  z: number;
}

interface BodyTag {
  type: 'ball' | 'pin' | 'lane' | 'gutter' | 'wall' | 'bumper' | 'pit' | 'deck';
  pin?: number;
}

export interface PhysicsOptions {
  /** True = physical oak bumper rails (bank shots); false = open gutters. */
  rails?: boolean;
}

const UP = new CANNON.Vec3(0, 1, 0);

/**
 * Lightweight cannon-es simulation for a single lane.
 *
 * Only the ball and up to ten pins are dynamic. The lane, gutters, pit and
 * kickbacks are static boxes; contact materials are tuned so the ball rolls
 * with true rolling angular velocity and pins topple from real collisions.
 *
 * One instance owns one physical lane. All positions are world-space; the lane
 * geometry itself sits at the lane's centre X (see LANE_SPAN.centerX).
 */
export class BowlingPhysics {
  readonly laneIndex: number;
  readonly laneCenterX: number;
  readonly world: CANNON.World;
  readonly ball: CANNON.Body;

  readonly pins: PinSnapshot[] = [];
  private readonly pinBodies: CANNON.Body[] = [];
  private readonly pinDownFlags: boolean[] = [];
  private readonly pinActiveFlags: boolean[] = [];
  private readonly tags = new Map<number, BodyTag>();
  private readonly railBodies: CANNON.Body[] = [];
  private railsEnabled: boolean;

  private accumulator = 0;
  private readonly fixedStep = 1 / 120;
  private hook = 0;
  private rolling = false;
  private gutterAnnounced = false;
  private inGutter = false;

  constructor(
    private readonly onImpact: ImpactHandler,
    laneIndex: number,
    options: PhysicsOptions = {},
  ) {
    this.laneIndex = laneIndex;
    this.laneCenterX = LANE_SPAN.centerX(laneIndex);
    this.railsEnabled = options.rails ?? true;
    this.world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.82, 0) });
    this.world.broadphase = new CANNON.SAPBroadphase(this.world);
    (this.world.broadphase as CANNON.SAPBroadphase).axisIndex = 2;
    this.world.allowSleep = true;
    const solver = this.world.solver as unknown as { iterations: number; tolerance: number };
    solver.iterations = 14;
    solver.tolerance = 0.0005;

    const ballMat = new CANNON.Material('ball');
    const pinMat = new CANNON.Material('pin');
    const laneMat = new CANNON.Material('lane');
    const wallMat = new CANNON.Material('wall');
    const bumperMat = new CANNON.Material('bumper');

    const contact = (
      a: CANNON.Material,
      b: CANNON.Material,
      friction: number,
      restitution: number,
    ) =>
      this.world.addContactMaterial(
        new CANNON.ContactMaterial(a, b, {
          friction,
          restitution,
          contactEquationStiffness: 1e7,
          contactEquationRelaxation: 3,
          frictionEquationStiffness: 1e7,
          frictionEquationRelaxation: 3,
        }),
      );

    contact(ballMat, laneMat, 0.035, 0.04);
    contact(ballMat, pinMat, 0.004, 0.50);
    contact(pinMat, pinMat, 0.08, 0.48);
    contact(pinMat, laneMat, 0.28, 0.16);
    contact(ballMat, wallMat, 0.03, 0.12);
    contact(pinMat, wallMat, 0.16, 0.28);
    contact(ballMat, bumperMat, 0.045, 0.78);
    contact(pinMat, bumperMat, 0.2, 0.26);
    this.world.defaultContactMaterial.friction = 0.25;
    this.world.defaultContactMaterial.restitution = 0.12;

    this.buildStaticWorld(laneMat, wallMat, bumperMat);
    this.ball = this.buildBall(ballMat);

    for (const home of PIN_HOMES) {
      const body = this.buildPinBody(pinMat, this.laneCenterX + home.x, home.z);
      this.pinBodies.push(body);
      this.pinDownFlags.push(false);
      this.pinActiveFlags.push(true);
      this.tags.set(body.id, { type: 'pin', pin: home.num });
      this.world.addBody(body);
      this.pins.push({
        num: home.num,
        active: true,
        fallen: false,
        standing: true,
        x: this.laneCenterX + home.x,
        y: PIN.com,
        z: home.z,
      });
    }

    this.watchCollisions(this.ball);
    for (const body of this.pinBodies) this.watchCollisions(body);
    this.resetBall();
    this.syncSnapshots();
  }

  private watchCollisions(source: CANNON.Body): void {
    source.addEventListener(
      'collide',
      ((event: { body: CANNON.Body }) => this.handleCollide(source, event.body)) as never,
    );
  }

  /** Collision events drive feedback only; Cannon keeps control of resolution. */
  private handleCollide(source: CANNON.Body, other: CANNON.Body): void {
    const a = this.tags.get(source.id);
    const b = this.tags.get(other.id);
    if (!a || !b) return;

    const bothDynamic =
      (a.type === 'ball' || a.type === 'pin') &&
      (b.type === 'ball' || b.type === 'pin');
    if (bothDynamic && source.id > other.id) return;

    const relativeSpeed = Math.hypot(
      source.velocity.x - other.velocity.x,
      source.velocity.y - other.velocity.y,
      source.velocity.z - other.velocity.z,
    );
    if (relativeSpeed < 0.22) return;

    const pair = (x: BodyTag['type'], y: BodyTag['type']): boolean =>
      (a.type === x && b.type === y) || (a.type === y && b.type === x);

    let kind: ImpactKind | null = null;
    if (pair('ball', 'pin')) kind = 'ball-pin';
    else if (a.type === 'pin' && b.type === 'pin') kind = 'pin-pin';
    else if (
      pair('pin', 'lane') ||
      pair('pin', 'gutter') ||
      pair('pin', 'deck') ||
      pair('pin', 'pit')
    ) kind = 'pin-lane';
    else if (pair('pin', 'wall') || pair('pin', 'bumper')) kind = 'pin-wall';
    else if (pair('ball', 'wall')) kind = 'ball-wall';
    else if (pair('ball', 'bumper')) kind = 'ball-bumper';

    if (kind) {
      this.onImpact({
        kind,
        strength: Math.min(relativeSpeed, 9),
        pin: a.pin ?? b.pin,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Static geometry (one lane)
  // ---------------------------------------------------------------------------

  private addStaticBox(
    halfX: number,
    halfY: number,
    halfZ: number,
    x: number,
    y: number,
    z: number,
    material: CANNON.Material,
    tag: BodyTag,
  ): CANNON.Body {
    const body = new CANNON.Body({
      mass: 0,
      material,
      type: CANNON.Body.STATIC,
      shape: new CANNON.Box(new CANNON.Vec3(halfX, halfY, halfZ)),
      position: new CANNON.Vec3(x, y, z),
    });
    this.tags.set(body.id, tag);
    this.world.addBody(body);
    return body;
  }

  private buildStaticWorld(
    laneMat: CANNON.Material,
    wallMat: CANNON.Material,
    bumperMat: CANNON.Material,
  ): void {
    const cx = this.laneCenterX;
    const zStart = LANE.approachStartZ;
    const zEnd = LANE.deckEndZ;
    const length = zStart - zEnd;
    const centerZ = (zStart + zEnd) / 2;

    // The lane (also the approach floor) — top surface is y = 0.
    this.addStaticBox(LANE.halfWidth, 0.25, length / 2, cx, -0.25, centerZ, laneMat, {
      type: 'lane',
    });

    // Pit floor, back wall and pit side walls.
    const pitLength = LANE.deckEndZ - LANE.pitEndZ;
    const pitCenter = (LANE.deckEndZ + LANE.pitEndZ) / 2;
    const pitFloorTop = LANE.pitFloorY;
    this.addStaticBox(0.82, 0.1, pitLength / 2, cx, pitFloorTop - 0.1, pitCenter, wallMat, {
      type: 'pit',
    });
    this.addStaticBox(0.82, 1.2, 0.06, cx, pitFloorTop + 1.0, LANE.pitEndZ - 0.06, wallMat, {
      type: 'wall',
    });

    // Gutters sit below the lane edge and are boxed in by the kickbacks.
    const gutterFloorTop = LANE.gutterTopY;
    const gutterCenterX = LANE.halfWidth + LANE.gutterWidth / 2;
    const wallCenterX = LANE.outerWallX + 0.035;
    for (const side of [-1, 1]) {
      // Gutter floor
      this.addStaticBox(
        LANE.gutterWidth / 2 + 0.01,
        0.08,
        length / 2,
        cx + side * gutterCenterX,
        gutterFloorTop - 0.08,
        centerZ,
        laneMat,
        { type: 'gutter' },
      );
      // Outer kickback wall, extending around the pit too.
      const wallZStart = zStart;
      const wallZEnd = LANE.pitEndZ - 0.1;
      const wallLen = wallZStart - wallZEnd;
      // Tall hidden collision wall keeps pins in this lane; the visible
      // kickback rail is much lower and purely decorative.
      this.addStaticBox(
        0.04,
        1.15,
        wallLen / 2,
        cx + side * wallCenterX,
        0.65,
        (wallZStart + wallZEnd) / 2,
        wallMat,
        { type: 'wall' },
      );

      // Physical bumper-rail bodies. Their inner faces sit exactly on the lane
      // edge (x = ±halfWidth relative to the lane centre) so the visible oak
      // rails match what the ball hits.
      const railZStart = 0.34;
      const railZEnd = LANE.deckEndZ + 0.04;
      const railHalfZ = (railZStart - railZEnd) / 2;
      const railBody = this.addStaticBox(
        BUMPER.halfWidth,
        BUMPER.height / 2,
        railHalfZ,
        cx + side * (LANE.halfWidth + BUMPER.halfWidth),
        BUMPER.height / 2,
        (railZStart + railZEnd) / 2,
        bumperMat,
        { type: 'bumper' },
      );
      this.railBodies.push(railBody);
    }
    this.applyRailBodies();
  }

  private applyRailBodies(): void {
    for (const body of this.railBodies) {
      const inWorld = this.world.bodies.includes(body);
      if (this.railsEnabled && !inWorld) {
        this.world.addBody(body);
      } else if (!this.railsEnabled && inWorld) {
        this.world.removeBody(body);
      }
    }
  }

  /** Switch between bumper rails and open gutters. */
  setRails(enabled: boolean): void {
    if (this.railsEnabled === enabled) return;
    this.railsEnabled = enabled;
    this.applyRailBodies();
  }

  get hasRails(): boolean {
    return this.railsEnabled;
  }

  // ---------------------------------------------------------------------------
  // Dynamic bodies
  // ---------------------------------------------------------------------------

  private buildBall(material: CANNON.Material): CANNON.Body {
    const body = new CANNON.Body({
      mass: BALL.mass,
      material,
      shape: new CANNON.Sphere(BALL.radius),
      position: new CANNON.Vec3(this.laneCenterX, BALL.radius + 0.002, BALL.startZ),
      linearDamping: 0.003,
      angularDamping: 0.012,
      allowSleep: true,
      sleepSpeedLimit: 0.08,
      sleepTimeLimit: 0.45,
    });
    this.tags.set(body.id, { type: 'ball' });
    this.world.addBody(body);
    return body;
  }

  private buildPinBody(material: CANNON.Material, x: number, z: number): CANNON.Body {
    const body = new CANNON.Body({
      mass: PIN.mass,
      material,
      position: new CANNON.Vec3(x, PIN.com, z),
      linearDamping: 0.006,
      angularDamping: 0.06,
      allowSleep: true,
      sleepSpeedLimit: 0.14,
      sleepTimeLimit: 0.45,
    });

    // A smooth, overlapping compound profile. The sections meet at matching
    // radii so there is no overhanging "step" for the ball to climb at impact.
    // Offsets are relative to the body origin at the pin's centre of mass.
    body.addShape(new CANNON.Cylinder(0.0605, 0.047, 0.11, 10), new CANNON.Vec3(0, -0.125, 0));
    body.addShape(new CANNON.Cylinder(0.032, 0.0605, 0.21, 10), new CANNON.Vec3(0, 0.035, 0));
    body.addShape(new CANNON.Sphere(0.039), new CANNON.Vec3(0, 0.155, 0));
    body.updateMassProperties();
    return body;
  }

  // ---------------------------------------------------------------------------
  // Game control
  // ---------------------------------------------------------------------------

  resetBall(): void {
    const body = this.ball;
    body.position.set(this.laneCenterX, BALL.radius + 0.002, BALL.startZ);
    body.previousPosition.copy(body.position);
    body.interpolatedPosition.copy(body.position);
    body.quaternion.set(0, 0, 0, 1);
    body.previousQuaternion.copy(body.quaternion);
    body.interpolatedQuaternion.copy(body.quaternion);
    body.velocity.setZero();
    body.angularVelocity.setZero();
    body.force.setZero();
    body.torque.setZero();
    body.sleep();
    this.rolling = false;
    this.hook = 0;
    this.gutterAnnounced = false;
    this.inGutter = false;
    this.accumulator = 0;
  }

  /**
   * Send the ball down the lane toward a lateral target at the headpin.
   * `lateralTarget` is relative to the lane centre (negative = left).
   */
  launchBall(speed: number, lateralTarget: number, hook: number, launch?: BallLaunch): void {
    const body = this.ball;
    const targetX = this.laneCenterX + lateralTarget;
    if (launch?.position) {
      body.position.set(launch.position.x, launch.position.y, launch.position.z);
      body.previousPosition.copy(body.position);
      body.interpolatedPosition.copy(body.position);
    }
    if (launch?.quaternion) {
      const q = launch.quaternion;
      body.quaternion.set(q.x, q.y, q.z, q.w);
      body.quaternion.normalize();
      body.previousQuaternion.copy(body.quaternion);
      body.interpolatedQuaternion.copy(body.quaternion);
    }
    const dx = targetX - body.position.x;
    const dz = LANE.headPinZ - body.position.z;
    const len = Math.hypot(dx, dz);
    const vx = launch?.velocity ? launch.velocity.x : (dx / len) * speed;
    const vy = launch?.velocity ? launch.velocity.y : 0;
    const vz = launch?.velocity ? launch.velocity.z : (dz / len) * speed;

    body.wakeUp();
    body.velocity.set(vx, vy, vz);
    // True rolling without slipping along the actual launch direction:
    // omega = (-vz / R, 0, vx / R) for a ball of radius R moving on -Y.
    const extra = launch?.angularVelocity;
    body.angularVelocity.set(
      vz / BALL.radius + (extra?.x ?? 0),
      extra?.y ?? 0,
      -vx / BALL.radius + (extra?.z ?? 0),
    );
    body.force.setZero();
    body.torque.setZero();
    this.hook = hook;
    this.rolling = true;
    this.accumulator = 0;
    this.gutterAnnounced = false;
    this.inGutter = false;
  }

  /**
   * Advance the simulation with a fixed 120 Hz internal clock.
   * Call only while a ball is rolling on this lane.
   */
  step(dt: number): void {
    if (!this.rolling) return;
    this.accumulator += Math.min(dt, 0.05);

    let steps = 0;
    while (this.accumulator >= this.fixedStep && steps < 5) {
      this.applyRollingForces();
      this.world.step(this.fixedStep);
      this.accumulator -= this.fixedStep;
      steps++;
    }
    if (steps === 5) this.accumulator = 0;

    this.trackGutter();
    this.syncSnapshots();
  }

  private applyRollingForces(): void {
    if (this.hook === 0) return;
    const body = this.ball;
    const rx = body.position.x - this.laneCenterX;
    const onLane =
      body.position.y < BALL.radius + 0.045 &&
      body.position.y > BALL.radius - 0.04 &&
      Math.abs(rx) < LANE.halfWidth - 0.015 &&
      body.position.z > LANE.headPinZ + 0.2 &&
      body.position.z < BALL.startZ + 0.1;
    if (!onLane) return;
    body.force.x += this.hook * BALL.hookAcceleration * BALL.mass;
  }

  private trackGutter(): void {
    const b = this.ball;
    // Only the lane itself counts: past the deck the ball is falling into
    // the pit, which also sits below lane level and must not read as a gutter.
    const rx = Math.abs(b.position.x - this.laneCenterX);
    const inGutterNow =
      b.position.z < BALL.startZ - 0.3 &&
      b.position.z > LANE.deckEndZ + 0.02 &&
      rx > LANE.halfWidth + 0.06 &&
      b.position.y < BALL.radius - 0.05;
    if (inGutterNow && !this.inGutter) {
      this.inGutter = true;
      if (!this.gutterAnnounced) {
        this.gutterAnnounced = true;
        this.onImpact({ kind: 'ball-gutter', strength: 2.2 });
      }
    }
  }

  /** True once the ball has dropped into a gutter. */
  ballIsInGutter(): boolean {
    return this.inGutter;
  }

  /** True when the ball has essentially settled. */
  isQuiet(threshold: number): boolean {
    if (
      this.ball.velocity.length() >= threshold ||
      this.ball.angularVelocity.length() >= threshold * 0.5
    ) return false;

    // A turn is not finished while any pin is still tumbling.
    for (let i = 0; i < this.pinBodies.length; i++) {
      if (!this.pinActiveFlags[i]) continue;
      const pin = this.pinBodies[i];
      if (
        pin.velocity.length() >= threshold ||
        pin.angularVelocity.length() >= threshold * 0.75
      ) return false;
    }
    return true;
  }

  get isRolling(): boolean {
    return this.rolling;
  }

  /** Stop the simulation (used once a roll has fully settled). */
  stopRolling(): void {
    this.rolling = false;
  }

  /** Evaluate which active pins are down and latch that result. */
  evaluatePins(): number {
    let downCount = 0;
    for (let i = 0; i < this.pinBodies.length; i++) {
      if (!this.pinActiveFlags[i]) {
        // Pins removed after an earlier delivery are not part of this count.
        this.pinDownFlags[i] = true;
        continue;
      }
      if (this.pinDownFlags[i]) {
        downCount++;
        continue;
      }
      if (this.isPinBodyDown(i)) {
        this.pinDownFlags[i] = true;
        downCount++;
      }
    }
    this.syncSnapshots();
    return downCount;
  }

  private isPinBodyDown(index: number): boolean {
    const body = this.pinBodies[index];
    const home = PIN_HOMES[index];
    const up = body.quaternion.vmult(UP, new CANNON.Vec3());
    const tilt = Math.acos(Math.max(-1, Math.min(1, up.y)));
    const displacement = Math.hypot(body.position.x - (this.laneCenterX + home.x), body.position.z - home.z);
    return (
      tilt > PIN.downTilt ||
      body.position.y < PIN.com - PIN.downDrop ||
      displacement > PIN.downDisplacement
    );
  }

  /** Remove fallen pins from the world. Returns their pin numbers. */
  removeFallenPins(): number[] {
    const removed: number[] = [];
    for (let i = 0; i < this.pinBodies.length; i++) {
      if (this.pinActiveFlags[i] && this.pinDownFlags[i]) {
        this.world.removeBody(this.pinBodies[i]);
        this.pinActiveFlags[i] = false;
        removed.push(PIN_HOMES[i].num);
      }
    }
    this.syncSnapshots();
    return removed;
  }

  /** Remove every pin currently in the rack (including standing ones). */
  removeAllPins(): void {
    for (let i = 0; i < this.pinBodies.length; i++) {
      if (this.pinActiveFlags[i]) {
        this.world.removeBody(this.pinBodies[i]);
        this.pinActiveFlags[i] = false;
      }
    }
    this.syncSnapshots();
  }

  /** Put a complete fresh rack on the deck. */
  rackAllPins(): void {
    for (let i = 0; i < this.pinBodies.length; i++) {
      const home = PIN_HOMES[i];
      const body = this.pinBodies[i];
      body.position.set(this.laneCenterX + home.x, PIN.com, home.z);
      body.previousPosition.copy(body.position);
      body.interpolatedPosition.copy(body.position);
      body.quaternion.set(0, 0, 0, 1);
      body.previousQuaternion.copy(body.quaternion);
      body.interpolatedQuaternion.copy(body.quaternion);
      body.velocity.setZero();
      body.angularVelocity.setZero();
      body.force.setZero();
      body.torque.setZero();
      body.sleep();
      if (!this.pinActiveFlags[i]) {
        this.pinActiveFlags[i] = true;
        this.world.addBody(body);
      }
      this.pinDownFlags[i] = false;
    }
    this.syncSnapshots();
  }

  /**
   * Remove every active pin except the listed pin numbers. Used after a fresh
   * rack to restore a keep-rack (second ball) that keeps only the pins which
   * were still standing.
   */
  removeStandingPinsExcept(pinNumbers: number[]): void {
    const keep = new Set(pinNumbers);
    for (let i = 0; i < this.pinBodies.length; i++) {
      const num = PIN_HOMES[i].num;
      if (this.pinActiveFlags[i] && !keep.has(num)) {
        this.world.removeBody(this.pinBodies[i]);
        this.pinActiveFlags[i] = false;
        this.pinDownFlags[i] = true;
      }
    }
    this.syncSnapshots();
  }

  syncSnapshots(): void {
    for (let i = 0; i < this.pinBodies.length; i++) {
      const body = this.pinBodies[i];
      const snap = this.pins[i];
      if (!this.pinActiveFlags[i]) {
        snap.active = false;
        continue;
      }
      snap.active = true;
      snap.x = body.position.x;
      snap.y = body.position.y;
      snap.z = body.position.z;
      snap.fallen = this.pinDownFlags[i];
      snap.standing = !this.pinDownFlags[i] && !this.isPinBodyDown(i);
    }
  }

  getPinQuaternions(out: Float32Array): void {
    for (let i = 0; i < this.pinBodies.length; i++) {
      const q = this.pinBodies[i].quaternion;
      out[i * 4] = q.x;
      out[i * 4 + 1] = q.y;
      out[i * 4 + 2] = q.z;
      out[i * 4 + 3] = q.w;
    }
  }

  // ---------------------------------------------------------------------------
  // Trajectory prediction (real physics, not a clamped line)
  // ---------------------------------------------------------------------------
}

export interface PinSnapshot {
  num: number;
  active: boolean;
  fallen: boolean;
  /** Standing upright and still part of the rack. */
  standing: boolean;
  x: number;
  y: number;
  z: number;
}

/**
 * Predictor worlds are static-only replicas of each lane's playable geometry.
 * A scratch ball is launched into them and stepped with the same contact
 * materials, so the preview shows genuine bumper rebounds, hook curve and
 * gutter drop instead of an analytic guess.
 */
const predictorWorlds: CANNON.World[] = [];
const predictorBalls: CANNON.Body[] = [];
let predictorBuilt = false;

function ensurePredictorWorlds(): void {
  if (predictorBuilt) return;
  predictorBuilt = true;

  const ballMat = new CANNON.Material('pred-ball');
  const laneMat = new CANNON.Material('pred-lane');
  const wallMat = new CANNON.Material('pred-wall');
  const bumperMat = new CANNON.Material('pred-bumper');

  const addContact = (a: CANNON.Material, b: CANNON.Material, friction: number, restitution: number): void => {
    for (let i = 0; i < LANE_SPAN.count; i++) {
      const w = predictorWorlds[i];
      if (w) {
        w.addContactMaterial(
          new CANNON.ContactMaterial(a, b, {
            friction,
            restitution,
            contactEquationStiffness: 1e7,
            contactEquationRelaxation: 3,
            frictionEquationStiffness: 1e7,
            frictionEquationRelaxation: 3,
          }),
        );
      }
    }
  };

  addContact(ballMat, laneMat, 0.035, 0.04);
  addContact(ballMat, wallMat, 0.03, 0.12);
  addContact(ballMat, bumperMat, 0.045, 0.78);

  for (let i = 0; i < LANE_SPAN.count; i++) {
    const cx = LANE_SPAN.centerX(i);
    const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.82, 0) });
    world.broadphase = new CANNON.SAPBroadphase(world);
    (world.broadphase as CANNON.SAPBroadphase).axisIndex = 2;
    world.allowSleep = false;
    predictorWorlds.push(world);

    const addBox = (
      hx: number,
      hy: number,
      hz: number,
      x: number,
      y: number,
      z: number,
      mat: CANNON.Material,
    ): void => {
      const body = new CANNON.Body({
        mass: 0,
        material: mat,
        type: CANNON.Body.STATIC,
        shape: new CANNON.Box(new CANNON.Vec3(hx, hy, hz)),
        position: new CANNON.Vec3(x, y, z),
      });
      world.addBody(body);
    };

    const zStart = LANE.approachStartZ;
    const zEnd = LANE.deckEndZ;
    const length = zStart - zEnd;
    const centerZ = (zStart + zEnd) / 2;
    addBox(LANE.halfWidth, 0.25, length / 2, cx, -0.25, centerZ, laneMat);

    const pitLength = LANE.deckEndZ - LANE.pitEndZ;
    const pitCenter = (LANE.deckEndZ + LANE.pitEndZ) / 2;
    addBox(0.82, 0.1, pitLength / 2, cx, LANE.pitFloorY - 0.1, pitCenter, wallMat);
    addBox(0.82, 1.2, 0.06, cx, LANE.pitFloorY + 1.0, LANE.pitEndZ - 0.06, wallMat);

    const gutterCenterX = LANE.halfWidth + LANE.gutterWidth / 2;
    const wallCenterX = LANE.outerWallX + 0.035;
    for (const side of [-1, 1]) {
      addBox(
        LANE.gutterWidth / 2 + 0.01,
        0.08,
        length / 2,
        cx + side * gutterCenterX,
        LANE.gutterTopY - 0.08,
        centerZ,
        laneMat,
      );
      const wallZStart = zStart;
      const wallZEnd = LANE.pitEndZ - 0.1;
      addBox(
        0.04,
        1.15,
        (wallZStart - wallZEnd) / 2,
        cx + side * wallCenterX,
        0.65,
        (wallZStart + wallZEnd) / 2,
        wallMat,
      );
    }

    const ball = new CANNON.Body({
      mass: BALL.mass,
      material: ballMat,
      shape: new CANNON.Sphere(BALL.radius),
      linearDamping: 0.003,
      angularDamping: 0.012,
      allowSleep: true,
    });
    predictorBalls.push(ball);
    world.addBody(ball);
  }
}

/**
 * Simulate one throw with the real physics engine and return the ball's
 * centre points along the way, in world space, starting at the release point.
 *
 * The path stops when the ball leaves the playable geometry (past the outer
 * kickback walls or into the pit) or comes to rest, so the preview never
 * drifts outside the lane and its bumpers.
 */
export function predictTrajectory(
  laneIndex: number,
  speed: number,
  lateralTarget: number,
  hook: number,
  launch: {
    position: { x: number; y: number; z: number };
    quaternion?: { x: number; y: number; z: number; w: number };
    velocity?: { x: number; y: number; z: number };
  },
): TrajectoryPoint[] {
  ensurePredictorWorlds();
  const cx = LANE_SPAN.centerX(laneIndex);
  const world = predictorWorlds[laneIndex];
  const ball = predictorBalls[laneIndex];

  ball.position.set(cx, BALL.radius + 0.002, BALL.startZ);
  ball.previousPosition.copy(ball.position);
  ball.interpolatedPosition.copy(ball.position);
  ball.quaternion.set(0, 0, 0, 1);
  ball.velocity.setZero();
  ball.angularVelocity.setZero();
  ball.force.setZero();
  ball.torque.setZero();
  ball.wakeUp();

  const targetX = cx + lateralTarget;
  if (launch.position) {
    ball.position.set(launch.position.x, launch.position.y, launch.position.z);
    ball.previousPosition.copy(ball.position);
    ball.interpolatedPosition.copy(ball.position);
  }
  const dx = targetX - ball.position.x;
  const dz = LANE.headPinZ - ball.position.z;
  const len = Math.hypot(dx, dz);
  const vx = launch.velocity ? launch.velocity.x : (dx / len) * speed;
  const vy = launch.velocity ? launch.velocity.y : 0;
  const vz = launch.velocity ? launch.velocity.z : (dz / len) * speed;
  ball.velocity.set(vx, vy, vz);
  ball.angularVelocity.set(vz / BALL.radius, 0, -vx / BALL.radius);

  const points: TrajectoryPoint[] = [];
  const outerLimit = Math.abs(LANE_SPAN.outerWallX(laneIndex)) + 0.05;
  const recordInterval = 0.05;
  let accumulator = 0;
  let lastRecord = -recordInterval;
  const fixedStep = 1 / 120;
  const maxTime = 5;
  let time = 0;

  while (time < maxTime) {
    const stepDt = Math.min(fixedStep, maxTime - time);
    // Hook force: same rule as the live simulation, lane-relative.
    if (hook !== 0) {
      const rx = ball.position.x - cx;
      const onLane =
        ball.position.y < BALL.radius + 0.045 &&
        ball.position.y > BALL.radius - 0.04 &&
        Math.abs(rx) < LANE.halfWidth - 0.015 &&
        ball.position.z > LANE.headPinZ + 0.2 &&
        ball.position.z < BALL.startZ + 0.1;
      if (onLane) ball.force.x += hook * BALL.hookAcceleration * BALL.mass;
    }
    world.step(fixedStep);
    time += stepDt;
    accumulator += stepDt;

    if (accumulator >= lastRecord + recordInterval || time >= maxTime) {
      points.push({ x: ball.position.x, z: ball.position.z });
      lastRecord = time;
      accumulator = 0;
    }

    const rx = Math.abs(ball.position.x - cx);
    const stopped = ball.velocity.lengthSquared() < 0.0004 && ball.position.z < BALL.startZ - 1;
    const outOfPlay = rx > outerLimit || ball.position.z < LANE.pitEndZ - 0.5;
    if (stopped || outOfPlay) break;
  }

  return points;
}

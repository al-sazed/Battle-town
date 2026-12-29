import * as CANNON from 'cannon-es';
import { BALL, LANE, PIN, PIN_HOMES } from '../game/constants';

export type ImpactKind =
  | 'ball-pin'
  | 'pin-pin'
  | 'pin-lane'
  | 'pin-wall'
  | 'ball-wall'
  | 'ball-gutter';

export interface ImpactEvent {
  kind: ImpactKind;
  /** Closing speed in metres per second. */
  strength: number;
  pin?: number;
}

export type ImpactHandler = (event: ImpactEvent) => void;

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

interface BodyTag {
  type: 'ball' | 'pin' | 'lane' | 'gutter' | 'wall' | 'pit' | 'deck';
  pin?: number;
}

const UP = new CANNON.Vec3(0, 1, 0);

/**
 * Lightweight cannon-es simulation for a single lane.
 *
 * Only the ball and up to ten pins are dynamic. The lane, gutters, pit and
 * kickbacks are static boxes; contact materials are tuned so the ball rolls
 * with true rolling angular velocity and pins topple from real collisions.
 */
export class BowlingPhysics {
  readonly world: CANNON.World;
  readonly ball: CANNON.Body;

  readonly pins: PinSnapshot[] = [];
  private readonly pinBodies: CANNON.Body[] = [];
  private readonly pinDownFlags: boolean[] = [];
  private readonly pinActiveFlags: boolean[] = [];
  private readonly tags = new Map<number, BodyTag>();
  private readonly ballStart = new CANNON.Vec3(0, BALL.radius + 0.002, BALL.startZ);

  private accumulator = 0;
  private readonly fixedStep = 1 / 120;
  private hook = 0;
  private rolling = false;
  private gutterAnnounced = false;
  private inGutter = false;

  constructor(private readonly onImpact: ImpactHandler) {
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

    // Low ball/lane friction keeps the pre-set rolling motion alive.
    contact(ballMat, laneMat, 0.035, 0.04);
    // Lively but not pinball-like ball/pin and pin/pin response.
    contact(ballMat, pinMat, 0.004, 0.50);
    contact(pinMat, pinMat, 0.08, 0.48);
    contact(pinMat, laneMat, 0.28, 0.16);
    contact(ballMat, wallMat, 0.03, 0.12);
    contact(pinMat, wallMat, 0.16, 0.28);
    this.world.defaultContactMaterial.friction = 0.25;
    this.world.defaultContactMaterial.restitution = 0.12;

    this.buildStaticWorld(laneMat, wallMat);
    this.ball = this.buildBall(ballMat);

    for (const home of PIN_HOMES) {
      const body = this.buildPinBody(pinMat, home.x, home.z);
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
        x: home.x,
        y: PIN.com,
        z: home.z,
      });
    }

    this.world.addEventListener('collide', this.handleCollide as never);
    this.resetBall();
    this.syncSnapshots();
  }

  // ---------------------------------------------------------------------------
  // Static geometry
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

  private buildStaticWorld(laneMat: CANNON.Material, wallMat: CANNON.Material): void {
    const zStart = LANE.approachStartZ;
    const zEnd = LANE.deckEndZ;
    const length = zStart - zEnd;
    const centerZ = (zStart + zEnd) / 2;

    // The lane (also the approach floor) — top surface is y = 0.
    this.addStaticBox(LANE.halfWidth, 0.25, length / 2, 0, -0.25, centerZ, laneMat, {
      type: 'lane',
    });

    // Pit floor, back wall and pit side walls.
    const pitLength = LANE.deckEndZ - LANE.pitEndZ;
    const pitCenter = (LANE.deckEndZ + LANE.pitEndZ) / 2;
    const pitFloorTop = LANE.pitFloorY;
    this.addStaticBox(0.82, 0.1, pitLength / 2, 0, pitFloorTop - 0.1, pitCenter, wallMat, {
      type: 'pit',
    });
    this.addStaticBox(0.82, 1.2, 0.06, 0, pitFloorTop + 1.0, LANE.pitEndZ - 0.06, wallMat, {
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
        side * gutterCenterX,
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
        side * wallCenterX,
        0.65,
        (wallZStart + wallZEnd) / 2,
        wallMat,
        { type: 'wall' },
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Dynamic bodies
  // ---------------------------------------------------------------------------

  private buildBall(material: CANNON.Material): CANNON.Body {
    const body = new CANNON.Body({
      mass: BALL.mass,
      material,
      shape: new CANNON.Sphere(BALL.radius),
      position: this.ballStart.clone(),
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
    body.position.copy(this.ballStart);
    body.previousPosition.copy(this.ballStart);
    body.interpolatedPosition.copy(this.ballStart);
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

  /** Send the ball down the lane toward a lateral target at the headpin. */
  launchBall(speed: number, lateralTarget: number, hook: number): void {
    const body = this.ball;
    const dx = lateralTarget - body.position.x;
    const dz = LANE.headPinZ - body.position.z;
    const len = Math.hypot(dx, dz);

    body.wakeUp();
    body.velocity.set((dx / len) * speed, 0, (dz / len) * speed);
    // True rolling without slipping along the actual launch direction:
    // omega = (-vz / R, 0, vx / R) for a ball of radius R moving on -Y.
    const vx = (dx / len) * speed;
    const vz = (dz / len) * speed;
    body.angularVelocity.set(vz / BALL.radius, 0, -vx / BALL.radius);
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
   * Call only while the game is active.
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
    const onLane =
      body.position.y < BALL.radius + 0.045 &&
      body.position.y > BALL.radius - 0.04 &&
      Math.abs(body.position.x) < LANE.halfWidth - 0.015 &&
      body.position.z > LANE.headPinZ + 0.2 &&
      body.position.z < BALL.startZ + 0.1;
    if (!onLane) return;
    body.force.x += this.hook * BALL.hookAcceleration * BALL.mass;
  }

  private trackGutter(): void {
    const b = this.ball;
    // Only the lane itself counts: past the deck the ball is falling into
    // the pit, which also sits below lane level and must not read as a gutter.
    const inGutterNow =
      b.position.z < BALL.startZ - 0.3 &&
      b.position.z > LANE.deckEndZ + 0.02 &&
      Math.abs(b.position.x) > LANE.halfWidth + 0.06 &&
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
    const displacement = Math.hypot(body.position.x - home.x, body.position.z - home.z);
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
      body.position.set(home.x, PIN.com, home.z);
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

  /** Keep only standing pins after a sweep; returns the standing count. */
  standingCount(): number {
    let count = 0;
    for (let i = 0; i < this.pinBodies.length; i++) {
      if (this.pinActiveFlags[i] && !this.pinDownFlags[i]) count++;
    }
    return count;
  }

  pinIsActive(pinNumber: number): boolean {
    return this.pinActiveFlags[pinNumber - 1] ?? false;
  }

  pinIsStanding(pinNumber: number): boolean {
    const i = pinNumber - 1;
    return this.pinActiveFlags[i] && !this.pinDownFlags[i];
  }

  /** Copy each pin body's orientation into a flat x,y,z,w buffer for rendering. */
  getPinQuaternions(out: Float32Array): void {
    for (let i = 0; i < this.pinBodies.length; i++) {
      const q = this.pinBodies[i].quaternion;
      out[i * 4] = q.x;
      out[i * 4 + 1] = q.y;
      out[i * 4 + 2] = q.z;
      out[i * 4 + 3] = q.w;
    }
  }

  /** Highest linear/angular speed among the ball and active pins. */
  maxDynamicSpeed(): number {
    const ballInPit = this.ball.position.z < LANE.deckEndZ - 0.1 && this.ball.position.y < 0;
    // A ball rattling to rest in the hidden pit should not hold up the game.
    const ballSpeed = ballInPit
      ? Math.max(0, this.ball.velocity.length() - 0.45)
      : this.ball.velocity.length() + this.ball.angularVelocity.length() * BALL.radius;
    let max = ballSpeed;
    const up = new CANNON.Vec3();
    for (let i = 0; i < this.pinBodies.length; i++) {
      if (!this.pinActiveFlags[i]) continue;
      const body = this.pinBodies[i];
      body.quaternion.vmult(UP, up);
      // Only pins that are still plausibly standing (or in the air above the
      // deck) can affect the outcome. Pins already down in the pit or
      // committed to a fall must never delay the next roll.
      const offDeck = body.position.z < LANE.deckEndZ - 0.02 || body.position.y < -0.03;
      const committed = up.y < 0.86;
      if (offDeck || committed) continue;
      const speed = body.velocity.length() + body.angularVelocity.length() * 0.19;
      if (speed > max) max = speed;
    }
    return max;
  }

  /** True when every dynamic body has effectively stopped. */
  isQuiet(maxSpeed = 0.09): boolean {
    if (this.ball.position.z > LANE.deckEndZ + 0.1) {
      if (this.ball.velocity.length() > 0.3) return false;
    }
    return this.maxDynamicSpeed() < maxSpeed;
  }

  /** Physics world step time, useful for diagnostics. */
  get rollingAccumulator(): number {
    return this.accumulator;
  }

  // ---------------------------------------------------------------------------
  // Syncing and collisions
  // ---------------------------------------------------------------------------

  private syncSnapshots(): void {
    for (let i = 0; i < this.pinBodies.length; i++) {
      const body = this.pinBodies[i];
      const snap = this.pins[i];
      snap.active = this.pinActiveFlags[i];
      snap.fallen = this.pinDownFlags[i];
      snap.standing = snap.active && !snap.fallen;
      snap.x = body.position.x;
      snap.y = body.position.y;
      snap.z = body.position.z;
    }
  }

  private handleCollide = (event: { bodyA: CANNON.Body; bodyB: CANNON.Body; contact: CANNON.ContactEquation }): void => {
    const { bodyA, bodyB, contact } = event;
    const tagA = this.tags.get(bodyA.id);
    const tagB = this.tags.get(bodyB.id);
    if (!tagA || !tagB) return;
    const strength = Math.abs(contact.getImpactVelocityAlongNormal());
    if (strength < 0.22) return;

    const a = tagA.type;
    const b = tagB.type;
    const is = (x: BodyTag['type'], y: BodyTag['type']) =>
      (a === x && b === y) || (a === y && b === x);

    if (is('ball', 'pin')) {
      const pin = tagA.type === 'pin' ? tagA.pin : tagB.pin;
      this.onImpact({ kind: 'ball-pin', strength, pin });
    } else if (is('pin', 'pin')) {
      // Report once per pair event; cannon fires once per contact pair.
      this.onImpact({ kind: 'pin-pin', strength });
    } else if (is('pin', 'lane') || is('pin', 'gutter') || is('pin', 'pit')) {
      if (strength > 0.45) this.onImpact({ kind: 'pin-lane', strength });
    } else if (is('pin', 'wall')) {
      if (strength > 0.6) this.onImpact({ kind: 'pin-wall', strength });
    } else if (is('ball', 'wall') && strength > 0.8) {
      this.onImpact({ kind: 'ball-wall', strength });
    }
  };
}

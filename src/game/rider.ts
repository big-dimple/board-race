/**
 * rider.ts — procedural cel-shaded rider with a code-driven forward-kinematic rig.
 *
 * One `Rider` is parented to `boat.riderMount` (+Z = boat forward, +Y = up).
 * The character is built from primitives only (no external assets), posed in a
 * permanent riding crouch, and animated purely from `BoatState` each frame:
 *
 *   - lean into turns ∝ lateralG (head counter-lean, inside-knee flare)
 *   - weight shift ∝ longG (pitch back on accel, hunch on braking)
 *   - drift hip twist, throttle wrist, rpm vibration
 *   - airborne "whee" pose, springy landing crouch on landImpulse
 *   - idle breathing + secondary motion lagging the boat's pitch/roll
 *   - taunt: a square head turn at an alongside rival, no raised arm
 *
 * The head carries a rigid closed helmet (helmet.ts) hard-bound to the head
 * bone — no facial features, no hair rig, no spring bones, zero per-frame
 * head-accessory math.
 *
 * There is deliberately no victory animation. Every looping arm pump read as a
 * mechanical puppet on the frozen finish frame, so the rider stays on the grips
 * and the moment is carried by the camera and the HUD instead.
 *
 * All animation state lives in a handful of scalar damped springs; update()
 * applies DELTA rotations on top of the baked rest pose. Zero per-frame
 * allocation; stable at fixed dt = 1/60.
 */
import * as THREE from 'three';
import { LAYER_INK, RIDER_GRIP_LOCAL, markInk, type BoatState } from '../contracts';
import { addOutline } from '../cel/outline';
import {
  buildSkinnedRider,
  updateSkinnedRiderLook,
  type RiderBones,
  type RiderLook,
  type RiderSkin,
} from './riderMesh';
import { helmetDebugInfo, type HelmetStyle } from './helmet';

// ------------------------------------------------------------- tuning ----
// Every number a polish pass might want to touch lives here. Angles in
// radians, frequencies in Hz, spring omegas in rad/s (zeta: 1 = critical).
const TUNING = {
  // Lean into turns: 28° max, reached at ~1g lateral.
  leanMax: 0.49,          // ~28°
  leanGRef: 9.8,          // lateralG that maps to full lean
  leanSign: -1,           // flip if lean goes the wrong way on screen
  leanOmega: 8, leanZeta: 0.95,
  // The lower body commits to the bank while the torso counter-braces against
  // the fixed grips. Letting every spine link roll with the hips pulled the
  // outside shoulder away far enough to force a right-angle elbow.
  leanHips: 0.48, leanSpine: -0.28, leanChest: 0.04,
  headCounter: 0.35,      // head counter-lean fraction
  kneeFlare: 0.55,        // inside knee opens this much at full lean

  // Weight shift from longG: pitch back on hard accel, hunch on braking.
  pitchPerG: 0.032, pitchMax: 0.22,
  pitchOmega: 6, pitchZeta: 1,

  // Drift: hips twist into the slide.
  driftTwist: 0.45, driftSign: 1,
  driftOmega: 8, driftZeta: 1,

  // Controls: throttle wrist twist + speed/rpm vibration on the arms.
  throttleWrist: 0.5,
  vibAmp: 0.014, vibF1: 47, vibF2: 31.3,

  // Airborne "whee" pose.
  airOmega: 6, airZeta: 1,
  airLegExtend: 0.22,
  airBodyOpen: 0.16, airHeadUp: 0.2,

  // Controlled anti-gravity flight: a long, braced pose rather than the
  // natural-airborne "whee" animation used for wave jumps.
  flightOmega: 7, flightZeta: 1,
  flightChestOpen: 0.18,
  flightKnee: 0.14,

  // Landing crouch: kicked by landImpulse (m/s), springy ~0.4s recovery.
  landKick: 0.05, landMax: 1.2,
  landOmega: 16, landZeta: 0.35,
  landKnee: 0.6, landHip: 0.35,

  // Idle: breathing + secondary motion lagging boat pitch/roll.
  breathHz: 0.35, breathAmp: 0.03, breathBob: 0.008,
  followOmega: 3.5, followZeta: 1, followGain: 0.6, followMax: 0.12,
  lockSpeed: 12,          // m/s where idle bob is fully replaced by bracing
  elbowPoleOut: -0.04,
  elbowPoleForward: -0.15,
  elbowPoleY: 0.35,

  // Head-look into the steering direction: the rider eyes the corner, not
  // the bow. Small, damped, suppressed while taunting.
  headSteerLook: 0.3,

  // Athletic corner hang-off + wave heave suspension + aero speed tuck.
  hipShiftMax: 0.032,
  chestYaw: 0.14,
  heaveGain: 0.011,
  heaveMax: 0.022,
  heaveOmega: 11, heaveZeta: 0.65,
  tuckStartSpeed: 22,
  tuckFullSpeed: 42,
  tuckChest: 0.11,

  // Taunt: a alongside rival gets a square head turn for ~1.6s, then a long
  // personal cooldown keeps it a spice, not a loop. No raised fist — the
  // whole grid pumping one arm read as a mechanical puppet wave.
  tauntOmega: 9, tauntZeta: 1,
  tauntSeconds: 1.6, tauntCooldown: 8,
  tauntHeadYaw: 0.95,
} as const;

// Rest pose (baked into joint positions, meters). Standing racing crouch at
// the helm: hips back, knees bent into the footwells, torso hinged FORWARD
// (hunchSpine/hunchChest, applied in update()). The elbow/hand offsets were
// Segment lengths are authored here; runtime two-bone IK solves both gloves to
// RIDER_GRIP_LOCAL while an outward/forward pole keeps elbows anatomical.
// Rider's left = +X.
const POSE = {
  hips: [0, 0.58, -0.22],
  spine: [0, 0.13, 0.05],
  chest: [0, 0.19, 0.09],
  head: [0, 0.2, 0.1],
  shoulderL: [0.2, 0.1, 0.03],
  elbowL: [0.046, -0.157, 0.278],
  handL: [0.033, -0.383, 0.022],
  hipL: [0.11, -0.03, 0.05],
  kneeL: [0.09, -0.2, 0.26],
  footL: [-0.05, -0.28, 0.1],
  hunchSpine: 0.42,       // baked forward hinge at the waist (rad, pitch down)
  hunchChest: 0.18,       // extra hinge at the chest — together ~34°
  headTiltUp: -0.72,      // baked head.rotation.x: un-hunches the neck, eyes up over the bow
} as const;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Scalar damped spring. Semi-implicit Euler — rock solid at dt = 1/60. */
class Spring {
  x = 0;
  v = 0;
  update(target: number, omega: number, zeta: number, dt: number): number {
    const a = omega * omega * (target - this.x) - 2 * zeta * omega * this.v;
    this.v += a * dt;
    this.x += this.v * dt;
    return this.x;
  }
}

type Rig = RiderBones;

export interface RiderPoseDebug {
  left: { handGrip: number; elbowAngle: number; elbowForward: number; elbowOut: number };
  right: { handGrip: number; elbowAngle: number; elbowForward: number; elbowOut: number };
}

export interface RiderHelmetDebug {
  driverId: string;
  style: HelmetStyle | '';
  rigid: boolean;
  shellVertices: number;
  visorVertices: number;
  visible: boolean;
}

export class Rider {
  readonly object: THREE.Object3D;

  private readonly j: Rig;
  private readonly hipsBaseY: number;
  private skin: RiderSkin;
  private readonly detailedInk: boolean;

  // Animation state (scalar springs).
  private readonly leanS = new Spring();
  private readonly pitchS = new Spring();
  private readonly driftS = new Spring();
  private readonly airS = new Spring();
  private readonly flightS = new Spring();
  private readonly crouchS = new Spring();
  private readonly tauntS = new Spring();
  private readonly boatPitchS = new Spring();
  private readonly boatRollS = new Spring();
  private readonly heaveS = new Spring();
  private lastBoatY = Number.NaN;
  private tauntRemaining = 0;
  private tauntCooldownUntil = 0;
  private tauntSide = 1;
  /** Per-rider animation phase so six riders never breathe or buzz in sync. */
  private readonly phase: number;

  // Scratch (no per-frame allocation).
  private readonly tmp = new THREE.Vector3();
  private readonly ikTarget = new THREE.Vector3();
  private readonly ikPole = new THREE.Vector3();
  private readonly ikDirection = new THREE.Vector3();
  private readonly ikPoleDirection = new THREE.Vector3();
  private readonly ikDesired = new THREE.Vector3();
  private readonly ikSource = new THREE.Vector3();
  private readonly ikParentQuaternion = new THREE.Quaternion();
  private readonly ikTargetQuaternion = new THREE.Quaternion();
  private readonly ikShoulderWorld = new THREE.Vector3();
  private readonly ikTargetWorld = new THREE.Vector3();
  private readonly ikElbowWorld = new THREE.Vector3();
  private readonly ikPoleWorld = new THREE.Vector3();
  private readonly ikInverseQuaternion = new THREE.Quaternion();

  constructor(opts: { color: number; detailedInk?: boolean; look: RiderLook; phase?: number }) {
    this.detailedInk = opts.detailedInk !== false;
    this.phase = opts.phase ?? 0;
    const root = new THREE.Group();
    root.name = 'rider';

    const joint = (parent: THREE.Object3D, name: string, p: readonly number[], mirror = 1): THREE.Bone => {
      const o = new THREE.Bone();
      o.name = name;
      o.position.set(p[0] * mirror, p[1], p[2]);
      parent.add(o);
      return o;
    };

    // ------------------------------------------------------ skeleton ----
    const hips = joint(root, 'hips', POSE.hips);
    const spine = joint(hips, 'spine', POSE.spine);
    const chest = joint(spine, 'chest', POSE.chest);
    const head = joint(chest, 'head', POSE.head);
    head.rotation.x = POSE.headTiltUp;
    const shoulderL = joint(chest, 'shoulderL', POSE.shoulderL);
    const shoulderR = joint(chest, 'shoulderR', POSE.shoulderL, -1);
    const elbowL = joint(shoulderL, 'elbowL', POSE.elbowL);
    const elbowR = joint(shoulderR, 'elbowR', POSE.elbowL, -1);
    const handL = joint(elbowL, 'handL', POSE.handL);
    const handR = joint(elbowR, 'handR', POSE.handL, -1);
    const hipL = joint(hips, 'hipL', POSE.hipL);
    const hipR = joint(hips, 'hipR', POSE.hipL, -1);
    const kneeL = joint(hipL, 'kneeL', POSE.kneeL);
    const kneeR = joint(hipR, 'kneeR', POSE.kneeL, -1);
    const footL = joint(kneeL, 'footL', POSE.footL);
    const footR = joint(kneeR, 'footR', POSE.footL, -1);
    this.j = { hips, spine, chest, head, shoulderL, shoulderR, elbowL, elbowR, handL, handR, hipL, hipR, kneeL, kneeR, footL, footR };
    this.hipsBaseY = hips.position.y;
    this.object = root;
    // Apply baseline rest hunch and solve arms IK immediately so the skeleton
    // is never in an unposed or inverted rest state before the first tick.
    spine.rotation.set(POSE.hunchSpine, 0, 0);
    chest.rotation.set(POSE.hunchChest, 0, 0);
    head.rotation.set(POSE.headTiltUp, 0, 0);
    root.updateWorldMatrix(true, true);
    this.solveArm(1, shoulderL, elbowL, handL, RIDER_GRIP_LOCAL.left, 0);
    this.solveArm(-1, shoulderR, elbowR, handR, RIDER_GRIP_LOCAL.right, 0);
    this.skin = buildSkinnedRider(root, this.j, opts.color, this.detailedInk, opts.look);
    if (opts.detailedInk !== false) {
      addOutline(root, { width: 0.48, color: 0x101830 });
      markInk(root);
    } else {
      this.skin.mesh.layers.enable(LAYER_INK);
    }
  }

  setColor(color: number, look: RiderLook): void {
    updateSkinnedRiderLook(this.skin, color, look);
  }

  helmetDebug(): RiderHelmetDebug {
    const info = helmetDebugInfo(this.skin.helmet);
    return { ...info, style: info.style as HelmetStyle | '' };
  }

  /**
   * Flash a rival alongside: the head turns their way. Presentation-only;
   * long cooldown keeps races from becoming stare loops.
   */
  taunt(side: number, now: number): void {
    if (now < this.tauntCooldownUntil || this.tauntRemaining > 0) return;
    this.tauntSide = side >= 0 ? 1 : -1;
    this.tauntRemaining = TUNING.tauntSeconds;
    this.tauntCooldownUntil = now + TUNING.tauntSeconds + TUNING.tauntCooldown;
  }

  private solveArm(
    side: 1 | -1,
    shoulder: THREE.Bone,
    elbow: THREE.Bone,
    hand: THREE.Bone,
    target: readonly [number, number, number],
    lean: number,
  ): void {
    const upperLength = elbow.position.length();
    const lowerLength = hand.position.length();
    this.ikTarget.set(target[0], target[1], target[2]);
    this.ikTargetWorld.copy(this.ikTarget);
    this.object.localToWorld(this.ikTargetWorld);
    this.ikShoulderWorld.setFromMatrixPosition(shoulder.matrixWorld);

    this.ikPole.set(
      target[0] + side * TUNING.elbowPoleOut,
      target[1] - TUNING.elbowPoleY,
      target[2] + TUNING.elbowPoleForward + lean * side * 0.08,
    );
    this.ikPoleWorld.copy(this.ikPole);
    this.object.localToWorld(this.ikPoleWorld);

    this.ikDirection.subVectors(this.ikTargetWorld, this.ikShoulderWorld);
    const distance = clamp(this.ikDirection.length(),
      Math.abs(upperLength - lowerLength) + 1e-4,
      upperLength + lowerLength - 1e-4);
    this.ikDirection.normalize();
    this.ikPoleDirection.subVectors(this.ikPoleWorld, this.ikShoulderWorld);
    this.ikPoleDirection.addScaledVector(this.ikDirection,
      -this.ikPoleDirection.dot(this.ikDirection));
    if (this.ikPoleDirection.lengthSq() < 1e-6) this.ikPoleDirection.set(-side * 0.05, -0.8, -0.5);
    this.ikPoleDirection.normalize();
    const cosShoulder = clamp(
      (upperLength * upperLength + distance * distance - lowerLength * lowerLength) /
        (2 * upperLength * distance), -1, 1,
    );
    const sinShoulder = Math.sqrt(Math.max(0, 1 - cosShoulder * cosShoulder));
    this.ikElbowWorld.copy(this.ikShoulderWorld)
      .addScaledVector(this.ikDirection, upperLength * cosShoulder)
      .addScaledVector(this.ikPoleDirection, upperLength * sinShoulder);

    if (shoulder.parent) shoulder.parent.getWorldQuaternion(this.ikParentQuaternion);
    else this.object.getWorldQuaternion(this.ikParentQuaternion);
    this.ikInverseQuaternion.copy(this.ikParentQuaternion).invert();
    this.ikDesired.subVectors(this.ikElbowWorld, this.ikShoulderWorld)
      .applyQuaternion(this.ikInverseQuaternion);
    this.ikSource.copy(elbow.position).normalize();
    this.ikDesired.normalize();
    this.ikTargetQuaternion.setFromUnitVectors(this.ikSource, this.ikDesired);
    shoulder.quaternion.copy(this.ikTargetQuaternion);
    shoulder.updateMatrixWorld(true);
    this.object.updateWorldMatrix(false, true);

    this.ikElbowWorld.setFromMatrixPosition(elbow.matrixWorld);
    shoulder.getWorldQuaternion(this.ikParentQuaternion);
    this.ikInverseQuaternion.copy(this.ikParentQuaternion).invert();
    this.ikDesired.subVectors(this.ikTargetWorld, this.ikElbowWorld)
      .applyQuaternion(this.ikInverseQuaternion);
    this.ikSource.copy(hand.position).normalize();
    this.ikDesired.normalize();
    this.ikTargetQuaternion.setFromUnitVectors(this.ikSource, this.ikDesired);
    elbow.quaternion.copy(this.ikTargetQuaternion);
    // Rebuild the solved chain before the skinning pass reads the bones.
    this.object.updateWorldMatrix(false, true);
  }

  poseDebug(): RiderPoseDebug {
    this.object.updateWorldMatrix(true, true);
    const measure = (
      side: 1 | -1,
      shoulder: THREE.Bone,
      elbow: THREE.Bone,
      hand: THREE.Bone,
      target: readonly [number, number, number],
    ) => {
      const s = shoulder.getWorldPosition(new THREE.Vector3());
      const e = elbow.getWorldPosition(new THREE.Vector3());
      const h = hand.getWorldPosition(new THREE.Vector3());
      const g = this.object.localToWorld(new THREE.Vector3(target[0], target[1], target[2]));
      const upper = e.clone().sub(s).normalize();
      const lower = h.clone().sub(e).normalize();
      const angle = Math.acos(clamp(upper.dot(lower), -1, 1));
      const sl = this.object.worldToLocal(s.clone());
      const el = this.object.worldToLocal(e.clone());
      return {
        handGrip: h.distanceTo(g),
        elbowAngle: angle,
        elbowForward: el.z - sl.z,
        elbowOut: (el.x - sl.x) * side,
      };
    };
    return {
      left: measure(1, this.j.shoulderL, this.j.elbowL, this.j.handL, RIDER_GRIP_LOCAL.left),
      right: measure(-1, this.j.shoulderR, this.j.elbowR, this.j.handR, RIDER_GRIP_LOCAL.right),
    };
  }

  /** dt is fixed 1/60. Applies delta rotations on top of the baked rest pose. */
  update(dt: number, boat: BoatState, t: number): void {
    const T = TUNING;
    const j = this.j;

    // -------------------------------------------------- target state ----
    const leanT = T.leanSign * clamp(boat.lateralG / T.leanGRef, -1, 1) * T.leanMax;
    const pitchT = clamp(-boat.longG * T.pitchPerG, -T.pitchMax, T.pitchMax);
    const driftT = boat.drifting ? T.driftSign * boat.steer * T.driftTwist : 0;
    const airT = boat.airborne ? 1 : 0;
    const flightT = boat.flightPhase !== 'surface' ? 1 : 0;

    const lean = this.leanS.update(leanT, T.leanOmega, T.leanZeta, dt);
    const pitch = this.pitchS.update(pitchT, T.pitchOmega, T.pitchZeta, dt);
    const drift = this.driftS.update(driftT, T.driftOmega, T.driftZeta, dt);
    const air = this.airS.update(airT, T.airOmega, T.airZeta, dt);
    const flight = this.flightS.update(flightT, T.flightOmega, T.flightZeta, dt);

    this.tauntRemaining = Math.max(0, this.tauntRemaining - dt);
    const taunt = this.tauntS.update(this.tauntRemaining > 0 ? 1 : 0, T.tauntOmega, T.tauntZeta, dt);

    // Landing crouch: impulse kicks the spring, underdamped ~0.4s recovery.
    if (boat.landImpulse > 0) this.crouchS.v += boat.landImpulse * T.landKick;
    const crouch = clamp(this.crouchS.update(0, T.landOmega, T.landZeta, dt), -0.3, T.landMax);

    // Idle weight: 1 at a standstill, 0 at racing speed (locked-in bracing).
    const idleW = 1 - clamp(boat.speed / T.lockSpeed, 0, 1);
    const raceW = 1 - idleW;

    // High-speed aerodynamic fairing tuck (smoothly drops chest over helm above ~22 m/s).
    const tuckT = clamp((boat.speed - T.tuckStartSpeed) / Math.max(1, T.tuckFullSpeed - T.tuckStartSpeed), 0, 1) * (1 - air * 0.7);
    const tuckAngle = tuckT * T.tuckChest;

    // Active wave-heave suspension absorption via knees/pelvis.
    const rawVy = Number.isFinite(this.lastBoatY) && dt > 1e-4 ? (boat.position.y - this.lastBoatY) / dt : 0;
    this.lastBoatY = boat.position.y;
    const clampedVy = Math.abs(rawVy) < 25 ? rawVy : 0;
    const heaveTarget = clamp(-clampedVy * T.heaveGain, -T.heaveMax, T.heaveMax) * (1 - air * 0.65);
    const heaveDrop = this.heaveS.update(heaveTarget, T.heaveOmega, T.heaveZeta, dt);

    // Secondary motion: rider lags the boat's pitch/roll by a slow spring.
    const q = boat.quaternion;
    this.tmp.set(0, 0, 1).applyQuaternion(q);
    const boatPitch = Math.asin(clamp(this.tmp.y, -1, 1));
    this.tmp.set(1, 0, 0).applyQuaternion(q);
    const boatRoll = Math.asin(clamp(this.tmp.y, -1, 1)); // + = rolled left
    const lagP = boatPitch - this.boatPitchS.update(boatPitch, T.followOmega, T.followZeta, dt);
    const lagR = boatRoll - this.boatRollS.update(boatRoll, T.followOmega, T.followZeta, dt);
    const secP = clamp(lagP * T.followGain, -T.followMax, T.followMax) * (0.35 + 0.65 * idleW);
    const secR = clamp(lagR * T.followGain, -T.followMax, T.followMax) * (0.35 + 0.65 * idleW);

    // Organic breathing & micro exertion motion across all speeds (staggered per racer).
    const tp = t + this.phase;
    const breathHz = T.breathHz + raceW * 0.32;
    const breathAmp = T.breathAmp * (idleW + raceW * 0.42);
    const breath = Math.sin(tp * 2 * Math.PI * breathHz) * breathAmp;
    const bob = Math.sin(tp * 2 * Math.PI * breathHz + 0.6) * T.breathBob * (idleW + raceW * 0.35);
    const idleShift = Math.sin(tp * 1.15) * 0.009 * idleW;
    const idleGlance = Math.sin(tp * 0.65) * 0.06 * idleW;
    const vib = (Math.sin(tp * T.vibF1) + Math.sin(tp * T.vibF2)) * 0.5 * T.vibAmp * boat.rpm;

    // Lateral hip corner hang-off proportional to cornering lean
    const hipHangX = (lean / T.leanMax) * T.hipShiftMax + idleShift;

    // ------------------------------------------------------ composite ----
    // Hips: lean roll, subtle corner hang-off, drift twist, heave + breathing bob.
    j.hips.rotation.set(
      -air * T.airBodyOpen * 0.4 + flight * T.airBodyOpen * 0.4,
      drift,
      lean * T.leanHips + secR * 0.5,
    );
    j.hips.position.x = hipHangX;
    j.hips.position.y = this.hipsBaseY + bob + heaveDrop - Math.abs(crouch) * 0.015;

    // Spine & chest: baked crouch + pitch + aero tuck + apex chest yaw.
    j.spine.rotation.set(
      POSE.hunchSpine + pitch + breath + secP + tuckAngle * 0.55 - air * T.airBodyOpen - flight * T.flightChestOpen,
      -(lean / T.leanMax) * T.chestYaw * 0.45,
      lean * T.leanSpine,
    );
    j.chest.rotation.set(
      POSE.hunchChest + pitch * 0.4 + secP * 0.5 + tuckAngle * 0.45,
      drift * 0.3 - (lean / T.leanMax) * T.chestYaw * 0.55,
      lean * T.leanChest,
    );

    // Head: horizon counter-lean, tips up cleanly through high-speed tuck & air,
    // eyes into turn apex, subtle ready readiness look at idle.
    j.head.rotation.set(
      POSE.headTiltUp - air * T.airHeadUp - pitch * 0.5 - tuckAngle * 0.72,
      -boat.steer * T.headSteerLook + taunt * T.tauntHeadYaw * this.tauntSide + idleGlance,
      -lean * T.headCounter - secR * 0.4,
    );

    // Legs & boots: inside knee flares out cleanly, knees absorb landing/heave, ankles stay planted.
    const flareL = Math.max(0, -lean) / T.leanMax * T.kneeFlare;
    const flareR = Math.max(0, lean) / T.leanMax * T.kneeFlare;
    const kneeSuspend = clamp(-heaveDrop * 4.5, -0.1, 0.16);
    const hipFlex = crouch * T.landHip + air * 0.1 + flight * T.flightKnee * 0.65 + kneeSuspend * 0.5;
    const kneeFlex = -crouch * T.landKnee - air * T.airLegExtend - flight * T.flightKnee - kneeSuspend;
    j.hipL.rotation.set(hipFlex, 0, flareL);
    j.hipR.rotation.set(hipFlex, 0, -flareR);
    j.kneeL.rotation.set(kneeFlex, 0, 0);
    j.kneeR.rotation.set(kneeFlex, 0, 0);
    j.footL.rotation.set(-kneeFlex * 0.32, 0, 0);
    j.footR.rotation.set(-kneeFlex * 0.32, 0, 0);

    // Both gloves stay on the grips for the whole run, including the finish.
    // Solve against the boat-fixed grips after the torso has moved: the pole
    // vector deliberately places each elbow forward and outward, because
    // endpoint-only shoulder counter-rotation was the source of the reversed
    // elbow silhouette in the previous build.
    this.object.updateWorldMatrix(true, true);
    this.solveArm(1, j.shoulderL, j.elbowL, j.handL, RIDER_GRIP_LOCAL.left, lean);
    this.solveArm(-1, j.shoulderR, j.elbowR, j.handR, RIDER_GRIP_LOCAL.right, lean);

    // Right wrist works the throttle; left stays quiet on its grip.
    const thr = clamp(boat.throttle, 0, 1);
    j.handR.rotation.set(-thr * T.throttleWrist, 0, 0);
    j.handL.rotation.set(vib * 0.5, 0, 0);
    this.object.updateMatrixWorld(true);
  }
}

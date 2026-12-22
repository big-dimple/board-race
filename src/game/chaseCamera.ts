/**
 * chaseCamera.ts — camera rig: countdown orbit, spring chase cam, results hero orbit.
 *
 * The chase cam is deliberately NOT a rigid stick: a damped spring drags the
 * camera toward a rest pose behind the boat, the rest distance breathes with
 * longitudinal G (hangs back under throttle, tucks in under braking), the FOV
 * stretches with speed and kicks under boost, and shake() injects decaying
 * positional noise. The horizon stays stable — the camera only yaws with the
 * boat, plus a tiny roll into turns proportional to lateralG.
 *
 * Mode switches blend position + lookAt + FOV over ~0.8s.
 * Zero per-frame allocation: every scratch vector is a reused field.
 * dt is the fixed sim step (1/60).
 */
import * as THREE from 'three';
import type { IBoat, CameraMode } from '../contracts';
import { waterHeight } from '../water/waves';
import { BASE_FOV } from '../core/stage';
const smoothstep01 = (t: number): number => t * t * (3 - 2 * t);

// ---- chase tuning -----------------------------------------------------------
const V_MAX = 34; // speed (m/s) that maps to max FOV
const MAX_FOV = 74; // FOV at V_MAX
const BOOST_FOV = 7; // the old Space payout now opens a visible speed tunnel
const FLIGHT_FOV = [78, 79, 80, 81, 82, 83, 84] as const;
const FOV_HARD_MAX = 86;
const FOV_RATE = 6; // /s base FOV smoothing
const BOOST_IN = 14; // /s boost FOV attack (fast in)
const BOOST_OUT = 1.8; // /s boost FOV release (slow out)
const CHASE_BACK = 9.5; // rest distance behind the boat (m)
const CHASE_UP = 3.6; // rest height above the boat (m)
const CHASE_MIN_DIST = 6.5; // hard floor for the brake tuck-in (m)
const LOOK_AHEAD = 4; // look-at point this far past the bow (m)
const SPRING_K = 58; // follow-spring stiffness
const SPRING_DAMP = 11; // slightly under critical (2*sqrt(K) ≈ 15.2)
const FLIGHT_SPRING_K = 32; // slower vertical follow makes the lift readable
const FLIGHT_SPRING_DAMP = 9;
const FLIGHT_CAMERA_DROP = 0.85; // reveal the lift emitters without losing the horizon
const FLIGHT_LOOK_GAIN = 0.54;
const FLIGHT_BLEND_RATE = 6;
const ACCEL_LAG = 0.24; // extra hang-back meters per m/s² of longG
const ACCEL_LAG_MAX = 2.2;
const ACCEL_LAG_RATE = 4; // /s smoothing on the lag term
const ROLL_PER_G = 0.008; // rad of camera roll per m/s² lateralG
const ROLL_MAX = 0.061; // ≈ 3.5°
const ROLL_RATE = 7; // /s roll smoothing
const LOOK_RATE = 12; // /s look-at smoothing (chase)
// A small, damped yaw lets a narrow phone view see around the next real bend
// while keeping the boat and its steering reference in frame.
const PORTRAIT_PREVIEW_YAW_MAX = 0.24; // radians, about 14 degrees
const PORTRAIT_PREVIEW_GAIN = 0.7;
const PORTRAIT_PREVIEW_RATE = 3.2; // /s, exponential approach and release
const ORBIT_RATE = 2.6; // /s position smoothing (orbit/results)
const ORBIT_LOOK_RATE = 5; // /s look-at smoothing (orbit/results)
const WATER_CLEARANCE = 0.6; // camera never closer than this to the waves (m)
// Wave heave decoupling: the boat's vertical spring tracks the sea almost
// perfectly, so a camera rigidly locked to boat Y co-rides every swell and
// erases the one cue that sells wave height — the hull rising and falling
// against the frame/horizon. The camera instead anchors to a slow-filtered
// boat height (HEAVE_TAU) and keeps only HEAVE_KEEP of the instantaneous
// heave, so most of the physical wave motion becomes visible relative motion.
const HEAVE_TAU = 0.9; // s, slow vertical anchor time constant
const HEAVE_KEEP = 0.3; // fraction of instantaneous heave the camera follows
// ---- orbit / results tuning ---------------------------------------------------
const ORBIT_RADIUS = 8.6;
const ORBIT_HEIGHT = 2.35;
const ORBIT_OMEGA = (Math.PI * 2) / 20; // ~20 s/rev hero showcase sweep
const ORBIT_BOB = 0.22; // gentle vertical bob amplitude (m)
const RESULTS_RADIUS = 8;
const RESULTS_HEIGHT = 2.2;
const RESULTS_OMEGA = (Math.PI * 2) / 10;
const RESULTS_DUTCH = 0.14; // ≈ 8° dutch angle

const BLEND_TIME = 0.8; // mode-switch blend duration (s)
const SHAKE_AMP = 0.35; // meters of positional noise at strength 1
const SHAKE_W = 88; // ≈ 14 Hz in rad/s
const SHAKE_DECAY = 5; // /s exponential decay
// ---- landing surge ----------------------------------------------------------
// Water climbs the lower edge of the lens while the eye stays high enough to
// read the next bend: drift charge starts on the contact frame, so the route
// must never disappear behind the splash. Waterlines are in half-frames below
// the screen centre (1 = bottom edge).
const SURGE_LINE_HIDDEN = 1.25;
const LENS_DIST_DEFAULT = 1.25; // m, glass plane used by authored submersion shots
const CAMERA_IMPACT_STORAGE_KEY = 'board-race.camera-impact.v1';

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

export type CameraImpactLevel = 'standard' | 'weak' | 'off';
export type CameraPovMode = 'chase' | 'cockpit';

export interface CameraRigTuning {
  chaseBack?: number;
  chaseUp?: number;
  chaseMinDistance?: number;
  lookAhead?: number;
  fovBias?: number;
  /** Full-width mobile camera only; split-screen cameras retain their own composition. */
  portraitFraming?: boolean;
  /** Read-only world point on the currently visible player-owned flight route. */
  portraitRoutePreview?: (boat: IBoat, out: THREE.Vector3) => boolean;
}

export class CameraRig {
  mode: CameraMode = 'orbit';

  private readonly camera: THREE.PerspectiveCamera;
  private readonly reducedMotion: boolean;
  private readonly chaseBack: number;
  private readonly chaseUp: number;
  private readonly chaseMinDistance: number;
  private readonly lookAhead: number;
  private readonly fovBias: number;
  private readonly portraitFraming: boolean;
  private readonly portraitRoutePreview?: (boat: IBoat, out: THREE.Vector3) => boolean;
  private activeMode: CameraMode = 'orbit';
  private initialized = false;

  // mode timing
  private showcaseElapsed = 0;
  private showcaseDuration = 4.6;
  private countdownElapsed = 0;
  private countdownDuration = 4.2;

  // live follow state
  private readonly pos = new THREE.Vector3();
  private readonly vel = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private fov = BASE_FOV;
  private boostFov = 0;
  private roll = 0;
  private accelLag = 0;
  private flightBlend = 0;
  private portraitPreviewYaw = 0;
  private portraitPreviewTarget = 0;
  private flightWasActive = false;
  private boostWasActive = false;
  private driftBlend = 0;
  private impactFov = 0;
  private impactBack = 0;
  private impactDip = 0;
  private collisionSide = 0;
  private collisionRoll = 0;
  private orbitYawImpulse = 0;
  private orbitYawVel = 0;
  private readyPtrTargetX = 0;
  private readyPtrTargetY = 0;
  private readyPtrX = 0;
  private readyPtrY = 0;
  private shakeAmp = 0;
  private noiseT = 0;
  private heaveAnchor = 0; // slow-filtered boat Y — wave heave reference
  private collisionImpactLevel: CameraImpactLevel = loadCameraImpactLevel();

  // underwater dive / meniscus / wet-visor / POV state
  private _povMode: CameraPovMode = 'chase';
  private _submersion = 0;
  private _wetLens = 0;
  private _wetElapsed = 0;
  private wetDuration = 0;
  private diveElapsed = 0;
  private diveDuration = 0;
  private diveHang = 0;
  private divePeakSubmersion = 0;
  private diveEyeScale = 1; // eye height during the surge, as a fraction of chaseUp
  private diveWaterline = SURGE_LINE_HIDDEN;
  private _lensDist = LENS_DIST_DEFAULT;
  private diveWetDuration = 0;
  private diveWetHandedOff = false;
  private submersionOverride: number | null = null;
  private wetLensOverride: number | null = null;
  private showcaseSnappedAct0 = false;
  private showcaseBreachWetFired = false;

  // mode-blend snapshot
  private blendT = 1;
  private readonly blendPos = new THREE.Vector3();
  private readonly blendLook = new THREE.Vector3();
  private blendFov = BASE_FOV;

  // scratch (reused every frame)
  private readonly target = new THREE.Vector3();
  private readonly targetLook = new THREE.Vector3();
  private readonly helm = new THREE.Vector3();
  private readonly finalPos = new THREE.Vector3();
  private readonly finalLook = new THREE.Vector3();
  private readonly previewPoint = new THREE.Vector3();

  constructor(camera: THREE.PerspectiveCamera, tuning: CameraRigTuning = {}) {
    this.camera = camera;
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.chaseBack = tuning.chaseBack ?? CHASE_BACK;
    this.chaseUp = tuning.chaseUp ?? CHASE_UP;
    this.chaseMinDistance = tuning.chaseMinDistance ?? CHASE_MIN_DIST;
    this.lookAhead = tuning.lookAhead ?? LOOK_AHEAD;
    this.fovBias = tuning.fovBias ?? 0;
    this.portraitFraming = tuning.portraitFraming ?? false;
    this.portraitRoutePreview = tuning.portraitRoutePreview;
  }

  startShowcase(duration = 8): void {
    this.mode = 'showcase';
    this.activeMode = 'showcase';
    this.showcaseElapsed = 0;
    this.showcaseDuration = Math.max(0.1, duration);
    this.showcaseSnappedAct0 = false;
    this.showcaseBreachWetFired = false;
    this.blendT = 1;
    this.blendPos.copy(this.pos);
    this.blendLook.copy(this.look);
    this.blendFov = this.fov;
  }

  get submersion(): number {
    return this._submersion;
  }

  get wetLens(): number {
    return this._wetLens;
  }

  get wetElapsed(): number {
    return this._wetElapsed;
  }

  /** Distance of the virtual glass the waterline is drawn on. */
  get lensDist(): number {
    return this._lensDist;
  }

  get povMode(): CameraPovMode {
    return this._povMode;
  }

  setPovMode(mode: CameraPovMode): void {
    if (this._povMode === mode) return;
    this._povMode = mode;
    if (this.initialized && this.activeMode === 'chase') {
      this.blendT = 0;
      this.blendPos.copy(this.pos);
      this.blendLook.copy(this.look);
      this.blendFov = this.fov;
    }
  }

  togglePov(): CameraPovMode {
    const next: CameraPovMode = this._povMode === 'chase' ? 'cockpit' : 'chase';
    this.setPovMode(next);
    return next;
  }

  triggerSplashDive(impact: number, fromFlight: boolean): void {
    if (this.reducedMotion) {
      if (fromFlight || impact >= 6.5) {
        this.wetDuration = 0.9;
        this._wetElapsed = 0;
        this._wetLens = 0.65;
      }
      return;
    }
    if (fromFlight || impact >= 10) {
      this.diveDuration = 0.56;
      this.diveHang = 0.12;
      this.diveElapsed = 0;
      this.divePeakSubmersion = 0.42;
      this.diveEyeScale = 0.52;
      this.diveWaterline = 0.5;
      this.diveWetDuration = 1;
      this.diveWetHandedOff = false;
    } else if (impact >= 6.5) {
      this.diveDuration = 0.4;
      this.diveHang = 0.06;
      this.diveElapsed = 0;
      this.divePeakSubmersion = 0.3;
      this.diveEyeScale = 0.72;
      this.diveWaterline = 0.74;
      this.diveWetDuration = 0.7;
      this.diveWetHandedOff = false;
    }
  }

  setSubmersionOverride(depth01: number | null, wetLens?: number | null): void {
    this.submersionOverride = depth01 === null ? null : clamp(depth01, 0, 1);
    if (wetLens !== undefined) {
      this.wetLensOverride = wetLens === null ? null : clamp(wetLens, 0, 1);
    } else if (depth01 === null) {
      this.wetLensOverride = null;
    }
    if (this.submersionOverride !== null) {
      this._submersion = this.submersionOverride;
    }
    if (this.wetLensOverride !== null) {
      this._wetLens = this.wetLensOverride;
    }
  }

  startCountdown(duration = 4.2): void {
    this.mode = 'countdown';
    this.activeMode = 'countdown';
    this.countdownElapsed = 0;
    this.countdownDuration = Math.max(0.1, duration);
    // Seamless pickup from showcase exit: if coming straight from showcase, blendT is 1
    this.blendT = 1;
  }

  /** Additive 0..1 shake impulse; decays exponentially at ~5/s. */
  shake(strength: number): void {
    if (this.reducedMotion) return;
    this.shakeAmp = Math.min(1, this.shakeAmp + clamp(strength, 0, 1));
  }

  private distress = 0;
  /**
   * Sustained corridor-storm rumble (0..1); holds a shake floor each frame.
   * Deep in the red the lens also stays pinched, so the losing-control band
   * reads as the world closing in rather than a bumped-up threshold.
   */
  setDistress(level: number): void {
    this.distress = this.reducedMotion ? 0 : clamp(level, 0, 1);
    if (this.distress > 0.45) {
      const deep = (this.distress - 0.45) / 0.55;
      this.impactFov = Math.min(this.impactFov, -1.5 * deep);
    }
  }

  /** One-shot jolt the frame the storm enters the losing-control band. */
  stormKick(): void {
    if (this.reducedMotion) return;
    this.shake(0.34);
    this.impactFov = Math.min(this.impactFov, -1.8);
    this.impactBack = Math.min(this.impactBack, -0.35);
  }

  flightGateKick(flightNumber = 1): void {
    if (this.reducedMotion) return;
    const final = flightNumber >= 3;
    this.shake(final ? 0.2 : 0.1);
    this.impactFov = Math.max(this.impactFov, final ? 2.2 : 0.9);
    this.impactBack = Math.max(this.impactBack, final ? 0.4 : 0.18);
  }

  routeMissKick(): void {
    if (this.reducedMotion) return;
    this.shake(0.48);
    this.impactFov = Math.min(this.impactFov, -2.2);
    this.impactBack = Math.min(this.impactBack, -0.45);
  }

  flightReadyKick(): void {
    if (this.reducedMotion) return;
    this.shake(0.18);
    this.impactFov = Math.max(this.impactFov, 3.2);
  }

  flightExtendKick(): void {
    if (this.reducedMotion) return;
    this.shake(0.12);
    this.impactFov = Math.max(this.impactFov, 1.8);
    this.impactBack = Math.max(this.impactBack, 0.28);
  }

  defeatKick(): void {
    if (this.reducedMotion) return;
    this.shake(1);
    this.impactFov = Math.min(this.impactFov, -7);
    this.impactBack = Math.min(this.impactBack, -1.8);
  }

  finishKick(): void {
    if (this.reducedMotion) return;
    this.shake(0.72);
    this.impactFov = Math.max(this.impactFov, 9);
    this.impactBack = Math.max(this.impactBack, 2.2);
  }

  raceBattleKick(kind: 'overtake' | 'lost', count: number): void {
    if (this.reducedMotion) return;
    if (kind === 'overtake') {
      this.shake(Math.min(0.42, 0.34 + Math.max(0, count - 1) * 0.08));
      this.impactFov = Math.max(this.impactFov, Math.min(7, 5.5 + Math.max(0, count - 1) * 1.5));
      this.impactBack = Math.max(this.impactBack, Math.min(1.8, 1.4 + Math.max(0, count - 1) * 0.4));
    } else {
      this.shake(0.11);
      this.impactFov = Math.min(this.impactFov, -1.6);
      this.impactBack = Math.min(this.impactBack, -0.3);
    }
  }

  /** Short positive FOV pop + tiny pull-back on a coin pickup; grows with streak. */
  /** Gentle orbital nudge when switching drivers on the live ocean stage. */
  driverSwitchKick(direction: -1 | 1): void {
    if (this.reducedMotion) return;
    this.orbitYawVel = clamp(this.orbitYawVel + direction * 0.92, -1.35, 1.35);
    this.impactFov = Math.min(this.impactFov, -2.6);
  }

  /** Damped normalized pointer parallax (-1..1) for the READY 3D hero stage. */
  setReadyPointer(nx: number, ny: number): void {
    if (this.reducedMotion) {
      this.readyPtrTargetX = 0;
      this.readyPtrTargetY = 0;
      return;
    }
    this.readyPtrTargetX = clamp(nx, -1, 1);
    this.readyPtrTargetY = clamp(ny, -1, 1);
  }

  coinPickupKick(streak = 0): void {
    if (this.reducedMotion) return;
    const step = Math.min(streak, 6);
    this.shake(0.04 + step * 0.015);
    this.impactFov = Math.max(this.impactFov, 0.9 + step * 0.45);
    this.impactBack = Math.max(this.impactBack, 0.14 + step * 0.06);
  }

  collisionKick(strength: number, side = 0): void {
    const amount = this.reducedMotion || this.collisionImpactLevel === 'off'
      ? 0
      : this.collisionImpactLevel === 'weak' ? 0.45 : 1;
    if (amount <= 0) return;
    const n = clamp(strength / 16, 0.08, 1);
    // Collision readability comes primarily from the real impact side. Keep
    // random shake subordinate so the horizon and steering reference survive.
    this.shake((0.04 + n * 0.08) * amount);
    this.impactFov = Math.min(this.impactFov, (-0.55 - n * 1.25) * amount);
    this.impactBack = Math.min(this.impactBack, (-0.1 - n * 0.24) * amount);
    const signedSide = clamp(side, -1, 1);
    this.collisionSide = clamp(
      this.collisionSide + signedSide * (0.05 + n * 0.13) * amount,
      -0.2,
      0.2,
    );
    this.collisionRoll = clamp(
      this.collisionRoll - signedSide * (0.002 + n * 0.012) * amount,
      -0.017,
      0.017,
    );
  }

  setCollisionImpactLevel(level: CameraImpactLevel): void {
    this.collisionImpactLevel = level;
    try { localStorage.setItem(CAMERA_IMPACT_STORAGE_KEY, level); } catch { /* optional preference */ }
    if (level === 'off') {
      this.collisionSide = 0;
      this.collisionRoll = 0;
    }
  }

  getCollisionImpactLevel(): CameraImpactLevel {
    return this.collisionImpactLevel;
  }

  /** Read-only harness diagnostics for the bounded portrait look-ahead. */
  portraitPreviewStatus(): { yaw: number; target: number } {
    return { yaw: this.portraitPreviewYaw, target: this.portraitPreviewTarget };
  }

  collisionImpactStatus(): Record<string, number | string | boolean> {
    return {
      level: this.collisionImpactLevel,
      effectiveLevel: this.reducedMotion ? 'off' : this.collisionImpactLevel,
      side: this.collisionSide,
      roll: this.collisionRoll,
      fov: this.impactFov,
      back: this.impactBack,
    };
  }

  /** Freeze the desktop READY stage on one authored orbit pose. */
  snapOrbit(boat: IBoat, t: number): void {
    const st = boat.state;
    boat.riderMount.getWorldPosition(this.helm);
    const a = t * ORBIT_OMEGA + 0.8;
    const bob = Math.sin(t * 0.8) * ORBIT_BOB;
    this.mode = 'orbit';
    this.activeMode = 'orbit';
    this.initialized = true;
    this.pos.set(
      st.position.x + Math.cos(a) * ORBIT_RADIUS,
      st.position.y + ORBIT_HEIGHT + bob,
      st.position.z + Math.sin(a) * ORBIT_RADIUS,
    );
    this.look.copy(this.helm);
    this.look.y -= 0.34;
    this.vel.set(0, 0, 0);
    this.heaveAnchor = st.position.y;
    this.fov = BASE_FOV - 3;
    this.roll = 0;
    this.shakeAmp = 0;
    this.collisionSide = 0;
    this.collisionRoll = 0;
    this.blendT = 1;
    this.camera.position.copy(this.pos);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.look);
    this.camera.fov = this.fov;
    this.camera.updateProjectionMatrix();
  }

  update(dt: number, boat: IBoat, t: number): void {
    const st = boat.state;
    // Widen the mobile portrait composition gradually as the viewport narrows.
    // The distance change preserves a readable boat silhouette without changing
    // simulation, and the FOV remains bounded to avoid an extreme fisheye.
    // Dedicated duo rigs opt out, even though their half-views are narrow.
    const portrait = this.portraitFraming ? clamp((0.95 - this.camera.aspect) / 0.5, 0, 1) : 0;
    const bx = st.position.x;
    const by = st.position.y;
    const bz = st.position.z;
    // boat yaw frame (horizon-stable: yaw only, never pitch/roll of the hull)
    const fx = Math.sin(st.heading);
    const fz = Math.cos(st.heading);
    this.impactFov *= Math.exp(-7.5 * dt);
    this.impactBack *= Math.exp(-9 * dt);
    this.impactDip *= Math.exp(-8 * dt);
    this.collisionSide *= Math.exp(-10 * dt);
    this.collisionRoll *= Math.exp(-12 * dt);
    this.orbitYawImpulse = clamp(this.orbitYawImpulse + this.orbitYawVel * dt, -0.55, 0.55);
    this.orbitYawVel *= Math.exp(-5.8 * dt);
    this.orbitYawImpulse *= Math.exp(-3.2 * dt);
    const ptrDamp = 1 - Math.exp(-4.8 * dt);
    this.readyPtrX += (this.readyPtrTargetX - this.readyPtrX) * ptrDamp;
    this.readyPtrY += (this.readyPtrTargetY - this.readyPtrY) * ptrDamp;

    // ---- splash dive & wet-visor decay ----
    let diveEnv = 0;
    if (this.diveDuration > 0) {
      this.diveElapsed += dt;
      const tDown = clamp(this.diveDuration * 0.22, 0.12, 0.24);
      const tHangEnd = tDown + this.diveHang;
      if (this.diveElapsed < tDown) {
        diveEnv = smoothstep01(this.diveElapsed / tDown);
      } else if (this.diveElapsed < tHangEnd) {
        diveEnv = 1;
      } else if (this.diveElapsed < this.diveDuration) {
        const upT = (this.diveElapsed - tHangEnd) / Math.max(0.05, this.diveDuration - tHangEnd);
        diveEnv = 1 - smoothstep01(upT);
        if (!this.diveWetHandedOff) {
          this.diveWetHandedOff = true;
          this.wetDuration = this.diveWetDuration;
          this._wetElapsed = 0;
          this._wetLens = 1;
        }
      } else {
        this.diveDuration = 0;
        diveEnv = 0;
      }
    }
    if (this.wetDuration > 0) {
      this._wetElapsed += dt;
      if (this._wetElapsed >= this.wetDuration) {
        this.wetDuration = 0;
        this._wetLens = 0;
      } else {
        this._wetLens = clamp(1 - this._wetElapsed / this.wetDuration, 0, 1);
      }
    }

    // ---- mode switch: snapshot current state, restart the 0.8s blend ---------
    if (this.mode !== this.activeMode) {
      this.activeMode = this.mode;
      this.blendT = 0;
      this.blendPos.copy(this.pos);
      this.blendLook.copy(this.look);
      this.blendFov = this.fov;
    }

    // ---- per-mode targets -----------------------------------------------------
    const target = this.target;
    const look = this.targetLook;
    let fovTarget = BASE_FOV;
    let rollTarget = 0;

    if (this.activeMode === 'chase') {
      const flightActive = st.flightPhase !== 'surface';
      if (!this.reducedMotion && flightActive && !this.flightWasActive) {
        const index = clamp(st.flightRouteIndex >= 0 ? st.flightRouteIndex : st.flightsCleared, 0, 2);
        this.shake([0.22, 0.28, 0.34][index]);
        this.impactFov = Math.max(this.impactFov, [4, 5, 6][index]);
        this.impactBack = Math.max(this.impactBack, [0.55, 0.75, 0.95][index]);
        this.impactDip = [0.3, 0.4, 0.5][index];
      }
      if (!this.reducedMotion && !flightActive && this.flightWasActive) this.shake(0.06);
      this.flightWasActive = flightActive;
      this.flightBlend += ((flightActive ? 1 : 0) - this.flightBlend)
        * (1 - Math.exp(-FLIGHT_BLEND_RATE * dt));
      const driftTarget = !this.reducedMotion && st.drifting ? 1 : 0;
      this.driftBlend += (driftTarget - this.driftBlend) * (1 - Math.exp(-10 * dt));

      // accel lag: hang back under throttle, tuck in under braking
      const lagT = clamp(st.longG * ACCEL_LAG, -ACCEL_LAG_MAX, ACCEL_LAG_MAX);
      this.accelLag += (lagT - this.accelLag) * (1 - Math.exp(-ACCEL_LAG_RATE * dt));
      if (!this.reducedMotion && st.boosting && !this.boostWasActive) {
        this.shake(0.48);
        this.impactFov = Math.max(this.impactFov, 6.5);
        this.impactBack = Math.max(this.impactBack, 1.65);
      }
      this.boostWasActive = st.boosting;
      const dist = Math.max(
        this.chaseMinDistance,
        this.chaseBack + this.accelLag + this.impactBack + st.flightPressure * 0.45 - st.flightAirBrake * 0.65,
      );
      const frameX = bx;
      const frameZ = bz;
      const frameY = by;
      const frameBack = 0;
      const driftSide = st.steer * this.driftBlend * 0.65;
      // Slow heave anchor: the camera rides the long-term water level, not the
      // instantaneous surface, so the hull visibly climbs and drops on swells.
      // Flight keeps the raw boat Y (lift readability) and reduced motion
      // keeps the camera fully coupled.
      this.heaveAnchor += (frameY - this.heaveAnchor) * (1 - Math.exp(-dt / HEAVE_TAU));
      const heaveKeep = this.reducedMotion
        ? 1
        : HEAVE_KEEP + (1 - HEAVE_KEEP) * this.flightBlend;
      const camBaseY = this.heaveAnchor + (frameY - this.heaveAnchor) * heaveKeep;
      const altitudeBack = Math.min(1.2, Math.max(0, st.flightClearance - 4.5) * 0.08);
      target.set(
        frameX - fx * (dist + frameBack + altitudeBack) + fz * driftSide,
        camBaseY + this.chaseUp - this.flightBlend * FLIGHT_CAMERA_DROP - this.impactDip,
        frameZ - fz * (dist + frameBack + altitudeBack) - fx * driftSide,
      );
      target.x += fz * this.collisionSide;
      target.z -= fx * this.collisionSide;

      // look ~4m ahead of the bow, at water height
      const ax = frameX + fx * this.lookAhead;
      const az = frameZ + fz * this.lookAhead;
      look.set(
        ax,
        waterHeight(ax, az, t) + Math.max(0, st.flightClearance) * this.flightBlend * FLIGHT_LOOK_GAIN,
        az,
      );

      // Optional First-Person Driver Helmet POV
      if (this._povMode === 'cockpit') {
        boat.riderMount.getWorldPosition(this.helm);
        target.set(
          this.helm.x + fx * 0.92 + fz * this.collisionSide * 0.4,
          this.helm.y + 1.24 - this.impactDip * 0.28,
          this.helm.z + fz * 0.92 - fx * this.collisionSide * 0.4,
        );
        const bowLookX = bx + fx * 26;
        const bowLookZ = bz + fz * 26;
        const bowWaveY = waterHeight(bowLookX, bowLookZ, t);
        look.set(
          bowLookX,
          by + 0.82 + (bowWaveY - by) * 0.28 + Math.max(0, st.flightClearance) * this.flightBlend * 0.22,
          bowLookZ,
        );
      }

      // FOV: speed stretch + boost kick (fast in, slow out)
      const speedN = clamp(st.speed / V_MAX, 0, 1);
      const boostVisual = st.boosting && !flightActive;
      const bRate = boostVisual ? BOOST_IN : BOOST_OUT;
      this.boostFov += ((boostVisual ? BOOST_FOV : 0) - this.boostFov) * (1 - Math.exp(-bRate * dt));
      const surfaceFov = BASE_FOV + (MAX_FOV - BASE_FOV) * speedN + this.boostFov;
      const flightIndex = clamp(st.flightRouteIndex >= 0 ? st.flightRouteIndex : st.flightsCleared, 0, FLIGHT_FOV.length - 1);
      const sustainedFlightFov = FLIGHT_FOV[flightIndex];
      const cockpitFovBias = this._povMode === 'cockpit' ? 6 : 0;
      fovTarget = clamp(
        surfaceFov + (sustainedFlightFov - surfaceFov) * this.flightBlend + this.impactFov + this.fovBias + cockpitFovBias,
        BASE_FOV - 8,
        FOV_HARD_MAX,
      );

      // tiny roll into turns, proportional to lateralG
      const driftRoll = 1 + this.driftBlend * 0.55;
      rollTarget = this.reducedMotion
        ? 0
        : clamp(
            st.lateralG * ROLL_PER_G * (driftRoll + st.flightAirBrake * 0.55),
            -ROLL_MAX * (driftRoll + st.flightAirBrake * 0.8),
            ROLL_MAX * (driftRoll + st.flightAirBrake * 0.8),
          );
      rollTarget += this.collisionRoll;
    } else if (this.activeMode === 'showcase') {
      this.showcaseElapsed = Math.min(this.showcaseDuration, this.showcaseElapsed + dt);
      const tS = this.showcaseElapsed;
      const p = this.showcaseDuration > 0 ? tS / this.showcaseDuration : 1;

      const ACT0_END = 1.6;
      const act1EndTime = Math.max(ACT0_END + 0.2, this.showcaseDuration * 0.40);

      let psi: number;
      let radius: number;
      let height: number;
      let lookForward: number;
      let lookRight: number;
      let lookUp: number;
      let currentFov: number;
      let explicitWorldY: number | null = null;

      if (tS < ACT0_END) {
        // Act 0 (0.0s - 1.6s): submerged below waves (waveY - 1.35m) looking up at hull,
        // then cleanly breaching through the meniscus (1.0s - 1.6s) into Act 1 Hero Orbit.
        const riseU = smoothstep01(clamp(tS / 1.0, 0, 1));
        const breachU = smoothstep01(clamp((tS - 1.0) / 0.6, 0, 1));
        const waveSub = waterHeight(bx + fx * 3.0, bz + fz * 3.0, t);
        const subWorldY = (waveSub - 1.35) + ((waveSub - 0.16) - (waveSub - 1.35)) * riseU;
        const heroStartY = by + 1.9;
        explicitWorldY = subWorldY + (heroStartY - subWorldY) * breachU;

        psi = 0.46 + (0.65 - 0.46) * breachU;
        radius = 5.4 + (6.4 - 5.4) * breachU;
        height = 1.9;
        lookForward = 0.8 + (1.2 - 0.8) * breachU;
        lookRight = 0.15 + (0.3 - 0.15) * breachU;
        lookUp = 0.25 + (0.8 - 0.25) * breachU;
        currentFov = 48 + (44 - 48) * breachU;

        if (!this.showcaseBreachWetFired && tS >= 1.05 && !this.reducedMotion) {
          this.showcaseBreachWetFired = true;
          this.wetDuration = 0.95;
          this._wetElapsed = 0;
          this._wetLens = 0.72;
        }
      } else if (p < 0.40) {
        // Act 1: Bullet-Time Hero Orbit & Intimate Close-Up on Player Flagship (1.6s - 3.2s)
        const u = clamp((tS - ACT0_END) / (act1EndTime - ACT0_END), 0, 1);
        const e = u * u * (3 - 2 * u); // smoothstep
        const psiStart = 0.65; // +37 deg (front-right close dynamic 3/4 angle)
        const psiEnd = 1.45; // +83 deg (right profile showcase sweep)
        psi = psiStart + (psiEnd - psiStart) * e;
        radius = 6.4 + (8.2 - 6.4) * e;
        height = 1.9 + (2.5 - 1.9) * e;
        lookForward = 1.2 + (0.8 - 1.2) * e;
        lookRight = 0.3 * (1 - e);
        lookUp = 0.8;
        currentFov = 44 + (50 - 44) * e;
      } else if (p < 0.75) {
        // Act 2: Cosmic-to-Fleet Macro Sweep & Rival Grid Panorama (3.2s - 6.0s)
        const u = (p - 0.40) / 0.35;
        const e = u * u * (3 - 2 * u);
        const psiStart = 1.45; // +83 deg
        const psiEnd = -2.20; // -126 deg (high rear-right fleet angle)
        psi = psiStart + (psiEnd - psiStart) * e;
        radius = 8.2 + (34.0 - 8.2) * e;
        height = 2.5 + (20.0 - 2.5) * e;
        lookForward = 0.8 + (3.8 - 0.8) * e;
        lookRight = 0.0 + (1.5 - 0.0) * e;
        lookUp = 0.8 + (1.4 - 0.8) * e;
        currentFov = 50 + (66 - 50) * e;
      } else {
        // Act 3: Kinetic Match Cut & Starting Grid Lineup (6.0s - 8.0s)
        const u = (p - 0.75) / 0.25;
        const e = u * u * (3 - 2 * u);
        const psiStart = -2.20; // -126 deg
        const psiEnd = -2.932; // -168 deg (exact pickup angle for countdown)
        psi = psiStart + (psiEnd - psiStart) * e;
        radius = 34.0 + (11.2 - 34.0) * e;
        height = 20.0 + (3.9 - 20.0) * e;
        lookForward = 3.8 + (2.5 - 3.8) * e;
        lookRight = 1.5 * (1 - e);
        lookUp = 1.4 * (1 - e);
        currentFov = 66 + (68 - 66) * e;
      }

      const rx = fz;
      const rz = -fx;
      const forwardOffset = Math.cos(psi) * radius;
      const rightOffset = Math.sin(psi) * radius;

      target.set(
        bx + fx * forwardOffset + rx * rightOffset,
        explicitWorldY !== null ? explicitWorldY : by + height,
        bz + fz * forwardOffset + rz * rightOffset,
      );

      const lookWaveY = tS < ACT0_END
        ? by
        : waterHeight(bx + fx * lookForward, bz + fz * lookForward, t);
      look.set(
        bx + fx * lookForward + rx * lookRight,
        lookWaveY + lookUp,
        bz + fz * lookForward + rz * lookRight,
      );

      fovTarget = currentFov;
      rollTarget = 0;
      this.heaveAnchor = by;
    } else if (this.activeMode === 'countdown') {
      this.countdownElapsed = Math.min(this.countdownDuration, this.countdownElapsed + dt);
      const s = this.countdownDuration > 0 ? this.countdownElapsed / this.countdownDuration : 1;
      const e = s * s * (3 - 2 * s); // smoothstep 0..1

      // Starts at -168 deg (exact pickup from showcase) and smoothly rotates to -180 deg (directly behind boat)
      const angleStart = -2.932; // -168 deg
      const angleEnd = -Math.PI; // -180 deg (behind boat)
      const psi = angleStart + (angleEnd - angleStart) * e;

      const radius = 11.2 + (this.chaseBack - 11.2) * e; // 11.2 -> 9.5
      const height = 3.9 + (this.chaseUp - 3.9) * e; // 3.9 -> 3.6

      const rx = fz;
      const rz = -fx;
      const forwardOffset = Math.cos(psi) * radius;
      const rightOffset = Math.sin(psi) * radius;

      target.set(
        bx + fx * forwardOffset + rx * rightOffset,
        by + height,
        bz + fz * forwardOffset + rz * rightOffset,
      );

      look.set(
        bx + fx * this.lookAhead,
        by + waterHeight(bx + fx * this.lookAhead, bz + fz * this.lookAhead, t),
        bz + fz * this.lookAhead,
      );

      fovTarget = 68 + (BASE_FOV - 68) * e;
      rollTarget = 0;
      this.heaveAnchor = by;
    } else {
      // cinematic orbits around the helm
      boat.riderMount.getWorldPosition(this.helm);
      look.copy(this.helm);
      const isOrbit = this.activeMode === 'orbit';
      const isDefeat = this.activeMode === 'defeat';
      if (isOrbit && portrait === 0) look.y -= 0.34;
      const omega = isOrbit ? ORBIT_OMEGA : isDefeat ? -RESULTS_OMEGA * 0.72 : RESULTS_OMEGA;
      const radius = isOrbit ? ORBIT_RADIUS : isDefeat ? 6.4 : RESULTS_RADIUS;
      const height = isOrbit ? ORBIT_HEIGHT : isDefeat ? 1.35 : RESULTS_HEIGHT;
      const ptrYaw = isOrbit ? this.readyPtrX * 0.28 : 0;
      const ptrHeight = isOrbit ? -this.readyPtrY * 0.55 : 0;
      const a = t * omega + 0.8 + (isOrbit ? this.orbitYawImpulse : 0) + ptrYaw;
      const bob = isOrbit ? Math.sin(t * 0.8) * ORBIT_BOB : 0;
      target.set(bx + Math.cos(a) * radius, by + height + bob + ptrHeight, bz + Math.sin(a) * radius);
      rollTarget = isOrbit ? 0 : isDefeat ? -0.22 : RESULTS_DUTCH;
      fovTarget = isDefeat ? BASE_FOV - 8 : BASE_FOV - 3;
    }
    // Subtle dual-frequency breathing on orbit/showcase/results modes
    if (!this.reducedMotion && this.activeMode !== 'chase' && this.activeMode !== 'countdown') {
      target.x += Math.sin(t * 0.11) * 0.22;
      target.y += Math.sin(t * 0.083 + 1.0) * 0.14;
    }
    if (this.activeMode !== 'showcase') {
      this.showcaseSnappedAct0 = false;
    }
    if (portrait > 0) {
      // Apply the same bounded framing to chase, countdown and cinematic modes,
      // so rotation never cuts off the boat during a transition.
      target.sub(look).multiplyScalar(1 + 0.4 * portrait).add(look);
      if (this.activeMode === 'chase' || this.activeMode === 'countdown') look.y += 1.2 * portrait;
      fovTarget = Math.min(96, fovTarget + 14 * portrait);
    }
    // Aim around the real route instead of inventing a marker or changing the
    // boat's path. Orbit the chase pose around the boat as one unit, so looking
    // into a bend does not push the boat off a narrow screen. The bounded offset
    // eases away at route end, mode change or device rotation.
    let previewYaw = 0;
    if (portrait > 0 && this.activeMode === 'chase' && this.portraitRoutePreview?.(boat, this.previewPoint)) {
      const dx = this.previewPoint.x - bx;
      const dz = this.previewPoint.z - bz;
      const forward = dx * fx + dz * fz;
      if (forward > 8) {
        const right = dx * fz - dz * fx;
        previewYaw = clamp(Math.atan2(right, forward) * PORTRAIT_PREVIEW_GAIN,
          -PORTRAIT_PREVIEW_YAW_MAX, PORTRAIT_PREVIEW_YAW_MAX);
      }
    }
    this.portraitPreviewTarget = previewYaw;
    this.portraitPreviewYaw += (previewYaw - this.portraitPreviewYaw) * (1 - Math.exp(-PORTRAIT_PREVIEW_RATE * dt));
    const yaw = this.portraitPreviewYaw * portrait;
    if (this.activeMode === 'chase' && Math.abs(yaw) > 1e-5) {
      const sin = Math.sin(yaw);
      const cos = Math.cos(yaw);
      const tx = target.x - bx;
      const tz = target.z - bz;
      const lx = look.x - bx;
      const lz = look.z - bz;
      target.x = bx + tx * cos + tz * sin;
      target.z = bz - tx * sin + tz * cos;
      look.x = bx + lx * cos + lz * sin;
      look.z = bz - lx * sin + lz * cos;
    }
    this.roll += (rollTarget - this.roll) * (1 - Math.exp(-ROLL_RATE * dt));

    // ---- first frame: settle on target, sweep in from the staged camera ------
    if (!this.initialized) {
      this.initialized = true;
      this.pos.copy(target);
      this.vel.set(0, 0, 0);
      this.heaveAnchor = by;
      this.look.copy(look);
      this.fov = fovTarget;
      this.blendT = 0;
      this.blendPos.copy(this.camera.position);
      this.blendLook.set(bx, by + 1.5, bz);
      this.blendFov = this.camera.fov;
    }

    if (this.activeMode === 'showcase' && !this.showcaseSnappedAct0) {
      this.showcaseSnappedAct0 = true;
      this.initialized = true;
      this.pos.copy(target);
      this.look.copy(look);
      this.fov = fovTarget;
      this.vel.set(0, 0, 0);
      this.blendT = 1;
    }

    // ---- integrate ------------------------------------------------------------
    const p = this.pos;
    if (this.activeMode === 'chase' && this._povMode === 'cockpit') {
      p.copy(target);
      this.vel.set(0, 0, 0);
      this.look.copy(look);
    } else if (this.activeMode === 'chase') {
      // damped spring: a = (target - pos) * K - vel * D
      const v = this.vel;
      v.x += ((target.x - p.x) * SPRING_K - v.x * SPRING_DAMP) * dt;
      const yK = SPRING_K + (FLIGHT_SPRING_K - SPRING_K) * this.flightBlend;
      const yDamp = SPRING_DAMP + (FLIGHT_SPRING_DAMP - SPRING_DAMP) * this.flightBlend;
      v.y += ((target.y - p.y) * yK - v.y * yDamp) * dt;
      v.z += ((target.z - p.z) * SPRING_K - v.z * SPRING_DAMP) * dt;
      p.x += v.x * dt;
      p.y += v.y * dt;
      p.z += v.z * dt;
      const lk = 1 - Math.exp(-LOOK_RATE * dt);
      this.look.x += (look.x - this.look.x) * lk;
      this.look.y += (look.y - this.look.y) * lk;
      this.look.z += (look.z - this.look.z) * lk;
    } else if (this.activeMode === 'showcase' || this.activeMode === 'countdown') {
      const pk = 1 - Math.exp(-24 * dt);
      p.x += (target.x - p.x) * pk;
      p.y += (target.y - p.y) * pk;
      p.z += (target.z - p.z) * pk;
      this.vel.set(0, 0, 0);
      const lk = 1 - Math.exp(-24 * dt);
      this.look.x += (look.x - this.look.x) * lk;
      this.look.y += (look.y - this.look.y) * lk;
      this.look.z += (look.z - this.look.z) * lk;
    } else {
      // lazy exponential drift for the cinematic modes
      const pk = 1 - Math.exp(-ORBIT_RATE * dt);
      p.x += (target.x - p.x) * pk;
      p.y += (target.y - p.y) * pk;
      p.z += (target.z - p.z) * pk;
      this.vel.set(0, 0, 0);
      const lk = 1 - Math.exp(-ORBIT_LOOK_RATE * dt);
      this.look.x += (look.x - this.look.x) * lk;
      this.look.y += (look.y - this.look.y) * lk;
      this.look.z += (look.z - this.look.z) * lk;
    }
    this.fov += (fovTarget - this.fov) * (1 - Math.exp(-FOV_RATE * dt));

    // ---- mode blend (position + lookAt + FOV) ----------------------------------
    let e = 1;
    if (this.blendT < 1) {
      this.blendT = Math.min(1, this.blendT + dt / BLEND_TIME);
      e = this.blendT * this.blendT * (3 - 2 * this.blendT); // smoothstep
    }
    const fp = this.finalPos;
    const fl = this.finalLook;
    fp.lerpVectors(this.blendPos, p, e);
    fl.lerpVectors(this.blendLook, this.look, e);
    const fov = clamp(this.blendFov + (this.fov - this.blendFov) * e, BASE_FOV - 8, FOV_HARD_MAX + 10 * portrait);

    // ---- shake: additive positional noise, applied post-spring -----------------
    this.noiseT += dt;
    this.shakeAmp *= Math.exp(-SHAKE_DECAY * dt);
    const shakeLevel = Math.max(this.shakeAmp, this.distress * 0.32);
    if (shakeLevel > 0.001) {
      const nt = this.noiseT;
      const a = shakeLevel * SHAKE_AMP;
      fp.x += (Math.sin(nt * SHAKE_W) * 0.62 + Math.sin(nt * SHAKE_W * 1.618 + 1.3) * 0.38) * a;
      fp.y += (Math.sin(nt * SHAKE_W * 1.13 + 2.1) * 0.62 + Math.sin(nt * SHAKE_W * 1.83 + 0.7) * 0.38) * a * 0.7;
      fp.z += (Math.sin(nt * SHAKE_W * 0.97 + 4.2) * 0.62 + Math.sin(nt * SHAKE_W * 1.42 + 2.9) * 0.38) * a;
    }

    // ---- underwater plunge, Act 0 breach & wave clearance ---------------------
    const localWaveY = waterHeight(fp.x, fp.z, t);
    const showcaseBreachActive = this.activeMode === 'showcase' && this.showcaseElapsed < 1.6;
    const showcaseSubmersion = showcaseBreachActive
      ? (this.showcaseElapsed < 1.0
        ? 1.0
        : 1.0 - smoothstep01(clamp((this.showcaseElapsed - 1.0) / 0.55, 0, 1)))
      : 0;

    if (diveEnv > 0.001) {
      const diveEyeY = localWaveY + this.chaseUp * this.diveEyeScale;
      if (diveEyeY < fp.y) {
        fp.y += (diveEyeY - fp.y) * diveEnv;
      }
      fl.y -= 0.25 * diveEnv;
    }

    if (this.submersionOverride !== null) {
      const ov = this.submersionOverride;
      if (ov > 0.001) {
        const ovEyeY = localWaveY + (0.45 - ov * 0.85) - Math.max(0, ov - 0.65) * 2.0;
        if (ovEyeY < fp.y) fp.y = ovEyeY;
      }
      this._submersion = ov;
    } else if (showcaseBreachActive) {
      this._submersion = clamp(showcaseSubmersion, 0, 1);
    } else {
      this._submersion = clamp(diveEnv * this.divePeakSubmersion, 0, 1);
    }

    if (this.wetLensOverride !== null) {
      this._wetLens = this.wetLensOverride;
    }

    const allowSubmerge = diveEnv > 0.001 || showcaseBreachActive || (this.submersionOverride !== null && this.submersionOverride > 0.001);
    if (!allowSubmerge) {
      const minY = localWaveY + WATER_CLEARANCE;
      if (fp.y < minY) fp.y = minY;
    } else if (fp.y < -4.8) {
      fp.y = -4.8;
    }

    // ---- roll-aware up vector: roll about the view axis --------------------------
    let vx = fl.x - fp.x;
    let vy = fl.y - fp.y;
    let vz = fl.z - fp.z;
    const vlen = Math.hypot(vx, vy, vz) || 1;
    vx /= vlen;
    vy /= vlen;
    vz /= vlen;
    this._lensDist = LENS_DIST_DEFAULT;
    if (diveEnv > 0.001 && this.submersionOverride === null) {
      // Place the glass so the live wave crosses the frame at the authored
      // line. The second pass samples the swell at the glass itself.
      const line = SURGE_LINE_HIDDEN + (this.diveWaterline - SURGE_LINE_HIDDEN) * diveEnv;
      const drop = line * Math.tan(fov * Math.PI / 360) * Math.hypot(vx, vz) - vy;
      let glass = (fp.y - localWaveY) / drop;
      glass = (fp.y - waterHeight(fp.x + vx * glass, fp.z + vz * glass, t)) / drop;
      this._lensDist = clamp(glass, 0.5, 6);
    }
    // view-perpendicular "left" in the XZ plane
    let px = vz;
    let pz = -vx;
    const plen = Math.hypot(px, pz) || 1;
    px /= plen;
    pz /= plen;
    const sr = Math.sin(this.roll);
    const cr = Math.cos(this.roll);

    const cam = this.camera;
    cam.position.copy(fp);
    cam.up.set(px * sr, cr, pz * sr);
    cam.lookAt(fl);
    if (Math.abs(cam.fov - fov) > 0.01) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
  }

  /**
   * Follow an active Scud missile in a high-adrenaline 3rd-person chase cam
   * (slanted above-rear of missile, pointed forward at missile and survivor target),
   * and dwell at an elevated spectator perspective during the 0.5s impact / 720° tumble.
   */
  updateMissileChase(
    dt: number,
    missilePos: THREE.Vector3,
    missileDir: THREE.Vector3,
    targetBoatPos: THREE.Vector3,
    t: number,
    isDwell = false,
  ): void {
    const target = this.target;
    const look = this.targetLook;

    if (!isDwell) {
      // In-flight missile chase perspective:
      // Camera is positioned ~5.2m behind the missile along its trajectory, ~1.8m above
      const followDist = 5.2;
      const followUp = 1.8;
      const mx = missilePos.x;
      const my = missilePos.y;
      const mz = missilePos.z;
      const dx = missileDir.x;
      const dy = missileDir.y;
      const dz = missileDir.z;

      let camX = mx - dx * followDist;
      let camY = my - dy * followDist + followUp;
      let camZ = mz - dz * followDist;

      // Keep clearance above ocean waves
      const waveY = waterHeight(camX, camZ, t) + WATER_CLEARANCE;
      if (camY < waveY) camY = waveY;

      target.set(camX, camY, camZ);
      // Look forward through the missile toward the locked target
      look.set(mx + dx * 12, my + dy * 12, mz + dz * 12);

      // Fast spring response to hug the missile's supersonic flight
      const springRate = 1 - Math.exp(-22 * dt);
      const lookRate = 1 - Math.exp(-24 * dt);
      this.pos.lerp(target, springRate);
      this.look.lerp(look, lookRate);
      this.fov += (82 - this.fov) * (1 - Math.exp(-12 * dt));
      this.roll *= Math.exp(-8 * dt);
      this.shake(0.08); // Slight hypersonic flight vibration
    } else {
      // 0.5s post-impact / explosion dwell perspective:
      // Elevate camera to clearly witness the violent explosion, spray, and 720° airborne tumble
      const bx = targetBoatPos.x;
      const by = targetBoatPos.y;
      const bz = targetBoatPos.z;

      const camX = bx - missileDir.x * 7.5;
      const camY = by + 3.8;
      const camZ = bz - missileDir.z * 7.5;

      const waveY = waterHeight(camX, camZ, t) + WATER_CLEARANCE;
      target.set(camX, Math.max(waveY, camY), camZ);
      look.set(bx, by + 1.2, bz);

      const springRate = 1 - Math.exp(-16 * dt);
      const lookRate = 1 - Math.exp(-20 * dt);
      this.pos.lerp(target, springRate);
      this.look.lerp(look, lookRate);
      this.fov += (76 - this.fov) * (1 - Math.exp(-10 * dt));
      this.shake(0.45); // Heavy explosion shockwave
    }

    // Apply positional noise / shake
    this.noiseT += dt;
    this.shakeAmp *= Math.exp(-SHAKE_DECAY * dt);
    const fp = this.finalPos.copy(this.pos);
    const fl = this.finalLook.copy(this.look);
    if (this.shakeAmp > 0.001) {
      const nt = this.noiseT;
      const a = this.shakeAmp * SHAKE_AMP;
      fp.x += (Math.sin(nt * SHAKE_W) * 0.62 + Math.sin(nt * SHAKE_W * 1.618 + 1.3) * 0.38) * a;
      fp.y += (Math.sin(nt * SHAKE_W * 1.13 + 2.1) * 0.62 + Math.sin(nt * SHAKE_W * 1.83 + 0.7) * 0.38) * a * 0.7;
      fp.z += (Math.sin(nt * SHAKE_W * 0.97 + 4.2) * 0.62 + Math.sin(nt * SHAKE_W * 1.42 + 2.9) * 0.38) * a;
    }

    const minY = waterHeight(fp.x, fp.z, t) + WATER_CLEARANCE;
    if (fp.y < minY) fp.y = minY;

    const cam = this.camera;
    cam.position.copy(fp);
    cam.up.set(0, 1, 0);
    cam.lookAt(fl);
    cam.fov = this.fov;
    cam.updateProjectionMatrix();

    // Prepare smooth blend snapshot for when returning to normal boat chase mode
    this.blendPos.copy(fp);
    this.blendLook.copy(fl);
    this.blendFov = this.fov;
    this.blendT = 0;
  }

}

function loadCameraImpactLevel(): CameraImpactLevel {
  try {
    const stored = localStorage.getItem(CAMERA_IMPACT_STORAGE_KEY);
    if (stored === 'standard' || stored === 'weak' || stored === 'off') return stored;
  } catch {
    // Storage is optional; the default remains deterministic.
  }
  return 'standard';
}

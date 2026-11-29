/**
 * audio.ts — streamed rock score plus a restrained synthesized vehicle layer.
 *
 * Graph (built lazily on first resume(), i.e. first user gesture):
 *
 *   engine:  saw(−7¢) ─┐
 *            saw(+6¢) ─┼─► waveshaper(light grit) ─► lowpass ─► engineGain ──┐
 *            sine(sub)─┤   ▲                                                  │
 *            saw(+1oct)─► boostGain ──────────────────────────────────────────┤
 *   score:   HTMLAudioElement ─► media source ─► music bus ───────────────────┤
 *   music / ambience events / vehicle / event buses ─► master ─► limiter ─► destination
 *
 * All continuous params move via setTargetAtTime (no zipper noise), and the
 * set* hot paths allocate nothing — every node there is built once in build().
 * One-shots allocate their short-lived nodes per call and self-disconnect.
 * Every method is a harmless no-op until resume() has built the context.
 */
import rockOgg from '../assets/audio/board-race-rock.ogg?url';
import rockMp3 from '../assets/audio/board-race-rock.mp3?url';
import { MAX_FLIGHT_CHARGES } from '../contracts';
import { createHydroBank, type HydroAudioBank } from './hydroAudio';
import {
  createCinemaAudioBank,
  TRANSITION_AUDIO_KINDS,
  type CinemaAudioBank,
  type TransitionAudioKind,
} from './cinemaAudio';

export type CountdownStartDisposition = 'played' | 'context_suspended' | 'muted' | 'unavailable';

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const AUDIO_STORAGE_KEY = 'board-race.audio.v1';
const SAFETY_HIGHPASS_HZ = 48;
const LIMITER_THRESHOLD_DB = -14;
const LIMITER_RATIO = 16;
const COUNTDOWN_TICK_HZ = 880;
const COUNTDOWN_TICK_PEAK = 0.15;
const START_SIGNAL_TOP_HZ = 1320;
const START_SIGNAL_PEAK = 0.28;
// Positional blast gating: audible inside the view cone up to the far radius,
// plus a short any-direction bubble so a blast right behind the boat is kept.
const CLOSE_BEHIND_RADIUS = 32;
const VIEW_HALF_COS = Math.cos((58 * Math.PI) / 180);
const AUDIBLE_RADIUS = 150;
const BLAST_LEVEL_CURVE = 1.35;
// iOS audio-session recovery: a resume promise that never settles must not
// block later retries, and a visible page re-attempts resume on a slow cadence.
const RESUME_WATCHDOG_MS = 2500;
const SELF_HEAL_INTERVAL_S = 2;

export type GameAudioScene =
  | 'ready'
  | 'countdown'
  | 'racing'
  | 'flight'
  | 'medal'
  | 'defeat'
  | 'lesson'
  | 'hidden';

export interface AudioSettings {
  master: number;
  music: number;
  sfx: number;
  ambience: number;
  muted: boolean;
}

const DEFAULT_SETTINGS: AudioSettings = {
  master: 0.7,
  music: 0.78,
  sfx: 0.65,
  ambience: 0.12,
  muted: false,
};

const gainCurve = (value: number): number => clamp01(value) ** 1.5;

/** Light grit: soft asymmetric-ish saturation curve for the engine shaper. */
const makeGritCurve = (): Float32Array<ArrayBuffer> => {
  const n = 256;
  const curve = new Float32Array(n);
  const k = 2.2;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
  }
  return curve;
};

export class GameAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private musicBus: GainNode | null = null;
  private musicFilter: BiquadFilterNode | null = null;
  private submergeFilter: BiquadFilterNode | null = null;
  private hydroBank: HydroAudioBank | null = null;
  private cinemaBank: CinemaAudioBank | null = null;
  private flightReverbSend: GainNode | null = null;
  private flightConvolver: ConvolverNode | null = null;
  private flightReverbWet: GainNode | null = null;
  private replaySlowMoFilter: BiquadFilterNode | null = null;
  private replaySlowMoActive = false;
  private lastTransitionGlobalAt = -Infinity;
  private readonly lastTransitionByKind: Partial<Record<TransitionAudioKind, number>> = {};
  private lastAirGustAt = -Infinity;
  private submersionDepth = 0;
  private lastHydroDiveAt = -Infinity;
  private lastHydroBreachAt = -Infinity;
  private ambienceBus: GainNode | null = null;
  private vehicleBus: GainNode | null = null;
  private eventBus: GainNode | null = null;
  private musicElement: HTMLAudioElement | null = null;
  private musicSource: MediaElementAudioSourceNode | null = null;
  private musicReady = false;
  private musicFailed = false;
  private scoreArmed = false;
  private readyMusicActive = false;
  private ambiencePreviewToken = 0;
  private ambiencePreview = false;
  private countdownStageValue = 3;
  private startSignalEvents = 0;
  private countdownFallbackEvents = 0;
  private lastGoDisposition: CountdownStartDisposition = 'unavailable';
  private contextStateAtGo = 'unavailable';
  private resumeAttempts = 0;
  private resumeFailures = 0;
  private resumePending: Promise<void> | null = null;
  private raceScoreElapsed = 0;
  private lastFlowStep = -1;
  private lastDriftTier = 0;
  private musicDuckUntil = 0;
  private musicDuckMultiplier = 1;
  private vehicleDuckUntil = 0;
  private vehicleDuckMultiplier = 1;
  private noiseBuf: AudioBuffer | null = null;
  private settings: AudioSettings = loadAudioSettings();
  private scene: GameAudioScene = 'ready';
  private sceneBeforeHidden: GameAudioScene = 'ready';
  private retryVariation = 0;
  private lastFailureAt = -Infinity;
  private activeOneShots = 0;
  private readonly maxOneShots = 24;
  private noiseCursor = 0;
  private lastCollisionAt = -Infinity;
  private lastSplashAt = -Infinity;
  private collisionEvents = 0;
  private splashEvents = 0;
  private coalescedCollisionEvents = 0;
  private coalescedSplashEvents = 0;
  private readonly eventTrace: Array<{ source: string; time: number; strength: number }> = [];
  private flightExtendEvents = 0;
  private lastDriverSelectAt = -Infinity;
  private driverSelectEvents = 0;
  private lastDriverSelectIndex = -1;

  // Per-seat listener transforms (ground position + forward), fed from the
  // matching race camera every frame. Seat 1 only matters in duo split-screen.
  private readonly listeners: { x: number; z: number; fx: number; fz: number }[] = [
    { x: 0, z: 0, fx: 0, fz: 1 },
    { x: 0, z: 0, fx: 0, fz: 1 },
  ];
  // Set only by the deliberate hidden/overlay silence path; blocks the
  // self-heal retry until an explicit resume gesture has restored the mix.
  private expectSilentUntilResume = false;
  private prologueIsolated = false;
  private resumeTimeouts = 0;
  private unsoundedTime = 0;

  // engine nodes
  private saw1: OscillatorNode | null = null;
  private saw2: OscillatorNode | null = null;
  private sub: OscillatorNode | null = null;
  private boostOsc: OscillatorNode | null = null;
  private boostGain: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private engineLp: BiquadFilterNode | null = null;

  // anti-grav nodes
  private flightOsc: OscillatorNode | null = null;
  private flightHarm: OscillatorNode | null = null;
  private flightGain: GainNode | null = null;
  private flightNoiseGain: GainNode | null = null;
  private flightNoiseBp: BiquadFilterNode | null = null;

  // drift carve noise
  private driftGain: GainNode | null = null;
  private driftBp: BiquadFilterNode | null = null;

  // corridor-storm wind shear (event-driven danger cue, not ambience)
  private corridorGain: GainNode | null = null;
  private corridorBp: BiquadFilterNode | null = null;
  private lastCorridorTier = 0;
  private corridorNextBeepAt = 0;

  // continuous-state mirrors (also used to skip redundant param events)
  private speedNorm = 0;
  private airborne = false;
  private flightActive = false;
  private lastRpm = -1;
  private lastThrottle = -1;
  private lastBoost = false;
  private lastFlightThrust = -1;
  private lastFlightIndex = -1;
  private flightPressure = 0;
  private flightClearance = 0;
  private flightAirBrake = 0;
  private flightSteer = 0;

  /** Call on first user gesture. Safe to call repeatedly. */
  resume(): void {
    if (!this.ctx) {
      try {
        this.build();
      } catch {
        this.ctx = null; // audio unavailable — every call stays a no-op
        return;
      }
    }
    const c = this.ctx;
    if (c && !document.hidden) {
      // iOS Safari adds an 'interrupted' state (calls, Siri, alarms, other
      // apps grabbing the audio session). It must be resumed exactly like
      // 'suspended'; leaving it untouched silences the game forever.
      if (c.state !== 'running') {
        if (this.resumePending) return;
        this.resumeAttempts++;
        const pending = c.resume().then(() => {
          this.expectSilentUntilResume = false;
          this.applyMix(0.28);
          if (this.scoreArmed || this.readyMusicActive) this.ensureMusicPlaying();
        }).catch(() => {
          this.resumeFailures++;
        }).finally(() => {
          if (this.resumePending === pending) this.resumePending = null;
        });
        this.resumePending = pending;
        // Some iOS versions never settle the resume promise around audio
        // interruptions. A stuck guard would reject every later gesture, so
        // release it after a short watchdog window.
        window.setTimeout(() => {
          if (this.resumePending === pending) {
            this.resumeTimeouts++;
            this.resumePending = null;
          }
        }, RESUME_WATCHDOG_MS);
      } else if (c.state === 'running') {
        // A very short app switch can restore visibility before the delayed
        // suspend runs. The next explicit gesture must still restore the mix.
        this.expectSilentUntilResume = false;
        this.applyMix(0.28);
        if (this.scoreArmed || this.readyMusicActive) this.ensureMusicPlaying();
      }
    }
  }

  /** Feed a seat listener transform (camera ground position + forward). */
  setListener(seat: 0 | 1, x: number, z: number, forwardX: number, forwardZ: number): void {
    const listener = this.listeners[seat];
    const length = Math.hypot(forwardX, forwardZ) || 1;
    listener.x = x;
    listener.z = z;
    listener.fx = forwardX / length;
    listener.fz = forwardZ / length;
  }

  update(dt: number): void {
    if (this.ctx && this.musicDuckMultiplier < 1 && this.ctx.currentTime >= this.musicDuckUntil) {
      this.musicDuckMultiplier = 1;
      this.applyMix(0.06);
    }
    if (this.ctx && this.vehicleDuckMultiplier < 1 && this.ctx.currentTime >= this.vehicleDuckUntil) {
      this.vehicleDuckMultiplier = 1;
      this.applyMix(0.06);
    }
    // Sudden-silence self-heal: iOS can take the context away mid-game without
    // any visibility change. While the page is visible and we are not inside
    // the deliberate hidden/overlay silence contract, retry resume on a slow
    // cadence so audio comes back even without a fresh user gesture.
    if (
      this.ctx && !document.hidden && this.scene !== 'hidden' && !this.expectSilentUntilResume &&
      this.ctx.state !== 'running' && !this.resumePending
    ) {
      this.unsoundedTime += dt;
      if (this.unsoundedTime >= SELF_HEAL_INTERVAL_S) {
        this.unsoundedTime = 0;
        this.resume();
      }
    } else {
      this.unsoundedTime = 0;
    }
    if (!this.scoreArmed || (this.scene !== 'racing' && this.scene !== 'flight')) return;
    this.raceScoreElapsed += dt;
    const flowStep = Math.floor(this.raceScoreElapsed * 4);
    if (flowStep !== this.lastFlowStep) {
      this.lastFlowStep = flowStep;
      this.applyMix(0.42);
    }
  }

  getSettings(): AudioSettings {
    return { ...this.settings };
  }

  setSettings(next: Partial<AudioSettings>): void {
    this.settings = {
      master: clamp01(next.master ?? this.settings.master),
      music: clamp01(next.music ?? this.settings.music),
      sfx: clamp01(next.sfx ?? this.settings.sfx),
      ambience: clamp01(next.ambience ?? this.settings.ambience),
      muted: next.muted ?? this.settings.muted,
    };
    saveAudioSettings(this.settings);
    this.applyMix(0.06);
  }

  toggleMute(): boolean {
    this.setSettings({ muted: !this.settings.muted });
    return this.settings.muted;
  }

  /** Isolate main rock score & vehicle beds while the cinematic prologue owns audio. */
  setPrologueIsolated(isolated: boolean): void {
    if (this.prologueIsolated === isolated) return;
    this.prologueIsolated = isolated;
    if (isolated) {
      this.musicElement?.pause();
      if (this.ctx && this.musicBus) {
        this.musicBus.gain.cancelScheduledValues(this.ctx.currentTime);
        this.musicBus.gain.setTargetAtTime(0, this.ctx.currentTime, 0.03);
      }
      return;
    }
    this.applyMix(0.18);
    if (this.scene !== 'hidden' && (this.scoreArmed || this.readyMusicActive)) {
      this.ensureMusicPlaying();
    }
  }

  getAudioContext(): AudioContext | null {
    return this.ctx;
  }

  getPrologueDestination(): AudioNode | null {
    return this.master;
  }

  isAudioUnlocked(): boolean {
    return Boolean(this.ctx && this.ctx.state === 'running');
  }

  isMutedOrSilent(): boolean {
    return this.settings.muted || this.settings.master <= 0.001;
  }

  setScene(scene: GameAudioScene): void {
    if (scene === this.scene) return;
    this.scene = scene;
    if (scene === 'ready') {
      // READY may carry the same score after the first explicit gesture. A
      // genuinely untouched page remains silent because browser autoplay
      // policy has not granted an audio gesture yet.
      if (!this.scoreArmed && !this.readyMusicActive) this.musicElement?.pause();
      if (!this.scoreArmed && !this.readyMusicActive && this.ctx && this.musicBus) {
        this.musicBus.gain.cancelScheduledValues(this.ctx.currentTime);
        this.musicBus.gain.value = 0;
      }
    }
    this.applyMix(scene === 'defeat' || scene === 'lesson' ? 0.08 : 0.14);
    if (scene !== 'hidden' && (this.scoreArmed || this.readyMusicActive)) this.ensureMusicPlaying();
  }

  /** Start the score behind the driver contract after a real user gesture. */
  startReadyMusic(): void {
    if (this.scoreArmed) {
      this.resume();
      return;
    }
    this.readyMusicActive = true;
    this.resume();
    if (this.ctx?.state === 'running') {
      this.applyMix(0.18);
      this.ensureMusicPlaying();
    }
  }

  /** Arm the formal score from an explicit GO without restarting READY music. */
  startRaceScore(fresh: boolean): void {
    const continuedReadyMusic = this.readyMusicActive && !this.scoreArmed;
    this.resume();
    const firstStart = !this.scoreArmed;
    this.scoreArmed = true;
    this.readyMusicActive = false;
    this.countdownStageValue = 3;
    if (fresh && firstStart && !continuedReadyMusic) {
      this.raceScoreElapsed = 0;
      this.lastFlowStep = -1;
      if (this.musicElement) {
        try {
          this.musicElement.currentTime = 0;
        } catch {
          // Metadata may still be loading. Playback starts from the browser's
          // initial position until the next fresh run.
        }
      }
    }
    this.applyMix(0.12);
    this.ensureMusicPlaying();
  }

  /** Open the score one layer at a time behind the 3/2/1 count. */
  countdownStage(n: number): void {
    this.countdownStageValue = Math.max(1, Math.min(3, Math.round(n)));
    this.applyMix(0.075);
  }

  /**
   * A single, non-verbal start signal at GO. 3/2/1 stay clean ticks and
   * lights. Keeping this entirely synthesized avoids a late/uncanny voice on
   * cold mobile audio contexts and gives the race a deterministic attack.
   */
  startSignal(): CountdownStartDisposition {
    const c = this.ctx;
    this.contextStateAtGo = c?.state ?? 'unavailable';
    if (this.settings.muted || this.settings.master <= 0 || this.settings.sfx <= 0) {
      return this.lastGoDisposition = 'muted';
    }
    if (!c || c.state !== 'running') {
      this.resume();
      return this.lastGoDisposition = 'context_suspended';
    }
    const t = c.currentTime;
    // A short low punch plus a bright, rising confirmation is legible on both
    // phone speakers and a controller headset without adding speech or noise.
    this.blip(196, t, 0.16, 0.25, 'sine');
    this.blip(1040, t + 0.025, 0.34, START_SIGNAL_PEAK, 'triangle');
    this.blip(START_SIGNAL_TOP_HZ, t + 0.07, 0.42, 0.18, 'triangle');
    this.startSignalEvents++;
    this.duckMusic(0.48, 0.32);
    this.duckVehicle(0.44, 0.32);
    return this.lastGoDisposition = 'played';
  }

  debugState(): Record<string, number | string | boolean> {
    return {
      scene: this.scene,
      contextState: this.ctx?.state ?? 'unavailable',
      muted: this.settings.muted,
      master: this.settings.master,
      music: this.settings.music,
      sfx: this.settings.sfx,
      ambience: this.settings.ambience,
      activeOneShots: this.activeOneShots,
      flightExtendEvents: this.flightExtendEvents,
      driverSelectEvents: this.driverSelectEvents,
      lastDriverSelectIndex: this.lastDriverSelectIndex,
      outputGain: this.master?.gain.value ?? 0,
      musicBusGain: this.musicBus?.gain.value ?? 0,
      musicFilterHz: this.musicFilter?.frequency.value ?? 0,
      submergeFilterHz: this.submergeFilter?.frequency.value ?? 20000,
      submersionDepth: this.submersionDepth,
      ambienceBusGain: this.ambienceBus?.gain.value ?? 0,
      vehicleBusGain: this.vehicleBus?.gain.value ?? 0,
      eventBusGain: this.eventBus?.gain.value ?? 0,
      musicReady: this.musicReady,
      musicFailed: this.musicFailed,
      musicPlaying: this.musicElement ? !this.musicElement.paused : false,
      musicTime: this.musicElement?.currentTime ?? 0,
      musicDuration: Number.isFinite(this.musicElement?.duration) ? this.musicElement?.duration ?? 0 : 0,
      musicLoop: this.musicElement?.loop ?? false,
      scoreArmed: this.scoreArmed,
      readyMusicActive: this.readyMusicActive,
      countdownStage: this.countdownStageValue,
      startSignalEvents: this.startSignalEvents,
      countdownFallbackEvents: this.countdownFallbackEvents,
      lastGoDisposition: this.lastGoDisposition,
      countdownTickHz: COUNTDOWN_TICK_HZ,
      startSignalTopHz: START_SIGNAL_TOP_HZ,
      countdownTickPeak: COUNTDOWN_TICK_PEAK,
      startSignalPeak: START_SIGNAL_PEAK,
      contextStateAtGo: this.contextStateAtGo,
      resumeAttempts: this.resumeAttempts,
      resumeFailures: this.resumeFailures,
      resumeTimeouts: this.resumeTimeouts,
      expectSilentUntilResume: this.expectSilentUntilResume,
      scoreElapsed: this.raceScoreElapsed,
      driftTier: this.lastDriftTier,
      musicDuck: this.musicDuckMultiplier,
      vehicleDuck: this.vehicleDuckMultiplier,
      scorePreroll: 0,
      safetyHighpassHz: SAFETY_HIGHPASS_HZ,
      limiterThresholdDb: LIMITER_THRESHOLD_DB,
      limiterRatio: LIMITER_RATIO,
      continuousAmbienceActive: false,
      flightReverbSendGain: this.flightReverbSend?.gain.value ?? 0,
      replaySlowMoActive: this.replaySlowMoActive,
      maxOneShots: this.maxOneShots,
      collisionEvents: this.collisionEvents,
      splashEvents: this.splashEvents,
      coalescedCollisionEvents: this.coalescedCollisionEvents,
      coalescedSplashEvents: this.coalescedSplashEvents,
    };
  }

  /** Immediately silence background tabs; an explicit gesture restores audio. */
  setVisibility(hidden: boolean): void {
    const c = this.ctx;
    if (!c) return;
    if (hidden) {
      if (this.scene !== 'hidden') {
        this.sceneBeforeHidden = this.scene;
        this.scene = 'hidden';
      }
      // Deliberate silence: the foreground stays muted until an explicit
      // resume gesture, and the self-heal retry must not fight that contract.
      this.expectSilentUntilResume = true;
      this.applyMix(0.04);
      if (this.master) {
        this.master.gain.cancelScheduledValues(c.currentTime);
        this.master.gain.value = 0;
      }
      this.musicElement?.pause();
      window.setTimeout(() => {
        if ((document.hidden || this.scene === 'hidden') && c.state === 'running') void c.suspend();
      }, 90);
      return;
    }
    if (this.scene === 'hidden') this.scene = this.sceneBeforeHidden;
    // Browser autoplay policies intentionally leave the output at zero until
    // the resume GO gesture calls resume().
  }

  /** Mixer preview. Every preview is short and routed through the selected bus. */
  audition(kind: 'master' | 'music' | 'sfx' | 'ambience'): void {
    this.resume();
    if (kind === 'music') {
      if (this.scoreArmed || this.readyMusicActive) {
        this.applyMix(0.06);
        this.ensureMusicPlaying();
        return;
      }
      // An explicit music control is itself a valid gesture. Keep the READY
      // score running instead of turning it into a one-shot audition.
      this.startReadyMusic();
      return;
    }
    const c = this.ctx;
    const target = kind === 'ambience' ? this.ambienceBus : this.eventBus;
    if (!c || !target) return;
    if (kind === 'ambience') {
      // Environment audio is intentionally audit-only for now. Opening the
      // slider changes the bus and records the preview, but never invents a
      // wave/noise sample that the owner has not approved.
      const token = ++this.ambiencePreviewToken;
      if (this.scene === 'ready') {
        this.ambiencePreview = true;
        this.ambienceBus?.gain.cancelScheduledValues(c.currentTime);
        this.ambienceBus?.gain.setValueAtTime(gainCurve(this.settings.ambience) * 0.35, c.currentTime);
      }
      window.setTimeout(() => {
        if (token !== this.ambiencePreviewToken) return;
        this.ambiencePreview = false;
        this.applyMix(0.08);
      }, 420);
      return;
    }
    this.blip(kind === 'master' ? 720 : 960, c.currentTime, 0.22, 0.11, 'triangle');
  }

  collision(strength: number): void {
    const c = this.ctx;
    if (!c) return;
    if (c.currentTime - this.lastCollisionAt < 0.12) {
      this.coalescedCollisionEvents++;
      return;
    }
    this.lastCollisionAt = c.currentTime;
    this.collisionEvents++;
    this.traceEvent('collision', strength);
    const n = clamp01(strength / 18);
    this.impactBurst(118 - n * 34, 44 - n * 12, 0.38 + n * 0.52, 0.13 + n * 0.14);
    this.blip(210 - n * 70, c.currentTime, 0.12, 0.08 + n * 0.08, 'square');
    this.duckMusic(0.72 - n * 0.18, 0.12 + n * 0.1);
  }

  /** Crisp, punchy rubber balloon pop for the buoyant rubber ducky burst. */
  balloonPop(): void {
    const c = this.ctx;
    if (!c || !this.eventBus) return;
    if (this.activeOneShots + 3 >= this.maxOneShots) return;
    const t0 = c.currentTime;

    // 1. Snappy rubber tension snap (fast downward pitch plunge)
    const snapOsc = c.createOscillator();
    snapOsc.type = 'triangle';
    snapOsc.frequency.setValueAtTime(940, t0);
    snapOsc.frequency.exponentialRampToValueAtTime(130, t0 + 0.05);
    const snapGain = c.createGain();
    snapGain.gain.setValueAtTime(0, t0);
    snapGain.gain.linearRampToValueAtTime(0.42, t0 + 0.003);
    snapGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.06);
    snapOsc.connect(snapGain);
    snapGain.connect(this.eventBus);
    this.trackOneShot(snapOsc, [snapGain], t0, t0 + 0.07);

    // 2. High-frequency crisp pressure rupture
    if (this.noiseBuf) {
      const burstNoise = c.createBufferSource();
      burstNoise.buffer = this.noiseBuf;
      const bp = c.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(2600, t0);
      bp.frequency.exponentialRampToValueAtTime(650, t0 + 0.055);
      bp.Q.value = 1.2;
      const burstGain = c.createGain();
      burstGain.gain.setValueAtTime(0.5, t0);
      burstGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.055);
      burstNoise.connect(bp);
      bp.connect(burstGain);
      burstGain.connect(this.eventBus);
      this.trackOneShot(burstNoise, [bp, burstGain], t0, t0 + 0.07);
    }

    // 3. Hollow rubber pop chirp
    this.blip(580, t0 + 0.006, 0.04, 0.22, 'sine');
  }

  /**
   * Classic arcade sparkling crystal-chime coin pickup.
   * High-contrast, punchy 4-note sparkling arpeggio with spatial stereo panning.
   */
  coinCollect(streak = 0, pan = 0): void {
    const c = this.ctx;
    if (!c || !this.eventBus) return;
    if (this.activeOneShots + 6 >= this.maxOneShots) return;
    const t0 = c.currentTime;
    this.traceEvent('coin-collect', 1 + Math.min(streak, 6) * 0.05);

    // Spatial panner for duo split-screen routing (left / right screen)
    let dest: AudioNode = this.eventBus;
    let pannerNode: StereoPannerNode | null = null;
    if (typeof c.createStereoPanner === 'function' && Math.abs(pan) > 0.01) {
      pannerNode = c.createStereoPanner();
      pannerNode.pan.setValueAtTime(Math.max(-0.85, Math.min(0.85, pan)), t0);
      pannerNode.connect(this.eventBus);
      dest = pannerNode;
    }

    const streakPitch = Math.min(streak, 5) * 60;

    // 0. Resonant low-mid metallic clink body (523 Hz -> 587 Hz)
    const o0 = c.createOscillator();
    o0.type = 'triangle';
    o0.frequency.setValueAtTime(523.25 + streakPitch * 0.5, t0);
    const g0 = c.createGain();
    g0.gain.setValueAtTime(0, t0);
    g0.gain.linearRampToValueAtTime(0.55, t0 + 0.002);
    g0.gain.exponentialRampToValueAtTime(0.001, t0 + 0.06);
    o0.connect(g0);
    g0.connect(dest);
    this.trackOneShot(o0, [g0], t0, t0 + 0.07);

    // 1. Note 1 (snappy attack pip): B5 (987.77 Hz) -> C6 (1046.5 Hz)
    const o1 = c.createOscillator();
    o1.type = 'sine';
    o1.frequency.setValueAtTime(987.77 + streakPitch, t0);
    const g1 = c.createGain();
    g1.gain.setValueAtTime(0, t0);
    g1.gain.linearRampToValueAtTime(0.65, t0 + 0.002);
    g1.gain.exponentialRampToValueAtTime(0.001, t0 + 0.07);
    o1.connect(g1);
    g1.connect(dest);
    this.trackOneShot(o1, [g1], t0, t0 + 0.08);

    // 2. Note 2 (bright ringing bell): E6 (1318.5 Hz)
    const t1 = t0 + 0.028;
    const o2 = c.createOscillator();
    o2.type = 'sine';
    o2.frequency.setValueAtTime(1318.51 + streakPitch, t1);
    const g2 = c.createGain();
    g2.gain.setValueAtTime(0, t1);
    g2.gain.linearRampToValueAtTime(0.72, t1 + 0.003);
    g2.gain.exponentialRampToValueAtTime(0.001, t1 + 0.32);
    o2.connect(g2);
    g2.connect(dest);
    this.trackOneShot(o2, [g2], t1, t1 + 0.35);

    // 3. Note 3 (high radiant chime): G#6 (1661.2 Hz) / A6 (1760 Hz)
    const t2 = t0 + 0.056;
    const o3 = c.createOscillator();
    o3.type = 'triangle';
    o3.frequency.setValueAtTime(1661.22 + streakPitch * 1.2, t2);
    const g3 = c.createGain();
    g3.gain.setValueAtTime(0, t2);
    g3.gain.linearRampToValueAtTime(0.58, t2 + 0.003);
    g3.gain.exponentialRampToValueAtTime(0.001, t2 + 0.38);
    o3.connect(g3);
    g3.connect(dest);
    this.trackOneShot(o3, [g3], t2, t2 + 0.40);

    // 4. Soft sparkling crystal harmonic overtones (C7 2093 Hz / E7 2637 Hz)
    const o4 = c.createOscillator();
    o4.type = 'sine';
    o4.frequency.setValueAtTime(2637.0 + streakPitch * 1.5, t1);
    const g4 = c.createGain();
    g4.gain.setValueAtTime(0, t1);
    g4.gain.linearRampToValueAtTime(0.28, t1 + 0.003);
    g4.gain.exponentialRampToValueAtTime(0.001, t1 + 0.22);
    o4.connect(g4);
    g4.connect(dest);
    this.trackOneShot(o4, [g4], t1, t1 + 0.25);

    this.duckMusic(0.75, 0.08);
  }

  /** rpm 0..1, throttle 0..1, boosting adds a bright octave layer. */
  setEngine(rpm: number, throttle: number, boosting: boolean): void {
    const c = this.ctx;
    if (!c || !this.saw1 || !this.saw2 || !this.sub || !this.boostOsc || !this.boostGain || !this.engineGain || !this.engineLp) {
      return;
    }
    const t = c.currentTime;

    const r = clamp01(rpm);
    if (Math.abs(r - this.lastRpm) > 0.002) {
      this.lastRpm = r;
      const f = 55 + (210 - 55) * r;
      this.saw1.frequency.setTargetAtTime(f, t, 0.04);
      this.saw2.frequency.setTargetAtTime(f, t, 0.04);
      this.sub.frequency.setTargetAtTime(f * 0.5, t, 0.04);
      this.boostOsc.frequency.setTargetAtTime(f * 2, t, 0.04);
      this.engineLp.frequency.setTargetAtTime(350 + 2000 * r, t, 0.06);
    }

    const th = clamp01(throttle);
    if (Math.abs(th - this.lastThrottle) > 0.004) {
      this.lastThrottle = th;
      // Keep the engine readable beneath event feedback and music.
      this.engineGain.gain.setTargetAtTime(0.08 + 0.24 * th, t, 0.07);
    }

    if (boosting !== this.lastBoost) {
      this.lastBoost = boosting;
      this.boostGain.gain.setTargetAtTime(boosting ? 0.23 : 0, t, boosting ? 0.018 : 0.11);
      this.applyRush();
      if (boosting) this.boostIgnition();
    }
  }

  /**
   * Kept as a lifecycle hook for the mixer contract. Continuous water-rush
   * noise is deliberately disabled until an owner-approved sample exists.
   */
  setWaterRush(speedNorm: number): void {
    this.speedNorm = clamp01(speedNorm);
  }

  /** Continuous air/water noise is disabled; tonal flight layers remain. */
  setAirborne(on: boolean): void {
    if (on === this.airborne) return;
    this.airborne = on;
  }

  /** Controlled flight crossfades water into directional pressure and lift layers. */
  setFlight(
    thrust: number,
    active: boolean,
    pressure = 0,
    clearance = 0,
    airBrake = 0,
    steer = 0,
    flightIndex = 0,
  ): void {
    const c = this.ctx;
    if (!c || !this.flightOsc || !this.flightHarm || !this.flightGain) return;
    const t = c.currentTime;
    const n = clamp01(thrust);
    this.flightPressure = clamp01(pressure);
    this.flightClearance = clamp01(clearance / 10.5);
    this.flightAirBrake = clamp01(airBrake);
    this.flightSteer = Math.max(-1, Math.min(1, steer));
    const index = Math.max(0, Math.min(6, Math.floor(flightIndex)));
    if (active !== this.flightActive) {
      this.flightActive = active;
      if (active) {
        this.impactBurst(118, 42, 1, 0.28);
        this.duckMusic(0.64, 0.24);
        this.playAirGust(0.42);
      }
      this.blip(active ? 740 : 420, t, active ? 0.22 : 0.09, active ? 0.19 : 0.08, 'triangle');
    }
    if (Math.abs(n - this.lastFlightThrust) > 0.004 || index !== this.lastFlightIndex) {
      this.lastFlightThrust = n;
      this.lastFlightIndex = index;
      const harmonic = [1, 1.05, 1.10, 1.15, 1.20, 1.25, 1.30][index] ?? 1;
      this.flightOsc.frequency.setTargetAtTime(92 + n * 78, t, 0.04);
      this.flightHarm.frequency.setTargetAtTime((276 + n * 190) * harmonic, t, 0.04);
      this.flightGain.gain.setTargetAtTime(active ? 0.055 + n * 0.17 : 0, t, active ? 0.025 : 0.16);
    }
    if (this.flightNoiseGain && this.flightNoiseBp) {
      this.flightNoiseGain.gain.setTargetAtTime(0, t, 0.08);
      this.flightNoiseBp.frequency.setTargetAtTime(620, t, 0.08);
    }
    if (this.engineGain) {
      const engineLevel = (0.08 + 0.24 * Math.max(0, this.lastThrottle)) * (active ? 0.72 : 1);
      this.engineGain.gain.setTargetAtTime(engineLevel, t, 0.12);
    }
    if (this.flightReverbSend) {
      if (this.submersionDepth > 0.04) {
        this.flightReverbSend.gain.setTargetAtTime(0, t, 0.012);
      } else {
        const targetSend = active ? this.flightClearance * 0.32 : 0;
        this.flightReverbSend.gain.setTargetAtTime(targetSend, t, active ? 0.08 : 0.14);
      }
    }
  }

  /**
   * Corridor-storm danger cue. Continuous wind shear scales with the course's
   * danger level, and a movie-style alarm beeper carries the staging: a slow
   * single 嘟 at the edge band, an urgent fast 嘟嘟嘟 once losing control.
   * The pattern restarts immediately on every band change so the transition
   * is heard the frame it happens. Silence returns inside the corridor.
   */
  setCorridorDanger(level: number): void {
    const c = this.ctx;
    if (!c || !this.corridorGain || !this.corridorBp) return;
    const n = clamp01(level);
    const t = c.currentTime;
    this.corridorGain.gain.setTargetAtTime(n * (0.1 + 0.14 * n), t, n > 0 ? 0.05 : 0.14);
    this.corridorBp.frequency.setTargetAtTime(420 + n * 2100, t, 0.07);
    const tier = n >= 0.45 ? 2 : n > 0.001 ? 1 : 0;
    if (tier !== this.lastCorridorTier) {
      this.corridorNextBeepAt = t;
      this.lastCorridorTier = tier;
    }
    if (tier > 0 && t >= this.corridorNextBeepAt) {
      if (tier === 1) {
        this.blip(680, t, 0.10, 0.20, 'square');
        this.corridorNextBeepAt = t + 0.36;
      } else {
        this.blip(980, t, 0.08, 0.24, 'square');
        this.corridorNextBeepAt = t + 0.16;
      }
    }
  }

  setDrift(intensity: number): void {
    const c = this.ctx;
    if (!c || !this.driftGain || !this.driftBp) return;
    const n = clamp01(intensity);
    const t = c.currentTime;
    this.driftGain.gain.setTargetAtTime(n * 0.105, t, n > 0 ? 0.09 : 0.18);
    this.driftBp.frequency.setTargetAtTime(620 + n * 980, t, 0.12);
    const tier = n >= 0.88 ? 3 : n >= 0.58 ? 2 : n >= 0.28 ? 1 : 0;
    if (tier > this.lastDriftTier) {
      this.lastDriftTier = tier;
      if (tier === 3) this.blip(980, t, 0.09, 0.035, 'triangle');
    } else if (n < 0.06) {
      this.lastDriftTier = 0;
    }
  }

  flightReady(charges = 1): void {
    const c = this.ctx;
    if (!c) return;
    this.impactBurst(160, 72, 0.5, 0.18);
    const lift = charges >= MAX_FLIGHT_CHARGES ? 1.16 : 1;
    this.blip(620 * lift, c.currentTime, 0.18, 0.2, 'triangle');
    this.blip(930 * lift, c.currentTime + 0.07, 0.25, 0.19, 'triangle');
    this.blip(1395 * lift, c.currentTime + 0.14, 0.32, 0.14, 'square');
  }

  flightExtend(): void {
    const c = this.ctx;
    if (!c) return;
    const t = c.currentTime;
    this.flightExtendEvents++;
    // A clean rising confirmation that cuts through the score without adding
    // another low-frequency impact to small phone speakers.
    this.blip(720, t, 0.13, 0.11, 'triangle');
    this.blip(1080, t + 0.055, 0.2, 0.12, 'triangle');
    this.blip(1440, t + 0.12, 0.28, 0.1, 'square');
    this.duckMusic(0.8, 0.16);
  }

  driverSelected(index: number, direction: -1 | 1): void {
    const c = this.ctx;
    if (!c) return;
    if (c.currentTime - this.lastDriverSelectAt < 0.055) return;
    this.lastDriverSelectAt = c.currentTime;
    this.driverSelectEvents++;
    this.lastDriverSelectIndex = index;
    const notes = [392, 440, 494, 587, 659, 784];
    const root = notes[Math.max(0, Math.min(notes.length - 1, index))];
    const t = c.currentTime;
    if (this.noiseBuf && this.eventBus) {
      const snap = c.createBufferSource();
      snap.buffer = this.noiseBuf;
      const bp = c.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1800 + index * 140;
      bp.Q.value = 1.35;
      const pan = c.createStereoPanner();
      pan.pan.value = direction * 0.12;
      const gain = c.createGain();
      gain.gain.setValueAtTime(0.075, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      snap.connect(bp);
      bp.connect(pan);
      pan.connect(gain);
      gain.connect(this.eventBus);
      this.trackOneShot(snap, [bp, pan, gain], t, t + 0.18);
    }
    this.blip(root * (direction > 0 ? 1 : 0.94), t, 0.16, 0.09, 'triangle');
    this.blip(root * 1.5, t + 0.055, 0.22, 0.085, 'square');
    this.blip(root * 2, t + 0.12, 0.24, 0.07, 'triangle');
    this.blip(root * 3, t + 0.085, 0.18, 0.032, 'sine');
  }

  /** Clean rising pentatonic harmonic chime when an onboarding step is mastered. */
  coachStepComplete(stepIndex = 0): void {
    const c = this.ctx;
    if (!c || !this.eventBus) return;
    const pentatonic = [523.25, 659.25, 783.99, 1046.5];
    const base = pentatonic[Math.max(0, Math.min(pentatonic.length - 1, Math.floor(stepIndex)))];
    const fifth = base * 1.5;
    const t0 = c.currentTime;
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 3200;
    lp.Q.value = 0.7;
    lp.connect(this.eventBus);

    const playTone = (freq: number, start: number, peak: number, type: OscillatorType): void => {
      const osc = c.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, start);
      const gain = c.createGain();
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(peak, start + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0005, start + 0.32);
      osc.connect(gain);
      gain.connect(lp);
      this.trackOneShot(osc, [gain], start, start + 0.35);
    };

    playTone(base, t0, 0.075, 'sine');
    playTone(base * 2, t0, 0.025, 'triangle');
    playTone(fifth, t0 + 0.065, 0.082, 'sine');
    playTone(fifth * 2, t0 + 0.065, 0.028, 'triangle');
    window.setTimeout(() => { try { lp.disconnect(); } catch {} }, 420);
  }

  driftReleaseReady(): void {
    const c = this.ctx;
    if (!c) return;
    this.blip(760, c.currentTime, 0.08, 0.075, 'triangle');
    this.blip(1140, c.currentTime + 0.045, 0.11, 0.06, 'triangle');
  }

  flightGate(index: number): void {
    const c = this.ctx;
    if (!c) return;
    this.impactBurst(142 + index * 8, 76, 0.46 + index * 0.12, 0.14);
    this.blip(680 + index * 150, c.currentTime, 0.2, 0.18, 'square');
    this.playAirGust(0.32 + Math.min(3, Math.max(0, index)) * 0.06);
    this.duckMusic(0.72, 0.14);
  }

  routeClear(flightNumber = 1): void {
    const c = this.ctx;
    if (!c) return;
    const step = Math.max(0, Math.min(2, flightNumber - 1));
    this.blip(880 + step * 110, c.currentTime, 0.18, 0.14, 'triangle');
    this.blip(1320 + step * 150, c.currentTime + 0.09, 0.3, 0.16, 'triangle');
    this.duckMusic(0.72, 0.2);
  }

  /** Short local-team locator; continuous vehicle and music buses stay centered. */
  teamSpatialCue(side: 'left' | 'right', kind: 'anchor' | 'ready' | 'relay' | 'gate' | 'impact'): void {
    const c = this.ctx;
    if (!c || !this.eventBus || this.activeOneShots >= this.maxOneShots) return;
    const frequencies = { anchor: 620, ready: 980, relay: 760, gate: 1180, impact: 260 } as const;
    const durations = { anchor: 0.09, ready: 0.16, relay: 0.13, gate: 0.18, impact: 0.11 } as const;
    const t = c.currentTime;
    const duration = durations[kind];
    const oscillator = c.createOscillator();
    oscillator.type = kind === 'impact' ? 'square' : 'triangle';
    oscillator.frequency.value = frequencies[kind];
    const gain = c.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(kind === 'impact' ? 0.055 : 0.045, t + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
    const pan = c.createStereoPanner();
    pan.pan.value = side === 'left' ? -0.72 : 0.72;
    oscillator.connect(gain);
    gain.connect(pan);
    pan.connect(this.eventBus);
    this.trackOneShot(oscillator, [gain, pan], t, t + duration + 0.04);
  }

  flightMiss(): void {
    const c = this.ctx;
    if (!c) return;
    if (c.currentTime - this.lastFailureAt < 0.18) return;
    this.lastFailureAt = c.currentTime;
    this.impactBurst(92, 38, 0.62, 0.24);
    this.blip(190, c.currentTime, 0.24, 0.18, 'square');
  }

  /**
   * Spared pillar contact (身残志坚): a springy boing over a low bonk — the
   * hull is battered, the run limps on. Comedic, never defeat-flavored.
   */
  pillarBrush(): void {
    const c = this.ctx;
    if (!c || !this.eventBus) return;
    if (this.activeOneShots + 5 >= this.maxOneShots) return;
    if (c.currentTime - this.lastFailureAt < 0.18) return;
    this.lastFailureAt = c.currentTime;
    const t0 = c.currentTime;

    // Coil wobble: pitch dives, springs back, and sags again.
    const boing = c.createOscillator();
    boing.type = 'triangle';
    boing.frequency.setValueAtTime(280, t0);
    boing.frequency.exponentialRampToValueAtTime(118, t0 + 0.07);
    boing.frequency.exponentialRampToValueAtTime(208, t0 + 0.16);
    boing.frequency.exponentialRampToValueAtTime(88, t0 + 0.3);
    const boingGain = c.createGain();
    boingGain.gain.setValueAtTime(0, t0);
    boingGain.gain.linearRampToValueAtTime(0.32, t0 + 0.012);
    boingGain.gain.setValueAtTime(0.28, t0 + 0.2);
    boingGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.42);
    boing.connect(boingGain);
    boingGain.connect(this.eventBus);
    this.trackOneShot(boing, [boingGain], t0, t0 + 0.46);

    this.impactBurst(120, 46, 0.5, 0.18);
    this.blip(520, t0 + 0.05, 0.09, 0.12, 'sine');
    this.blip(336, t0 + 0.16, 0.12, 0.1, 'sine');
    this.duckMusic(0.8, 0.12);
  }

  raceBattle(kind: 'overtake' | 'lost', count: number, newPlace: number): void {
    const c = this.ctx;
    if (!c) return;
    const positive = kind === 'overtake';
    const strength = positive ? Math.min(1, 0.95 + Math.max(0, count - 1) * 0.05) : 0.58;
    this.impactBurst(positive ? 118 : 82, positive ? 48 : 34, strength, positive ? 0.25 : 0.18);
    const t = c.currentTime;
    this.blip(positive ? 560 : 260, t + 0.025, positive ? 0.16 : 0.2, 0.15 * strength, positive ? 'square' : 'sawtooth');
    if (positive) {
      this.blip(760 + count * 90, t + 0.1, 0.24, 0.14, 'triangle');
      if (newPlace === 1) this.blip(1480, t + 0.18, 0.34, 0.17, 'triangle');
    }
    this.duckMusic(positive ? 0.66 : 0.8, positive ? 0.2 : 0.13);
  }

  boostIgnition(): void {
    const c = this.ctx;
    if (!c) return;
    this.impactBurst(155, 58, 0.88, 0.24);
    this.blip(480, c.currentTime + 0.018, 0.18, 0.16, 'sawtooth');
    this.blip(960, c.currentTime + 0.075, 0.25, 0.12, 'square');
    this.duckMusic(0.69, 0.18);
  }

  airBrakeSnap(): void {
    const c = this.ctx;
    if (!c) return;
    this.impactBurst(210, 86, 0.42, 0.16);
    this.blip(360, c.currentTime, 0.12, 0.11, 'sawtooth');
    this.duckMusic(0.78, 0.11);
  }

  defeat(): void {
    const c = this.ctx;
    if (!c) return;
    this.lastFailureAt = c.currentTime;
    this.impactBurst(78, 24, 1, 0.55);
    this.blip(310, c.currentTime + 0.03, 0.42, 0.2, 'sawtooth');
    this.blip(196, c.currentTime + 0.12, 0.52, 0.18, 'square');
  }

  retryLesson(): void {
    const c = this.ctx;
    if (!c) return;
    const roots = [220, 247, 196, 262];
    const root = roots[this.retryVariation++ % roots.length];
    this.impactBurst(126, 58, 0.34, 0.14);
    this.blip(root, c.currentTime, 0.12, 0.1, 'square');
    this.blip(root * 2, c.currentTime + 0.08, 0.18, 0.1, 'triangle');
  }

  playMedalCeremony(): void {
    const c = this.ctx;
    if (!c) return;
    const t = c.currentTime;
    const notes = [164.81, 196, 246.94, 329.63, 392, 493.88, 659.25];
    for (let i = 0; i < notes.length; i++) {
      this.blip(notes[i], t + i * 0.1, i === notes.length - 1 ? 0.9 : 0.22, 0.16, i < 3 ? 'sawtooth' : 'triangle');
    }
    for (let i = 0; i < 7; i++) this.firework(t + 0.4 + i * 0.49, i);
  }

  /** A short rounded ignition sweep, followed by a soft fifth confirmation. */
  missileLaunchAlert(): void {
    const c = this.ctx;
    if (!c || !this.eventBus || this.activeOneShots + 3 > this.maxOneShots) return;
    const t = c.currentTime;
    this.traceEvent('missile-launch', 0.3);
    this.duckMusic(0.78, 0.28);
    this.duckVehicle(0.72, 0.28);
    const motor = c.createOscillator();
    motor.type = 'sine';
    motor.frequency.setValueAtTime(180, t);
    motor.frequency.exponentialRampToValueAtTime(360, t + 0.18);
    motor.frequency.exponentialRampToValueAtTime(240, t + 0.4);
    const level = c.createGain();
    level.gain.setValueAtTime(0, t);
    level.gain.linearRampToValueAtTime(0.16, t + 0.045);
    level.gain.exponentialRampToValueAtTime(0.001, t + 0.42);
    motor.connect(level);
    level.connect(this.eventBus);
    this.trackOneShot(motor, [level], t, t + 0.45);
    this.blip(480, t + 0.12, 0.16, 0.08, 'sine');
    this.blip(720, t + 0.23, 0.18, 0.065, 'sine');
  }

  /** Tactical radar lock chirp: cyber lock-on tone or low-profile tracking chirp. */
  missileLockAlert(urgency: 'lock' | 'tracking' = 'lock'): void {
    const c = this.ctx;
    if (!c || !this.eventBus) return;
    const t = c.currentTime;
    if (urgency === 'lock') {
      this.duckMusic(0.8, 0.2);
      this.duckVehicle(0.75, 0.2);
      this.blip(600, t, 0.12, 0.10, 'sine');
      this.blip(800, t + 0.09, 0.14, 0.08, 'sine');
    } else {
      this.blip(680, t, 0.07, 0.045, 'sine');
    }
  }

  /** Landing slam: sine 130→42 Hz pitch drop + lowpassed noise burst. */
  thud(strength: number): void {
    const c = this.ctx;
    if (!c || !this.eventBus || !this.noiseBuf) return;
    const s = clamp01(strength);
    if (s <= 0.001) return;
    if (this.activeOneShots + 2 >= this.maxOneShots) return;
    const t0 = c.currentTime;
    this.traceEvent('landing-thud', s);

    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(130, t0);
    o.frequency.exponentialRampToValueAtTime(42, t0 + 0.18);
    const og = c.createGain();
    og.gain.setValueAtTime(0, t0);
    og.gain.linearRampToValueAtTime(0.5 * s, t0 + 0.008);
    og.gain.exponentialRampToValueAtTime(0.001, t0 + 0.28);
    o.connect(og);
    og.connect(this.eventBus);
    this.activeOneShots++;
    o.start(t0);
    o.stop(t0 + 0.3);
    o.onended = () => {
      o.disconnect();
      og.disconnect();
      this.activeOneShots = Math.max(0, this.activeOneShots - 1);
    };

    const n = c.createBufferSource();
    n.buffer = this.noiseBuf;
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 320;
    const ng = c.createGain();
    ng.gain.setValueAtTime(0.35 * s, t0);
    ng.gain.exponentialRampToValueAtTime(0.001, t0 + 0.14);
    n.connect(lp);
    lp.connect(ng);
    ng.connect(this.eventBus);
    this.activeOneShots++;
    n.start(t0, this.nextNoiseOffset(0.16));
    n.stop(t0 + 0.16);
    n.onended = () => {
      n.disconnect();
      lp.disconnect();
      ng.disconnect();
      this.activeOneShots = Math.max(0, this.activeOneShots - 1);
    };
  }

  /**
   * Missile detonation: sub-bass drop + detuned saw body + bright crack +
   * bandpassed fireball roar + delayed echo tail. The mid-frequency body and
   * crack keep the blast punchy on phone speakers whose sub-bass is silent;
   * without them the explosion collapses into a dull thud.
   *
   * Positional: the blast only reaches a seat when it happens inside that
   * listener's picture (faded by distance) or right behind it; the audible
   * level is returned so the caller can gate the paired splash/camera kick.
   */
  explosion(x: number, z: number, seat: 0 | 1 = 0): number {
    const c = this.ctx;
    if (!c || !this.eventBus || !this.noiseBuf) return 0;
    if (this.activeOneShots + 5 >= this.maxOneShots) return 0;
    const level = this.blastLevel(x, z, seat);
    if (level <= 0) return 0;
    const t0 = c.currentTime;
    this.traceEvent('missile-explosion', level);
    this.duckMusic(0.6, 0.5);
    this.duckVehicle(0.55, 0.45);

    // Spatial insert: every voice routes through one panner derived from the
    // blast's lateral offset against the owning seat's listener.
    const listener = this.listeners[seat];
    const dx = x - listener.x;
    const dz = z - listener.z;
    const dist = Math.hypot(dx, dz);
    let dest: AudioNode = this.eventBus;
    if (typeof c.createStereoPanner === 'function' && dist > 0.5) {
      const lateral = Math.max(-0.8, Math.min(0.8, (-dx * listener.fz + dz * listener.fx) / dist));
      const panner = c.createStereoPanner();
      panner.pan.setValueAtTime(lateral, t0);
      panner.connect(this.eventBus);
      dest = panner;
    }

    // 1. Sub-bass drop: felt on headphones/desktop, harmless on small speakers.
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(110, t0);
    o.frequency.exponentialRampToValueAtTime(28, t0 + 0.6);
    const og = c.createGain();
    og.gain.setValueAtTime(0, t0);
    og.gain.linearRampToValueAtTime(0.4 * level, t0 + 0.012);
    og.gain.exponentialRampToValueAtTime(0.001, t0 + 0.8);
    o.connect(og);
    og.connect(dest);
    this.activeOneShots++;
    o.start(t0);
    o.stop(t0 + 0.82);
    o.onended = () => {
      o.disconnect();
      og.disconnect();
      this.activeOneShots = Math.max(0, this.activeOneShots - 1);
    };

    // 2. Mid body: detuned saw pair sweeping down — the audible "bang" core.
    const bodyFilter = c.createBiquadFilter();
    bodyFilter.type = 'lowpass';
    bodyFilter.frequency.setValueAtTime(1400, t0);
    bodyFilter.frequency.exponentialRampToValueAtTime(280, t0 + 0.4);
    const bodyGain = c.createGain();
    bodyGain.gain.setValueAtTime(0, t0);
    bodyGain.gain.linearRampToValueAtTime(0.34 * level, t0 + 0.01);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.45);
    bodyFilter.connect(bodyGain);
    bodyGain.connect(dest);
    for (const detune of [-3, 3]) {
      const saw = c.createOscillator();
      saw.type = 'sawtooth';
      saw.detune.value = detune;
      saw.frequency.setValueAtTime(160, t0);
      saw.frequency.exponentialRampToValueAtTime(45, t0 + 0.4);
      saw.connect(bodyFilter);
      saw.start(t0);
      saw.stop(t0 + 0.46);
      saw.onended = () => {
        saw.disconnect();
        this.activeOneShots = Math.max(0, this.activeOneShots - 1);
      };
    }
    this.activeOneShots += 2;

    // 3. Crack attack: bright highpassed noise transient.
    const crack = c.createBufferSource();
    crack.buffer = this.noiseBuf;
    const hp = c.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1600;
    const cg = c.createGain();
    cg.gain.setValueAtTime(0.38 * level, t0);
    cg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.16);
    crack.connect(hp);
    hp.connect(cg);
    cg.connect(dest);
    this.activeOneShots++;
    crack.start(t0, this.nextNoiseOffset(0.16));
    crack.stop(t0 + 0.16);
    crack.onended = () => {
      crack.disconnect();
      hp.disconnect();
      cg.disconnect();
      this.activeOneShots = Math.max(0, this.activeOneShots - 1);
    };

    // 4. Fireball roar: bandpassed noise sweep, mid-focused so it booms
    // instead of reading as a lowpassed muffled rumble.
    const n = c.createBufferSource();
    n.buffer = this.noiseBuf;
    n.loop = true;
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 0.8;
    bp.frequency.setValueAtTime(2400, t0);
    bp.frequency.exponentialRampToValueAtTime(300, t0 + 0.5);
    const ng = c.createGain();
    ng.gain.setValueAtTime(0.001, t0);
    ng.gain.exponentialRampToValueAtTime(0.3 * level, t0 + 0.03);
    ng.gain.exponentialRampToValueAtTime(0.001, t0 + 0.6);
    n.connect(bp);
    bp.connect(ng);
    ng.connect(dest);
    this.activeOneShots++;
    n.start(t0, this.nextNoiseOffset(0.6));
    n.stop(t0 + 0.6);
    n.onended = () => {
      n.disconnect();
      bp.disconnect();
      ng.disconnect();
      this.activeOneShots = Math.max(0, this.activeOneShots - 1);
    };

    // 5. Echo tail: delayed lowpassed burst, cheap open-water reflection.
    const echo = c.createBufferSource();
    echo.buffer = this.noiseBuf;
    echo.loop = true;
    const elp = c.createBiquadFilter();
    elp.type = 'lowpass';
    elp.frequency.value = 500;
    const eg = c.createGain();
    const tEcho = t0 + 0.16;
    eg.gain.setValueAtTime(0.001, tEcho);
    eg.gain.exponentialRampToValueAtTime(0.16 * level, tEcho + 0.05);
    eg.gain.exponentialRampToValueAtTime(0.001, tEcho + 0.7);
    echo.connect(elp);
    elp.connect(eg);
    eg.connect(dest);
    this.activeOneShots++;
    echo.start(tEcho, this.nextNoiseOffset(0.7));
    echo.stop(tEcho + 0.72);
    echo.onended = () => {
      echo.disconnect();
      elp.disconnect();
      eg.disconnect();
      this.activeOneShots = Math.max(0, this.activeOneShots - 1);
    };
    return level;
  }

  /** Audited landing event; no continuous water loop is attached. */
  splash(strength: number): void {
    const c = this.ctx;
    const bus = this.ambienceBus ?? this.eventBus;
    if (!c || !bus || !this.noiseBuf) return;
    const s = clamp01(strength);
    if (s <= 0.001) return;
    const t0 = c.currentTime;
    if (t0 - this.lastSplashAt < 0.12) {
      this.coalescedSplashEvents++;
      return;
    }
    if (this.activeOneShots >= this.maxOneShots) return;
    this.lastSplashAt = t0;
    this.splashEvents++;
    this.traceEvent('landing-splash', s);

    const n = c.createBufferSource();
    n.buffer = this.noiseBuf;
    const hp = c.createBiquadFilter();
    hp.type = 'highpass';
    hp.Q.value = 0.7;
    hp.frequency.setValueAtTime(3000, t0);
    hp.frequency.exponentialRampToValueAtTime(500, t0 + 0.3);
    const g = c.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(0.4 * s, t0 + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.32);
    n.connect(hp);
    hp.connect(g);
    g.connect(bus);
    this.activeOneShots++;
    n.start(t0, this.nextNoiseOffset(0.35));
    n.stop(t0 + 0.35);
    n.onended = () => {
      n.disconnect();
      hp.disconnect();
      g.disconnect();
      this.activeOneShots = Math.max(0, this.activeOneShots - 1);
    };
  }

  /**
   * Smoothly filter music + vehicle buses underwater (20000 Hz -> 420 Hz) via
   * downstream submergeFilter. Never touches musicFilter.frequency.value.
   * Zero allocations on the hot path.
   */
  setSubmersion(depth01: number): void {
    const d = clamp01(depth01);
    this.submersionDepth = d;
    const c = this.ctx;
    const f = this.submergeFilter;
    if (!c || !f) return;
    const targetHz = 20000 * Math.pow(420 / 20000, d);
    f.frequency.setTargetAtTime(targetHz, c.currentTime, 0.045);
    if (d > 0.04 && this.flightReverbSend) {
      this.flightReverbSend.gain.setTargetAtTime(0, c.currentTime, 0.012);
    }
  }

  /** Modal hydro splash boom + bubble cluster burst on camera/hull plunge. */
  splashDive(strength = 1): void {
    const c = this.ctx;
    const bus = this.eventBus;
    if (!c || !bus) return;
    const s = clamp01(strength);
    if (s <= 0.001) return;
    const t0 = c.currentTime;
    if (t0 - this.lastHydroDiveAt < 0.14) return;
    if (this.activeOneShots + 2 > this.maxOneShots) return;
    this.lastHydroDiveAt = t0;
    this.traceEvent('hydro-dive', s);
    this.duckMusic(0.76, 0.18);
    if (this.flightReverbSend) {
      this.flightReverbSend.gain.setTargetAtTime(0, t0, 0.01);
    }

    const bank = (this.hydroBank ??= createHydroBank(c));

    const boom = c.createBufferSource();
    boom.buffer = bank.splashBoom;
    boom.playbackRate.value = 0.94 + s * 0.12;
    const bg = c.createGain();
    bg.gain.setValueAtTime(0.46 * (0.35 + 0.65 * s), t0);
    boom.connect(bg);
    bg.connect(bus);
    this.trackOneShot(boom, [bg], t0, t0 + bank.splashBoom.duration + 0.02);

    const bubbles = c.createBufferSource();
    bubbles.buffer = bank.bubbleBurst;
    bubbles.playbackRate.value = 0.96 + s * 0.1;
    const bubG = c.createGain();
    bubG.gain.setValueAtTime(0.32 * (0.3 + 0.7 * s), t0 + 0.03);
    bubbles.connect(bubG);
    bubG.connect(bus);
    this.trackOneShot(bubbles, [bubG], t0 + 0.03, t0 + 0.03 + bank.bubbleBurst.duration + 0.02);
  }

  /** Filtered surface-breach spray hiss + tail bubbles when breaking into air. */
  resurfaceBreach(strength = 1): void {
    const c = this.ctx;
    const bus = this.eventBus;
    if (!c || !bus) return;
    const s = clamp01(strength);
    if (s <= 0.001) return;
    const t0 = c.currentTime;
    if (t0 - this.lastHydroBreachAt < 0.14) return;
    if (this.activeOneShots + 2 > this.maxOneShots) return;
    this.lastHydroBreachAt = t0;
    this.traceEvent('hydro-breach', s);

    const bank = (this.hydroBank ??= createHydroBank(c));

    const breach = c.createBufferSource();
    breach.buffer = bank.surfaceBreach;
    breach.playbackRate.value = 0.95 + s * 0.12;
    const brG = c.createGain();
    brG.gain.setValueAtTime(0.36 * (0.35 + 0.65 * s), t0);
    breach.connect(brG);
    brG.connect(bus);
    this.trackOneShot(breach, [brG], t0, t0 + bank.surfaceBreach.duration + 0.02);

    const bubbles = c.createBufferSource();
    bubbles.buffer = bank.bubbleBurst;
    bubbles.playbackRate.value = 1.08;
    const bubG = c.createGain();
    bubG.gain.setValueAtTime(0.16 * s, t0 + 0.01);
    bubbles.connect(bubG);
    bubG.connect(bus);
    this.trackOneShot(bubbles, [bubG], t0 + 0.01, t0 + 0.01 + bank.bubbleBurst.duration + 0.02);
  }

  /**
   * Play one of the 9 motivated procedural cinema transition foley cues
   * (fold, tear, slam, flaps, line, portal-in, portal-out, wash, daybreak).
   * Throttled cleanly and safe when AudioContext is suspended or locked.
   */
  playTransition(kind: string): void {
    const c = this.ctx;
    if (!c || c.state !== 'running') return;
    if (this.settings.muted || this.settings.master <= 0 || this.settings.sfx <= 0) return;
    const bus = this.eventBus ?? this.ambienceBus;
    if (!bus) return;

    const normalized = kind === 'portal' ? 'portal-in' : kind;
    if (!(TRANSITION_AUDIO_KINDS as readonly string[]).includes(normalized)) return;
    const resolved = normalized as TransitionAudioKind;

    const t0 = c.currentTime;
    if (t0 - this.lastTransitionGlobalAt < 0.14) return;
    const lastKindAt = this.lastTransitionByKind[resolved] ?? -Infinity;
    if (t0 - lastKindAt < 0.25) return;
    if (this.activeOneShots >= this.maxOneShots) return;

    this.lastTransitionGlobalAt = t0;
    this.lastTransitionByKind[resolved] = t0;
    this.traceEvent('transition-' + resolved, 1);

    const bank = (this.cinemaBank ??= createCinemaAudioBank(c));
    const buffer = bank.getCue(resolved);
    const src = c.createBufferSource();
    src.buffer = buffer;
    const gain = c.createGain();
    gain.gain.setValueAtTime(0.46, t0);
    src.connect(gain);
    gain.connect(bus);
    this.trackOneShot(src, [gain], t0, t0 + buffer.duration + 0.04);
  }

  /**
   * Apply subtle cinema slow-motion lowpass/resonance modulation during
   * highlight replay, restoring full-band clarity when active = false.
   * Never alters musicFilter.frequency.
   */
  setReplaySlowMo(active: boolean): void {
    this.replaySlowMoActive = active;
    const c = this.ctx;
    const flt = this.replaySlowMoFilter;
    if (!c || !flt) return;
    const t = c.currentTime;
    flt.frequency.setTargetAtTime(active ? 2200 : 20000, t, active ? 0.09 : 0.12);
    flt.Q.setTargetAtTime(active ? 2.2 : 0.7, t, active ? 0.09 : 0.12);
  }

  private playAirGust(strength = 0.45): void {
    const c = this.ctx;
    if (!c || c.state !== 'running' || !this.eventBus) return;
    if (this.settings.muted || this.settings.master <= 0 || this.settings.sfx <= 0) return;
    const t0 = c.currentTime;
    if (t0 - this.lastAirGustAt < 0.22) return;
    if (this.activeOneShots >= this.maxOneShots) return;
    const s = clamp01(strength);
    if (s <= 0.01) return;

    this.lastAirGustAt = t0;
    const bank = (this.cinemaBank ??= createCinemaAudioBank(c));
    const buffer = bank.getCue('airGust');
    const src = c.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = 0.96 + s * 0.12;
    const gain = c.createGain();
    gain.gain.setValueAtTime(0.32 * s, t0);
    src.connect(gain);
    gain.connect(this.eventBus);
    this.trackOneShot(src, [gain], t0, t0 + buffer.duration + 0.04);
  }

  /** Countdown tick stays restrained; GO fallback is deliberately one step louder. */
  countdownBeep(isGo: boolean): void {
    const c = this.ctx;
    if (!c) return;
    if (isGo) this.countdownFallbackEvents++;
    this.blip(isGo ? START_SIGNAL_TOP_HZ : COUNTDOWN_TICK_HZ, c.currentTime, isGo ? 0.4 : 0.12,
      isGo ? 0.3 : COUNTDOWN_TICK_PEAK, 'square');
  }

  /** Race-start confirmation: a short, non-verbal filtered triad. */
  horn(delay = 0): void {
    const c = this.ctx;
    if (!c || !this.eventBus) return;
    const t0 = c.currentTime + Math.max(0, delay);

    const g = c.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(0.3, t0 + 0.012);
    g.gain.setValueAtTime(0.3, t0 + 0.25);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.46);
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2200;
    g.connect(lp);
    lp.connect(this.eventBus);

    const freqs = [196, 294, 392];
    let last: OscillatorNode | null = null;
    for (let i = 0; i < freqs.length; i++) {
      const o = c.createOscillator();
      o.type = i === 0 ? 'sine' : 'triangle';
      o.frequency.value = freqs[i];
      o.detune.value = (i - 1) * 5;
      o.connect(g);
      o.start(t0);
      o.stop(t0 + 0.5);
      o.onended = () => o.disconnect();
      last = o;
    }
    this.activeOneShots++;
    if (last) {
      const done = last;
      done.onended = () => {
        done.disconnect();
        g.disconnect();
        lp.disconnect();
        this.activeOneShots = Math.max(0, this.activeOneShots - 1);
      };
    }
  }

  /** Finish sting: quick rising 4-note arpeggio (C5 E5 G5 C6). */
  finishSting(): void {
    const c = this.ctx;
    if (!c) return;
    const t0 = c.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    for (let i = 0; i < notes.length; i++) {
      this.blip(notes[i], t0 + i * 0.09, i === notes.length - 1 ? 0.45 : 0.14, 0.2, 'triangle');
    }
  }

  // ------------------------------------------------------------------ internals ----

  private applyMix(timeConstant = 0.08): void {
    const c = this.ctx;
    if (!c || !this.master || !this.musicBus || !this.musicFilter || !this.ambienceBus || !this.vehicleBus || !this.eventBus) return;
    const t = c.currentTime;
    const muted = this.settings.muted || this.scene === 'hidden';
    const master = muted ? 0 : gainCurve(this.settings.master);
    const sceneMusic = this.sceneMusicLevel();
    if (t >= this.musicDuckUntil) this.musicDuckMultiplier = 1;
    const duck = t < this.musicDuckUntil ? this.musicDuckMultiplier : 1;
    const sceneVehicle = this.scene === 'medal' ? 0.25
      : this.scene === 'lesson' || this.scene === 'defeat' || this.scene === 'ready' ? 0
        : this.scene === 'countdown' ? 0.18
          : 1;
    const sceneAmbience = this.scene === 'ready' ? (this.ambiencePreview ? 0.35 : 0)
      : this.scene === 'medal' ? 0.18
        : this.scene === 'lesson' || this.scene === 'defeat' ? 0.12
          : 0.62;
    this.master.gain.setTargetAtTime(master, t, timeConstant);
    const musicBase = gainCurve(this.settings.music) * sceneMusic;
    this.musicBus.gain.cancelScheduledValues(t);
    this.musicBus.gain.setTargetAtTime(musicBase * duck, t, timeConstant);
    if (duck < 1) this.musicBus.gain.setTargetAtTime(musicBase, this.musicDuckUntil, 0.08);
    this.ambienceBus.gain.setTargetAtTime(gainCurve(this.settings.ambience) * sceneAmbience, t, timeConstant);
    const vehicleDuck = t < this.vehicleDuckUntil ? this.vehicleDuckMultiplier : 1;
    this.vehicleBus.gain.setTargetAtTime(gainCurve(this.settings.sfx) * sceneVehicle * vehicleDuck, t, timeConstant);
    this.eventBus.gain.setTargetAtTime(gainCurve(this.settings.sfx), t, timeConstant);
    this.musicFilter.frequency.setTargetAtTime(
      this.scene === 'lesson' || this.scene === 'defeat' ? 1500
        : this.scene === 'ready' ? 6500
          : this.scene === 'countdown' ? (this.countdownStageValue === 3 ? 850 : this.countdownStageValue === 2 ? 1800 : 4200)
            : 11000,
      t,
      timeConstant,
    );
  }

  private sceneMusicLevel(): number {
    if (this.prologueIsolated) return 0;
    const countdownMusic = this.countdownStageValue === 3 ? 0.08
      : this.countdownStageValue === 2 ? 0.18
        : 0.34;
    const flow = clamp01(this.raceScoreElapsed / 14);
    switch (this.scene) {
      case 'ready': return this.scoreArmed ? 0.28 : this.readyMusicActive ? 0.4 : 0;
      case 'lesson': return 0.18;
      case 'defeat': return 0.22;
      case 'medal': return 0.38;
      case 'countdown': return countdownMusic;
      case 'flight': return 0.62 + flow * 0.26;
      case 'racing': return 0.52 + flow * 0.24;
      case 'hidden': return 0;
    }
  }

  private duckMusic(multiplier: number, duration: number): void {
    const c = this.ctx;
    const bus = this.musicBus;
    if (!c || !bus) return;
    const t = c.currentTime;
    const base = gainCurve(this.settings.music) * this.sceneMusicLevel();
    const active = t < this.musicDuckUntil;
    this.musicDuckMultiplier = active ? Math.min(this.musicDuckMultiplier, multiplier) : multiplier;
    this.musicDuckUntil = Math.max(active ? this.musicDuckUntil : 0, t + duration);
    bus.gain.cancelScheduledValues(t);
    bus.gain.setTargetAtTime(base * this.musicDuckMultiplier, t, 0.018);
    bus.gain.setTargetAtTime(base, this.musicDuckUntil, 0.08);
  }

  private duckVehicle(multiplier: number, duration: number): void {
    const c = this.ctx;
    const bus = this.vehicleBus;
    if (!c || !bus) return;
    const t = c.currentTime;
    const active = t < this.vehicleDuckUntil;
    this.vehicleDuckMultiplier = active ? Math.min(this.vehicleDuckMultiplier, multiplier) : multiplier;
    this.vehicleDuckUntil = Math.max(active ? this.vehicleDuckUntil : 0, t + duration);
    const sceneVehicle = this.scene === 'medal' ? 0.25
      : this.scene === 'lesson' || this.scene === 'defeat' || this.scene === 'ready' ? 0
        : this.scene === 'countdown' ? 0.18
          : 1;
    const base = gainCurve(this.settings.sfx) * sceneVehicle;
    bus.gain.cancelScheduledValues(t);
    bus.gain.setTargetAtTime(base * this.vehicleDuckMultiplier, t, 0.018);
    bus.gain.setTargetAtTime(base, this.vehicleDuckUntil, 0.08);
  }

  private firework(time: number, index: number): void {
    const c = this.ctx;
    const bus = this.eventBus;
    if (!c || !bus || !this.noiseBuf) return;
    const noise = c.createBufferSource();
    noise.buffer = this.noiseBuf;
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 700 + (index % 4) * 420;
    bp.Q.value = 0.7;
    const gain = c.createGain();
    gain.gain.setValueAtTime(0.13, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.24);
    noise.connect(bp);
    bp.connect(gain);
    gain.connect(bus);
    this.trackOneShot(noise, [bp, gain], time, time + 0.27, this.nextNoiseOffset(0.27));
  }

  private trackOneShot(
    source: AudioScheduledSourceNode,
    nodes: AudioNode[],
    start: number,
    stop: number,
    offset?: number,
  ): void {
    if (this.activeOneShots >= this.maxOneShots) {
      source.disconnect();
      for (const node of nodes) node.disconnect();
      return;
    }
    this.activeOneShots++;
    if (offset === undefined) source.start(start);
    else (source as AudioBufferSourceNode).start(start, offset);
    source.stop(stop);
    source.onended = () => {
      source.disconnect();
      for (const node of nodes) node.disconnect();
      this.activeOneShots = Math.max(0, this.activeOneShots - 1);
    };
  }

  private applyRush(): void {
    // Deliberately empty. The former shared white-noise rush/air loops were
    // difficult to identify on small speakers and are disabled pending an
    // explicitly reviewed environment recording.
  }

  private ensureMusicPlaying(): void {
    const media = this.musicElement;
    if (!media || this.prologueIsolated || (!this.scoreArmed && !this.readyMusicActive) || this.musicFailed || document.hidden || this.scene === 'hidden' || this.settings.muted) return;
    void media.play().catch(() => {
      // Autoplay refusal is expected until the next explicit pointer/key gesture.
    });
  }

  private impactBurst(startHz: number, endHz: number, strength: number, duration: number): void {
    const c = this.ctx;
    if (!c || !this.eventBus || !this.noiseBuf) return;
    if (this.activeOneShots + 2 >= this.maxOneShots) return;
    const s = clamp01(strength);
    const t0 = c.currentTime;
    const osc = c.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(startHz, t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endHz), t0 + duration);
    const og = c.createGain();
    og.gain.setValueAtTime(0.3 * s, t0);
    og.gain.exponentialRampToValueAtTime(0.001, t0 + duration);
    osc.connect(og);
    og.connect(this.eventBus);
    this.activeOneShots++;
    osc.start(t0);
    osc.stop(t0 + duration + 0.03);
    osc.onended = () => {
      osc.disconnect();
      og.disconnect();
      this.activeOneShots = Math.max(0, this.activeOneShots - 1);
    };

    const noise = c.createBufferSource();
    noise.buffer = this.noiseBuf;
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(900, t0);
    bp.frequency.exponentialRampToValueAtTime(280, t0 + duration);
    bp.Q.value = 0.8;
    const ng = c.createGain();
    ng.gain.setValueAtTime(0.2 * s, t0);
    ng.gain.exponentialRampToValueAtTime(0.001, t0 + duration);
    noise.connect(bp);
    bp.connect(ng);
    ng.connect(this.eventBus);
    this.activeOneShots++;
    noise.start(t0, this.nextNoiseOffset(duration + 0.03));
    noise.stop(t0 + duration + 0.03);
    noise.onended = () => {
      noise.disconnect();
      bp.disconnect();
      ng.disconnect();
      this.activeOneShots = Math.max(0, this.activeOneShots - 1);
    };
  }

  /** Shared short-envelope osc helper for beeps and the sting. */
  private blip(freq: number, t0: number, dur: number, peak: number, type: OscillatorType): void {
    const c = this.ctx;
    if (!c || !this.eventBus) return;
    if (this.activeOneShots >= this.maxOneShots) return;
    const o = c.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    const g = c.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + 0.005);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    o.connect(g);
    g.connect(this.eventBus);
    this.trackOneShot(o, [g], t0, t0 + dur + 0.05);
  }

  private nextNoiseOffset(duration: number): number {
    // Deterministic phase rotation prevents simultaneous bursts from replaying
    // the same white-noise attack while keeping harness runs reproducible.
    const offset = this.noiseCursor;
    this.noiseCursor = (this.noiseCursor + Math.max(0.11, duration) + 0.173) % 1.65;
    return offset;
  }

  /**
   * Audible level of a blast for a seat listener: full up close, faded inside
   * the view cone, and silent outside the picture beyond a short radius — an
   * off-screen explosion must not reach the player unless it is right behind
   * them. Zero means "skip entirely".
   */
  private blastLevel(x: number, z: number, seat: 0 | 1): number {
    const listener = this.listeners[seat];
    const dx = x - listener.x;
    const dz = z - listener.z;
    const dist = Math.hypot(dx, dz);
    if (dist > AUDIBLE_RADIUS) return 0;
    let audible = dist <= CLOSE_BEHIND_RADIUS;
    if (!audible && dist > 0.001) {
      const fwdDot = (dx * listener.fx + dz * listener.fz) / dist;
      audible = fwdDot >= VIEW_HALF_COS;
    }
    if (!audible) return 0;
    const level = clamp01(1 - dist / AUDIBLE_RADIUS) ** BLAST_LEVEL_CURVE;
    return level < 0.02 ? 0 : level;
  }

  private traceEvent(source: string, strength: number): void {
    const time = this.ctx?.currentTime ?? 0;
    this.eventTrace.push({ source, time, strength: clamp01(strength) });
    if (this.eventTrace.length > 32) this.eventTrace.shift();
  }

  audioEventLog(): ReadonlyArray<{ source: string; time: number; strength: number }> {
    return this.eventTrace.map((entry) => ({ ...entry }));
  }

  /** Build the whole graph. Called once, from resume(). */
  private build(): void {
    const ctx = new AudioContext();
    this.ctx = ctx;

    // Four independently duckable buses feed a phone-safe high-pass and limiter.
    const master = ctx.createGain();
    master.gain.value = 0;
    const safetyHp = ctx.createBiquadFilter();
    safetyHp.type = 'highpass';
    safetyHp.frequency.value = SAFETY_HIGHPASS_HZ;
    safetyHp.Q.value = 0.6;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = LIMITER_THRESHOLD_DB;
    comp.knee.value = 10;
    comp.ratio.value = LIMITER_RATIO;
    comp.attack.value = 0.002;
    comp.release.value = 0.18;
    const replaySlowMoFilter = ctx.createBiquadFilter();
    replaySlowMoFilter.type = 'lowpass';
    replaySlowMoFilter.frequency.value = this.replaySlowMoActive ? 2200 : 20000;
    replaySlowMoFilter.Q.value = this.replaySlowMoActive ? 2.2 : 0.7;
    master.connect(replaySlowMoFilter);
    replaySlowMoFilter.connect(safetyHp);
    safetyHp.connect(comp);
    comp.connect(ctx.destination);
    this.master = master;
    this.replaySlowMoFilter = replaySlowMoFilter;

    const submergeFilter = ctx.createBiquadFilter();
    submergeFilter.type = 'lowpass';
    submergeFilter.frequency.value = 20000 * Math.pow(420 / 20000, this.submersionDepth);
    submergeFilter.Q.value = 0.7;
    submergeFilter.connect(master);
    this.submergeFilter = submergeFilter;

    const musicBus = ctx.createGain();
    musicBus.gain.value = 0;
    const musicFilter = ctx.createBiquadFilter();
    musicFilter.type = 'lowpass';
    musicFilter.frequency.value = 9000;
    musicBus.connect(musicFilter);
    musicFilter.connect(submergeFilter);
    this.musicBus = musicBus;
    this.musicFilter = musicFilter;

    const ambienceBus = ctx.createGain();
    const vehicleBus = ctx.createGain();
    const eventBus = ctx.createGain();
    ambienceBus.gain.value = 0;
    vehicleBus.gain.value = 0;
    eventBus.gain.value = 0;
    ambienceBus.connect(master);
    vehicleBus.connect(submergeFilter);
    eventBus.connect(master);

    this.hydroBank = createHydroBank(ctx);
    const cinemaBank = createCinemaAudioBank(ctx);
    this.cinemaBank = cinemaBank;
    this.ambienceBus = ambienceBus;
    this.vehicleBus = vehicleBus;
    this.eventBus = eventBus;

    const flightReverbSend = ctx.createGain();
    flightReverbSend.gain.value = 0;
    const flightConvolver = ctx.createConvolver();
    const flightReverbWet = ctx.createGain();
    flightReverbWet.gain.value = 0.75;
    vehicleBus.connect(flightReverbSend);
    eventBus.connect(flightReverbSend);
    flightReverbSend.connect(flightConvolver);
    this.flightReverbSend = flightReverbSend;
    this.flightConvolver = flightConvolver;
    this.flightReverbWet = flightReverbWet;

    cinemaBank.warmup((ir) => {
      if (this.flightConvolver && this.flightReverbWet && this.master && this.ctx && this.ctx.state !== 'closed') {
        this.flightConvolver.buffer = ir;
        this.flightConvolver.connect(this.flightReverbWet);
        this.flightReverbWet.connect(this.master);
      }
    });

    const music = new Audio();
    // Decode the local song ahead of time so the first READY gesture can fade
    // it in without reporting "playing" while the media clock is still empty.
    music.preload = 'auto';
    // Loop only after the complete song ends. New runs never seek or restart it.
    music.loop = true;
    music.crossOrigin = 'anonymous';
    music.src = music.canPlayType('audio/ogg; codecs="vorbis"') ? rockOgg : rockMp3;
    music.addEventListener('canplay', () => {
      this.musicReady = true;
      if (this.scoreArmed || this.readyMusicActive) this.ensureMusicPlaying();
    }, { once: true });
    music.addEventListener('error', () => { this.musicFailed = true; }, { once: true });
    const musicSource = ctx.createMediaElementSource(music);
    musicSource.connect(musicBus);
    this.musicElement = music;
    this.musicSource = musicSource;

    // Shared 2s buffer for short, audited event bursts only. It is never
    // connected as a continuous environment loop.
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.noiseBuf = buf;

    // ---- engine: 2 detuned saws + sub sine → shaper → lowpass → level --------
    const shaper = ctx.createWaveShaper();
    shaper.curve = makeGritCurve();
    shaper.oversample = '2x';
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 500;
    lp.Q.value = 0.8;
    const eng = ctx.createGain();
    eng.gain.value = 0;
    shaper.connect(lp);
    lp.connect(eng);
    eng.connect(vehicleBus);
    this.engineLp = lp;
    this.engineGain = eng;

    const mkOsc = (type: OscillatorType, freq: number, detune: number, gain: number): OscillatorNode => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = freq;
      o.detune.value = detune;
      const g = ctx.createGain();
      g.gain.value = gain;
      o.connect(g);
      g.connect(shaper);
      o.start();
      return o;
    };
    this.saw1 = mkOsc('sawtooth', 55, -7, 0.4);
    this.saw2 = mkOsc('sawtooth', 55, 6, 0.4);
    this.sub = mkOsc('sine', 41, 0, 0.18);
    // bright octave layer, gated by boostGain
    const bg = ctx.createGain();
    bg.gain.value = 0;
    const bosc = ctx.createOscillator();
    bosc.type = 'sawtooth';
    bosc.frequency.value = 110;
    bosc.detune.value = 4;
    bosc.connect(bg);
    bg.connect(shaper);
    bosc.start();
    this.boostOsc = bosc;
    this.boostGain = bg;

    // ---- anti-grav: sine fundamental + triangle harmonic → flight gain --------
    const fg = ctx.createGain();
    fg.gain.value = 0;
    fg.connect(vehicleBus);
    const flight = ctx.createOscillator();
    flight.type = 'sine';
    flight.frequency.value = 92;
    const flightHarm = ctx.createOscillator();
    flightHarm.type = 'triangle';
    flightHarm.frequency.value = 276;
    const flightBaseGain = ctx.createGain();
    flightBaseGain.gain.value = 0.7;
    const flightHarmGain = ctx.createGain();
    flightHarmGain.gain.value = 0.18;
    flight.connect(flightBaseGain);
    flightHarm.connect(flightHarmGain);
    flightBaseGain.connect(fg);
    flightHarmGain.connect(fg);
    flight.start();
    flightHarm.start();
    this.flightOsc = flight;
    this.flightHarm = flightHarm;
    this.flightGain = fg;

    // Continuous air pressure is intentionally absent. A future approved
    // sample can be added behind this field without changing setFlight().
    this.flightNoiseGain = null;
    this.flightNoiseBp = null;

    const driftNoise = ctx.createBufferSource();
    driftNoise.buffer = buf;
    driftNoise.loop = true;
    const driftBp = ctx.createBiquadFilter();
    driftBp.type = 'bandpass';
    driftBp.frequency.value = 760;
    driftBp.Q.value = 1.1;
    const driftGain = ctx.createGain();
    driftGain.gain.value = 0;
    driftNoise.connect(driftBp);
    driftBp.connect(driftGain);
    driftGain.connect(vehicleBus);
    driftNoise.start();
    this.driftBp = driftBp;
    this.driftGain = driftGain;

    // Corridor storm: a rising wind-shear band that only sounds while the
    // player is actually outside the mist corridor. It is a danger cue tied
    // to a real gameplay event, not an environment noise bed.
    const corridorNoise = ctx.createBufferSource();
    corridorNoise.buffer = buf;
    corridorNoise.loop = true;
    const corridorBp = ctx.createBiquadFilter();
    corridorBp.type = 'bandpass';
    corridorBp.frequency.value = 420;
    corridorBp.Q.value = 0.9;
    const corridorGain = ctx.createGain();
    corridorGain.gain.value = 0;
    corridorNoise.connect(corridorBp);
    corridorBp.connect(corridorGain);
    corridorGain.connect(vehicleBus);
    corridorNoise.start();
    this.corridorBp = corridorBp;
    this.corridorGain = corridorGain;

    this.applyMix(0.02);
  }
}

function loadAudioSettings(): AudioSettings {
  try {
    const raw = localStorage.getItem(AUDIO_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AudioSettings>;
    const savedAmbience = typeof parsed.ambience === 'number' ? clamp01(parsed.ambience) : DEFAULT_SETTINGS.ambience;
    return {
      master: typeof parsed.master === 'number' ? clamp01(parsed.master) : DEFAULT_SETTINGS.master,
      music: typeof parsed.music === 'number' ? clamp01(parsed.music) : DEFAULT_SETTINGS.music,
      sfx: typeof parsed.sfx === 'number' ? clamp01(parsed.sfx) : DEFAULT_SETTINGS.sfx,
      // Migrate the old shipped 22% default without overwriting values users
      // actually customized in the mixer.
      ambience: Math.abs(savedAmbience - 0.22) < 1e-6 ? DEFAULT_SETTINGS.ambience : savedAmbience,
      muted: parsed.muted === true,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveAudioSettings(settings: AudioSettings): void {
  try {
    localStorage.setItem(AUDIO_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Audio preferences are optional; sound remains usable for this session.
  }
}

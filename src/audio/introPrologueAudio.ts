/**
 * introPrologueAudio.ts — Zero-asset 48 kHz procedural WebAudio DSP soundstage
 * for the 30-second 6-Act Intro Prologue.
 *
 * Strictly gesture-safe: NEVER creates its own AudioContext via timer; attaches
 * directly to GameAudio's AudioContext + master GainNode once unlocked.
 * Uses PADsynth harmonic beds (conjugate-packed IFFT), Chamberlin SVFs, coupled
 * modal resonators, stereo Hall convolution IR, and beat logs for exact
 * audio-visual lockstep (with deterministic math fallback when muted/locked).
 */
import {
  F0_D1,
  SVF,
  TAU,
  addGrainBurst,
  addModal,
  addNoise,
  addSweep,
  synthesizeHallIR,
  harmonic,
  xorshift32,
} from './cinemaAudio';

export interface IntroAudioUpdatePayload {
  canonicalT: number;
  u: number;
  actIndex: number; // 1..6
  ptrX: number;
  ptrY: number;
  holdActive: boolean;
  timeScale: number;
  silentSlit: boolean;
}

export interface IntroBeatState {
  tickPulse: number;
  tickStep: number;
  flapPulse: number;
  dropPulse: number;
  tickPhase: number;
  pan: number;
  accent: number;
  energy: number;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const smoothAtk = (u: number): number => clamp01(u) * clamp01(u);

// ---------------------------------------------------------------------------
// Compact conjugate-packed Radix-2 IFFT for PADsynth harmonic beds
// ---------------------------------------------------------------------------
function padSynthLoop(
  sr: number,
  durSec: number,
  partials: ReadonlyArray<{ ratio: number; amp: number; bwHz: number }>,
  baseHz: number,
  seed: number,
): [Float32Array, Float32Array] {
  let n = 1;
  const targetLen = Math.max(4096, Math.round(durSec * sr));
  while (n < targetLen && n < 131072) n <<= 1;
  const rng = xorshift32(seed);

  const synthChannel = (): Float32Array => {
    const re = new Float32Array(n);
    const im = new Float32Array(n);
    const half = n >> 1;
    const binHz = sr / n;
    for (const p of partials) {
      const f = baseHz * p.ratio;
      if (f <= 16 || f >= sr * 0.42) continue;
      const bw = Math.max(0.8, p.bwHz);
      const centerBin = f / binHz;
      const spreadBins = Math.ceil((bw * 3.5) / binHz);
      const b0 = Math.max(1, Math.floor(centerBin - spreadBins));
      const b1 = Math.min(half - 1, Math.ceil(centerBin + spreadBins));
      for (let b = b0; b <= b1; b++) {
        const df = b * binHz - f;
        const env = Math.exp(-(df * df) / (2 * bw * bw)) * p.amp;
        if (env < 1e-4) continue;
        const phi = rng() * TAU;
        const c = env * Math.cos(phi);
        const s = env * Math.sin(phi);
        re[b] += c;
        im[b] += s;
        re[n - b] += c;
        im[n - b] -= s;
      }
    }
    // Bit-reversal permutation
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        const tr = re[i];
        re[i] = re[j];
        re[j] = tr;
        const ti = im[i];
        im[i] = im[j];
        im[j] = ti;
      }
    }
    // Iterative Cooley-Tukey IFFT
    for (let len = 2; len <= n; len <<= 1) {
      const ang = TAU / len;
      const wRe = Math.cos(ang);
      const wIm = Math.sin(ang);
      const halfLen = len >> 1;
      for (let i = 0; i < n; i += len) {
        let curRe = 1;
        let curIm = 0;
        for (let k = 0; k < halfLen; k++) {
          const i0 = i + k;
          const i1 = i0 + halfLen;
          const uRe = re[i0];
          const uIm = im[i0];
          const vRe = re[i1] * curRe - im[i1] * curIm;
          const vIm = re[i1] * curIm + im[i1] * curRe;
          re[i0] = uRe + vRe;
          im[i0] = uIm + vIm;
          re[i1] = uRe - vRe;
          im[i1] = uIm - vIm;
          const nextRe = curRe * wRe - curIm * wIm;
          curIm = curRe * wIm + curIm * wRe;
          curRe = nextRe;
        }
      }
    }
    let peak = 1e-6;
    for (let i = 0; i < n; i++) {
      const a = Math.abs(re[i]);
      if (a > peak) peak = a;
    }
    const norm = 0.72 / peak;
    for (let i = 0; i < n; i++) re[i] *= norm;
    return re;
  };

  return [synthChannel(), synthChannel()];
}

function makeAudioBuffer(ctx: AudioContext, channels: readonly Float32Array[]): AudioBuffer {
  const len = channels[0].length;
  const buf = ctx.createBuffer(channels.length, len, ctx.sampleRate);
  for (let c = 0; c < channels.length; c++) {
    const ch = new Float32Array(channels[c].length);
    ch.set(channels[c]);
    buf.copyToChannel(ch, c);
  }
  return buf;
}

interface LoopHandle {
  src: AudioBufferSourceNode;
  lp: BiquadFilterNode;
  gain: GainNode;
  set(g: number, tc?: number, cutHz?: number): void;
  stopAt(t: number): void;
}

interface BeatEntry {
  at: number;
  idx: number;
  period: number;
  accent: number;
  pan: number;
}

export class IntroPrologueAudio {
  private ctx: AudioContext | null = null;
  private bus: GainNode | null = null;
  private dryBus: GainNode | null = null;
  private wetBus: GainNode | null = null;
  private convolver: ConvolverNode | null = null;

  private active = false;
  private duration = 26.0;
  private lastT = 0;
  private nextTick = 0;
  private nextFlap = 0;
  private nextDrop = 0;
  private tickIdx = 0;
  private flapIdx = 0;
  private dropIdx = 0;
  private clickSlow = 0;
  private firedFlaps = false;
  private firedVortex = false;
  private firedHush = false;
  private firedBreach = false;
  private cleanupTimer = 0;

  private readonly loops: Record<string, LoopHandle> = {};
  private readonly shots: Record<string, AudioBuffer> = {};
  private buffersBuilt = false;

  private tickLog: BeatEntry[] = [];
  private flapLog: BeatEntry[] = [];
  private dropLog: BeatEntry[] = [];

  start(ctx: AudioContext | null, dest: AudioNode | null, duration = 30.0): boolean {
    this.clearCleanupTimer();
    this.duration = Math.max(4, duration);
    this.resetTimeline();
    if (!ctx || !dest || ctx.state !== 'running') {
      this.ctx = ctx;
      this.active = false;
      return false;
    }
    return this.bootWithContext(ctx, dest, 0);
  }

  attachUnlocked(ctx: AudioContext | null, dest: AudioNode | null, canonicalT: number): boolean {
    if (!ctx || !dest || ctx.state !== 'running') return false;
    if (this.active && this.ctx === ctx) return true;
    this.clearCleanupTimer();
    return this.bootWithContext(ctx, dest, canonicalT);
  }

  update(dt: number, payload: IntroAudioUpdatePayload): void {
    if (!this.active || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const t = payload.canonicalT;
    const ahead = now + 0.18;
    const dilate = Math.max(0.32, Math.min(1.5, payload.timeScale || 1));
    const holdBoost = payload.holdActive ? 1.12 : 1.0;
    const holdWarm = payload.holdActive ? 380 : 0;

    // Reset cursors on seek-back
    if (t + 0.25 < this.lastT) {
      this.nextTick = now + 0.04;
      this.nextFlap = now + 0.04;
      this.nextDrop = now + 0.06;
      this.tickLog = [];
      this.flapLog = [];
      this.dropLog = [];
    }
    this.lastT = t;

    const lLow = this.loops.lowSub;
    const lOrg = this.loops.organFifth;
    const lStr = this.loops.stringsWarm;
    const lGls = this.loops.glassHigh;

    // 1. Sacred Hush (Act 5 silent slit 25.60s .. 26.62s)
    if (payload.silentSlit) {
      if (!this.firedHush) {
        this.firedHush = true;
        this.playOneShot('drop.ignite', now + 0.02, 0.36, 0.9, 0, true);
      }
      this.tickLog = [];
      this.flapLog = [];
      this.dropLog = [];
      lLow?.set(0.008, 0.14, 120);
      lOrg?.set(0, 0.12, 160);
      lStr?.set(0, 0.12, 200);
      lGls?.set(0.014, 0.16, 1500);
      return;
    }

    const act = payload.actIndex;

    if (act === 1) {
      const lu = clamp01(t / 6.4);
      lLow?.set(0.075 * smoothAtk(lu), 0.7, 240);
      lOrg?.set(0, 0.5, 220);
      lStr?.set(0.048 * smoothAtk(lu), 0.9, 540 + 280 * lu + holdWarm);
      lGls?.set(0.024 * holdBoost, 0.7, 2500 + holdWarm);

      if (this.nextTick < now - 0.18) this.nextTick = now + 0.04;
      while (this.nextTick < ahead) {
        const tock = this.tickIdx++ % 2;
        const slowMul = this.clickSlow > 0 ? (this.clickSlow--, 1.5) : 1.0;
        const basePeriod = lerp(0.28, 0.36, lu);
        const period = (basePeriod * slowMul) / dilate;
        const pan = tock ? 0.18 : -0.18;
        this.playOneShot(
          tock ? 'hit.tick.b' : 'hit.tick.a',
          this.nextTick,
          (tock ? 0.34 : 0.48) * (1 - 0.18 * lu),
          lerp(1.14, 0.92, lu),
          pan,
          false,
        );
        this.pushEntry(this.tickLog, { at: this.nextTick, idx: this.tickIdx, period, accent: tock ? 0.65 : 1.0, pan }, now);
        this.nextTick += period;
      }
      return;
    }

    if (act === 2) {
      const lu = clamp01((t - 6.4) / 7.4);
      if (!this.firedFlaps) {
        this.firedFlaps = true;
        this.playOneShot('hit.flap', now + 0.02, 0.58, 0.96, -0.25, true);
      }
      lLow?.set(lerp(0.07, 0.15, lu), 0.8, 250 + 90 * lu);
      lOrg?.set(0.055 * smoothAtk(lu), 0.9, 380 + 180 * lu);
      lStr?.set(0.08 * lu * holdBoost, 0.8, 680 + 240 * lu + holdWarm);
      lGls?.set(0.018, 0.8, 2200);

      if (this.nextFlap < now - 0.2) this.nextFlap = now + 0.04;
      while (this.nextFlap < ahead) {
        const arch = Math.sin(Math.PI * clamp01(lu));
        const density = lerp(2.8, 8.5, arch);
        const step = (1 / density) / dilate;
        const pan = (clamp01(lu) * 2 - 1) * 0.58;
        this.playOneShot('hit.flap', this.nextFlap, 0.28 + 0.22 * arch, lerp(0.84, 1.24, arch), pan, true);
        this.pushEntry(this.flapLog, { at: this.nextFlap, idx: this.flapIdx++, period: step, accent: 0.7 + 0.3 * arch, pan }, now);
        this.nextFlap += step;
      }
      return;
    }

    if (act === 3) {
      const lu = clamp01((t - 13.8) / 6.8);
      if (!this.firedVortex) {
        this.firedVortex = true;
        this.playOneShot('hit.thud', now + 0.03, 0.54, 0.72, 0, true);
      }
      lLow?.set(0.18 + 0.06 * Math.sin(lu * Math.PI), 0.8, 280 + 180 * lu + holdWarm);
      lOrg?.set(0.095, 0.8, 520 + 300 * lu);
      lStr?.set(0.105 * holdBoost, 0.8, 920 + 400 * lu + holdWarm);
      lGls?.set(0.025 + 0.025 * lu, 0.8, 3200);

      if (this.nextDrop < now - 0.22) this.nextDrop = now + 0.08;
      while (this.nextDrop < ahead) {
        const period = 1.15 / dilate;
        const pan = (payload.ptrX - 0.5) * 0.45;
        this.playOneShot('hit.ping', this.nextDrop, 0.24 + 0.14 * lu, lerp(0.95, 1.18, lu), pan, true);
        this.pushEntry(this.dropLog, { at: this.nextDrop, idx: this.dropIdx++, period, accent: 0.9, pan }, now);
        this.nextDrop += period;
      }
      return;
    }

    if (act === 4) {
      const lu = clamp01((t - 20.6) / 4.4);
      lLow?.set(0.16 * (1 - 0.3 * lu), 0.7, 260);
      lOrg?.set(0.10, 0.7, 740 + 220 * lu);
      lStr?.set(0.125 * holdBoost, 0.7, 1320 + holdWarm);
      lGls?.set(0.055 * (1 - 0.25 * lu), 0.7, 3800);

      if (this.nextDrop < now - 0.22) this.nextDrop = now + 0.08;
      while (this.nextDrop < ahead) {
        const period = 0.85 / dilate;
        const pan = ((this.dropIdx % 2 === 0 ? -1 : 1) * 0.38);
        this.playOneShot('drop.crystal', this.nextDrop, 0.26, 1.0 + (this.dropIdx % 3) * 0.08, pan, true);
        this.pushEntry(this.dropLog, { at: this.nextDrop, idx: this.dropIdx++, period, accent: 0.85, pan }, now);
        this.nextDrop += period;
      }
      return;
    }

    if (act === 5) {
      // Collapse sweep right before silent slit (25.0 .. 25.6) or ignition bead (26.6 .. 26.8)
      lLow?.set(0.05, 0.25, 180);
      lOrg?.set(0.03, 0.25, 320);
      lStr?.set(0.04, 0.25, 620);
      lGls?.set(0.03, 0.25, 2400);
      if (t >= 26.58 && !this.firedBreach) {
        this.playOneShot('drop.crystal', now + 0.01, 0.38, 1.45, 0, true);
      }
      return;
    }

    // Act 6: Radiant Daybreak Resolution (26.8 .. 30.0)
    const lu = clamp01((t - 26.8) / 3.2);
    if (!this.firedBreach) {
      this.firedBreach = true;
      this.playOneShot('hit.thud', now + 0.01, 0.42, 1.05, 0, true);
      this.playOneShot('drop.crystal', now + 0.03, 0.46, 1.25, 0, true);
    }
    const fadeOut = 1 - Math.max(0, (lu - 0.62) / 0.38);
    lLow?.set(0.11 * fadeOut, 0.45, 320);
    lOrg?.set(0.08 * fadeOut, 0.45, 1100);
    lStr?.set(0.14 * fadeOut, 0.45, 2400);
    lGls?.set(0.065 * fadeOut, 0.45, 4200);
    void dt;
  }

  playInteractPing(normX = 0.5, normY = 0.5, actIndex = 1): void {
    this.clickSlow = 2;
    if (!this.active || !this.ctx || this.ctx.state !== 'running') return;
    const pan = (clamp01(normX) - 0.5) * 1.1;
    const rate = actIndex <= 2 ? 0.92 + (1 - clamp01(normY)) * 0.32 : 1.08 + (1 - clamp01(normY)) * 0.42;
    this.playOneShot('drop.crystal', this.ctx.currentTime + 0.005, 0.34, rate, pan, true);
  }

  getBeatState(canonicalT: number): IntroBeatState {
    if (this.active && this.ctx && this.ctx.state === 'running') {
      const now = this.ctx.currentTime;
      const tick = this.sampleBeatLog(this.tickLog, now);
      const flap = this.sampleBeatLog(this.flapLog, now);
      const drop = this.sampleBeatLog(this.dropLog, now);
      return {
        tickPulse: tick.pulse,
        tickStep: tick.idx,
        flapPulse: flap.pulse,
        dropPulse: drop.pulse,
        tickPhase: tick.phase,
        pan: flap.pulse > drop.pulse ? flap.pan : drop.pan,
        accent: tick.accent,
        energy: clamp01(tick.pulse * 0.4 + flap.pulse * 0.45 + drop.pulse * 0.55),
      };
    }

    // Deterministic silent/unlocked math pulse so shader visuals still groove accurately
    const beatPeriod = canonicalT < 6.4 ? 0.30 : canonicalT < 13.8 ? 0.24 : 0.90;
    const step = Math.floor(canonicalT / beatPeriod) + 1;
    const phase = (canonicalT % beatPeriod) / beatPeriod;
    const decay = Math.exp(-phase * 5.2);
    const inAct2 = canonicalT >= 6.4 && canonicalT < 13.8;
    const inAct34 = canonicalT >= 13.8 && canonicalT < 25.0;
    const pan = Math.sin(step * 1.7) * 0.55;
    return {
      tickPulse: canonicalT < 6.4 ? decay : decay * 0.35,
      tickStep: step,
      flapPulse: inAct2 ? Math.exp(-((canonicalT % 0.19) / 0.19) * 4.5) : 0,
      dropPulse: inAct34 ? decay : 0,
      tickPhase: phase,
      pan,
      accent: step % 2 === 1 ? 1.0 : 0.65,
      energy: clamp01(decay * 0.7),
    };
  }

  handoff(fadeSec = 1.4): void {
    this.stop(fadeSec);
  }

  stop(fadeSec = 0.25): void {
    this.active = false;
    this.tickLog = [];
    this.flapLog = [];
    this.dropLog = [];
    const ctx = this.ctx;
    const bus = this.bus;
    if (!ctx || !bus) return;

    const fade = Math.max(0.06, fadeSec);
    const stopAt = ctx.currentTime + fade + 0.05;
    bus.gain.cancelScheduledValues(ctx.currentTime);
    bus.gain.setTargetAtTime(0, ctx.currentTime, fade * 0.32);

    this.clearCleanupTimer();
    this.cleanupTimer = window.setTimeout(() => {
      this.teardownGraph(stopAt);
    }, Math.ceil((fade + 0.14) * 1000));
  }

  private bootWithContext(ctx: AudioContext, dest: AudioNode, canonicalT: number): boolean {
    this.teardownGraph(ctx.currentTime);
    this.ctx = ctx;
    this.ensureBuffers(ctx);

    const bus = ctx.createGain();
    bus.gain.setValueAtTime(0, ctx.currentTime);
    bus.gain.setTargetAtTime(0.82, ctx.currentTime, 0.18);
    bus.connect(dest);

    const dryBus = ctx.createGain();
    dryBus.gain.value = 0.85;
    dryBus.connect(bus);

    const wetBus = ctx.createGain();
    wetBus.gain.value = 0.42;
    const conv = ctx.createConvolver();
    conv.buffer = this.shots['ir.hall'];
    wetBus.connect(conv);
    conv.connect(bus);

    this.bus = bus;
    this.dryBus = dryBus;
    this.wetBus = wetBus;
    this.convolver = conv;

    this.mountLoop(ctx, 'lowSub', 'pad.low', 220, 0.01);
    this.mountLoop(ctx, 'organFifth', 'pad.organ', 360, 0);
    this.mountLoop(ctx, 'stringsWarm', 'pad.strings', 640, 0.01);
    this.mountLoop(ctx, 'glassHigh', 'pad.glass', 2400, 0.01);

    const now = ctx.currentTime;
    this.lastT = canonicalT;
    this.nextTick = now + 0.04;
    this.nextFlap = now + 0.05;
    this.nextDrop = now + 0.08;
    this.active = true;
    return true;
  }

  private mountLoop(ctx: AudioContext, key: string, shotKey: string, cutHz: number, initGain: number): void {
    const buffer = this.shots[shotKey];
    if (!buffer || !this.bus) return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = cutHz;
    lp.Q.value = 0.65;
    const gain = ctx.createGain();
    gain.gain.value = initGain;
    src.connect(lp);
    lp.connect(gain);
    gain.connect(this.bus);
    src.start(ctx.currentTime, (Math.random() * 0.4) * Math.max(0.5, buffer.duration - 0.1));

    this.loops[key] = {
      src,
      lp,
      gain,
      set: (g: number, tc = 0.35, hz?: number) => {
        const now = ctx.currentTime;
        gain.gain.setTargetAtTime(Math.max(0, g), now, Math.max(0.03, tc));
        if (hz !== undefined) lp.frequency.setTargetAtTime(Math.max(60, hz), now, Math.max(0.03, tc));
      },
      stopAt: (t: number) => {
        try {
          src.stop(t);
        } catch {
          // ignore already-stopped loop source
        }
      },
    };
  }

  private playOneShot(key: string, at: number, gainAmt: number, rate: number, panAmt: number, wet: boolean): void {
    const ctx = this.ctx;
    const buf = this.shots[key];
    const targetBus = wet ? this.wetBus : this.dryBus;
    if (!ctx || !buf || !targetBus || !this.dryBus) return;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = Math.max(0.45, Math.min(2.2, rate));
    const gain = ctx.createGain();
    gain.gain.value = Math.max(0, gainAmt);
    const pan = ctx.createStereoPanner();
    pan.pan.value = Math.max(-0.9, Math.min(0.9, panAmt));

    src.connect(gain);
    gain.connect(pan);
    pan.connect(targetBus);
    if (wet) pan.connect(this.dryBus);

    src.onended = () => {
      src.disconnect();
      gain.disconnect();
      pan.disconnect();
    };
    src.start(at);
  }

  private ensureBuffers(ctx: AudioContext): void {
    if (this.buffersBuilt && ctx.sampleRate === this.shots['ir.hall']?.sampleRate) return;
    const sr = ctx.sampleRate || 48000;

    // Hall IR
    this.shots['ir.hall'] = makeAudioBuffer(ctx, synthesizeHallIR(sr));

    // 4 Stereo IFFT PADsynth harmonic layers tuned in D1 harmonic series (36.708 Hz)
    this.shots['pad.low'] = makeAudioBuffer(ctx, padSynthLoop(sr, 2.5, [
      { ratio: 1, amp: 1.0, bwHz: 2.2 },
      { ratio: 2, amp: 0.72, bwHz: 2.8 },
      { ratio: 3, amp: 0.35, bwHz: 3.5 },
    ], harmonic(2), 101));

    this.shots['pad.organ'] = makeAudioBuffer(ctx, padSynthLoop(sr, 2.5, [
      { ratio: 1, amp: 0.85, bwHz: 2.0 },
      { ratio: 1.5, amp: 0.75, bwHz: 2.6 },
      { ratio: 2, amp: 0.55, bwHz: 3.0 },
      { ratio: 3, amp: 0.25, bwHz: 4.0 },
    ], harmonic(3), 202));

    this.shots['pad.strings'] = makeAudioBuffer(ctx, padSynthLoop(sr, 2.5, [
      { ratio: 1, amp: 0.9, bwHz: 3.5 },
      { ratio: 1.5, amp: 0.65, bwHz: 4.5 },
      { ratio: 2.0, amp: 0.5, bwHz: 5.5 },
      { ratio: 2.5, amp: 0.35, bwHz: 6.5 },
    ], harmonic(6), 303));

    this.shots['pad.glass'] = makeAudioBuffer(ctx, padSynthLoop(sr, 2.5, [
      { ratio: 1, amp: 0.8, bwHz: 2.5 },
      { ratio: 2, amp: 0.45, bwHz: 3.8 },
      { ratio: 3, amp: 0.22, bwHz: 5.2 },
    ], harmonic(12), 404));

    // Mechanical benchmark clicks (Act 1)
    for (const [k, f0, f1, seed] of [
      ['hit.tick.a', 1420, 2680, 11],
      ['hit.tick.b', 1120, 2140, 22],
    ] as const) {
      const b = new Float32Array(Math.ceil(0.08 * sr));
      const rng = xorshift32(seed);
      addModal(b, f0, 0.55, 0.032, { sr });
      addModal(b, f1, 0.35, 0.022, { sr });
      addGrainBurst(b, rng, 0.002, 0.028, 12, (r) => r * r, 0.16, 1800, 5200, sr);
      this.shots[k] = makeAudioBuffer(ctx, [b]);
    }

    // Split-flap mechanical slap (Act 2)
    {
      const b = new Float32Array(Math.ceil(0.16 * sr));
      const rngFlap = xorshift32(55);
      addNoise(b, rngFlap, 0, 0.055, 'bp', () => 1800, 0.85, (u: number) => Math.exp(-u * 14) * 0.45, { sr });
      addModal(b, 440, 0.48, 0.045, { sr });
      addModal(b, 920, 0.32, 0.035, { sr, at: 0.004 });
      const lp = new SVF(2200, 0.8, sr);
      for (let i = 0; i < b.length; i++) {
        lp.run(b[i]);
        b[i] = lp.lp * 0.85 + lp.bp * 0.25;
      }
      this.shots['hit.flap'] = makeAudioBuffer(ctx, [b]);
    }

    // Deep hydro-thud (Act 3 & Act 6 impact)
    {
      const b = new Float32Array(Math.ceil(0.55 * sr));
      addSweep(b, 0, 0.36, (u) => 118 * Math.pow(0.32, u), (u) => Math.exp(-u * 6.5) * 0.72, { sr });
      addModal(b, harmonic(2), 0.38, 0.28, { sr });
      this.shots['hit.thud'] = makeAudioBuffer(ctx, [b]);
    }

    // Tactical reticle ping (Act 3)
    {
      const b = new Float32Array(Math.ceil(0.35 * sr));
      addModal(b, 1318.5, 0.32, 0.22, { sr });
      addModal(b, 1975.5, 0.22, 0.16, { sr, at: 0.01 });
      this.shots['hit.ping'] = makeAudioBuffer(ctx, [b]);
    }

    // Crystal oceanic portal chime & ignition swell (Act 4-6 & user click)
    {
      const b = new Float32Array(Math.ceil(0.75 * sr));
      addModal(b, harmonic(16), 0.34, 0.55, { sr });
      addModal(b, harmonic(24), 0.26, 0.45, { sr, at: 0.008 });
      addModal(b, harmonic(32), 0.16, 0.35, { sr, at: 0.015 });
      this.shots['drop.crystal'] = makeAudioBuffer(ctx, [b]);
    }
    {
      const b = new Float32Array(Math.ceil(0.65 * sr));
      addSweep(b, 0, 0.55, (u) => lerp(480, 140, u), (u) => Math.sin(u * Math.PI) * 0.42, { sr });
      this.shots['drop.ignite'] = makeAudioBuffer(ctx, [b]);
    }

    this.buffersBuilt = true;
  }

  private pushEntry(list: BeatEntry[], entry: BeatEntry, now: number): void {
    list.push(entry);
    while (list.length > 0 && now - list[0].at > 1.2) list.shift();
  }

  private sampleBeatLog(list: BeatEntry[], now: number): { pulse: number; idx: number; phase: number; accent: number; pan: number } {
    let latest: BeatEntry | null = null;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].at <= now + 0.02) {
        latest = list[i];
        break;
      }
    }
    if (!latest) return { pulse: 0, idx: 0, phase: 0, accent: 0.7, pan: 0 };
    const age = Math.max(0, now - latest.at);
    const pulse = Math.exp(-age * 16.0);
    const phase = clamp01(age / Math.max(0.08, latest.period));
    return { pulse, idx: latest.idx, phase, accent: latest.accent, pan: latest.pan };
  }

  private resetTimeline(): void {
    this.lastT = 0;
    this.nextTick = 0;
    this.nextFlap = 0;
    this.nextDrop = 0;
    this.tickIdx = 0;
    this.flapIdx = 0;
    this.dropIdx = 0;
    this.clickSlow = 0;
    this.firedFlaps = false;
    this.firedVortex = false;
    this.firedHush = false;
    this.firedBreach = false;
    this.tickLog = [];
    this.flapLog = [];
    this.dropLog = [];
  }

  private clearCleanupTimer(): void {
    if (this.cleanupTimer) {
      clearTimeout(this.cleanupTimer);
      this.cleanupTimer = 0;
    }
  }

  private teardownGraph(stopAt: number): void {
    this.clearCleanupTimer();
    for (const key of Object.keys(this.loops)) {
      const h = this.loops[key];
      h.stopAt(stopAt);
      h.src.disconnect();
      h.lp.disconnect();
      h.gain.disconnect();
      delete this.loops[key];
    }
    this.dryBus?.disconnect();
    this.wetBus?.disconnect();
    this.convolver?.disconnect();
    this.bus?.disconnect();
    this.dryBus = null;
    this.wetBus = null;
    this.convolver = null;
    this.bus = null;
  }
}


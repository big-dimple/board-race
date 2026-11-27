/**
 * cinemaAudio.ts — Zero-asset 48 kHz procedural WebAudio DSP synthesizers
 * for motivated transition foley, high-altitude air gust, and 2.2s stereo Hall IR.
 *
 * Ported from audio-dsp-core (xorshift32, SVF, addModal, addSweep, addNoise,
 * addGrainBurst, normalizeBuffer, createReverbIR). All cues are finite one-shots
 * (never continuous ambience loops) and generated via time-sliced / demand-cached
 * bank scheduling.
 */

export const TAU = Math.PI * 2;
export const F0_D1 = 36.708;

export const harmonic = (n: number): number => F0_D1 * n;

const clamp = (v: number, lo = 0, hi = 1): number => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const smoothstep = (x: number): number => {
  const t = clamp(x);
  return t * t * (3 - 2 * t);
};
const expDecay = (u: number, rate: number): number => Math.exp(-rate * u);

/** Deterministic xorshift32 PRNG returning floats in [0, 1). */
export function xorshift32(seed: number): () => number {
  let state = (seed * 2654435761) >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state >>>= 0;
    state ^= state << 5;
    state >>>= 0;
    return state / 4294967296;
  };
}

function allocBuffers(durSec: number, channels = 1, sr = 48000): Float32Array[] {
  const len = Math.max(1, Math.ceil(durSec * sr));
  return Array.from({ length: channels }, () => new Float32Array(len));
}

/** Chamberlin State-Variable Filter with simultaneous lp, bp, and hp outputs. */
export class SVF {
  a = 0;
  b = 0;
  lp = 0;
  bp = 0;
  hp = 0;
  readonly sr: number;
  private k = 1 / 0.7;
  private a1 = 0;
  private a2 = 0;
  private a3 = 0;

  constructor(freq = 0, q = 0.7, sr = 48000) {
    this.sr = sr;
    if (freq > 0) this.set(freq, q);
  }

  set(freq: number, q = 0.7): void {
    const g = Math.tan((Math.PI * Math.min(freq, this.sr * 0.45)) / this.sr);
    this.k = 1 / Math.max(0.05, q);
    this.a1 = 1 / (1 + g * (g + this.k));
    this.a2 = g * this.a1;
    this.a3 = g * this.a2;
  }

  run(x: number): number {
    const v3 = x - this.b;
    const v1 = this.a1 * this.a + this.a2 * v3;
    const v2 = this.b + this.a2 * this.a + this.a3 * v3;
    this.a = 2 * v1 - this.a;
    this.b = 2 * v2 - this.b;
    this.lp = v2;
    this.bp = v1 * this.k;
    this.hp = x - this.k * v1 - v2;
    return v2;
  }
}

export interface AddModalOpts {
  at?: number;
  ph?: number;
  phase?: number;
  atk?: number;
  attack?: number;
  sr?: number;
}

/** Coupled-rotation damped modal resonator (4 multiplies per sample). */
export function addModal(
  buf: Float32Array,
  freq: number,
  amp: number,
  decay60Sec: number,
  opts: AddModalOpts = {},
): void {
  const sr = opts.sr ?? 48000;
  if (freq > sr * 0.42 || freq < 8 || decay60Sec <= 0) return;
  const initPhase = opts.ph ?? opts.phase ?? 0;
  const initAtk = opts.atk ?? opts.attack ?? 0;
  const at = opts.at ?? 0;
  let idx = Math.max(0, Math.floor(at * sr));
  const len = buf.length;
  const decayPerSample = Math.exp(-6.91 / (decay60Sec * sr));
  const w = (TAU * freq) / sr;
  const cosR = Math.cos(w) * decayPerSample;
  const sinR = Math.sin(w) * decayPerSample;
  let s = amp * Math.sin(initPhase);
  let c = amp * Math.cos(initPhase);
  const atkSamples = Math.max(1, initAtk * sr);
  let m = 0;
  const end = Math.min(len, idx + Math.ceil(decay60Sec * sr * 1.5));

  for (; idx < end; idx++, m++) {
    buf[idx] += m < atkSamples ? s * (0.5 - 0.5 * Math.cos((Math.PI * m) / atkSamples)) : s;
    const nextS = s * cosR + c * sinR;
    c = c * cosR - s * sinR;
    s = nextS;
  }
}

export interface AddSweepOpts {
  sr?: number;
  ph?: number;
  phase?: number;
}

/** Accumulate a frequency- and amplitude-modulated sine sweep into a buffer. */
export function addSweep(
  buf: Float32Array,
  at: number,
  dur: number,
  freqFn: (u: number) => number,
  envFn: (u: number) => number,
  opts: AddSweepOpts = {},
): void {
  const sr = opts.sr ?? 48000;
  const start = Math.max(0, Math.floor(at * sr));
  const count = Math.max(1, Math.floor(dur * sr));
  let accPhase = opts.ph ?? opts.phase ?? 0;
  for (let i = 0; i < count && start + i < buf.length; i++) {
    const u = i / count;
    buf[start + i] += Math.sin(accPhase) * envFn(u);
    accPhase += (TAU * freqFn(u)) / sr;
  }
}

/** Add SVF-filtered white noise burst into a buffer (updates cutoff every 16 samples). */
export function addNoise(
  buf: Float32Array,
  rng: () => number,
  at: number,
  dur: number,
  mode: 'lp' | 'bp' | 'hp',
  freqFn: (u: number) => number,
  q: number,
  envFn: (u: number) => number,
  opts: { sr?: number } = {},
): void {
  const sr = opts.sr ?? 48000;
  const svf = new SVF(0, 1, sr);
  const start = Math.max(0, Math.floor(at * sr));
  const count = Math.max(1, Math.floor(dur * sr));
  for (let i = 0; i < count && start + i < buf.length; i++) {
    const u = i / count;
    if ((i & 15) === 0) svf.set(freqFn(u), q);
    svf.run(rng() * 2 - 1);
    buf[start + i] += svf[mode] * envFn(u);
  }
}

/** Synthesize micro-grain paper/crackle burst filtered through a 3-band BP bank + 8.2 kHz LP. */
export function addGrainBurst(
  buf: Float32Array,
  rng: () => number,
  at: number,
  dur: number,
  grainCount: number,
  posFn: (r: number) => number,
  gain: number,
  fMin = 1500,
  fMax = 6500,
  sr = 48000,
): void {
  const tmp = new Float32Array(Math.ceil(dur * sr) + Math.ceil(sr * 0.045));
  for (let k = 0; k < grainCount; k++) {
    const pos = Math.max(0, Math.floor(posFn(rng()) * dur * sr));
    const amp = Math.pow(rng(), 3.2) * (rng() < 0.5 ? -1 : 1);
    const grainLen = 6 + Math.floor(rng() * rng() * (150 * (sr / 48000)));
    for (let j = 0; j < grainLen && pos + j < tmp.length; j++) {
      tmp[pos + j] += amp * (rng() * 2 - 1) * (1 - j / grainLen);
    }
  }
  const f1 = new SVF(lerp(fMin, fMax, 0.12), 1.2, sr);
  const f2 = new SVF(lerp(fMin, fMax, 0.45), 1.4, sr);
  const f3 = new SVF(fMax, 1.0, sr);
  const lpOut = new SVF(8200, 0.6, sr);
  const start = Math.max(0, Math.floor(at * sr));
  for (let i = 0; i < tmp.length && start + i < buf.length; i++) {
    const x = tmp[i];
    f1.run(x);
    f2.run(x);
    f3.run(x);
    buf[start + i] += gain * lpOut.run(f1.bp * 0.9 + f2.bp * 0.8 + f3.bp * 0.45);
  }
}

export interface NormalizeOpts {
  fade?: number;
  sr?: number;
  dc?: boolean;
}

/** Remove DC offset (18 Hz 1-pole high-pass), apply tail fade, and peak-normalize channels. */
export function normalizeBuffer(
  channels: Float32Array[],
  peak: number,
  opts: NormalizeOpts = {},
): Float32Array[] {
  const fade = opts.fade ?? 0.004;
  const sr = opts.sr ?? 48000;
  const dc = opts.dc ?? true;
  let maxAbs = 0;
  for (const ch of channels) {
    if (dc) {
      let xPrev = 0;
      let yPrev = 0;
      const pole = 1 - (TAU * 18) / sr;
      for (let i = 0; i < ch.length; i++) {
        const x = ch[i];
        yPrev = x - xPrev + pole * yPrev;
        xPrev = x;
        ch[i] = yPrev;
      }
    }
    const fadeSamples = Math.min(ch.length, Math.floor(fade * sr));
    for (let i = 0; i < fadeSamples; i++) {
      ch[ch.length - 1 - i] *= i / fadeSamples;
    }
    for (let i = 0; i < ch.length; i++) {
      const a = Math.abs(ch[i]);
      if (a > maxAbs) maxAbs = a;
    }
  }
  const scale = maxAbs > 0 ? peak / maxAbs : 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      ch[i] *= scale;
    }
  }
  return channels;
}

export interface ReverbIROpts {
  seed?: number;
  pre?: number;
  damp?: number;
  bright?: number;
  sr?: number;
  early?: number;
}

export interface ReverbIRResult {
  ch: [Float32Array, Float32Array];
  sr: number;
}

/**
 * Create a yielding stereo procedural convolution reverb Impulse Response generator.
 */
export function createReverbIR(
  durSec: number,
  opts: ReverbIROpts = {},
): () => Generator<void, ReverbIRResult, unknown> {
  const seed = opts.seed ?? 1;
  const pre = opts.pre ?? 0;
  const damp = opts.damp ?? 3;
  const bright = opts.bright ?? 1;
  const sr = opts.sr ?? 48000;
  const early = opts.early ?? 0;

  return function* (): Generator<void, ReverbIRResult, unknown> {
    const len = Math.max(1, Math.floor(durSec * sr));
    const channels: [Float32Array, Float32Array] = [new Float32Array(len), new Float32Array(len)];
    for (let chIdx = 0; chIdx < 2; chIdx++) {
      const rng = xorshift32(seed + chIdx * 7);
      const buf = channels[chIdx];
      let lp1 = 0;
      let lp2 = 0;
      const preSamples = Math.min(len - 1, Math.floor(pre * sr));
      const tailDenom = Math.max(1, len - preSamples);
      for (let i = preSamples; i < len; i++) {
        const u = (i - preSamples) / tailDenom;
        const coeff = clamp(0.62 * bright * Math.exp(-damp * u) + 0.03, 0.01, 1);
        lp1 += (rng() * 2 - 1 - lp1) * coeff;
        lp2 += (lp1 - lp2) * clamp(coeff * 1.6, 0, 1);
        buf[i] =
          (lp2 * Math.exp(-6.2 * u) * Math.min(1, (i - preSamples) / Math.max(1, 0.012 * sr))) /
          Math.sqrt(coeff);
        if ((i & 16383) === 0) yield;
      }
      for (let tap = 0; tap < early; tap++) {
        const pos = Math.floor((0.004 + 0.05 * Math.pow(rng(), 1.3)) * sr);
        if (pos < len) {
          buf[pos] += (rng() < 0.5 ? -1 : 1) * 0.5 * Math.exp(-tap * 0.12);
        }
      }
      let xPrev = 0;
      let yPrev = 0;
      for (let i = 0; i < len; i++) {
        const x = buf[i];
        yPrev = x - xPrev + 0.985 * yPrev;
        xPrev = x;
        buf[i] = yPrev;
      }
    }
    normalizeBuffer(channels, 0.36, { fade: 0.04, sr, dc: false });
    return { ch: channels, sr };
  };
}

export type TransitionAudioKind =
  | 'fold'
  | 'tear'
  | 'slam'
  | 'flaps'
  | 'line'
  | 'portal-in'
  | 'portal-out'
  | 'wash'
  | 'daybreak';

export type CinemaCueKind = TransitionAudioKind | 'airGust';

export const TRANSITION_AUDIO_KINDS: readonly TransitionAudioKind[] = [
  'fold',
  'tear',
  'slam',
  'flaps',
  'line',
  'portal-in',
  'portal-out',
  'wash',
  'daybreak',
] as const;

/** Synthesize one of the 9 motivated cinema transition foley cues in stereo at sr. */
export function synthesizeTransitionCue(kind: TransitionAudioKind, sr = 48000): Float32Array[] {
  switch (kind) {
    case 'fold': {
      // Crisp cardstock fold creak + paper-dart air whoosh
      const rng = xorshift32(1101);
      const [chL, chR] = allocBuffers(0.82, 2, sr);
      for (const [ch, pan, delay] of [
        [chL, 0.85, 0],
        [chR, 0.55, 0.014],
      ] as const) {
        addGrainBurst(ch, rng, 0.02 + delay, 0.18, 220, (r) => 1 - Math.pow(1 - r, 0.65), 0.72 * pan, 1800, 6200, sr);
        addGrainBurst(ch, rng, 0.24 + delay * 0.5, 0.16, 180, (r) => Math.pow(r, 1.3), 0.6 * pan, 1900, 6400, sr);
        addModal(ch, 640 * (1 + delay * 1.4), 0.32 * pan, 0.045, { at: 0.19 + delay, atk: 0.001, sr });
        addModal(ch, 1420, 0.18 * pan, 0.028, { at: 0.195 + delay, atk: 0.0008, sr });
        addModal(ch, 780, 0.28 * (1.2 - pan), 0.04, { at: 0.41, atk: 0.001, sr });
      }
      addNoise(
        chL,
        rng,
        0.04,
        0.7,
        'bp',
        (u) => (u < 0.48 ? lerp(420, 1850, smoothstep(u / 0.48)) : lerp(1850, 460, (u - 0.48) / 0.52)),
        0.95,
        (u) => 0.42 * Math.sin(Math.PI * u) ** 1.4 * (1.15 - 0.5 * u),
        { sr },
      );
      addNoise(
        chR,
        rng,
        0.06,
        0.7,
        'bp',
        (u) => (u < 0.5 ? lerp(480, 2050, smoothstep(u / 0.5)) : lerp(2050, 520, (u - 0.5) / 0.5)),
        0.95,
        (u) => 0.42 * Math.sin(Math.PI * u) ** 1.4 * (0.55 + 0.6 * u),
        { sr },
      );
      return normalizeBuffer([chL, chR], 0.88, { fade: 0.04, sr });
    }

    case 'tear': {
      // Fibrous paper rip via addGrainBurst + light flutter
      const rng = xorshift32(2202);
      const [chL, chR] = allocBuffers(0.76, 2, sr);
      for (const [ch, panL, shift] of [
        [chL, 0.9, 0],
        [chR, 0.72, 0.012],
      ] as const) {
        addGrainBurst(ch, rng, 0.015 + shift, 0.36, 440, (r) => Math.pow(r, 0.85), 0.95 * panL, 1500, 6500, sr);
        addNoise(
          ch,
          rng,
          0.01 + shift,
          0.38,
          'bp',
          (u) => lerp(1350, 3100, u) + 320 * Math.sin(u * 26),
          0.65,
          (u) => 0.34 * Math.sin(Math.PI * Math.pow(u, 0.6)) * (0.65 + 0.35 * Math.sin(u * 48)),
          { sr },
        );
        // Final rip snap + light flutter tail
        addModal(ch, 880 + shift * 900, 0.28 * panL, 0.032, { at: 0.38, atk: 0.0006, sr });
        addModal(ch, 1680, 0.16, 0.022, { at: 0.382, sr });
        addGrainBurst(ch, rng, 0.41 + shift, 0.24, 120, (r) => r * r, 0.42, 1800, 5400, sr);
        addNoise(
          ch,
          rng,
          0.4,
          0.28,
          'bp',
          (u) => lerp(1600, 620, u),
          0.85,
          (u) => 0.22 * expDecay(u, 3.8) * Math.sin(Math.PI * Math.min(1, u * 4)),
          { sr },
        );
      }
      return normalizeBuffer([chL, chR], 0.88, { fade: 0.04, sr });
    }

    case 'slam': {
      // Pre-impact air suction whoosh + heavy letterpress thud + sub impact + crisp rim click
      const rng = xorshift32(3303);
      const [chL, chR] = allocBuffers(0.98, 2, sr);
      const impactAt = 0.2;
      for (const [ch, detune] of [
        [chL, 1],
        [chR, 1.004],
      ] as const) {
        // Pre-impact suction
        addNoise(
          ch,
          rng,
          0,
          impactAt,
          'bp',
          (u) => lerp(240, 2200, u * u),
          0.85,
          (u) => 0.38 * Math.pow(u, 1.8) * (u > 0.92 ? (1 - u) / 0.08 : 1),
          { sr },
        );
        addSweep(
          ch,
          0.02,
          impactAt - 0.02,
          (u) => harmonic(3) * detune * (1 + 0.35 * u * u),
          (u) => 0.18 * Math.pow(u, 1.6),
          { sr },
        );
        // Heavy letterpress thud + sub impact
        addSweep(
          ch,
          impactAt,
          0.55,
          (u) => (38 + 68 * expDecay(u, 28)) * detune,
          (u) => 0.95 * expDecay(u, 4.4) * Math.min(1, u * 240),
          { sr },
        );
        addModal(ch, 98 * detune, 0.62, 0.36, { at: impactAt, atk: 0.002, sr });
        addModal(ch, 161 * detune, 0.42, 0.24, { at: impactAt, atk: 0.0015, sr });
        addModal(ch, 247 * detune, 0.26, 0.16, { at: impactAt, atk: 0.001, sr });
        // Crisp rim click
        addModal(ch, 1480 * detune, 0.34, 0.028, { at: impactAt, atk: 0.0004, sr });
        addModal(ch, 2650 * detune, 0.2, 0.018, { at: impactAt + 0.001, atk: 0.0004, sr });
        addNoise(
          ch,
          rng,
          impactAt,
          0.14,
          'lp',
          (u) => 420 + 2800 * expDecay(u, 6),
          0.65,
          (u) => 0.65 * expDecay(u, 5.2) * Math.min(1, u * 120),
          { sr },
        );
        addGrainBurst(ch, rng, impactAt + 0.03, 0.32, 95, (r) => Math.pow(r, 1.3), 0.16, 1300, 4400, sr);
      }
      for (const ch of [chL, chR]) {
        for (let i = 0; i < ch.length; i++) ch[i] = Math.tanh(ch[i] * 1.35);
      }
      return normalizeBuffer([chL, chR], 0.9, { fade: 0.05, sr });
    }

    case 'flaps': {
      // Rapid staggered split-flap mechanical clatter cascade + settled click
      const rng = xorshift32(4404);
      const [chL, chR] = allocBuffers(0.92, 2, sr);
      const flapCount = 22;
      for (let i = 0; i < flapCount; i++) {
        const u = i / (flapCount - 1);
        const at = 0.03 + 0.64 * Math.pow(u, 0.92) + (rng() - 0.5) * 0.012;
        const pan = clamp(lerp(-0.75, 0.75, u) + (rng() - 0.5) * 0.35, -1, 1);
        const gL = Math.sqrt(0.5 * (1 - pan));
        const gR = Math.sqrt(0.5 * (1 + pan));
        const pitch = 0.88 + rng() * 0.28;
        const envScale = 0.45 + 0.55 * Math.sin(Math.PI * u);
        for (const [ch, g] of [
          [chL, gL],
          [chR, gR],
        ] as const) {
          addNoise(ch, rng, at, 0.008, 'bp', () => 2400 * pitch, 0.9, (t) => 0.65 * envScale * g * (1 - t), { sr });
          addModal(ch, 760 * pitch, 0.3 * envScale * g, 0.022, { at, atk: 0.0005, sr });
          addModal(ch, 1740 * pitch, 0.22 * envScale * g, 0.014, { at: at + 0.001, sr });
        }
      }
      // Settled final mechanical click + anchor thud
      const settleAt = 0.72;
      for (const [ch, det] of [
        [chL, 1],
        [chR, 1.008],
      ] as const) {
        addModal(ch, 540 * det, 0.42, 0.04, { at: settleAt, atk: 0.0005, sr });
        addModal(ch, 1320 * det, 0.36, 0.028, { at: settleAt, atk: 0.0004, sr });
        addModal(ch, 155 * det, 0.35, 0.09, { at: settleAt, atk: 0.001, sr });
        addNoise(ch, rng, settleAt, 0.014, 'bp', () => 2100, 0.8, (t) => 0.55 * (1 - t), { sr });
      }
      return normalizeBuffer([chL, chR], 0.88, { fade: 0.03, sr });
    }

    case 'line': {
      // High-tech CRT power-collapse sweep + 3-harmonic resonant ping
      const rng = xorshift32(5505);
      const [chL, chR] = allocBuffers(0.82, 2, sr);
      for (const [ch, detune] of [
        [chL, 0.998],
        [chR, 1.002],
      ] as const) {
        addSweep(
          ch,
          0,
          0.34,
          (u) => lerp(2400, 95, Math.pow(u, 0.58)) * detune,
          (u) => 0.52 * expDecay(u, 2.8) * Math.min(1, u * 80) * (u > 0.88 ? (1 - u) / 0.12 : 1),
          { sr },
        );
        addSweep(
          ch,
          0,
          0.3,
          (u) => lerp(1150, 62, Math.pow(u, 0.65)) * detune,
          (u) => 0.35 * expDecay(u, 3.2),
          { sr },
        );
        addNoise(
          ch,
          rng,
          0,
          0.32,
          'lp',
          (u) => lerp(4800, 160, Math.pow(u, 0.6)),
          0.7,
          (u) => 0.3 * expDecay(u, 4.2),
          { sr },
        );
        // 3-harmonic resonant ping at line collapse focus
        const pingAt = 0.28;
        addModal(ch, harmonic(12) * detune, 0.42, 0.36, { at: pingAt, atk: 0.001, sr });
        addModal(ch, harmonic(18) * detune, 0.28, 0.28, { at: pingAt + 0.006, atk: 0.001, sr });
        addModal(ch, harmonic(24) * detune, 0.18, 0.22, { at: pingAt + 0.012, atk: 0.001, sr });
      }
      return normalizeBuffer([chL, chR], 0.86, { fade: 0.04, sr });
    }

    case 'portal-in': {
      // Harmonic glass shimmer + deep suction sweep
      const rng = xorshift32(6606);
      const [chL, chR] = allocBuffers(0.98, 2, sr);
      for (const [ch, detune, panBias] of [
        [chL, 0.997, -1],
        [chR, 1.003, 1],
      ] as const) {
        addSweep(
          ch,
          0.02,
          0.62,
          (u) => lerp(190, 44, Math.pow(u, 0.7)) * detune,
          (u) => 0.62 * Math.sin(Math.PI * Math.pow(u, 0.55)) * expDecay(u, 1.5),
          { sr },
        );
        addNoise(
          ch,
          rng,
          0,
          0.75,
          'bp',
          (u) => (u < 0.45 ? lerp(200, 1650, smoothstep(u / 0.45)) : lerp(1650, 380, (u - 0.45) / 0.55)),
          1.05,
          (u) => 0.4 * Math.sin(Math.PI * Math.pow(u, 0.7)) ** 1.4,
          { sr },
        );
        const shimmerMults = [12, 16, 20, 24, 30, 36];
        for (let i = 0; i < shimmerMults.length; i++) {
          const at = 0.12 + i * 0.055;
          const weight = 0.24 / (1 + i * 0.22);
          const stereoWeight = i % 2 === 0 ? (panBias < 0 ? 1 : 0.7) : (panBias > 0 ? 1 : 0.7);
          addModal(ch, harmonic(shimmerMults[i]) * detune, weight * stereoWeight, 0.44 - i * 0.04, {
            at,
            atk: 0.008,
            ph: rng() * TAU,
            sr,
          });
        }
      }
      return normalizeBuffer([chL, chR], 0.86, { fade: 0.06, sr });
    }

    case 'portal-out': {
      // Reverse de-focus shimmer + airy release
      const rng = xorshift32(7707);
      const [chL, chR] = allocBuffers(0.9, 2, sr);
      for (const [ch, detune] of [
        [chL, 0.998],
        [chR, 1.002],
      ] as const) {
        for (const [mult, amp] of [
          [6, 0.34],
          [8, 0.28],
          [12, 0.22],
          [16, 0.14],
        ] as const) {
          addSweep(
            ch,
            0.02,
            0.66,
            (u) => harmonic(mult) * detune * lerp(0.76, 1.25, smoothstep(u)),
            (u) => amp * Math.sin(Math.PI * Math.pow(u, 0.8)) ** 1.3,
            { sr, ph: rng() * TAU },
          );
        }
        addNoise(
          ch,
          rng,
          0.04,
          0.74,
          'bp',
          (u) => lerp(320, 3200, Math.pow(u, 0.85)),
          0.95,
          (u) => 0.38 * Math.sin(Math.PI * Math.pow(u, 0.72)) ** 1.4,
          { sr },
        );
        // Clean airy pop/bell focus at exit
        addSweep(
          ch,
          0.56,
          0.09,
          (u) => lerp(220, 680, u * u) * detune,
          (u) => 0.4 * expDecay(u, 2.8) * Math.min(1, u * 16) * (1 - u),
          { sr },
        );
        addModal(ch, harmonic(16) * detune, 0.32, 0.32, { at: 0.56, atk: 0.003, sr });
        addModal(ch, harmonic(24) * detune, 0.18, 0.26, { at: 0.58, atk: 0.003, sr });
      }
      return normalizeBuffer([chL, chR], 0.86, { fade: 0.05, sr });
    }

    case 'wash': {
      // Heavy wave lip rush + cascading water drain shimmer
      const rng = xorshift32(8808);
      const [chL, chR] = allocBuffers(1.08, 2, sr);
      const env = (u: number) =>
        u < 0.36 ? Math.pow(smoothstep(u / 0.36), 1.4) : expDecay((u - 0.36) / 0.64, 2.6);
      for (const [ch, delay] of [
        [chL, 0],
        [chR, 0.028],
      ] as const) {
        addNoise(ch, rng, delay, 0.96, 'lp', (u) => 160 + 2400 * env(u), 0.62, (u) => 0.85 * env(u), { sr });
        addNoise(
          ch,
          rng,
          delay + 0.08,
          0.88,
          'bp',
          (u) => lerp(3200, 980, u),
          0.75,
          (u) => 0.36 * Math.pow(env(u), 1.25),
          { sr },
        );
        addModal(ch, 86, 0.42, 0.24, { at: 0.32 + delay * 0.5, atk: 0.005, sr });
        // Cascading water drain droplet shimmer
        for (let i = 0; i < 10; i++) {
          const dt = 0.42 + i * 0.052 + rng() * 0.025;
          const f0 = 560 + rng() * 980;
          addSweep(
            ch,
            dt,
            0.028 + rng() * 0.022,
            (u) => f0 * (1 + 0.65 * u * u),
            (u) => 0.14 * Math.sin(Math.PI * u) * (1 - i * 0.06),
            { sr, ph: rng() * TAU },
          );
        }
      }
      return normalizeBuffer([chL, chR], 0.88, { fade: 0.06, sr });
    }

    case 'daybreak': {
      // Warm multi-harmonic dawn swell + bright crystalline chime shimmer
      const rng = xorshift32(9909);
      const [chL, chR] = allocBuffers(1.15, 2, sr);
      for (const [ch, detune, panSign] of [
        [chL, 0.9985, -1],
        [chR, 1.0015, 1],
      ] as const) {
        for (const [mult, amp] of [
          [4, 0.36],
          [6, 0.3],
          [8, 0.24],
          [10, 0.18],
          [12, 0.14],
          [16, 0.1],
        ] as const) {
          addSweep(
            ch,
            0.02,
            1.02,
            (u) => harmonic(mult) * detune * (1 + 0.004 * Math.sin(u * Math.PI)),
            (u) => amp * Math.sin(Math.PI * Math.pow(u, 0.68)) ** 1.5,
            { sr, ph: rng() * TAU },
          );
        }
        addNoise(
          ch,
          rng,
          0,
          1.05,
          'lp',
          (u) => (u < 0.5 ? lerp(220, 3800, smoothstep(u / 0.5)) : lerp(3800, 720, (u - 0.5) / 0.5)),
          0.6,
          (u) => 0.22 * Math.sin(Math.PI * Math.pow(u, 0.7)) ** 1.6,
          { sr },
        );
        // Crystalline chime shimmer
        const chimes = [20, 24, 27, 32, 36, 40, 48];
        for (let k = 0; k < 14; k++) {
          const mult = chimes[k % chimes.length];
          const at = 0.22 + (k / 14) * 0.55 + rng() * 0.03;
          const amp = (0.14 + rng() * 0.08) * (k % 2 === (panSign < 0 ? 0 : 1) ? 1.15 : 0.7);
          addModal(ch, harmonic(mult) * (1 + (rng() - 0.5) * 0.002), amp, 0.45, {
            at,
            atk: 0.005,
            ph: rng() * TAU,
            sr,
          });
        }
      }
      return normalizeBuffer([chL, chR], 0.86, { fade: 0.08, sr });
    }
  }
}

/** Synthesize high-altitude aerodynamic airGust one-shot cue (stereo). */
export function synthesizeAirGust(sr = 48000): Float32Array[] {
  const rng = xorshift32(10101);
  const [chL, chR] = allocBuffers(0.74, 2, sr);
  const peak = 0.34;
  const env = (u: number) => {
    const s = u < peak ? smoothstep(u / peak) : smoothstep((1 - u) / (1 - peak));
    return s * s;
  };
  const cutoff = (u: number) =>
    280 +
    1950 * Math.pow(u < peak ? smoothstep(u / peak) : smoothstep((1 - u) / (1 - peak)), 1.5) +
    180 * u;

  addNoise(chL, rng, 0, 0.7, 'bp', cutoff, 0.85, (u) => env(u) * (1.15 - 0.65 * u), { sr });
  addNoise(chR, rng, 0.014, 0.7, 'bp', (u) => cutoff(u) * 1.06, 0.85, (u) => env(u) * (0.55 + 0.65 * u), { sr });
  for (const [ch, det] of [
    [chL, 0.998],
    [chR, 1.002],
  ] as const) {
    addNoise(ch, rng, 0, 0.68, 'lp', (u) => 170 + 210 * env(u), 0.7, (u) => env(u) * 0.55, { sr });
    addSweep(
      ch,
      0.04,
      0.52,
      (u) => harmonic(8) * det * lerp(0.9, 1.25, smoothstep(u)),
      (u) => 0.08 * Math.sin(Math.PI * u) ** 2,
      { sr },
    );
  }
  return normalizeBuffer([chL, chR], 0.84, { fade: 0.05, sr });
}

/** Synthesize the 2.2s stereo Hall convolution IR synchronously. */
export function synthesizeHallIR(sr = 48000): Float32Array[] {
  const gen = createReverbIR(2.2, { seed: 707, pre: 0.016, damp: 3.0, bright: 0.95, sr, early: 16 })();
  let step = gen.next();
  while (!step.done) step = gen.next();
  return step.value.ch;
}

function toAudioBuffer(ctx: BaseAudioContext, channels: Float32Array[], sr: number): AudioBuffer {
  const ab = ctx.createBuffer(channels.length, channels[0].length, sr);
  for (let i = 0; i < channels.length; i++) {
    ab.copyToChannel(new Float32Array(channels[i]), i);
  }
  return ab;
}

export interface CinemaAudioBank {
  readonly sampleRate: number;
  getCue(kind: CinemaCueKind): AudioBuffer;
  getCueIfReady(kind: CinemaCueKind): AudioBuffer | null;
  hasCue(kind: CinemaCueKind): boolean;
  getHallIR(): AudioBuffer;
  warmup(onHallReady?: (ir: AudioBuffer) => void): void;
  dispose(): void;
}

const ALL_CUE_KINDS: readonly CinemaCueKind[] = ['airGust', ...TRANSITION_AUDIO_KINDS];

/**
 * Create a demand-cached + time-sliced procedural CinemaAudioBank for
 * all 9 transition foley cues, airGust, and the 2.2s stereo Hall IR.
 */
export function createCinemaAudioBank(ctx: BaseAudioContext): CinemaAudioBank {
  const sr = ctx.sampleRate || 48000;
  const cueCache = new Map<CinemaCueKind, AudioBuffer>();
  let hallIRCache: AudioBuffer | null = null;
  let hallGen: Generator<void, ReverbIRResult, unknown> | null = null;
  const pendingCues: CinemaCueKind[] = [...ALL_CUE_KINDS];
  let warmupTimer = 0;
  let disposed = false;

  const buildCue = (kind: CinemaCueKind): AudioBuffer => {
    const cached = cueCache.get(kind);
    if (cached) return cached;
    const ch = kind === 'airGust' ? synthesizeAirGust(sr) : synthesizeTransitionCue(kind, sr);
    const ab = toAudioBuffer(ctx, ch, sr);
    cueCache.set(kind, ab);
    return ab;
  };

  const getHallIR = (): AudioBuffer => {
    if (hallIRCache) return hallIRCache;
    if (!hallGen) {
      hallGen = createReverbIR(2.2, { seed: 707, pre: 0.016, damp: 3.0, bright: 0.95, sr, early: 16 })();
    }
    let step = hallGen.next();
    while (!step.done) step = hallGen.next();
    hallIRCache = toAudioBuffer(ctx, step.value.ch, sr);
    hallGen = null;
    return hallIRCache;
  };

  const warmup = (onHallReady?: (ir: AudioBuffer) => void): void => {
    if (disposed) return;
    if (hallIRCache) onHallReady?.(hallIRCache);
    if (warmupTimer) return;

    const tick = () => {
      warmupTimer = 0;
      if (disposed) return;
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const budgetMs = 2.8;

      while (true) {
        if (!hallIRCache) {
          if (!hallGen) {
            hallGen = createReverbIR(2.2, { seed: 707, pre: 0.016, damp: 3.0, bright: 0.95, sr, early: 16 })();
          }
          const step = hallGen.next();
          if (step.done) {
            hallIRCache = toAudioBuffer(ctx, step.value.ch, sr);
            hallGen = null;
            onHallReady?.(hallIRCache);
          }
        } else if (pendingCues.length > 0) {
          const nextKind = pendingCues.shift()!;
          if (!cueCache.has(nextKind)) buildCue(nextKind);
        } else {
          return;
        }
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (now - t0 >= budgetMs) break;
      }

      if (!hallIRCache || pendingCues.length > 0) {
        warmupTimer = window.setTimeout(tick, 24);
      }
    };

    warmupTimer = window.setTimeout(tick, 120);
  };

  return {
    sampleRate: sr,
    getCue: buildCue,
    getCueIfReady: (kind: CinemaCueKind) => cueCache.get(kind) ?? null,
    hasCue: (kind: CinemaCueKind) => cueCache.has(kind),
    getHallIR,
    warmup,
    dispose: () => {
      disposed = true;
      if (warmupTimer) {
        window.clearTimeout(warmupTimer);
        warmupTimer = 0;
      }
    },
  };
}

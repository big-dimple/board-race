/**
 * hydroAudio.ts — Zero-asset 48 kHz procedural WebAudio DSP one-shot synthesizers
 * for underwater plunge, bubble cluster bursts, and surface-breach spray.
 *
 * Uses Chamberlin State-Variable Filters (SVF), coupled-rotation modal resonators,
 * pitch sweeps, and deterministic xorshift32 PRNG (ported from audio-dsp-core).
 * All buffers are finite one-shots (never continuous ambience loops).
 */

const TAU = Math.PI * 2;

const clamp = (v: number, lo = 0, hi = 1): number => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const expDecay = (u: number, rate: number): number => Math.exp(-rate * u);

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
    this.k = 1 / q;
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

export function addModal(
  buf: Float32Array,
  freq: number,
  amp: number,
  decay60Sec: number,
  { at = 0, phase = 0, attack = 0, sr = 48000 } = {},
): void {
  if (freq > sr * 0.42 || freq < 8) return;
  let idx = Math.floor(at * sr);
  const len = buf.length;
  const decayPerSample = Math.exp(-6.91 / (decay60Sec * sr));
  const w = (TAU * freq) / sr;
  const cosR = Math.cos(w) * decayPerSample;
  const sinR = Math.sin(w) * decayPerSample;
  let s = amp * Math.sin(phase);
  let c = amp * Math.cos(phase);
  const atkSamples = Math.max(1, attack * sr);
  let m = 0;
  const end = Math.min(len, idx + Math.ceil(decay60Sec * sr * 1.5));

  for (; idx < end; idx++, m++) {
    buf[idx] += m < atkSamples ? s * (0.5 - 0.5 * Math.cos((Math.PI * m) / atkSamples)) : s;
    const nextS = s * cosR + c * sinR;
    c = c * cosR - s * sinR;
    s = nextS;
  }
}

export function addSweep(
  buf: Float32Array,
  at: number,
  dur: number,
  freqFn: (u: number) => number,
  envFn: (u: number) => number,
  { sr = 48000, phase = 0 } = {},
): void {
  const start = Math.floor(at * sr);
  const count = Math.floor(dur * sr);
  let accPhase = phase;
  for (let i = 0; i < count && start + i < buf.length; i++) {
    const u = i / count;
    buf[start + i] += Math.sin(accPhase) * envFn(u);
    accPhase += (TAU * freqFn(u)) / sr;
  }
}

export function addNoise(
  buf: Float32Array,
  rng: () => number,
  at: number,
  dur: number,
  mode: 'lp' | 'bp' | 'hp',
  freqFn: (u: number) => number,
  q: number,
  envFn: (u: number) => number,
  { sr = 48000 } = {},
): void {
  const svf = new SVF(0, 1, sr);
  const start = Math.floor(at * sr);
  const count = Math.floor(dur * sr);
  for (let i = 0; i < count && start + i < buf.length; i++) {
    const u = i / count;
    if ((i & 15) === 0) svf.set(freqFn(u), q);
    svf.run(rng() * 2 - 1);
    buf[start + i] += svf[mode] * envFn(u);
  }
}

export function normalizeBuffer(
  channels: Float32Array[],
  peak: number,
  { fade = 0.012, sr = 48000, dc = true } = {},
): Float32Array[] {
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

/**
 * 1. Modal low-end hydro splash boom (~0.55s):
 *    Sub-water hull plunge thump + coupled low-frequency modal water cavity +
 *    downward-sweeping lowpassed splash turbulence.
 */
export function synthesizeHydroSplashBoom(sr = 48000, seed = 101): Float32Array {
  const dur = 0.55;
  const buf = new Float32Array(Math.ceil(dur * sr));
  const rng = xorshift32(seed);

  addSweep(
    buf,
    0,
    0.26,
    (u) => lerp(148, 38, Math.pow(u, 0.55)),
    (u) => clamp(u / 0.03) * expDecay(u, 4.8) * 0.72,
    { sr },
  );

  addModal(buf, 54, 0.45, 0.44, { at: 0.002, attack: 0.006, sr });
  addModal(buf, 86, 0.36, 0.34, { at: 0.004, attack: 0.005, sr });
  addModal(buf, 128, 0.24, 0.24, { at: 0.008, attack: 0.004, sr });
  addModal(buf, 174, 0.16, 0.18, { at: 0.012, attack: 0.004, sr });

  addNoise(
    buf,
    rng,
    0,
    0.48,
    'lp',
    (u) => lerp(920, 160, Math.pow(u, 0.7)),
    0.85,
    (u) => clamp(u / 0.04) * expDecay(u, 4.2) * 0.55,
    { sr },
  );

  normalizeBuffer([buf], 0.85, { fade: 0.02, sr });
  return buf;
}

/**
 * 2. Resonant bandpass bubble cluster burst (~0.65s):
 *    Staggered Minnaert rising-pitch bubble chirps + resonant bandpass cavitation wash.
 */
export function synthesizeBubbleCluster(sr = 48000, seed = 202): Float32Array {
  const dur = 0.65;
  const buf = new Float32Array(Math.ceil(dur * sr));
  const rng = xorshift32(seed);

  const bubbleCount = 18;
  for (let i = 0; i < bubbleCount; i++) {
    const t0 = 0.01 + Math.pow(rng(), 1.25) * 0.46;
    const bDur = 0.022 + rng() * 0.036;
    const fStart = 240 + rng() * 680;
    const fEnd = fStart * (1.85 + rng() * 0.95);
    const amp = 0.16 + rng() * 0.26;
    addSweep(
      buf,
      t0,
      bDur,
      (u) => lerp(fStart, fEnd, u * u),
      (u) => Math.sin(Math.PI * u) * expDecay(u, 2.2) * amp,
      { sr, phase: rng() * TAU },
    );
  }

  addNoise(
    buf,
    rng,
    0.01,
    0.58,
    'bp',
    (u) => lerp(480, 1280, u * 0.85),
    2.4,
    (u) => clamp(u / 0.08) * expDecay(u, 3.1) * 0.45,
    { sr },
  );

  normalizeBuffer([buf], 0.82, { fade: 0.02, sr });
  return buf;
}

/**
 * 3. Surface-breach filtered spray hiss (~0.60s):
 *    Crisp upward water-curtain peel + SVF bandpass/highpass whitewater spray +
 *    bright droplet sparkle pops.
 */
export function synthesizeSurfaceBreach(sr = 48000, seed = 303): Float32Array {
  const dur = 0.60;
  const buf = new Float32Array(Math.ceil(dur * sr));
  const rng = xorshift32(seed);

  addModal(buf, 96, 0.28, 0.16, { at: 0, attack: 0.003, sr });
  addModal(buf, 198, 0.18, 0.12, { at: 0.004, attack: 0.003, sr });

  addNoise(
    buf,
    rng,
    0,
    0.52,
    'bp',
    (u) => (u < 0.22 ? lerp(850, 3800, u / 0.22) : lerp(3800, 1500, (u - 0.22) / 0.78)),
    0.9,
    (u) => clamp(u / 0.035) * expDecay(u, 4.4) * 0.68,
    { sr },
  );

  addNoise(
    buf,
    rng,
    0.015,
    0.45,
    'hp',
    (u) => lerp(2800, 1600, u),
    0.75,
    (u) => clamp(u / 0.04) * expDecay(u, 5.2) * 0.34,
    { sr },
  );

  for (let i = 0; i < 8; i++) {
    const t0 = 0.04 + rng() * 0.36;
    const f0 = 780 + rng() * 1400;
    addSweep(
      buf,
      t0,
      0.018 + rng() * 0.02,
      (u) => lerp(f0, f0 * 1.45, u),
      (u) => Math.sin(Math.PI * u) * 0.12,
      { sr },
    );
  }

  normalizeBuffer([buf], 0.84, { fade: 0.02, sr });
  return buf;
}

export interface HydroAudioBank {
  readonly splashBoom: AudioBuffer;
  readonly bubbleBurst: AudioBuffer;
  readonly surfaceBreach: AudioBuffer;
}

function toAudioBuffer(ctx: BaseAudioContext, samples: Float32Array): AudioBuffer {
  const ab = ctx.createBuffer(1, samples.length, ctx.sampleRate);
  ab.copyToChannel(new Float32Array(samples), 0);
  return ab;
}

/** Synthesize and cache the 3 procedural 48 kHz hydro one-shot buffers once. */
export function createHydroBank(ctx: BaseAudioContext): HydroAudioBank {
  const sr = ctx.sampleRate || 48000;
  return {
    splashBoom: toAudioBuffer(ctx, synthesizeHydroSplashBoom(sr, 101)),
    bubbleBurst: toAudioBuffer(ctx, synthesizeBubbleCluster(sr, 202)),
    surfaceBreach: toAudioBuffer(ctx, synthesizeSurfaceBreach(sr, 303)),
  };
}

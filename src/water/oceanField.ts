/**
 * oceanField.ts — GPU precomputed marine sky, wave-spectrum, and caustic fields.
 *
 * Bakes five seamless mipmapped render targets (0 per-frame allocations):
 *  - tN   (512x512 RGBA8, baked once): .r = 6-oct fBm, .g = 3-tier Worley foam lace,
 *         .b = fine grain, .a = macro patch.
 *  - tA   (RGBA16F): 28-wave Gerstner primary spectrum (TILE=46.0, 3-step inverse
 *         displacement) -> vec4(height, slope.xy, jacobianDet).
 *  - tB   (RGBA16F): 34-wave capillary spectrum (TILE=5.7, 2-step inverse
 *         displacement) -> vec4(height, slope.xy, 1.0).
 *  - tCau (RGBA16F): overscanned [-0.16, 1.16] refractive focusing grid displaced by
 *         tB.yz * 0.30 rendered additively -> min(origArea/focusedArea, 9.0).
 *  - tSky (RGBA16F): roughness-prefiltered equirectangular marine sky map
 *         (u = atan(x, -z) / TAU + 0.5, v = sqrt(max(y, 0.0))).
 *
 * Also exports SKY_SHARED_GLSL (evalMarineSky) so sky.ts and water reflections
 * share the exact same Linear HDR Option A1 "金辉海风" sky & night sky.
 */

import * as THREE from 'three';
import type { RenderQualityMode } from '../core/stage';
import { PALETTE } from '../core/palette';
import { NIGHT_PALETTE } from '../core/nightPalette';

const TAU = Math.PI * 2;
const GRAVITY = 9.81;
const PRIMARY_COUNT = 28;
const CAPILLARY_COUNT = 34;
const PRIMARY_TILE = 46.0;
const CAPILLARY_TILE = 5.7;
const PRIMARY_STEEPNESS = 0.85;
const CAPILLARY_STEEPNESS = 0.7;
const CAUSTIC_FOCUS = 0.3;

interface QualityLayout {
  tN: number;
  tA: number;
  tB: number;
  tCau: number;
  tSkyW: number;
  tSkyH: number;
  grid: number;
}

const QUALITY_LAYOUT: Record<RenderQualityMode, QualityLayout> = {
  high: { tN: 512, tA: 256, tB: 512, tCau: 512, tSkyW: 1024, tSkyH: 384, grid: 160 },
  auto: { tN: 512, tA: 256, tB: 256, tCau: 256, tSkyW: 512, tSkyH: 192, grid: 128 },
  performance: { tN: 512, tA: 128, tB: 256, tCau: 256, tSkyW: 512, tSkyH: 192, grid: 96 },
};

interface WaveMode {
  kx: number;
  kz: number;
  k: number;
  a: number;
  w: number;
  ph: number;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildSpectrum(
  seed: number,
  count: number,
  tile: number,
  kMin: number,
  kMax: number,
  dirBase: number,
  dirSpread: number,
  ampBase: number,
  exp: number,
): WaveMode[] {
  const rng = mulberry32(seed);
  const waves: WaveMode[] = [];
  for (let i = 0; i < count; i++) {
    const f = (i + 0.5) / count;
    const d = kMin * Math.pow(kMax / kMin, f);
    const ang = dirBase + (rng() + rng() + rng() - 1.5) * dirSpread * (0.7 + 0.9 * f);
    let ix = Math.round(Math.cos(ang) * d);
    let iz = Math.round(Math.sin(ang) * d);
    if (!ix && !iz) ix = 1;
    const k = (TAU * Math.hypot(ix, iz)) / tile;
    waves.push({
      kx: (TAU * ix) / tile,
      kz: (TAU * iz) / tile,
      k,
      a: ((ampBase * Math.pow(d / kMin, exp)) / k) * (0.7 + 0.6 * rng()),
      w: Math.sqrt(GRAVITY * k),
      ph: rng() * TAU,
    });
  }
  return waves;
}

// ------------------------------------------------------------------ GLSL ----

/**
 * Shared Linear HDR marine sky evaluation (Option A1 "金辉海风" + indigo night).
 * Works in both RawShaderMaterial (GLSL3) and Three.js ShaderMaterial.
 */
export const SKY_SHARED_GLSL = /* glsl */ `
float _msHash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 _msHash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float _msNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(_msHash12(i), _msHash12(i + vec2(1.0, 0.0)), f.x),
    mix(_msHash12(i + vec2(0.0, 1.0)), _msHash12(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

vec4 _msSampleNoise(sampler2D tN, vec2 uv, float lod, float hasTex) {
  if (hasTex > 0.5) {
    return textureLod(tN, uv, lod);
  }
  vec2 p = uv * 8.0;
  float r = _msNoise2(p) * 0.55 + _msNoise2(p * 2.03 + 3.1) * 0.30 + _msNoise2(p * 4.07 - 1.7) * 0.15;
  float w = _msNoise2(uv * 3.0 + 9.2) * 0.65 + _msNoise2(uv * 6.0 - 4.1) * 0.35;
  return vec4(r, r, r, w);
}

float _msCloudF(vec2 q, float time, sampler2D tN, float hasTex) {
  float s = 0.0;
  float a = 0.5;
  mat2 m = mat2(0.8, 0.6, -0.6, 0.8);
  vec2 w = vec2(
    _msSampleNoise(tN, q * 0.021 + time * 0.0006, 1.0, hasTex).x,
    _msSampleNoise(tN, q * 0.021 + 0.5, 1.0, hasTex).x
  ) - 0.5;
  q += w * 9.0;
  for (int i = 0; i < 4; i++) {
    s += a * _msSampleNoise(tN, q * 0.0165, 0.0, hasTex).x;
    q = m * q * 2.1 + time * 0.035;
    a *= 0.48;
  }
  return s;
}

void _msAddStarLayer(
  vec3 dir,
  float cellScale,
  float speed,
  float starProb,
  float crossProb,
  float time,
  inout vec3 accumCol
) {
  if (dir.y < 0.015) return;
  float elevation = asin(clamp(dir.y, 0.0, 1.0));
  float azimuth = atan(dir.z, dir.x);
  float latScale = max(cos(elevation), 0.18);
  vec2 uv = vec2(azimuth * latScale, elevation) * cellScale;
  vec2 id = floor(uv);
  vec2 f = fract(uv);

  float rnd = _msHash12(id + 19.37);
  if (rnd > starProb) {
    vec2 pos = _msHash22(id + 11.43) * 0.7 + 0.15;
    vec2 d = f - pos;
    float dist = length(d);

    float twinkleSeed = _msHash12(id + 73.19);
    float phase = time * speed * (0.75 + 0.75 * twinkleSeed) + twinkleSeed * 6.2831853;
    float twinkle = 0.5 + 0.5 * sin(phase);
    float brightness = pow(twinkle, 1.6 + twinkleSeed * 1.3);

    float coreRadius = 0.065 + 0.035 * twinkleSeed;
    float core = 1.0 - smoothstep(0.0, coreRadius, dist);
    core = pow(core, 2.0);

    float spikes = 0.0;
    if (rnd > crossProb) {
      float spikeLen = (0.26 + 0.22 * twinkleSeed) * (0.65 + 0.55 * brightness);
      float spikeW = coreRadius * 0.32;
      float spikeH = (1.0 - smoothstep(0.0, spikeLen, abs(d.x))) * (1.0 - smoothstep(0.0, spikeW, abs(d.y)));
      float spikeV = (1.0 - smoothstep(0.0, spikeLen, abs(d.y))) * (1.0 - smoothstep(0.0, spikeW, abs(d.x)));
      spikes = max(spikeH, spikeV) * (0.75 + 0.45 * brightness);
    }

    vec3 starTint = vec3(0.88, 0.94, 1.05);
    if (twinkleSeed > 0.65) {
      starTint = vec3(0.45, 0.85, 1.15);
    } else if (twinkleSeed < 0.25) {
      starTint = vec3(1.05, 0.88, 0.65);
    }

    float horizonFade = smoothstep(0.02, 0.20, dir.y);
    float starIntensity = (core * 1.15 + spikes * 0.95) * brightness * horizonFade;
    accumCol += starTint * starIntensity;
  }
}

vec3 evalMarineSkyCore(
  vec3 d,
  vec3 sunDir,
  vec3 moonDir,
  float nightBlend,
  float openAmt,
  float time,
  sampler2D tN,
  float hasTex
) {
  d = normalize(d);
  sunDir = normalize(sunDir);
  moonDir = normalize(moonDir);

  float y = d.y;
  float yClamped = max(y, 0.0);
  vec2 ap = vec2(atan(d.x, -d.z), yClamped);

  // Shared perspective cloud geometry evaluated once when clouds are visible
  float edge = mix(0.072, 0.148, openAmt) - 0.058 * openAmt * smoothstep(-0.22, -0.62, ap.x);
  vec2 q = d.xz / max(yClamped + 0.048, 0.022) * 2.6 + vec2(0.36, -0.26) * time * 0.18;
  float n = _msCloudF(q, time, tN, hasTex);
  float rag = _msSampleNoise(tN, vec2(ap.x * 0.5 + time * 0.0008, yClamped * 0.8), 0.0, hasTex).x * 0.7
            + _msSampleNoise(tN, vec2(ap.x * 1.7 - time * 0.0010, yClamped * 2.3), 0.0, hasTex).x * 0.3;

  vec3 col = vec3(0.0);

  // ------------------------------------------------------------------ DAY --
  if (nightBlend < 0.999) {
    vec3 hs = normalize(vec3(sunDir.x, 0.0, sunDir.z) + vec3(1e-5, 0.0, 0.0));
    float az = max(dot(normalize(vec3(d.x, 1e-4, d.z)), hs), 0.0);
    float s = max(dot(d, sunDir), 0.0);
    float far = pow(az, mix(4.2, 2.2, openAmt));

    // Option A1 "金辉海风": golden-amber horizon clear band + ~20% brighter coastal azure sky
    vec3 lo = mix(vec3(1.04, 0.76, 0.38), vec3(1.52, 0.70, 0.22), openAmt);
    vec3 hi = mix(vec3(0.50, 0.56, 0.54), vec3(0.56, 0.56, 0.46), openAmt);
    vec3 cDay = mix(
      mix(vec3(0.22, 0.38, 0.50), lo, far),
      mix(vec3(0.16, 0.34, 0.52), hi, far),
      smoothstep(0.0, mix(0.11, 0.21, openAmt), yClamped)
    );
    cDay = mix(
      cDay,
      mix(vec3(0.095, 0.24, 0.48), vec3(0.125, 0.30, 0.58), openAmt),
      smoothstep(0.10, 0.62, yClamped)
    );

    // HDR Mie forward scatter + glowing sun disc (> 4.0)
    cDay += mix(vec3(0.56, 0.42, 0.20), vec3(1.08, 0.52, 0.16), openAmt) * pow(s, 36.0);
    cDay += mix(vec3(1.45, 0.98, 0.52), vec3(3.30, 1.68, 0.58), openAmt) * pow(s, 380.0);
    cDay += vec3(32.0, 20.0, 10.5) * smoothstep(0.99945, 0.99978, s) * mix(0.65, 1.15, openAmt);

    // Distant horizon cloud bank
    float bank = _msSampleNoise(tN, vec2(ap.x * 0.42 + time * 0.0006, yClamped * 1.4), 1.0, hasTex).x;
    float bk = smoothstep(0.05, 0.0, yClamped - (bank - 0.5) * 0.09 - 0.008);
    vec3 bankCol = mix(
      vec3(0.14, 0.21, 0.27),
      mix(vec3(0.42, 0.32, 0.19), vec3(0.74, 0.38, 0.16), openAmt),
      far
    );
    cDay = mix(cDay, bankCol, bk * 0.72 * (1.0 - 0.65 * smoothstep(0.985, 0.9995, s)));

    // Perspective volumetric-look cloud deck with sunlit underside
    float cover = smoothstep(
      -0.02,
      0.042,
      yClamped - edge - (rag - 0.5) * mix(0.14, 0.34, openAmt) - (1.0 - far) * mix(-0.025, -0.04, openAmt)
    );
    float dens = cover * smoothstep(mix(0.14, 0.24, openAmt), mix(0.44, 0.54, openAmt), n + mix(0.10, 0.05, openAmt));

    vec2 L2 = normalize(sunDir.xz + vec2(1e-5, 0.0));
    float nl = _msCloudF(q + L2 * 1.6, time, tN, hasTex);
    float lit = clamp((n - nl) * 4.2 + 0.44, 0.0, 1.0);
    float under = exp(-max(yClamped - edge, 0.0) * mix(11.0, 9.0, openAmt));

    vec3 dark = mix(vec3(0.11, 0.17, 0.24), vec3(0.44, 0.50, 0.56), lit * 0.75 + 0.25 * n) * (0.68 + 0.72 * n);
    dark = mix(dark, dark * vec3(1.10, 1.14, 1.22) + vec3(0.012, 0.010, 0.012), openAmt);
    vec3 gl = mix(
      mix(vec3(0.16, 0.19, 0.21), vec3(0.72, 0.52, 0.28), far),
      mix(vec3(0.22, 0.17, 0.15), vec3(1.65, 0.68, 0.22), far),
      openAmt
    ) * under * (0.08 + lit * lit * 1.05);

    cDay = mix(cDay, dark + gl, dens * 0.88);
    cDay += vec3(1.35, 0.68, 0.24) * (0.35 + 0.65 * openAmt) * far * pow(1.0 - abs(dens * 2.0 - 1.0), 3.0) * 0.22 * step(0.02, dens);

    // Subtle distant rain-haze curtain beneath cloud edge
    float rn = _msSampleNoise(tN, vec2(ap.x * 1.6 + time * 0.002, yClamped * 0.18 + ap.x * 0.4), 0.0, hasTex).x;
    float rp = smoothstep(0.50, 0.72, _msSampleNoise(tN, vec2(ap.x * 0.28 + 0.2, 0.2), 0.0, hasTex).w);
    float rz = smoothstep(edge + 0.07, edge - 0.03, yClamped) * smoothstep(-0.01, 0.02, yClamped);
    vec3 rainCol = vec3(0.10, 0.15, 0.20) + vec3(0.28, 0.20, 0.10) * far * 0.6;
    float rainAmt = clamp(rp * smoothstep(0.32, 0.65, rn) * rz * (1.0 - smoothstep(0.90, 0.99, s)) * 0.48 * (1.0 - openAmt * 0.85), 0.0, 0.55);
    cDay = mix(cDay, rainCol, rainAmt);

    col += cDay * (1.0 - nightBlend);
  }

  // ---------------------------------------------------------------- NIGHT --
  if (nightBlend > 0.001) {
    vec3 cNight = mix(vec3(0.012, 0.032, 0.082), vec3(0.005, 0.015, 0.048), smoothstep(0.02, 0.16, yClamped));
    cNight = mix(cNight, vec3(0.0022, 0.006, 0.022), smoothstep(0.22, 0.52, yClamped));

    float nightCover = smoothstep(-0.01, 0.06, yClamped - (edge + 0.02) - (rag - 0.5) * 0.22);
    float nightDens = nightCover * smoothstep(0.24, 0.56, n);
    vec2 M2 = normalize(moonDir.xz + vec2(1e-5, 0.0));
    float ml = _msCloudF(q + M2 * 1.5, time, tN, hasTex);
    float litMoon = clamp((n - ml) * 3.8 + 0.35, 0.0, 1.0);
    float underMoon = exp(-max(yClamped - edge, 0.0) * 10.0);
    float moonAz = max(dot(normalize(vec2(d.x, d.z) + vec2(1e-5, 0.0)), M2), 0.0);

    vec3 darkNight = mix(vec3(0.0025, 0.006, 0.016), vec3(0.014, 0.028, 0.052), n);
    vec3 rimNight = vec3(0.075, 0.165, 0.31) * underMoon * (0.14 + litMoon * litMoon * 0.95) * (0.35 + 0.65 * pow(moonAz, 2.0));
    cNight = mix(cNight, darkNight + rimNight, nightDens * 0.82);

    // Crescent Moon + Halo + Corona
    float angMoon = acos(clamp(dot(d, moonDir), -1.0, 1.0));
    vec3 m0 = normalize(cross(moonDir, vec3(0.0, 1.0, 0.0)));
    vec3 m1 = cross(m0, moonDir);
    vec2 mCoord = vec2(dot(d, m0), dot(d, m1));
    float rMoon = 0.054;
    float distOuter = length(mCoord);
    float distShadow = length(mCoord - vec2(-0.018, 0.012));
    float outerMask = 1.0 - smoothstep(rMoon - 0.0016, rMoon + 0.0016, distOuter);
    float shadowMask = smoothstep(0.048, 0.052, distShadow);
    float crescentBody = outerMask * shadowMask;
    float darkSide = outerMask * (1.0 - shadowMask) * 0.04;

    float moonHalo = exp(-angMoon * 9.0) * 0.42;
    float moonCorona = exp(-angMoon * 2.8) * 0.16;
    vec3 moonCol = vec3(3.6, 4.4, 5.6) * crescentBody
                 + vec3(0.02, 0.045, 0.09) * darkSide
                 + vec3(0.16, 0.34, 0.62) * moonHalo
                 + vec3(0.05, 0.12, 0.26) * moonCorona;

    // 4-pointed cross starfield occluded behind moon & thick clouds
    vec3 starAccum = vec3(0.0);
    _msAddStarLayer(d, 44.0, 2.2, 0.68, 0.92, time, starAccum);
    _msAddStarLayer(d, 20.0, 1.4, 0.80, 0.84, time, starAccum);
    _msAddStarLayer(d, 10.0, 0.9, 0.88, 0.88, time, starAccum);
    starAccum *= (1.0 - outerMask) * (1.0 - nightDens * 0.88);

    cNight += moonCol + starAccum;
    col += cNight * nightBlend;
  }

  return max(col, vec3(0.0));
}

vec3 evalMarineSky(
  vec3 d,
  vec3 sunDir,
  vec3 moonDir,
  float nightBlend,
  float openAmt,
  float time,
  sampler2D tN
) {
  return evalMarineSkyCore(d, sunDir, moonDir, nightBlend, openAmt, time, tN, 1.0);
}
`;

const FULLSCREEN_VERT_GLSL3 = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const NOISE_BAKE_FRAG_GLSL3 = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 o;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float tn(vec2 p, float n) {
  vec2 i = floor(p);
  vec2 q = fract(p);
  q = q * q * q * (q * (q * 6.0 - 15.0) + 10.0);
  vec2 a = mod(i, n);
  vec2 b = mod(i + 1.0, n);
  return mix(
    mix(hash12(a), hash12(vec2(b.x, a.y)), q.x),
    mix(hash12(vec2(a.x, b.y)), hash12(b), q.x),
    q.y
  );
}

float tf(vec2 p, float n) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 6; i++) {
    s += a * tn(p, n);
    p *= 2.0;
    n *= 2.0;
    a *= 0.5;
  }
  return s;
}

float wor(vec2 p, float n) {
  vec2 i = floor(p);
  vec2 q = fract(p);
  float a = 9.0;
  float b = 9.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 r = g + hash22(mod(i + g, n)) - q;
      float d = dot(r, r);
      if (d < a) {
        b = a;
        a = d;
      } else {
        b = min(b, d);
      }
    }
  }
  return sqrt(b) - sqrt(a);
}

void main() {
  vec2 p = vUv;
  vec2 w = vec2(tf(p * 6.0, 6.0), tf(p * 6.0 + 3.0, 6.0)) - 0.5;
  float c1 = 1.0 - smoothstep(0.02, 0.30, wor((p + w * 0.06) * 11.0, 11.0));
  float c2 = 1.0 - smoothstep(0.02, 0.34, wor((p + w * 0.05) * 26.0, 26.0));
  float c3 = 1.0 - smoothstep(0.00, 0.40, wor(p * 60.0, 60.0));
  float worleyLace = clamp(c1 * 0.75 + c2 * 0.50 + c3 * 0.30, 0.0, 1.2) / 1.2;
  o = vec4(
    tf(p * 8.0, 8.0),
    worleyLace,
    tf(p * 64.0, 64.0),
    tf(p * 3.0, 3.0)
  );
}
`;

const PRIMARY_BAKE_FRAG_GLSL3 = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 o;
uniform vec4 uW[${PRIMARY_COUNT}];

void main() {
  const float TILE = ${PRIMARY_TILE.toFixed(5)};
  const float J = ${PRIMARY_STEEPNESS.toFixed(5)};
  vec2 x = vUv * TILE;
  vec2 x0 = x;
  float h = 0.0;
  vec2 d = vec2(0.0);
  vec2 g = vec2(0.0);
  float j11 = 0.0;
  float j12 = 0.0;
  float j22 = 0.0;

  for (int it = 0; it < 3; it++) {
    h = 0.0;
    d = vec2(0.0);
    g = vec2(0.0);
    j11 = 0.0;
    j12 = 0.0;
    j22 = 0.0;
    for (int i = 0; i < ${PRIMARY_COUNT}; i++) {
      vec4 w = uW[i];
      float k = length(w.xy);
      float th = dot(w.xy, x0) + w.w;
      float s = sin(th);
      float c = cos(th);
      vec2 n = w.xy / k;
      h += w.z * c;
      d -= J * n * w.z * s;
      g -= w.xy * w.z * s;
      float q = -J * w.z * c / k;
      j11 += q * w.x * w.x;
      j12 += q * w.x * w.y;
      j22 += q * w.y * w.y;
    }
    if (it < 2) x0 = x - d;
  }

  float a = 1.0 + j11;
  float b = j12;
  float e = 1.0 + j22;
  float det = a * e - b * b;
  vec2 slope = vec2(e * g.x - b * g.y, a * g.y - b * g.x) / max(det, 0.2);
  o = vec4(h, slope, det);
}
`;

const CAPILLARY_BAKE_FRAG_GLSL3 = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 o;
uniform vec4 uW[${CAPILLARY_COUNT}];

void main() {
  const float TILE = ${CAPILLARY_TILE.toFixed(5)};
  const float J = ${CAPILLARY_STEEPNESS.toFixed(5)};
  vec2 x = vUv * TILE;
  vec2 x0 = x;
  float h = 0.0;
  vec2 d = vec2(0.0);
  vec2 g = vec2(0.0);

  for (int it = 0; it < 2; it++) {
    h = 0.0;
    d = vec2(0.0);
    g = vec2(0.0);
    for (int i = 0; i < ${CAPILLARY_COUNT}; i++) {
      vec4 w = uW[i];
      float k = length(w.xy);
      float th = dot(w.xy, x0) + w.w;
      float s = sin(th);
      h += w.z * cos(th);
      d -= J * (w.xy / k) * w.z * s;
      g -= w.xy * w.z * s;
    }
    if (it < 1) x0 = x - d;
  }

  o = vec4(h, g, 1.0);
}
`;

const CAUSTIC_VERT_GLSL3 = /* glsl */ `
precision highp float;
in vec2 position;
uniform sampler2D tB;
uniform float uFocus;
out vec2 vA;
out vec2 vC;

void main() {
  vec2 s = textureLod(tB, position, 2.2).yz;
  vec2 q = position + s * uFocus;
  vA = position;
  vC = q;
  gl_Position = vec4(q * 2.0 - 1.0, 0.0, 1.0);
}
`;

const CAUSTIC_FRAG_GLSL3 = /* glsl */ `
precision highp float;
in vec2 vA;
in vec2 vC;
out vec4 o;

void main() {
  float origArea = length(dFdx(vA)) * length(dFdy(vA));
  float focusedArea = length(dFdx(vC)) * length(dFdy(vC));
  o = vec4(min(origArea / max(focusedArea, 1e-9), 9.0));
}
`;

const SKY_BAKE_FRAG_GLSL3 = /* glsl */ `
precision highp float;
precision highp sampler2D;
in vec2 vUv;
out vec4 o;

uniform sampler2D tN;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform float uNightBlend;
uniform float uOpen;
uniform float uTime;

${SKY_SHARED_GLSL}

void main() {
  float a = (vUv.x - 0.5) * 6.2831853;
  float y = vUv.y * vUv.y;
  float c = sqrt(max(1.0 - y * y, 0.0));
  vec3 d = vec3(sin(a) * c, y, -cos(a) * c);
  o = vec4(min(evalMarineSky(d, uSunDir, uMoonDir, uNightBlend, uOpen, uTime, tN), vec3(40.0)), 1.0);
}
`;

// ------------------------------------------------------------------ Class ---

export interface OceanFieldTextures {
  readonly tN: THREE.Texture;
  readonly tA: THREE.Texture;
  readonly tB: THREE.Texture;
  readonly tCau: THREE.Texture;
  readonly tSky: THREE.Texture;
}

function buildCausticGridGeometry(grid: number): THREE.BufferGeometry {
  const verts = new Float32Array((grid + 1) * (grid + 1) * 2);
  let vp = 0;
  for (let j = 0; j <= grid; j++) {
    const y = -0.16 + (1.32 * j) / grid;
    for (let i = 0; i <= grid; i++) {
      verts[vp++] = -0.16 + (1.32 * i) / grid;
      verts[vp++] = y;
    }
  }
  const indices: number[] = [];
  for (let j = 0; j < grid; j++) {
    for (let i = 0; i < grid; i++) {
      const a = j * (grid + 1) + i;
      const b = a + 1;
      const c = a + grid + 1;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(verts, 2));
  geo.setIndex(indices);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
  return geo;
}

export class OceanField {
  readonly textures: OceanFieldTextures;

  private readonly layout: QualityLayout;
  private readonly rtN: THREE.WebGLRenderTarget;
  private readonly rtA: THREE.WebGLRenderTarget;
  private readonly rtB: THREE.WebGLRenderTarget;
  private readonly rtCau: THREE.WebGLRenderTarget;
  private readonly rtSky: THREE.WebGLRenderTarget;

  private readonly wavesA: WaveMode[];
  private readonly wavesB: WaveMode[];
  private readonly uaVecs: THREE.Vector4[];
  private readonly ubVecs: THREE.Vector4[];

  private readonly fsGeo: THREE.BufferGeometry;
  private readonly fsCam: THREE.Camera;
  private readonly noiseScene: THREE.Scene;
  private readonly noiseMat: THREE.RawShaderMaterial;
  private readonly primaryScene: THREE.Scene;
  private readonly primaryMat: THREE.RawShaderMaterial;
  private readonly capillaryScene: THREE.Scene;
  private readonly capillaryMat: THREE.RawShaderMaterial;
  private causticGeo: THREE.BufferGeometry;
  private readonly causticMesh: THREE.Mesh;
  private readonly causticScene: THREE.Scene;
  private readonly causticMat: THREE.RawShaderMaterial;
  private readonly skyScene: THREE.Scene;
  private readonly skyMat: THREE.RawShaderMaterial;

  private readonly savedClearColor = new THREE.Color();
  private readonly savedViewport = new THREE.Vector4();
  private rendererChecked = false;
  private isSoftwareGL = false;
  private noiseBaked = false;
  private waveBaked = false;
  private lastWaveTime = 0;
  private skyBaked = false;
  private lastSkyTime = 0;
  private lastSkyNight = -1;
  private lastSkyOpen = -1;
  private disposed = false;

  constructor(quality: RenderQualityMode = 'auto') {
    const layout: QualityLayout = { ...QUALITY_LAYOUT[quality] };
    this.layout = layout;

    this.rtN = new THREE.WebGLRenderTarget(layout.tN, layout.tN, {
      depthBuffer: false,
      stencilBuffer: false,
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.RepeatWrapping,
      generateMipmaps: true,
    });
    this.rtN.texture.anisotropy = 4;

    const makeHalfRt = (w: number, h: number, wrapT: THREE.Wrapping): THREE.WebGLRenderTarget =>
      new THREE.WebGLRenderTarget(w, h, {
        depthBuffer: false,
        stencilBuffer: false,
        type: THREE.HalfFloatType,
        format: THREE.RGBAFormat,
        minFilter: THREE.LinearMipmapLinearFilter,
        magFilter: THREE.LinearFilter,
        wrapS: THREE.RepeatWrapping,
        wrapT,
        generateMipmaps: true,
      });

    this.rtA = makeHalfRt(layout.tA, layout.tA, THREE.RepeatWrapping);
    this.rtB = makeHalfRt(layout.tB, layout.tB, THREE.RepeatWrapping);
    this.rtCau = makeHalfRt(layout.tCau, layout.tCau, THREE.RepeatWrapping);
    this.rtSky = makeHalfRt(layout.tSkyW, layout.tSkyH, THREE.ClampToEdgeWrapping);

    this.textures = {
      tN: this.rtN.texture,
      tA: this.rtA.texture,
      tB: this.rtB.texture,
      tCau: this.rtCau.texture,
      tSky: this.rtSky.texture,
    };

    this.wavesA = buildSpectrum(5, PRIMARY_COUNT, PRIMARY_TILE, 1, 17, 1.95, 0.95, 0.052, 0.04);
    this.wavesB = buildSpectrum(11, CAPILLARY_COUNT, CAPILLARY_TILE, 2, 38, 1.8, 1.5, 0.05, 0.05);
    this.uaVecs = Array.from({ length: PRIMARY_COUNT }, () => new THREE.Vector4());
    this.ubVecs = Array.from({ length: CAPILLARY_COUNT }, () => new THREE.Vector4());

    this.fsGeo = new THREE.BufferGeometry();
    this.fsGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
    );
    this.fsCam = new THREE.Camera();

    const makePass = (
      frag: string,
      uniforms: Record<string, THREE.IUniform> = {},
    ): { scene: THREE.Scene; mat: THREE.RawShaderMaterial } => {
      const mat = new THREE.RawShaderMaterial({
        vertexShader: FULLSCREEN_VERT_GLSL3,
        fragmentShader: frag,
        glslVersion: THREE.GLSL3,
        uniforms,
        depthTest: false,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.fsGeo, mat);
      mesh.frustumCulled = false;
      const scene = new THREE.Scene();
      scene.add(mesh);
      return { scene, mat };
    };

    ({ scene: this.noiseScene, mat: this.noiseMat } = makePass(NOISE_BAKE_FRAG_GLSL3));
    ({ scene: this.primaryScene, mat: this.primaryMat } = makePass(PRIMARY_BAKE_FRAG_GLSL3, {
      uW: { value: this.uaVecs },
    }));
    ({ scene: this.capillaryScene, mat: this.capillaryMat } = makePass(CAPILLARY_BAKE_FRAG_GLSL3, {
      uW: { value: this.ubVecs },
    }));

    // Overscanned [-0.16, 1.16] focusing grid for additive caustic bake
    this.causticGeo = buildCausticGridGeometry(layout.grid);

    this.causticMat = new THREE.RawShaderMaterial({
      vertexShader: CAUSTIC_VERT_GLSL3,
      fragmentShader: CAUSTIC_FRAG_GLSL3,
      glslVersion: THREE.GLSL3,
      uniforms: {
        tB: { value: this.rtB.texture },
        uFocus: { value: CAUSTIC_FOCUS },
      },
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      blendEquation: THREE.AddEquation,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.causticMesh = new THREE.Mesh(this.causticGeo, this.causticMat);
    this.causticMesh.frustumCulled = false;
    this.causticScene = new THREE.Scene();
    this.causticScene.add(this.causticMesh);

    // Match VISIBLE_SUN_DIR (sky visual sun) and NIGHT_PALETTE.moonDir so sky & water align 100%
    const sunDir = new THREE.Vector3(
      PALETTE.sunDir[0],
      PALETTE.sunDir[1] * 0.3,
      PALETTE.sunDir[2],
    ).normalize();
    const moonDir = new THREE.Vector3(
      NIGHT_PALETTE.moonDir[0],
      NIGHT_PALETTE.moonDir[1],
      NIGHT_PALETTE.moonDir[2],
    ).normalize();

    ({ scene: this.skyScene, mat: this.skyMat } = makePass(SKY_BAKE_FRAG_GLSL3, {
      tN: { value: this.rtN.texture },
      uSunDir: { value: sunDir },
      uMoonDir: { value: moonDir },
      uNightBlend: { value: 0 },
      uOpen: { value: 0 },
      uTime: { value: 0 },
    }));
  }

  get isSoftwareGl(): boolean {
    return this.isSoftwareGL;
  }

  private checkSoftwareRenderer(renderer: THREE.WebGLRenderer): void {
    if (this.rendererChecked) return;
    this.rendererChecked = true;
    const gl = renderer.getContext();
    let rendererInfo = String(gl.getParameter(gl.RENDERER) ?? '');
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) {
      rendererInfo += ' ' + String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) ?? '');
    }
    if (/(swiftshader|llvmpipe|software|basic render)/i.test(rendererInfo)) {
      this.isSoftwareGL = true;
      this.layout.tN = Math.min(this.layout.tN, 256);
      this.layout.tA = Math.min(this.layout.tA, 64);
      this.layout.tB = Math.min(this.layout.tB, 64);
      this.layout.tCau = Math.min(this.layout.tCau, 64);
      this.layout.tSkyW = Math.min(this.layout.tSkyW, 384);
      this.layout.tSkyH = Math.min(this.layout.tSkyH, 160);
      this.layout.grid = Math.min(this.layout.grid, 40);
      this.rtN.setSize(this.layout.tN, this.layout.tN);
      this.rtA.setSize(this.layout.tA, this.layout.tA);
      this.rtB.setSize(this.layout.tB, this.layout.tB);
      this.rtCau.setSize(this.layout.tCau, this.layout.tCau);
      this.rtSky.setSize(this.layout.tSkyW, this.layout.tSkyH);
      const nextGeo = buildCausticGridGeometry(this.layout.grid);
      this.causticMesh.geometry = nextGeo;
      this.causticGeo.dispose();
      this.causticGeo = nextGeo;
    }
  }

  warmup(renderer: THREE.WebGLRenderer): void {
    if (this.disposed) return;
    this.checkSoftwareRenderer(renderer);
    this.update(renderer, 0, 0, 0);
  }

  update(
    renderer: THREE.WebGLRenderer,
    time: number,
    nightBlend: number,
    openingArt: number,
  ): void {
    if (this.disposed) return;
    this.checkSoftwareRenderer(renderer);

    const clampedNight = Math.max(0, Math.min(1, nightBlend));
    const clampedOpen = Math.max(0, Math.min(1, openingArt));

    const needNoiseBake = !this.noiseBaked;
    const needWaveBake =
      !this.isSoftwareGL ||
      !this.waveBaked ||
      Math.abs(time - this.lastWaveTime) >= 0.12 ||
      time < this.lastWaveTime;
    const skyInterval = this.isSoftwareGL ? 0.2 : 0.08;
    const needSkyBake =
      !this.skyBaked ||
      Math.abs(time - this.lastSkyTime) >= skyInterval ||
      time < this.lastSkyTime ||
      Math.abs(clampedNight - this.lastSkyNight) > 0.002 ||
      Math.abs(clampedOpen - this.lastSkyOpen) > 0.002;

    if (!needNoiseBake && !needWaveBake && !needSkyBake) return;

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.getClearColor(this.savedClearColor);
    const prevClearAlpha = renderer.getClearAlpha();
    renderer.getViewport(this.savedViewport);

    renderer.autoClear = false;

    if (needNoiseBake) {
      renderer.setRenderTarget(this.rtN);
      renderer.setViewport(0, 0, this.layout.tN, this.layout.tN);
      renderer.render(this.noiseScene, this.fsCam);
      this.noiseBaked = true;
    }

    if (needWaveBake) {
      const ampA = 0.72 + clampedOpen * 0.14;
      const ampB = 0.78 + clampedOpen * 0.12;
      for (let i = 0; i < PRIMARY_COUNT; i++) {
        const w = this.wavesA[i];
        this.uaVecs[i].set(w.kx, w.kz, w.a * ampA, (w.ph - w.w * time) % TAU);
      }
      for (let i = 0; i < CAPILLARY_COUNT; i++) {
        const w = this.wavesB[i];
        this.ubVecs[i].set(w.kx, w.kz, w.a * ampB, (w.ph - w.w * time) % TAU);
      }

      renderer.setRenderTarget(this.rtA);
      renderer.setViewport(0, 0, this.layout.tA, this.layout.tA);
      renderer.render(this.primaryScene, this.fsCam);

      renderer.setRenderTarget(this.rtB);
      renderer.setViewport(0, 0, this.layout.tB, this.layout.tB);
      renderer.render(this.capillaryScene, this.fsCam);

      renderer.setRenderTarget(this.rtCau);
      renderer.setViewport(0, 0, this.layout.tCau, this.layout.tCau);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, false, false);
      renderer.render(this.causticScene, this.fsCam);

      this.waveBaked = true;
      this.lastWaveTime = time;
    }

    if (needSkyBake) {
      this.skyMat.uniforms.uNightBlend.value = clampedNight;
      this.skyMat.uniforms.uOpen.value = clampedOpen;
      this.skyMat.uniforms.uTime.value = time;
      renderer.setRenderTarget(this.rtSky);
      renderer.setViewport(0, 0, this.layout.tSkyW, this.layout.tSkyH);
      renderer.render(this.skyScene, this.fsCam);
      this.skyBaked = true;
      this.lastSkyTime = time;
      this.lastSkyNight = clampedNight;
      this.lastSkyOpen = clampedOpen;
    }

    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
    renderer.setClearColor(this.savedClearColor, prevClearAlpha);
    renderer.setViewport(this.savedViewport);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rtN.dispose();
    this.rtA.dispose();
    this.rtB.dispose();
    this.rtCau.dispose();
    this.rtSky.dispose();
    this.fsGeo.dispose();
    this.causticGeo.dispose();
    this.noiseMat.dispose();
    this.primaryMat.dispose();
    this.capillaryMat.dispose();
    this.causticMat.dispose();
    this.skyMat.dispose();
  }
}

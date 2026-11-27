/**
 * ocean.ts — Linear HDR physical marine ocean shared by rendering and boat physics.
 *
 * Geometry & Physics Contract:
 *  - One camera-following mesh, recentered in update() and snapped to the
 *    1.4 m world grid so vertices never swim.
 *  - Vertex displacement calls waveDisplaceLod() from waves.ts so CPU buoyancy,
 *    gates, and collision match 100%.
 *  - DoubleSide rendering:
 *      - Above-water (gl_FrontFacing): macro waveSurfaceState + OceanField tA.yz
 *        + dual-rotated tB.yz + concentric uLandingRing normal perturbation,
 *        Schlick Fresnel + tSky prefiltered reflection + dual-lobe solar/lunar
 *        specular path, wave-crest emerald/bioluminescent SSS, Beer-Lambert body
 *        with faint caustic shimmer, and 3-tier Worley lace foam (whitecaps,
 *        organic UNFLIPPED uDepthTex hull contact collar, landing ring foam).
 *      - Underwater underside (!gl_FrontFacing): 03-boat Snell's Window
 *        (refract(rd, Nu, 1.333) -> tSky + HDR sun) + TIR deep turquoise fog
 *        + tCau caustic shimmer.
 */

import * as THREE from 'three';
import { PALETTE } from '../core/palette';
import { NIGHT_PALETTE } from '../core/nightPalette';
import type { TimeOfDay } from '../core/timeOfDay';
import type { RenderQualityMode } from '../core/stage';
import { WAVES_GLSL, MAX_AMPLITUDE } from './waves';
import { setToonTimeOfDay, setToonTime, setToonOceanField, VISIBLE_SUN_DIR } from '../cel/toonMaterial';
import { setLighthouseTimeOfDay } from './lighthouse';
import type { OceanField } from './oceanField';

// ------------------------------------------------------- geometry layout ----

const DENSE_HALF = 224; // (320 * 1.4) / 2 — fixed 224 m half-extent across LODs
const OUTER_CELL = 56.0;
const OUTER_LINES = 71;
const FAN_SEGS = (DENSE_HALF * 2) / OUTER_CELL;

function buildOceanGeometry(denseCells: number): THREE.BufferGeometry {
  const denseCell = (DENSE_HALF * 2) / denseCells;
  const fanSub = Math.round(OUTER_CELL / denseCell);
  const positions: number[] = [];
  const indices: number[] = [];

  const dv = denseCells + 1;
  for (let j = 0; j < dv; j++) {
    for (let i = 0; i < dv; i++) {
      positions.push((i - denseCells / 2) * denseCell, 0, (j - denseCells / 2) * denseCell);
    }
  }
  for (let j = 0; j < denseCells; j++) {
    for (let i = 0; i < denseCells; i++) {
      const a = j * dv + i;
      const b = a + 1;
      const c = a + dv;
      const d = c + 1;
      indices.push(a, c, b, c, d, b);
    }
  }

  const ov = OUTER_LINES * 2 + 1;
  const lattice = new Int32Array(ov * ov).fill(-1);
  const holeLines = DENSE_HALF / OUTER_CELL;
  for (let j = 0; j < ov; j++) {
    for (let i = 0; i < ov; i++) {
      const ki = i - OUTER_LINES;
      const kj = j - OUTER_LINES;
      if (Math.abs(ki) < holeLines && Math.abs(kj) < holeLines) continue;
      lattice[j * ov + i] = positions.length / 3;
      positions.push(ki * OUTER_CELL, 0, kj * OUTER_CELL);
    }
  }

  for (let j = 0; j < ov - 1; j++) {
    for (let i = 0; i < ov - 1; i++) {
      const ci = Math.abs(i - OUTER_LINES + 0.5);
      const cj = Math.abs(j - OUTER_LINES + 0.5);
      if (Math.max(ci, cj) <= holeLines + 0.5 && Math.min(ci, cj) <= holeLines - 0.5) continue;
      const a = lattice[j * ov + i];
      const b = lattice[j * ov + i + 1];
      const c = lattice[(j + 1) * ov + i];
      const d = lattice[(j + 1) * ov + i + 1];
      indices.push(a, c, b, c, d, b);
    }
  }

  const latticeAt = (x: number, z: number): number => {
    const i = Math.round(x / OUTER_CELL) + OUTER_LINES;
    const j = Math.round(z / OUTER_CELL) + OUTER_LINES;
    return lattice[j * ov + i];
  };
  for (let side = 0; side < 4; side++) {
    const vBase = positions.length / 3;
    for (let m = 0; m <= denseCells; m++) {
      const t = (m - denseCells / 2) * denseCell;
      if (side === 0) positions.push(DENSE_HALF, 0, t);
      else if (side === 1) positions.push(-t, 0, DENSE_HALF);
      else if (side === 2) positions.push(-DENSE_HALF, 0, -t);
      else positions.push(t, 0, -DENSE_HALF);
    }
    const w: number[] = [];
    for (let s = 0; s <= FAN_SEGS; s++) {
      const t = (s * fanSub - denseCells / 2) * denseCell;
      if (side === 0) w.push(latticeAt(DENSE_HALF + OUTER_CELL, t));
      else if (side === 1) w.push(latticeAt(-t, DENSE_HALF + OUTER_CELL));
      else if (side === 2) w.push(latticeAt(-DENSE_HALF - OUTER_CELL, -t));
      else w.push(latticeAt(t, -DENSE_HALF - OUTER_CELL));
    }
    for (let s = 0; s < FAN_SEGS; s++) {
      for (let m = s * fanSub; m < (s + 1) * fanSub; m++) {
        indices.push(w[s], vBase + m, vBase + m + 1);
      }
      indices.push(w[s], vBase + (s + 1) * fanSub, w[s + 1]);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  return geo;
}

// ------------------------------------------------------------------ GLSL ----

const VERT = /* glsl */ `
uniform float uTime;
uniform float uOpeningArt;

varying vec2 vOrigXZ;
varying float vViewZ;
varying vec3 vWorldPos;
varying vec4 vWaveMacro;
varying float vWaveCurvature;

${WAVES_GLSL}

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  float detail = 1.0 - smoothstep(200.0, 360.0, length(wp.xz - cameraPosition.xz));
  vec3 disp = waveDisplaceLod(wp.xyz, uTime, detail);
  float h;
  vec2 gradient;
  float verticalVelocity;
  float curvature;
  waveSurfaceState(wp.xz, uTime, detail, h, gradient, verticalVelocity, curvature);
  vOrigXZ = wp.xz;
  vWorldPos = disp;
  vWaveMacro = vec4(h, gradient.x, gradient.y, verticalVelocity);
  vWaveCurvature = curvature;
  vec4 mv = viewMatrix * vec4(disp, 1.0);
  vViewZ = mv.z;
  gl_Position = projectionMatrix * mv;
}
`;

const FRAG = /* glsl */ `
#include <packing>

uniform float uTime;
uniform float uOpeningArt;
uniform float uSubmersion;

// OceanField textures
uniform sampler2D uTN;
uniform sampler2D uTA;
uniform sampler2D uTB;
uniform sampler2D uTCau;
uniform sampler2D uTSky;
uniform float uHasField;

// Landing ring: xy = world center, z = radius, w = strength
uniform vec4 uLandingRing;

// Hull foam collar (prepass depth, UNFLIPPED)
uniform sampler2D uDepthTex;
uniform vec2 uResolution;
uniform float uCameraNear;
uniform float uCameraFar;
uniform float uRingBias;
uniform float uFoamRingWidth;
uniform float uFoamRingOuter;
uniform float uFoamRingBreak;
uniform float uRingChunk;
uniform float uFoamRingFps;
uniform float uRingContact;
uniform float uRingContactShade;
uniform float uRingMaxDist;

// Physical & stylized tunables
uniform float uMaxAmp;
uniform float uRippleStrength;
uniform float uRippleFadeStart;
uniform float uRippleFadeEnd;
uniform float uWhitecapHeight;
uniform float uWhitecapSlope;
uniform float uWhitecapRise;
uniform float uWhitecapCurvature;
uniform float uFoamStrength;
uniform float uGlintGloss;
uniform float uGlintStrength;
uniform float uSparkleDensity;
uniform float uSparkleTwinkle;
uniform float uGlintPathAniso;
uniform float uGlintCoreR;
uniform float uGlintHaloR;
uniform float uGlintHaloAmp;
uniform float uGlintMaxMix;
uniform float uGlintHaloAmp2;
uniform float uGlintSpikeLen;
uniform float uGlintSpikeAmp;
uniform float uPixelScale;
uniform float uFoamBreakup;
uniform float uFoamCellSize;
uniform float uFresnelStrength;
uniform float uFresnelMax;
uniform float uSunSlopeLight;

uniform float uFogStart;
uniform float uFogFar;

uniform vec3 uColorDeep;
uniform vec3 uColorMid;
uniform vec3 uColorCrest;
uniform vec3 uColorFoam;
uniform vec3 uColorSparkle;
uniform vec3 uColorHorizon;
uniform vec3 uColorSkyMid;
uniform vec3 uColorSkyZenith;
uniform vec3 uColorSunWarm;
uniform vec3 uSunDir;
uniform vec3 uVisualSunDir;
uniform float uNightBlend;

varying vec2 vOrigXZ;
varying float vViewZ;
varying vec3 vWorldPos;
varying vec4 vWaveMacro;
varying float vWaveCurvature;

const vec3 SIG = vec3(0.30, 0.085, 0.10);

vec3 toLin(vec3 c) {
  return pow(max(c, 0.0), vec3(2.2));
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 skyMap(vec3 d, float lod) {
  if (uHasField > 0.5) {
    float y = max(d.y, 0.0);
    vec2 uv = vec2(atan(d.x, -d.z) / 6.2831853 + 0.5, sqrt(y));
    return textureLod(uTSky, uv, lod).rgb;
  }
  float sy = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 h = toLin(uColorHorizon);
  vec3 m = toLin(uColorSkyMid);
  vec3 z = toLin(uColorSkyZenith);
  return mix(mix(h, m, smoothstep(0.12, 0.55, sy)), z, smoothstep(0.55, 1.0, sy));
}

float foamTex(vec2 p, float k, float lod) {
  if (uHasField > 0.5) {
    float a = textureLod(uTN, p * 0.31 + uTime * vec2(0.006, -0.004), lod).y;
    float b = textureLod(uTN, p * 0.83 - uTime * vec2(0.010, 0.006), lod + 1.4).y;
    float c = textureLod(uTN, p * 0.055, 0.0).x;
    return smoothstep(1.0 - k, 1.25 - k * 0.75, (a * 0.62 + b * 0.50) * (0.6 + 0.8 * c) + k * 0.15);
  }
  float f = 0.5 + 0.35 * sin(p.x * 1.4 + uTime) * cos(p.y * 1.7 - uTime * 0.8);
  return smoothstep(1.0 - k, 1.25 - k * 0.75, f + k * 0.15);
}

vec3 waterFogUnder(vec3 rd, float depth) {
  float up = rd.y * 0.5 + 0.5;
  vec3 dayFog = mix(vec3(0.0012, 0.0075, 0.0125), vec3(0.0065, 0.048, 0.056), smoothstep(0.20, 0.64, up));
  vec3 nightFog = mix(vec3(0.0005, 0.0032, 0.0075), vec3(0.0025, 0.018, 0.032), smoothstep(0.20, 0.64, up));
  vec3 c = mix(dayFog, nightFog, uNightBlend);
  vec3 sunW = normalize(mix(uVisualSunDir, vec3(uVisualSunDir.x, max(uVisualSunDir.y, 0.45), uVisualSunDir.z), 0.5));
  float g = max(dot(rd, sunW), 0.0);
  c += mix(vec3(0.018, 0.058, 0.052), vec3(0.006, 0.024, 0.040), uNightBlend) * pow(g, 4.0);
  c += mix(vec3(0.075, 0.125, 0.085), vec3(0.018, 0.048, 0.078), uNightBlend) * pow(g, 20.0);
  return c * exp(-max(depth, 0.0) * vec3(0.16, 0.075, 0.07)) * mix(1.0, 1.35, uOpeningArt);
}

void main() {
  float dist = max(-vViewZ, 0.05);
  float worldDistance = length(vOrigXZ - cameraPosition.xz);
  float detail = 1.0 - smoothstep(200.0, 360.0, worldDistance);

  float h = vWaveMacro.x;
  vec2 gradient = vWaveMacro.yz;
  float verticalVelocity = vWaveMacro.w;
  float curvature = vWaveCurvature;

  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  vec3 rd = -viewDir;
  vec3 sunDir = normalize(uSunDir);
  vec3 specDir = normalize(uVisualSunDir);
  vec2 sunAz = normalize(specDir.xz + vec2(1e-5));
  vec2 viewAz = normalize(vOrigXZ - cameraPosition.xz + vec2(1e-5));

  // Combine waveSurfaceState macro normal + OceanField tA.yz + dual-rotated tB.yz
  vec2 totalSlope = gradient;
  float detA = 1.0;
  float gust = 1.0;
  float rippleFade = 1.0 - smoothstep(uRippleFadeStart, uRippleFadeEnd, dist);
  float rough = clamp(0.03 + 0.055 * log2(1.0 + dist * 0.25) * 0.85, 0.03, 0.36);

  if (uHasField > 0.5) {
    float px = dist * max(uPixelScale, 0.0008);
    float la = log2(max(px * 256.0 / 46.0, 1e-3));
    float lb = log2(max(px * 256.0 / 5.7 * 2.2, 1e-3));
    vec4 a = textureLod(uTA, vOrigXZ / 46.0, max(la, 0.0));
    vec4 b = textureLod(uTB, vOrigXZ / 5.7, max(lb, 0.0));
    vec4 b2 = textureLod(uTB, mat2(0.8, 0.6, -0.6, 0.8) * vOrigXZ / (5.7 * 2.63) + uTime * 0.01, max(lb - 1.3, 0.0));
    gust = mix(mix(0.55, 0.85, uOpeningArt), 1.35, smoothstep(0.35, 0.65, textureLod(uTN, vOrigXZ * 0.0075 + uTime * 0.004, 1.0).x));
    detA = a.w;
    float capAmp = clamp(uRippleStrength * 9.5, 0.35, 0.85);
    totalSlope += (a.yz * 0.32 * detail + (b.yz + b2.yz * 0.7) * capAmp * gust * rippleFade * detail);
  } else {
    vec2 windDir = normalize(vec2(0.94, 0.34));
    vec2 crossWind = vec2(-windDir.y, windDir.x);
    vec2 rippleSlope =
      windDir * cos(dot(vOrigXZ, windDir) * 2.15 + uTime * 2.5) * 0.62 +
      crossWind * cos(dot(vOrigXZ, crossWind) * 3.45 - uTime * 3.2) * 0.38;
    totalSlope += rippleSlope * uRippleStrength * rippleFade * detail;
  }

  vec3 N = normalize(vec3(-totalSlope.x, 1.0, -totalSlope.y));

  // Concentric landing ring normal perturbation
  float ringBand = 0.0;
  if (uLandingRing.w > 0.001) {
    vec2 ringDelta = vOrigXZ - uLandingRing.xy;
    float dRing = length(ringDelta);
    float dr = dRing - uLandingRing.z;
    float env = exp(-dr * dr * 0.81); // exp(-((d-r)*0.9)^2)
    float ringWave = uLandingRing.w * sin(dr * 7.0) * env;
    vec2 ringDir = ringDelta / max(dRing, 1e-4);
    N = normalize(N + vec3(ringDir.x * ringWave, 0.0, ringDir.y * ringWave));
    ringBand = uLandingRing.w * env * (0.55 + 0.45 * max(sin(dr * 7.0), 0.0));
  }

  // --------------------------------------------------- UNDERWATER UNDERSIDE --
  if (!gl_FrontFacing) {
    vec3 Nu = dot(rd, N) > 0.0 ? -N : N;
    Nu = normalize(vec3(Nu.x * 1.2, Nu.y, Nu.z * 1.2));
    vec3 T = refract(rd, Nu, 1.333);
    if (T.y < 0.02) T = vec3(0.0);

    float dep = max(-vWorldPos.y + 0.6, 0.25);
    vec3 fog = waterFogUnder(rd, dep);
    float F_u = 1.0;
    vec3 sk = vec3(0.0);
    if (dot(T, T) > 0.01) {
      float st = max(dot(T, Nu), 0.0);
      F_u = 0.02 + 0.98 * pow(1.0 - st, 5.0);
      sk = skyMap(T, 1.4);
      vec3 sunDiscCol = mix(vec3(3.2, 2.1, 1.05), vec3(0.55, 0.85, 1.25), uNightBlend);
      sk += sunDiscCol * 4.5 * pow(max(dot(T, specDir), 0.0), 180.0);
    }

    vec3 Ru = reflect(rd, Nu);
    vec3 rc = waterFogUnder(normalize(vec3(Ru.x, max(Ru.y, -0.9) * 0.3 + 0.12, Ru.z)), dep * 0.5) * 1.45;
    if (uHasField > 0.5) {
      float cauGlint = textureLod(uTCau, vOrigXZ / 5.7 * 0.8 + Nu.xz * 0.25, 1.5).x;
      rc += mix(vec3(0.012, 0.048, 0.044), vec3(0.008, 0.036, 0.042), uNightBlend) * max(cauGlint - 0.55, 0.0) * 1.35;
    }

    vec3 underCol = mix(sk * vec3(0.95, 1.45, 1.38) + vec3(0.005, 0.028, 0.030), rc, F_u);
    underCol += vec3(0.035, 0.10, 0.088) * pow(1.0 - abs(Nu.y), 1.0) * 0.3;
    vec3 tr = exp(-SIG * min(dist, 55.0) * 0.28 - min(dist, 55.0) * 0.012);
    vec3 finalUnder = underCol * tr + fog * (1.0 - tr);
    gl_FragColor = vec4(max(finalUnder, 0.0), 1.0);
    return;
  }

  // ------------------------------------------------------- ABOVE-WATER HDR ---
  vec3 physicalNormal = normalize(vec3(-gradient.x, 1.0, -gradient.y));
  float physicalSlope = length(gradient);
  float vH = h / max(uMaxAmp, 0.001);

  float sunFace = clamp(dot(physicalNormal, sunDir) * 0.5 + 0.5, 0.0, 1.0);
  float sunSlope = -dot(gradient, sunAz);
  float faceLight = clamp(0.10 + sunFace * 0.30 + sunSlope * uSunSlopeLight + physicalSlope * 0.16 + vH * 0.10, 0.0, 1.0);

  vec3 deepLin = toLin(uColorDeep);
  vec3 midLin = toLin(uColorMid);
  vec3 crestLin = toLin(uColorCrest);
  vec3 foamLin = toLin(uColorFoam);
  vec3 sparkleLin = toLin(uColorSparkle);

  // Beer-Lambert near-water body + directional relief + faint caustic shimmer
  vec3 body = mix(deepLin, midLin, faceLight);
  float lee = smoothstep(0.03, 0.24, -sunSlope);
  body *= 1.0 - lee * 0.24;
  float trough = 1.0 - smoothstep(-0.42, -0.04, vH);
  body *= 1.0 - trough * 0.24;
  float crestShoulder = smoothstep(0.02, 0.38, vH) * smoothstep(0.08, 0.24, physicalSlope);
  body = mix(body, crestLin * 0.72, crestShoulder * 0.34);

  vec3 beerBody = exp(-SIG * (1.8 - clamp(vH, -0.6, 0.8) * 1.1));
  body *= mix(vec3(1.0), beerBody * 1.55, 0.42);

  if (uHasField > 0.5 && dist < 110.0) {
    float cA = textureLod(uTCau, vOrigXZ / 5.7, 1.8).x;
    float cB = textureLod(uTCau, mat2(0.8, 0.6, -0.6, 0.8) * vOrigXZ / (5.7 * 1.73) + 0.37, 2.0).x;
    float cau = pow(max(cA * 0.55 + cB * 0.55, 0.0), 1.5);
    float nearFade = 1.0 - smoothstep(25.0, 110.0, dist);
    vec3 cauTint = mix(vec3(0.018, 0.062, 0.054), vec3(0.008, 0.034, 0.040), uNightBlend);
    body += cauTint * max(cau - 0.75, 0.0) * nearFade * (0.55 + 0.45 * sunFace);
  }

  // Schlick Fresnel + roughness-prefiltered tSky reflection
  float nv = max(dot(N, viewDir), 0.02);
  nv = mix(nv, max(nv, 0.12), clamp(dist / 200.0, 0.0, 1.0));
  float F = clamp(0.02 + 0.98 * pow(1.0 - nv, 5.0) * (1.0 - rough * 0.85), 0.02, max(uFresnelMax, 0.88));

  vec3 R = reflect(rd, N);
  R.y = abs(R.y) + 0.01;
  R = normalize(R);
  float skyLod = clamp(log2(1.0 + rough * 28.0), 0.0, 6.0);
  vec3 refl = skyMap(R, skyLod);

  // Dual-lobe solar / lunar specular path (no cartoon '+' stickers)
  float specAlign = max(dot(R, specDir), 0.0);
  float pwCore = mix(2200.0, 110.0, smoothstep(0.03, 0.36, rough));
  float pwSheen = mix(140.0, 20.0, smoothstep(0.03, 0.36, rough));
  vec3 sunSpecCol = mix(
    mix(vec3(2.1, 1.45, 0.78), vec3(3.4, 1.85, 0.72), uOpeningArt),
    vec3(0.42, 0.72, 1.08),
    uNightBlend
  );
  float pathAniso = mix(0.25, 1.25, smoothstep(0.15, 0.88, dot(viewAz, sunAz)));
  refl += sunSpecCol * (pwCore * 0.010 * pow(specAlign, pwCore) + 0.22 * pow(specAlign, pwSheen) * pathAniso)
        * mix(0.65, 1.35, uOpeningArt * (1.0 - uNightBlend))
        * clamp(uGlintStrength * 0.6, 0.5, 1.4);

  // Wave-crest SSS (emerald-turquoise in day, bioluminescent teal at night)
  float crestElev = smoothstep(-0.04, 0.65, vH);
  vec3 hs = normalize(vec3(specDir.x, 0.0, specDir.z) + vec3(1e-5));
  float sssForward = pow(max(dot(rd, hs), 0.0), 3.0);
  float sss = sssForward * clamp(1.0 - N.y + 0.18, 0.0, 1.0) * (0.22 + crestElev) * pow(max(1.0 - F, 0.0), 2.0);
  vec3 sssDay = mix(vec3(0.016, 0.095, 0.088), vec3(0.095, 0.22, 0.13), uOpeningArt);
  vec3 sssNight = vec3(0.018, 0.16, 0.18);
  body += sss * mix(sssDay, sssNight, uNightBlend);
  body += mix(vec3(0.006, 0.022, 0.024), vec3(0.004, 0.018, 0.026), uNightBlend) * crestElev;

  vec3 col = mix(body, refl, F);

  // 3-tier Worley lace foam: whitecaps (Jacobian + crest) + landing ring
  float crest = smoothstep(uWhitecapHeight, uWhitecapHeight + 0.68, h);
  float steep = smoothstep(uWhitecapSlope, uWhitecapSlope + 0.1, physicalSlope);
  float rising = smoothstep(uWhitecapRise, uWhitecapRise + 0.64, verticalVelocity);
  float convex = smoothstep(uWhitecapCurvature, uWhitecapCurvature + 0.05, -curvature);
  float physCap = crest * steep * rising * convex;
  float jacFold = uHasField > 0.5 ? smoothstep(0.66, 0.22, detA) * smoothstep(-0.1, 0.45, vH) : 0.0;

  float foamMidBand = smoothstep(30.0, 60.0, dist) * (1.0 - smoothstep(190.0, 390.0, dist));
  float macroBreak = 1.0;
  if (uHasField > 0.5) {
    float patchN = textureLod(uTN, vOrigXZ * 0.018 + uTime * 0.003, 1.0).x;
    macroBreak = mix(1.0, smoothstep(0.32, 0.72, patchN), foamMidBand * max(uFoamBreakup, 0.4));
  } else {
    float cellN = hash12(floor(vOrigXZ / max(uFoamCellSize, 1.0)));
    macroBreak = mix(1.0, smoothstep(0.35, 0.75, cellN), foamMidBand * max(uFoamBreakup, 0.4));
  }

  float whitecapAmt = clamp((physCap * 1.15 + jacFold * 0.68) * uFoamStrength * macroBreak * (1.0 + uOpeningArt * 0.1), 0.0, 1.0);
  whitecapAmt *= 1.0 - smoothstep(190.0, 390.0, dist);

  float kFoam = clamp(whitecapAmt * 0.92 + ringBand * 0.85, 0.0, 1.0);
  float foamLod = clamp(log2(max(dist * 0.0011 * 1024.0 * 0.85, 1.0)), 0.0, 6.0);
  float ft = kFoam > 0.01 ? foamTex(vOrigXZ * 2.6, kFoam, foamLod) * smoothstep(0.0, 0.22, kFoam) : 0.0;
  ft *= mix(1.0, 0.6, smoothstep(20.0, 160.0, dist));

  vec3 sunLitFoam = mix(vec3(0.95, 0.92, 0.86) * (0.45 + 0.55 * max(dot(N, sunDir), 0.0)), vec3(0.28, 0.46, 0.58), uNightBlend);
  vec3 foamColor = mix(foamLin * sunLitFoam, vec3(0.14, 0.88, 0.82), uNightBlend * 0.55);
  col = mix(col, foamColor, clamp(ft * 0.88, 0.0, 0.92));
  col += vec3(0.06, 0.52, 0.48) * (ft * uNightBlend * 0.42);

  // Organic hull/buoy contact collar (UNFLIPPED uDepthTex — NO square blocks!)
  if (dist < uRingMaxDist) {
    vec2 suv = gl_FragCoord.xy / uResolution;
    float solidDepth = texture2D(uDepthTex, suv).x;
    float solidViewZ = perspectiveDepthToViewZ(solidDepth, uCameraNear, uCameraFar) - uRingBias;
    float gap = vViewZ - solidViewZ;
    if (gap > 0.0 && gap < uRingContact) {
      col *= uRingContactShade;
    } else if (gap > 0.0 && gap < uFoamRingWidth + uFoamRingOuter) {
      float edgeT = clamp((gap - uRingContact) / max(uFoamRingWidth + uFoamRingOuter - uRingContact, 1e-3), 0.0, 1.0);
      float organicK = clamp((1.0 - edgeT) * (1.05 - uFoamRingBreak * 0.35), 0.0, 1.0);
      float organicLace = foamTex(vOrigXZ * 2.4 + vec2(uTime * 0.15, -uTime * 0.11), organicK, 0.0);
      float collarMask = smoothstep(0.18, 0.72, organicLace) * (1.0 - smoothstep(0.55, 1.0, edgeT));
      if (collarMask > 0.01) {
        vec3 hullFoam = mix(foamColor, vec3(0.16, 0.96, 0.88), uNightBlend * 0.65);
        col = mix(col, hullFoam, clamp(collarMask * 0.92, 0.0, 0.92));
        col += vec3(0.08, 0.62, 0.58) * (collarMask * uNightBlend * 0.45);
      }
    }
  }

  // Distance horizon haze matching tSky horizon seamlessly
  float fog = smoothstep(uFogStart, uFogFar, dist);
  vec3 horizonSample = skyMap(normalize(vec3(rd.x, 0.016, rd.z)), 2.2);
  col = mix(col, horizonSample, fog * 0.92);

  // Subtle close glint boost in sun lane without hard star stickers
  col += sparkleLin * (pwCore * 0.002 * pow(specAlign, pwCore * 0.65)) * pathAniso * F * 0.15;

  gl_FragColor = vec4(max(col, 0.0), 1.0);
}
`;

// ------------------------------------------------------------------ class ----

export class Ocean {
  readonly object: THREE.Object3D;
  readonly uniforms: Record<string, THREE.IUniform>;

  private readonly mesh: THREE.Mesh;
  private readonly fallbackTex: THREE.DataTexture;

  private readonly dayDeep = new THREE.Color().setHex(PALETTE.waterDeep, THREE.NoColorSpace);
  private readonly dayMid = new THREE.Color().setHex(PALETTE.waterMid, THREE.NoColorSpace).lerp(
    new THREE.Color().setHex(PALETTE.waterDeep, THREE.NoColorSpace),
    0.4,
  );
  private readonly dayCrest = new THREE.Color().setHex(PALETTE.waterCrest, THREE.NoColorSpace).lerp(
    new THREE.Color().setHex(PALETTE.waterMid, THREE.NoColorSpace),
    0.65,
  );
  private readonly dayFoam = new THREE.Color().setHex(PALETTE.foam, THREE.NoColorSpace);
  private readonly daySparkle = new THREE.Color().setHex(PALETTE.sparkle, THREE.NoColorSpace);
  private readonly dayHorizon = new THREE.Color().setHex(PALETTE.skyHorizon, THREE.NoColorSpace);
  private readonly daySkyMid = new THREE.Color().setHex(PALETTE.skyMid, THREE.NoColorSpace);
  private readonly daySkyZenith = new THREE.Color().setHex(PALETTE.skyZenith, THREE.NoColorSpace);
  private readonly daySunWarm = new THREE.Color(1.0, 0.88, 0.62);
  private readonly daySunDir = new THREE.Vector3(PALETTE.sunDir[0], PALETTE.sunDir[1], PALETTE.sunDir[2]).normalize();
  private readonly dayVisualSunDir = VISIBLE_SUN_DIR.clone();

  private readonly nightDeep = new THREE.Color().setHex(NIGHT_PALETTE.waterDeep, THREE.NoColorSpace);
  private readonly nightMid = new THREE.Color().setHex(NIGHT_PALETTE.waterMid, THREE.NoColorSpace);
  private readonly nightCrest = new THREE.Color().setHex(NIGHT_PALETTE.waterCrest, THREE.NoColorSpace);
  private readonly nightFoam = new THREE.Color().setHex(NIGHT_PALETTE.foam, THREE.NoColorSpace);
  private readonly nightSparkle = new THREE.Color().setHex(NIGHT_PALETTE.sparkle, THREE.NoColorSpace);
  private readonly nightHorizon = new THREE.Color().setHex(NIGHT_PALETTE.skyHorizon, THREE.NoColorSpace);
  private readonly nightSkyMid = new THREE.Color().setHex(NIGHT_PALETTE.skyMid, THREE.NoColorSpace);
  private readonly nightSkyZenith = new THREE.Color().setHex(NIGHT_PALETTE.skyZenith, THREE.NoColorSpace);
  private readonly nightSunWarm = new THREE.Color().setHex(NIGHT_PALETTE.sunWarm, THREE.NoColorSpace);
  private readonly nightSunDir = new THREE.Vector3(
    NIGHT_PALETTE.moonDir[0],
    NIGHT_PALETTE.moonDir[1],
    NIGHT_PALETTE.moonDir[2],
  ).normalize();

  private currentTime = 0;
  private ringX = 0;
  private ringZ = 0;
  private ringStartTime = -100;
  private ringStrength = 0;
  private denseCells: number;
  private denseCell: number;
  private attachedField: OceanField | null = null;

  constructor(opts: {
    depthTexture: THREE.Texture;
    cameraNear: number;
    cameraFar: number;
    quality?: RenderQualityMode;
    oceanField?: OceanField;
  }) {
    const quality = opts.quality ?? 'auto';
    const performance = quality === 'performance';
    const high = quality === 'high';
    this.denseCells = performance ? 160 : 320;
    this.denseCell = (DENSE_HALF * 2) / this.denseCells;
    const sun = PALETTE.sunDir;
    const deepColor = this.dayDeep.clone();
    const midColor = this.dayMid.clone();
    const crestColor = this.dayCrest.clone();

    this.fallbackTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 128]), 1, 1, THREE.RGBAFormat);
    this.fallbackTex.needsUpdate = true;

    this.uniforms = {
      uTime: { value: 0 },
      uOpeningArt: { value: 0 },
      uSubmersion: { value: 0 },

      uTN: { value: this.fallbackTex },
      uTA: { value: this.fallbackTex },
      uTB: { value: this.fallbackTex },
      uTCau: { value: this.fallbackTex },
      uTSky: { value: this.fallbackTex },
      uHasField: { value: 0 },
      uLandingRing: { value: new THREE.Vector4(0, 0, 0, 0) },

      uDepthTex: { value: opts.depthTexture },
      uResolution: { value: new THREE.Vector2(1, 1) },
      uCameraNear: { value: opts.cameraNear },
      uCameraFar: { value: opts.cameraFar },

      uMaxAmp: { value: MAX_AMPLITUDE },
      uRippleStrength: { value: performance ? 0.045 : high ? 0.078 : 0.065 },
      uRippleFadeStart: { value: 72.0 },
      uRippleFadeEnd: { value: performance ? 145.0 : high ? 240.0 : 205.0 },
      uWhitecapHeight: { value: 0.2 },
      uWhitecapSlope: { value: 0.11 },
      uWhitecapRise: { value: -0.18 },
      uWhitecapCurvature: { value: -0.002 },
      uFoamStrength: { value: performance ? 0.82 : high ? 1.04 : 0.96 },
      uGlintGloss: { value: performance ? 18.0 : high ? 24.0 : 21.0 },
      uGlintStrength: { value: performance ? 1.35 : high ? 2.0 : 1.7 },
      uSparkleDensity: { value: performance ? 0.07 : high ? 0.18 : 0.13 },
      uSparkleTwinkle: { value: 0.55 },
      uGlintPathAniso: { value: performance ? 1.6 : high ? 2.0 : 1.8 },
      uGlintCoreR: { value: performance ? 0.1 : high ? 0.08 : 0.09 },
      uGlintHaloR: { value: performance ? 0.24 : high ? 0.2 : 0.22 },
      uGlintHaloAmp: { value: performance ? 0.3 : high ? 0.5 : 0.4 },
      uGlintMaxMix: { value: performance ? 0.62 : high ? 0.95 : 0.8 },
      uGlintHaloAmp2: { value: performance ? 0.08 : high ? 0.2 : 0.14 },
      uGlintSpikeLen: { value: 0.3 },
      uGlintSpikeAmp: { value: 0.9 },
      uPixelScale: { value: 0.0013 },
      uFoamBreakup: { value: performance ? 0.4 : high ? 0.65 : 0.5 },
      uFoamCellSize: { value: 3.5 },
      uFresnelStrength: { value: 0.45 },
      uFresnelMax: { value: 0.88 },
      uSunSlopeLight: { value: 1.5 },

      uFoamRingWidth: { value: 1.6 },
      uFoamRingOuter: { value: 0.9 },
      uFoamRingBreak: { value: 0.4 },
      uRingChunk: { value: 0.9 },
      uRingBias: { value: 0.03 },
      uFoamRingFps: { value: 5.0 },
      uRingContact: { value: 0.35 },
      uRingContactShade: { value: 0.72 },
      uRingMaxDist: { value: 150.0 },

      uFogStart: { value: 300.0 },
      uFogFar: { value: 2800.0 },

      uColorDeep: { value: deepColor },
      uColorMid: { value: midColor },
      uColorCrest: { value: crestColor },
      uColorFoam: { value: this.dayFoam.clone() },
      uColorSparkle: { value: this.daySparkle.clone() },
      uColorHorizon: { value: this.dayHorizon.clone() },
      uColorSkyMid: { value: this.daySkyMid.clone() },
      uColorSkyZenith: { value: this.daySkyZenith.clone() },
      uColorSunWarm: { value: this.daySunWarm.clone() },
      uSunDir: { value: new THREE.Vector3(sun[0], sun[1], sun[2]).normalize() },
      uVisualSunDir: { value: this.dayVisualSunDir.clone() },
      uNightBlend: { value: 0.0 },
    };

    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERT,
      fragmentShader: FRAG,
      defines: {
        OCEAN_FINE_DETAIL: performance ? 0 : 1,
        OCEAN_GLINT_MICRO: high ? 1 : 0,
      },
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true,
      toneMapped: false,
    });

    this.mesh = new THREE.Mesh(buildOceanGeometry(this.denseCells), material);
    this.mesh.name = 'ocean';
    this.mesh.frustumCulled = false;
    this.object = this.mesh;

    if (opts.oceanField) {
      this.attachOceanField(opts.oceanField);
    }
  }

  attachOceanField(field: OceanField): void {
    this.attachedField = field;
    this.uniforms.uTN.value = field.textures.tN;
    this.uniforms.uTA.value = field.textures.tA;
    this.uniforms.uTB.value = field.textures.tB;
    this.uniforms.uTCau.value = field.textures.tCau;
    this.uniforms.uTSky.value = field.textures.tSky;
    this.uniforms.uHasField.value = 1;
    setToonOceanField(field);
  }

  triggerLandingRing(x: number, z: number, strength: number): void {
    this.ringX = x;
    this.ringZ = z;
    this.ringStartTime = this.currentTime;
    this.ringStrength = Math.max(0, Math.min(2.0, strength));
    (this.uniforms.uLandingRing.value as THREE.Vector4).set(
      this.ringX,
      this.ringZ,
      0,
      this.ringStrength * 0.55,
    );
  }

  setSubmersion(depth01: number): void {
    this.uniforms.uSubmersion.value = Math.max(0, Math.min(1, depth01));
  }

  update(t: number, camPos: THREE.Vector3): void {
    this.currentTime = t;
    this.uniforms.uTime.value = t;
    setToonTime(t);

    if (this.attachedField?.isSoftwareGl && this.denseCells > 160) {
      this.denseCells = 160;
      this.denseCell = (DENSE_HALF * 2) / this.denseCells;
      const nextGeo = buildOceanGeometry(this.denseCells);
      this.mesh.geometry.dispose();
      this.mesh.geometry = nextGeo;
    }

    if (this.ringStrength > 0.001 && t >= this.ringStartTime) {
      const age = t - this.ringStartTime;
      const amp = this.ringStrength * 0.55 * Math.exp(-age * 0.85);
      if (amp < 0.002) {
        this.ringStrength = 0;
        (this.uniforms.uLandingRing.value as THREE.Vector4).set(this.ringX, this.ringZ, 0, 0);
      } else {
        (this.uniforms.uLandingRing.value as THREE.Vector4).set(this.ringX, this.ringZ, age * 2.4, amp);
      }
    } else if (t < this.ringStartTime) {
      this.ringStrength = 0;
      (this.uniforms.uLandingRing.value as THREE.Vector4).set(0, 0, 0, 0);
    }

    const sx = Math.round(camPos.x / this.denseCell) * this.denseCell;
    const sz = Math.round(camPos.z / this.denseCell) * this.denseCell;
    this.mesh.position.set(sx, 0, sz);
  }

  setResolution(deviceW: number, deviceH: number, fovYDegrees?: number): void {
    (this.uniforms.uResolution.value as THREE.Vector2).set(deviceW, deviceH);
    if (fovYDegrees && deviceH > 0) {
      this.uniforms.uPixelScale.value =
        (2 * Math.tan((fovYDegrees * Math.PI) / 360)) / deviceH;
    }
  }

  setTimeOfDay(tod: TimeOfDay, blend?: number): void {
    const b = blend !== undefined ? blend : tod === 'night' ? 1.0 : 0.0;
    const clamped = Math.max(0, Math.min(1, b));

    (this.uniforms.uNightBlend.value as number) = clamped;
    (this.uniforms.uColorDeep.value as THREE.Color).lerpColors(this.dayDeep, this.nightDeep, clamped);
    (this.uniforms.uColorMid.value as THREE.Color).lerpColors(this.dayMid, this.nightMid, clamped);
    (this.uniforms.uColorCrest.value as THREE.Color).lerpColors(this.dayCrest, this.nightCrest, clamped);
    (this.uniforms.uColorFoam.value as THREE.Color).lerpColors(this.dayFoam, this.nightFoam, clamped);
    (this.uniforms.uColorSparkle.value as THREE.Color).lerpColors(this.daySparkle, this.nightSparkle, clamped);
    (this.uniforms.uColorHorizon.value as THREE.Color).lerpColors(this.dayHorizon, this.nightHorizon, clamped);
    (this.uniforms.uColorSkyMid.value as THREE.Color).lerpColors(this.daySkyMid, this.nightSkyMid, clamped);
    (this.uniforms.uColorSkyZenith.value as THREE.Color).lerpColors(this.daySkyZenith, this.nightSkyZenith, clamped);
    (this.uniforms.uColorSunWarm.value as THREE.Color).lerpColors(this.daySunWarm, this.nightSunWarm, clamped);
    (this.uniforms.uSunDir.value as THREE.Vector3).lerpVectors(this.daySunDir, this.nightSunDir, clamped).normalize();
    (this.uniforms.uVisualSunDir.value as THREE.Vector3).lerpVectors(this.dayVisualSunDir, this.nightSunDir, clamped).normalize();

    setToonTimeOfDay(tod, clamped);
    setLighthouseTimeOfDay(tod, clamped);
  }

  setOpeningIntensity(value: number): void {
    this.uniforms.uOpeningArt.value = Math.max(0, Math.min(1, value));
  }
}

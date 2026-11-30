/**
 * introProloguePass.ts — 6-Act GLSL ES 3.00 Intro Prologue Pass.
 *
 * Renders on a single oversized clip-space triangle [-1,-1, 3,-1, -1,3] inside
 * PostPipeline with 6 lightweight act-specific RawShaderMaterials (act 0..5).
 * Acts 0..2 skip live 3D scene rendering (`needsLiveScene = false`); Acts 3..5
 * blend progressively into live HDR+graded 3D ocean & racers (`tLive`).
 *
 * Uses analytic pixel-footprint AA (`aaRule`) everywhere (never `fwidth()` in loops)
 * for zero D3D11 ANGLE X3081 warnings and clean SwiftShader execution.
 */
import * as THREE from 'three';

export interface IntroShaderState {
  active: boolean;
  act: number;
  actP: number;
  nextBlend: number;
  enterBlend: number;
  time: number;
  canonicalT: number;
  hold: number;
  slitHold: number;
  liveAlpha: number;
  toneMix: number;
  ptrX: number;
  ptrY: number;
  clickU: number;
  clickV: number;
  clickPulse: number;
  lowSpec: boolean;
  exposure: number;
  halation: number;
  ca: number;
  grain: number;
  beat: [number, number, number, number];
  beatMeta: [number, number, number, number];
}

export interface IntroProloguePass {
  readonly active: boolean;
  readonly needsLiveScene: boolean;
  setState(next: Readonly<IntroShaderState>): void;
  warmAct(renderer: THREE.WebGLRenderer, actIdx: number): void;
  render(
    renderer: THREE.WebGLRenderer,
    liveTex: THREE.Texture | null,
    dst: THREE.WebGLRenderTarget | null,
    width: number,
    height: number,
  ): void;
  dispose(): void;
}

const FULLSCREEN_VERT = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const COMMON_HEADER = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D tLive;
uniform vec2 uRes;
uniform float uTime;
uniform float uCanonicalT;
uniform float uActP;
uniform float uNextBlend;
uniform float uEnterBlend;
uniform float uHold;
uniform float uSlitHold;
uniform float uLiveAlpha;
uniform float uToneMix;
uniform float uLowSpec;
uniform vec2 uPtr;
uniform vec2 uClickUv;
uniform float uClickPulse;
uniform vec4 uGrade;
uniform vec4 uBeat;
uniform vec4 uBeatMeta;

in vec2 vUv;
layout(location = 0) out vec4 outC;

const float PI = 3.14159265;
const float TAU = 6.28318530;
const float GA = 2.39996323;

vec3 toLin(vec3 c) { return pow(max(c, vec3(0.0)), vec3(2.2)); }
vec3 toSrgb(vec3 c) { return pow(clamp(c, vec3(0.0), vec3(1.0)), vec3(1.0 / 2.2)); }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float ss(float a, float b, float x) { return smoothstep(a, b, x); }
float sm5(float t) {
  t = clamp(t, 0.0, 1.0);
  return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}
float io5(float t) {
  t = clamp(t, 0.0, 1.0);
  float r = 16.0 * t * t * t * t * t;
  if (t >= 0.5) {
    float om = max(0.0, 2.0 - 2.0 * t);
    float om2 = om * om;
    r = 1.0 - om2 * om2 * om * 0.5;
  }
  return r;
}

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}
float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}
float vnoise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash13(i);
  float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash13(i + vec3(1.0, 1.0, 1.0));
  return mix(
    mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
    mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
    f.z
  );
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  mat2 m = mat2(0.8, 0.6, -0.6, 0.8);
  int oct = uLowSpec > 0.5 ? 3 : 4;
  for (int i = 0; i < 4; i++) {
    if (i >= oct) break;
    s += a * vnoise(p);
    p = m * p * 2.03 + vec2(17.1, 31.7);
    a *= 0.5;
  }
  return s;
}
float fbm3(vec3 p) {
  float s = 0.0, a = 0.5;
  int oct = uLowSpec > 0.5 ? 3 : 4;
  for (int i = 0; i < 4; i++) {
    if (i >= oct) break;
    s += a * vnoise3(p);
    p = p * 2.06 + vec3(3.1, 7.3, 5.7);
    a *= 0.52;
  }
  return s;
}
vec2 rot2(vec2 p, float a) {
  float c = cos(a), s = sin(a);
  return mat2(c, -s, s, c) * p;
}
float sq(float x) { return x * x; }
float aaRule(float d, float g, float w) {
  float gg = max(g, 1e-4);
  float wp = w / gg;
  float lw = max(wp, 1.0);
  return clamp(lw * 0.5 + 0.5 - d / gg, 0.0, 1.0) * min(1.0, max(wp, 0.16) / lw);
}

vec3 agx(vec3 v) {
  const mat3 M = mat3(
    0.842479062253094, 0.0423282422610123, 0.0423756549057051,
    0.0784335999999992, 0.878468636469772, 0.0784336,
    0.0792237451477643, 0.0791661274605434, 0.879142973793104
  );
  v = M * max(v, vec3(0.0));
  v = clamp(log2(max(v, vec3(1e-10))), -12.47393, 4.026069);
  v = (v + 12.47393) / (4.026069 + 12.47393);
  vec3 x2 = v * v, x4 = x2 * x2;
  v = 15.5 * x4 * x2 - 40.14 * x4 * v + 31.96 * x4 - 6.868 * x2 * v + 0.4298 * x2 + 0.1191 * v - 0.00232;
  const mat3 I = mat3(
    1.19687900512017, -0.0528968517574562, -0.0529716355144438,
    -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
    -0.0990297440797205, -0.0989611768448433, 1.15107367264116
  );
  return pow(max(I * v, vec3(0.0)), vec3(2.2));
}
vec3 aces(vec3 x) {
  x = max(x, vec3(0.0));
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
vec3 toneMapBlend(vec3 x, float agxMix) {
  if (agxMix <= 0.002) return aces(x);
  if (agxMix >= 0.998) return agx(x);
  return mix(aces(x), agx(x), agxMix);
}

vec3 sampleLive(vec2 uv) {
  return toLin(clamp(texture(tLive, clamp(uv, 0.001, 0.999)).rgb, 0.0, 1.0));
}

vec3 driverHue(float idx) {
  float m = mod(floor(idx), 6.0);
  if (m < 0.5) return vec3(0.18, 0.89, 0.88); // GLM #2de4e0
  if (m < 1.5) return vec3(0.34, 0.84, 1.00); // ChatGPT #57d6ff
  if (m < 2.5) return vec3(1.00, 0.62, 0.23); // Gemini #ff9d3b
  if (m < 3.5) return vec3(1.00, 0.30, 0.45); // Kimi #ff4b72
  if (m < 4.5) return vec3(0.83, 0.65, 1.00); // Claude #d4a6ff
  return vec3(0.49, 0.96, 0.26);              // DeepSeek #7ef542
}
`;

// ACT 0: 2026 SOTA Benchmark Press Conference Rig (cold grid, wavefronts, glitch ticks, click wave)
const ACT0_BODY = /* glsl */ `
vec3 evalAct(vec2 uv, float p, float asp) {
  float holdCalm = mix(1.0, 0.40, clamp(uHold, 0.0, 1.0));
  float rScale = min(asp, 1.0);
  vec2 q = (uv - 0.5) * vec2(asp, 1.0) / max(rScale, 0.62);
  vec2 ptrQ = (uPtr - 0.5) * vec2(asp, 1.0) / max(rScale, 0.62);
  float ptrDist = length(q - ptrQ);
  float calmPocket = exp(-ptrDist * ptrDist * 4.5);

  vec2 cq = (uv - uClickUv) * vec2(asp, 1.0);
  float cr = length(cq);
  float waveR = 0.72 * (1.0 - uClickPulse);
  float clickRing = uClickPulse * exp(-sq((cr - waveR) * 18.0));

  vec3 col = mix(vec3(0.010, 0.018, 0.038), vec3(0.022, 0.042, 0.082), clamp(1.0 - uv.y * 0.85, 0.0, 1.0));

  vec2 gridScale = asp < 0.85 ? vec2(8.0, 12.0) : vec2(14.0, 8.0);
  vec2 gp = uv * gridScale;
  vec2 gd = abs(fract(gp) - 0.5);
  vec2 gPx = gridScale / max(uRes, vec2(1.0));
  float majorGrid = max(aaRule(0.5 - gd.x, gPx.x, 0.011), aaRule(0.5 - gd.y, gPx.y, 0.011));
  vec2 gdSub = abs(fract(gp * 4.0) - 0.5);
  float minorGrid = max(aaRule(0.5 - gdSub.x, gPx.x * 4.0, 0.018), aaRule(0.5 - gdSub.y, gPx.y * 4.0, 0.018));

  float tAtt = uTime * (0.62 * holdCalm);
  float nA = vnoise(q * 2.4 + 0.13);
  float nB = vnoise(q * 5.6 + vec2(0.5, 0.2));
  float fa = fract(tAtt * 0.24 - dot(q, vec2(0.55, -0.35)) - nA * 0.45);
  float fb = fract(tAtt * 0.41 + dot(q, vec2(0.42, 0.62)) + nB * 0.55);
  float att = ss(0.0, 0.04, fa) * exp(-fa * 4.6) * 0.95 + ss(0.0, 0.06, fb) * exp(-fb * 4.4) * 0.70;
  att *= (1.0 - 0.70 * calmPocket);

  float beatPulse = clamp(uBeat.x, 0.0, 1.0);
  float beatStep = floor(uBeat.y + 0.5);
  float beatPhase = clamp(uBeatMeta.x, 0.0, 1.0);
  float beatAcc = clamp(uBeatMeta.z, 0.0, 1.0);

  // SOTA Slide radial HUD gauge behind typography
  float radR = length(q);
  float ringD = abs(radR - 0.34);
  float gaugePx = 1.0 / max(uRes.y * rScale, 1.0);
  float gaugeArc = aaRule(ringD, gaugePx, 0.0028);
  float gaugeAng = fract((atan(q.y, q.x) / TAU) + 0.25);
  float tickMark = step(0.84, fract(gaugeAng * 36.0)) * ss(0.305, 0.312, radR) * (1.0 - ss(0.326, 0.332, radR));
  float serverBusyGlitch = ss(0.58, 0.96, p) * beatPulse * step(0.76, hash21(vec2(floor(uv.y * 28.0), beatStep)));

  vec2 pxGrid = asp < 0.85 ? vec2(18.0, 32.0) : vec2(32.0, 18.0);
  vec2 pCell = floor(uv * pxGrid);
  float pHash = hash21(pCell + beatStep * 0.173);
  float pDist = length((pCell / pxGrid - 0.5) * vec2(asp, 1.0));
  float pxPulse = ss(0.84 - ss(0.10, 0.88, p) * 0.22, 0.99, pHash) * ss(0.95, 0.18, pDist) * (0.35 + 0.85 * beatPulse) * (1.0 - calmPocket * 0.6);

  float crossNode = aaRule(0.5 - gd.x, gPx.x, 0.020) * aaRule(0.5 - gd.y, gPx.y, 0.020);
  float sweepLine = exp(-abs(uv.y - (1.0 - beatPhase)) * 32.0) * (0.07 + 0.12 * beatPulse) * (1.0 - calmPocket * 0.72);

  vec3 gridTint = mix(vec3(0.16, 0.34, 0.58), vec3(0.42, 0.80, 1.15), clamp(att * 0.75 + beatPulse * 0.28, 0.0, 1.0));
  col += gridTint * majorGrid * (0.14 + 0.30 * att + 0.16 * beatPulse * beatAcc + 0.18 * clickRing);
  col += vec3(0.56, 0.84, 1.16) * crossNode * beatPulse * beatAcc * 0.34;
  col += vec3(0.18, 0.38, 0.68) * sweepLine;
  col += vec3(0.11, 0.22, 0.40) * minorGrid * (0.045 + 0.09 * att) * (1.0 - 0.55 * calmPocket);
  col += vec3(0.24, 0.52, 0.88) * pxPulse * 0.18;

  // SOTA gauge -> turns critical amber-coral when "Server Busy" glitches hit
  vec3 gaugeCol = mix(vec3(0.26, 0.76, 1.05), vec3(1.15, 0.34, 0.44), serverBusyGlitch * 0.85 + ss(0.75, 0.98, p) * 0.45);
  col += gaugeCol * (gaugeArc * 0.24 + tickMark * 0.35) * (0.75 + 0.25 * beatPulse);
  col += vec3(1.05, 0.30, 0.42) * serverBusyGlitch * 0.09;

  // Pointer carves a warm hydro-amber reality pocket
  col += vec3(0.46, 0.32, 0.14) * calmPocket * (0.18 + 0.12 * ss(0.2, 0.9, p));
  col += vec3(0.95, 0.74, 0.38) * clickRing * (0.30 + 0.44 * majorGrid);

  float vig = ss(0.34, 1.10, length((uv - 0.5) * vec2(asp * 0.9, 1.08)));
  col *= 1.0 - 0.46 * vig;
  return col;
}
`;

// ACT 1: Sinking Holographic SOTA Bars up top + 6 Neon Hydro-Wakes on Dark Ocean below
const ACT1_BODY = /* glsl */ `
vec3 evalAct(vec2 uv, float p, float asp) {
  float holdSlow = mix(1.0, 0.38, clamp(uHold, 0.0, 1.0));
  vec2 ptrShift = (uPtr - 0.5) * vec2(0.032, 0.022);
  vec2 q = (uv - 0.5 + ptrShift) * vec2(asp, 1.0);

  // Horizon at y = 0.36 gives upper sky for collapsing SOTA bars, clean mid trough for text/marquee, and lower sea for boat wakes
  float horizon = 0.36 + (uPtr.y - 0.5) * 0.022;
  float skyBand = clamp((uv.y - horizon) / max(1.0 - horizon, 0.01), 0.0, 1.0);
  vec3 skyCol = mix(vec3(0.028, 0.072, 0.145), vec3(0.008, 0.018, 0.048), pow(skyBand, 0.68));

  // Soft pre-dawn horizon gleam & volumetric paddock searchlights
  float horizonGlow = exp(-abs(uv.y - horizon) * 40.0) * (0.48 + 0.28 * ss(0.15, 0.95, p));
  float horizCenter = exp(-sq(q.x * 1.45));
  skyCol += vec3(0.18, 0.58, 0.72) * horizonGlow * (0.35 + 0.65 * horizCenter);
  skyCol += vec3(0.92, 0.64, 0.28) * exp(-abs(uv.y - horizon) * 86.0) * horizCenter * (0.22 + 0.24 * p);

  float flapPulse = clamp(uBeat.z, 0.0, 1.0);
  float sweepA = sin(uTime * 0.38 * holdSlow + p * 1.4) * 0.22 + (uPtr.x - 0.5) * 0.18;
  float sweepB = -sin(uTime * 0.31 * holdSlow + 1.1) * 0.20 + (uPtr.x - 0.5) * 0.12;
  float coneA = exp(-sq((q.x - (uv.y - horizon) * (0.45 + sweepA)) * 3.8)) * smoothstep(horizon - 0.02, horizon + 0.55, uv.y);
  float coneB = exp(-sq((q.x + (uv.y - horizon) * (0.42 + sweepB)) * 4.2)) * smoothstep(horizon - 0.02, horizon + 0.55, uv.y);
  skyCol += vec3(0.12, 0.42, 0.58) * (coneA + coneB * 0.8) * (0.14 + 0.10 * flapPulse);

  // --- Upper Sky Joke: 6 Holographic "99.9% SOTA" Bar Columns glitching & sinking sequentially ---
  float upperMask = ss(0.58, 0.70, uv.y) * (1.0 - ss(0.91, 0.96, uv.y));
  if (upperMask > 0.002) {
    float chartW = asp < 0.85 ? 0.88 : 0.64;
    float barBase = 0.62;
    float uSpan = (uv.x - (0.5 - chartW * 0.5)) / max(chartW, 0.01);
    if (uSpan >= 0.0 && uSpan <= 1.0) {
      float fCol = uSpan * 6.0;
      float barIdx = floor(clamp(fCol, 0.0, 5.999));
      float barX = fract(fCol);

      // Diagonal collapse wave hits bar 0..5 across p = 0.08..0.82
      float killWave = clamp((p - (0.08 + barIdx * 0.105)) / 0.24, 0.0, 1.0);
      float glitchPulse = sin(killWave * PI);
      float jx = (hash21(vec2(floor(uv.y * 42.0), floor(uTime * 14.0) + barIdx)) - 0.5) * 0.22 * glitchPulse;
      float inBar = ss(0.18, 0.23, barX + jx) * (1.0 - ss(0.77, 0.82, barX + jx));

      float fullHeight = 0.25 + 0.025 * hash21(vec2(barIdx, 3.7));
      float curHeight = fullHeight * (1.0 - 0.88 * io5(killWave));
      float relY = uv.y - barBase;
      float barBody = inBar * ss(0.0, 0.012, relY) * (1.0 - ss(curHeight - 0.012, curHeight, relY));
      float capGlow = inBar * exp(-abs(relY - curHeight) * 140.0) * step(0.01, curHeight);

      // Horizontal SOTA 99% hairline grid behind bars
      float chartTicks = exp(-abs(fract(relY * 22.0) - 0.5) * 28.0) * ss(0.0, 0.02, relY) * (1.0 - ss(0.24, 0.28, relY));
      skyCol += vec3(0.18, 0.44, 0.66) * chartTicks * upperMask * 0.08;

      vec3 sotaCol = mix(vec3(0.22, 0.82, 0.98), vec3(1.05, 0.34, 0.28), smoothstep(0.05, 0.45, killWave));
      sotaCol *= mix(1.0, 0.35, smoothstep(0.60, 1.0, killWave));
      skyCol += sotaCol * (barBody * 0.16 + capGlow * 0.26) * upperMask;
    }
  }

  // --- Calm Dark Ocean below horizon + 6 Perspective Neon Hydro-Wakes ---
  float wY = max(horizon - uv.y, 0.0);
  float swellA = vnoise(vec2(q.x * 4.5 + uTime * 0.28 * holdSlow, 2.8 / max(wY + 0.09, 0.09) - uTime * 0.75 * holdSlow));
  float swellB = vnoise(vec2(q.x * 9.5 - uTime * 0.18 * holdSlow, 5.2 / max(wY + 0.10, 0.10) - uTime * 1.15 * holdSlow));
  float ripple = clamp(swellA * 0.65 + swellB * 0.35, 0.0, 1.0);
  vec3 seaCol = mix(vec3(0.007, 0.020, 0.048), vec3(0.024, 0.105, 0.165), ripple * exp(-wY * 3.8));
  float specTrack = exp(-sq(q.x * 3.2)) * exp(-wY * 6.5) * (0.45 + 0.55 * ss(0.42, 0.92, ripple));
  seaCol += vec3(0.24, 0.64, 0.78) * specTrack * 0.28;

  // 6 diverging racing wakes carving cleanly across the dark sea surface
  float focusLane = clamp(p * 5.2, 0.0, 5.0);
  float seaDepth = clamp(wY / max(horizon, 0.01), 0.0, 1.0);
  float persp = 0.26 + 0.92 * seaDepth;
  float wakeFade = ss(0.02, 0.16, seaDepth) * (1.0 - ss(0.86, 1.0, seaDepth));
  if (wakeFade > 0.002) {
    float spreadX = (uv.x - 0.5 + ptrShift.x * 0.6) / persp;
    float wakeTrack = fract(spreadX * 5.2 + 0.5);
    float laneF = clamp(floor(spreadX * 5.2 + 3.0), 0.0, 5.0);
    float inRange = step(-2.65, spreadX * 5.2) * step(spreadX * 5.2, 2.65);

    // Dual V-wake ribbons & travelling bow spray pearl synced to marquee focus
    float vEdge = abs(abs(wakeTrack - 0.5) - (0.04 + 0.22 * seaDepth));
    float wakeLine = exp(-vEdge * mix(55.0, 22.0, seaDepth)) * inRange;
    float bowProgress = fract(p * 2.4 + hash21(vec2(laneF, 9.1)) * 0.65);
    float bowZ = mix(0.85, 0.12, bowProgress);
    float bowPearl = exp(-sq((seaDepth - bowZ) * 9.5)) * exp(-sq((wakeTrack - 0.5) * 14.0)) * inRange;

    float laneFocus = exp(-sq((laneF - focusLane) * 0.95));
    vec3 wHue = driverHue(laneF);
    float boost = mix(0.32, 1.05, laneFocus);
    seaCol += wHue * (wakeLine * 0.34 + bowPearl * 0.58) * boost * wakeFade;
    seaCol += vec3(0.88, 0.96, 1.0) * bowPearl * laneFocus * 0.35 * wakeFade;
  }

  vec3 col = mix(seaCol, skyCol, ss(horizon - 0.006, horizon + 0.006, uv.y));

  // Protected calm dark reading trough across the middle text + marquee band
  float stageQuiet = exp(-sq((uv.y - 0.50) * 4.2)) * exp(-sq((uv.x - 0.50) * 1.35));
  col *= 1.0 - 0.42 * stageQuiet;

  float vig = ss(0.42, 1.18, length((uv - 0.5) * vec2(asp * 0.86, 1.06)));
  col *= 1.0 - 0.42 * vig;

  float clickWave = uClickPulse * exp(-sq((length((uv - uClickUv) * vec2(asp, 1.0)) - 0.65 * (1.0 - uClickPulse)) * 16.0));
  col += vec3(0.45, 0.92, 1.05) * clickWave * 0.42;
  return col;
}
`;

// ACT 2: Supersonic Hydro-Turbine Event Horizon & Tactical Reticle Vortex
const ACT2_BODY = /* glsl */ `
vec3 powerLawStreaks(vec2 p, float streakGain, float driftT) {
  vec3 col = vec3(0.0);
  int tiers = uLowSpec > 0.5 ? 2 : 3;
  vec2 rDir = normalize(p + vec2(1e-4));
  for (int layer = 0; layer < 3; layer++) {
    if (layer >= tiers) break;
    float sc = layer == 0 ? 14.0 : (layer == 1 ? 28.0 : 48.0);
    float thresh = layer == 0 ? 0.50 : (layer == 1 ? 0.40 : 0.32);
    vec2 sp = p * sc + vec2(driftT * (layer == 0 ? 0.08 : 0.04), 0.0);
    vec2 id = floor(sp);
    vec2 gv = fract(sp) - 0.5;
    vec2 h = hash22(id + float(layer) * 41.3);
    if (h.x > thresh) {
      float hMag = hash21(id * 1.9 + float(layer) * 19.7);
      float mag = 0.09 + 1.05 * pow(hMag, 5.0);
      vec2 d = gv - (h - 0.5) * 0.68;
      float along = dot(d, rDir);
      vec2 perp = d - rDir * along;
      float stretch = 1.0 + streakGain * (layer == 0 ? 4.8 : 2.8);
      float r = length(perp + rDir * (along / stretch));
      float core = exp(-r * r * (layer == 0 ? 210.0 : 320.0));
      vec3 tint = mix(vec3(0.32, 0.92, 1.15), vec3(1.18, 0.84, 0.42), fract(h.y * 5.7));
      col += tint * core * mag * (0.75 + 0.25 * sin(uTime * 2.2 + h.x * TAU));
    }
  }
  return col;
}

vec3 evalAct(vec2 uv, float p, float asp) {
  float rScale = min(asp, 1.0);
  float holdSlow = mix(1.0, 0.45, clamp(uHold, 0.0, 1.0));
  vec2 ptrOff = (uPtr - 0.5) * vec2(0.18, 0.13) * ss(0.0, 0.25, p);
  vec2 eye = vec2(0.5) + ptrOff;
  vec2 q = (uv - eye) * vec2(asp, 1.0) / max(rScale, 0.58);
  float r = length(q);
  float ang = atan(q.y, q.x);

  vec2 cq = (uv - uClickUv) * vec2(asp, 1.0) / max(rScale, 0.58);
  float clickRipple = uClickPulse * exp(-sq((length(cq) - 0.72 * (1.0 - uClickPulse)) * 15.0));

  float ringR = mix(0.24, 0.175, sm5(p));
  float lens = clamp((ringR * 1.45) / max(r, ringR * 0.35), 0.0, 2.6);
  float spin = uTime * 0.58 * holdSlow + p * 3.1 + lens * 1.25;
  vec2 warpQ = rot2(q, 0.42 * lens);
  float wAng = atan(warpQ.y, warpQ.x);

  // Deep ocean-cosmos backdrop
  vec3 dir = normalize(vec3(q.x + ptrOff.x * 0.35, q.y + ptrOff.y * 0.35, -0.82 - 0.2 * p));
  float neb = fbm3(dir * 2.8 + vec3(0.0, 0.0, uTime * 0.05));
  vec3 sky = vec3(0.006, 0.015, 0.032) + vec3(0.035, 0.16, 0.24) * ss(0.32, 0.78, neb);
  sky += powerLawStreaks(q * (1.0 + 0.18 * lens), ss(0.05, 0.92, p) * 1.15, uTime * holdSlow);

  // Relativistic turbine accretion + cyan/gold plasma wake
  float dropPulse = clamp(uBeat.w, 0.0, 1.0);
  float doppler = clamp(0.55 + 0.45 * cos(ang + 0.45), 0.12, 1.35);
  float sw1 = fbm(vec2(wAng * 3.5 - spin, r * 14.0 - p * 4.5));
  float sw2 = fbm(vec2(wAng * 6.0 + spin * 1.4, r * 24.0 + uTime * holdSlow));
  float diskEnv = exp(-sq((r - ringR * 1.32) * 8.5)) * (0.55 + 0.75 * sw1);
  float photonRing = exp(-sq((r - ringR * 1.02) * 42.0)) * (1.2 + 0.7 * sw2 + 0.65 * dropPulse);
  float outerSpray = exp(-sq((r - ringR * 1.95) * 5.8)) * (0.4 + 0.6 * sw2);

  vec3 hotCyan = vec3(0.36, 0.96, 1.22);
  vec3 emberGold = vec3(1.38, 0.86, 0.34);
  vec3 diskCol = mix(emberGold, hotCyan, ss(0.35, 0.85, sw1)) * (0.65 + 0.55 * doppler);
  vec3 acc = diskCol * diskEnv * 1.15 + mix(hotCyan, vec3(1.5, 1.35, 1.1), 0.5) * photonRing * 0.95 + vec3(0.18, 0.52, 0.78) * outerSpray * 0.65;

  // Tactical missile-evade reticle ticks around turbine ring
  float retR = ringR * 1.72;
  float retLine = exp(-abs(r - retR) * 180.0) * step(0.86, fract(ang / TAU * 24.0));
  acc += vec3(1.18, 0.38, 0.48) * retLine * (0.28 + 0.68 * dropPulse);

  float holeMask = 1.0 - ss(ringR * 0.84, ringR * 1.02, r);
  vec3 col = mix(sky + acc, vec3(0.002, 0.006, 0.014), holeMask * 0.96);
  col += vec3(0.45, 0.94, 1.15) * clickRipple * 0.55;
  return col;
}
`;

// ACT 3: Tribal Water-Gate Logarithmic Portal Corridor revealing live 3D Ocean + Racers
const ACT3_BODY = /* glsl */ `
vec3 evalAct(vec2 uv, float p, float asp) {
  vec3 liveLin = sampleLive(uv);
  float holdSlow = mix(1.0, 0.38, clamp(uHold, 0.0, 1.0));
  vec2 ptrTilt = (uPtr - 0.5) * vec2(0.20, 0.14);
  vec2 q = (uv - 0.5) * vec2(asp, 1.0);
  vec2 cq = (uv - uClickUv) * vec2(asp, 1.0);
  float cWave = uClickPulse * exp(-abs(length(cq) - 0.58 * (1.0 - uClickPulse)) * 13.0);

  float chimePulse = clamp(uBeat.w, 0.0, 1.0);
  float chimeBias = 1.0 + chimePulse * 0.35;

  vec3 col = mix(vec3(0.008, 0.022, 0.038), vec3(0.018, 0.045, 0.056), ss(0.3, 0.95, p));
  float depthTravel = p * 2.25 + uTime * 0.14 * holdSlow;
  int nPlanes = uLowSpec > 0.5 ? 3 : 5;
  float liveReveal = clamp(uLiveAlpha, 0.0, 1.0) * ss(0.02, 0.78, p);

  for (int i = 0; i < 5; i++) {
    if (i >= nPlanes) break;
    float fi = float(i);
    float fracZ = fract(fi / float(nPlanes) - depthTravel * 0.26);
    float z = 0.36 * exp(fracZ * 2.15);
    float persp = 1.28 / z;
    float converge = 1.0 - 0.16 * ss(0.55, 1.0, p);
    vec2 p2 = (q * converge + ptrTilt * (0.40 / z)) * persp;
    float vib = sin(p2.y * 10.0 + uTime * 2.4 * holdSlow + fi * 1.9) * (0.004 + 0.015 * cWave);
    vec2 gp = vec2(p2.x + vib, p2.y) * vec2(3.4, 2.1);

    vec2 cell = abs(fract(gp - 0.5) - 0.5);
    vec2 fw = max(vec2(3.4, 2.1) * (converge * persp / max(uRes.y, 1.0)), vec2(0.008));
    float majFrame = max(aaRule(cell.x, fw.x, 0.026), aaRule(cell.y, fw.y, 0.024));

    vec2 tileId = floor(gp);
    float h = hash21(tileId + fi * 19.7);
    float fadeZ = ss(0.38, 0.72, z) * (1.0 - ss(2.10, 3.05, z));

    float openThresh = mix(0.72, 0.18, sm5(p));
    float paneOn = ss(openThresh, min(openThresh + 0.24, 0.99), h) * (1.0 - majFrame);
    float innerEdge = ss(0.04, 0.14, min(0.5 - cell.x, 0.5 - cell.y));
    float bevelGlow = (1.0 - innerEdge) * ss(0.01, 0.06, min(0.5 - cell.x, 0.5 - cell.y));

    vec2 winUv = clamp(uv + (ptrTilt * 0.04 + (hash22(tileId + fi) - 0.5) * 0.02) / max(z, 0.5), 0.002, 0.998);
    vec3 livePane = sampleLive(winUv);
    vec3 tribalCyan = vec3(0.28, 0.94, 0.88);
    vec3 sunGold = vec3(1.24, 0.86, 0.38);
    vec3 paneCol = mix(tribalCyan * 0.55, livePane * 1.12 + sunGold * 0.10, liveReveal);
    vec3 mullionTint = mix(tribalCyan, sunGold, ss(0.52, 0.96, h) * 0.72);

    float pulse = (0.70 + 0.30 * sin(uTime * 2.0 * holdSlow + h * TAU)) * chimeBias;
    col += mullionTint * majFrame * 0.68 * fadeZ * pulse;
    col += paneCol * paneOn * innerEdge * fadeZ * (0.28 + 0.64 * ss(0.10, 0.92, p));
    col += sunGold * paneOn * bevelGlow * fadeZ * 0.38;
  }

  // Sunlit central ocean portal growing toward full reveal
  float hearth = exp(-dot(q, q) * mix(3.4, 1.05, sm5(p)));
  col = mix(col, max(col, liveLin * (0.34 + 0.78 * sm5(p))), hearth * ss(0.16, 1.0, p) * clamp(uLiveAlpha, 0.0, 1.0));
  col += vec3(0.45, 0.95, 1.08) * cWave * 0.42;
  col *= mix(0.74, 1.0, ss(0.06, 0.36, uv.y));
  return col;
}
`;

// ACT 4: Slit-Scan Meridian Compression + Sacred Silent Horizon String + Ignition Bead
const ACT4_BODY = /* glsl */ `
float lineHeightA(float x, float q) {
  float d = abs(x - 0.5) * 2.0;
  float k = io5((q - 0.02 - 0.14 * d - 0.012 * sin(x * 36.0)) / 0.56);
  return mix(1.0, 0.0024, k);
}
float lineStringY(float x, float tStr, float amp) {
  float w = sin(PI * x);
  return 0.5 + amp * w * (
    0.048 * sin(PI * x) * cos(tStr)
    + 0.026 * sin(TAU * x + 0.3) * cos(tStr * 1.9 + 0.6)
    + 0.012 * sin(PI * 5.0 * x) * cos(tStr * 3.1)
  );
}
vec3 fastOceanSlice(vec2 uv) {
  vec3 live = sampleLive(uv);
  vec2 q = uv - 0.5;
  float hearth = exp(-dot(q, q) * 2.8);
  return mix(vec3(0.02, 0.08, 0.14) + vec3(0.28, 0.88, 0.84) * 0.18, live * 1.08, 0.42 + 0.52 * hearth);
}

vec3 evalAct(vec2 uv, float p, float asp) {
  float x = uv.x;
  float H = max(uRes.y, 320.0);
  float collapseQ = clamp(p / 0.48, 0.0, 1.0);
  float slitHold = max(clamp(uSlitHold, 0.0, 1.0), ss(0.44, 0.54, p));

  float tStr = uTime * mix(6.8, 1.4, slitHold);
  float amp = ss(0.08, 0.40, collapseQ) * mix(1.0, 0.10, slitHold);
  float y1 = lineStringY(x, tStr, amp);
  float sl = (lineStringY(x + 0.002, tStr, amp) - lineStringY(x - 0.002, tStr, amp)) / (0.004 * max(asp, 0.5));
  float dy = abs(uv.y - y1) / sqrt(1.0 + sl * sl);

  vec3 acc = vec3(0.005, 0.010, 0.018);
  float smearVis = 1.0 - ss(0.42, 0.60, p);
  if (smearVis > 0.002) {
    int N = uLowSpec > 0.5 ? 4 : 8;
    float j = ign(gl_FragCoord.xy + floor(p * 240.0));
    vec3 smAcc = vec3(0.0);
    for (int i = 0; i < 8; i++) {
      if (i >= N) break;
      float f = (float(i) + 0.5 + (j - 0.5) * 0.8) / float(N);
      float qi = max(0.0, collapseQ - 0.024 * f);
      float s = lineHeightA(x, qi);
      float yc = mix(0.5, lineStringY(x, tStr - f * 0.35, amp), ss(1.0, 0.35, s));
      float sy = (uv.y - yc) / max(s, 0.0018) + 0.5;
      float cov = clamp(min(sy, 1.0 - sy) * s * H + 0.5, 0.0, 1.0);
      if (cov <= 0.0) continue;
      float omS = max(0.0, 1.0 - s);
      float gain = 1.0 + 1.35 * omS * omS * omS + 0.25 * omS;
      smAcc += cov * gain * fastOceanSlice(vec2(x, clamp(sy, 0.0, 1.0))) / float(N);
    }
    acc += smAcc * smearVis;
  }

  vec3 horizonTint = mix(vec3(0.52, 0.96, 1.08), sampleLive(vec2(x, 0.52)) * 1.55 + vec3(0.32, 0.26, 0.14), 0.50);
  horizonTint = horizonTint / (max(horizonTint.r, max(horizonTint.g, horizonTint.b)) + 0.08) * pow(luma(horizonTint) + 0.04, 0.45);

  float lp = 1.0 / H;
  float holdEnv = ss(0.12, 0.44, collapseQ);
  float breath = 0.86 + 0.14 * sin(uTime * 2.2);
  float wLine = mix(0.0046, 0.0014, ss(0.18, 0.56, collapseQ)) * mix(1.0, 0.85, slitHold);
  float core = 1.0 - ss(wLine * 0.55, wLine * 0.55 + lp * 1.6, dy);
  float h1 = exp(-dy * 80.0) * 0.60 + exp(-dy * 16.0) * 0.18 + exp(-dy * 4.4) * 0.05;
  acc += holdEnv * horizonTint * (core * 2.35 + h1) * mix(1.12, 0.74 * breath, slitHold);

  float ig0 = ss(0.84, 1.0, p);
  float ignite = ig0 * ig0;
  if (ignite > 0.001) {
    vec2 ic = (uv - 0.5) * vec2(asp, 1.0);
    float bead = exp(-dot(ic, ic) * mix(26.0, 5.0, ignite)) + exp(-dy * 24.0) * 0.45;
    acc += vec3(1.85, 1.52, 0.98) * bead * ignite * 1.28;
  }
  return acc;
}
`;

// ACT 5: Golden-Angle Cat's-Eye Vogel Bokeh Rack Focus onto Live Ocean Start Grid
const ACT5_BODY = /* glsl */ `
vec3 evalAct(vec2 uv, float p, float asp) {
  vec3 liveLin = sampleLive(uv);
  float blur = 1.0 - sm5(clamp((p - 0.03) / 0.88, 0.0, 1.0));
  float rad = 0.050 * blur;

  vec2 fc = uv - 0.5;
  float cat = clamp(length(fc * vec2(1.0, 0.8)) * 1.15, 0.0, 0.72);
  vec2 cd = normalize(fc + vec2(1e-5));
  float j = ign(gl_FragCoord.xy) * TAU;

  vec3 acc = vec3(0.0);
  float sumW = 0.0;
  int taps = uLowSpec > 0.5 ? 12 : 24;
  float hiBoost = 12.0 * blur;
  float expBoost = 2.0 * blur;
  vec2 invAsp = vec2(1.0 / max(asp, 0.5), 1.0);
  vec2 drift = vec2(0.008 * blur, 0.0);

  if (rad > 0.0008) {
    for (int i = 0; i < 24; i++) {
      if (i >= taps) break;
      float f = (float(i) + 0.5) / float(taps);
      float a = float(i) * GA + j;
      vec2 d = vec2(cos(a), sin(a)) * sqrt(f);
      d -= cd * dot(d, cd) * cat * 0.45;
      vec3 c = sampleLive(uv + drift + d * rad * invAsp);
      float l = luma(c);
      float k = 1.0 + hiBoost * l * l * l;
      c *= 1.0 + expBoost * l * l;
      acc += c * k;
      sumW += k;
    }
    acc /= max(sumW, 1.0);
  } else {
    acc = liveLin;
  }

  vec3 col = mix(liveLin, acc, ss(0.001, 0.005, rad));
  float breachPulse = clamp(uBeat.w, 0.0, 1.0);
  float slitOpen = 1.0 - ss(0.0, 0.24, p);
  if (slitOpen > 0.001) {
    float band = exp(-abs(uv.y - 0.5) * mix(30.0, 3.0, 1.0 - slitOpen));
    col = mix(vec3(0.015, 0.020, 0.030), col, ss(0.02, 0.20, p));
    col += vec3(1.80, 1.46, 0.94) * band * slitOpen * 1.12 * (1.0 + breachPulse * 0.24);
  }

  float glowEnv = 0.82 * ss(0.02, 0.22, p) * (1.0 - ss(0.28, 0.80, p));
  if (glowEnv > 0.002) {
    vec3 gAcc = vec3(0.0);
    float gW = 0.0;
    for (int i = -3; i <= 3; i++) {
      float fi = float(i) / 3.0;
      float wk = exp(-fi * fi * 2.2);
      vec3 cs = sampleLive(uv + vec2(fi * 0.20 / max(asp, 0.5), -0.01 * p));
      float ls = luma(cs);
      gAcc += cs * ls * ls * wk;
      gW += wk;
    }
    col += (gAcc / max(gW, 1.0)) * glowEnv * vec3(1.06, 0.96, 0.78) * 1.25;
  }

  float orbEnv = ss(0.04, 0.22, p) * (1.0 - ss(0.55, 0.90, p));
  if (orbEnv > 0.002) {
    int orbLayers = uLowSpec > 0.5 ? 1 : 2;
    for (int ol = 0; ol < 2; ol++) {
      if (ol >= orbLayers) break;
      float fol = float(ol);
      float cells = ol == 0 ? 9.5 : 15.0;
      vec2 og = (uv + vec2(0.0, -p * (0.05 + 0.03 * fol))) * vec2(cells * asp, cells);
      vec2 oid = floor(og), of = fract(og) - 0.5;
      vec2 oh = hash22(oid + 21.3 + fol * 41.0);
      if (oh.x > (ol == 0 ? 0.62 : 0.68)) {
        vec2 od = of - (oh - 0.5) * 0.44;
        od -= cd * dot(od, cd) * cat * 0.38;
        float R = mix(0.28 + 0.16 * oh.y, 0.045, ss(0.28, 0.88, p));
        float r = length(od) / max(R, 0.01);
        if (r < 1.0) {
          float soft = clamp(0.18 + 0.45 * ss(0.35, 0.90, p), 0.12, 0.65);
          float disc = 1.0 - ss(1.0 - soft, 1.0, r);
          float ring = 0.82 + 0.28 * ss(0.62, 0.95, r);
          vec3 oCol = mix(vec3(0.42, 0.96, 1.12), vec3(1.22, 0.90, 0.50), oh.y);
          col += oCol * disc * ring * orbEnv * (ol == 0 ? 0.48 : 0.30);
        }
      }
    }
  }
  return col;
}
`;

function makeActFragment(body: string, isLiveFinalPass: boolean): string {
  return /* glsl */ `
${COMMON_HEADER}
${body}
void main() {
  float asp = uRes.x / max(uRes.y, 1.0);
  float actP = clamp(uActP, 0.0, 1.0);
  vec3 col = evalAct(vUv, actP, asp);

  float expScale = uGrade.x;
  float hal = uGrade.y;
  float caAmt = uGrade.z;
  float grainAmt = uGrade.w;

  ${
    isLiveFinalPass
      ? /* glsl */ `
  // Always tone-map synthetic overlays via AgX/ACES, then seamlessly resolve onto graded live ocean
  vec3 baseSrgb = clamp(texture(tLive, vUv).rgb, 0.0, 1.0);
  vec3 srgb = toSrgb(toneMapBlend(col * expScale, uToneMix));
  if (grainAmt > 0.001) {
    float g = (hash21(gl_FragCoord.xy + fract(uTime * 17.3) * 199.0) - 0.5) * grainAmt;
    srgb = clamp(srgb + g * (1.0 - smoothstep(0.75, 0.98, luma(srgb))), 0.0, 1.0);
  }
  float finaleResolve = smoothstep(0.42, 0.78, actP) * smoothstep(0.82, 0.95, uToneMix);
  srgb = mix(srgb, baseSrgb, finaleResolve);
`
      : /* glsl */ `
  // Synthetic HDR acts (single-eval fast path): radial edge prism tint, warm halation, AgX/ACES, grain
  if (caAmt > 0.0002) {
    float rEdge = smoothstep(0.25, 0.85, length(vUv - 0.5));
    float hi = smoothstep(0.35, 1.2, luma(col));
    vec3 prism = vec3(1.0 + caAmt * 18.0 * rEdge, 1.0, 1.0 - caAmt * 12.0 * rEdge);
    col = mix(col, col * prism, hi * 0.65);
  }
  if (hal > 0.01) {
    float lumH = max(0.0, luma(col) - 0.55);
    col += vec3(1.18, 0.68, 0.34) * (lumH * hal * 0.42);
  }
  vec3 srgb = toSrgb(toneMapBlend(col * expScale, uToneMix));
  if (grainAmt > 0.001) {
    float g = (hash21(gl_FragCoord.xy + fract(uTime * 17.3) * 199.0) - 0.5) * grainAmt;
    srgb = clamp(srgb + g * (1.0 - smoothstep(0.72, 0.98, luma(srgb))), 0.0, 1.0);
  }
`
  }

  // Bidirectional cinema cross-dip + subtle horizontal optical seam gleam (uNextBlend / uEnterBlend)
  float seamAmt = clamp(max(uNextBlend, uEnterBlend), 0.0, 1.0);
  float seamCurve = seamAmt * seamAmt * (3.0 - 2.0 * seamAmt);
  vec3 abyssDip = vec3(0.012, 0.022, 0.044);
  srgb = mix(srgb, abyssDip, seamCurve * 0.80);
  float seamBand = exp(-abs(vUv.y - 0.5) * 14.0) * sin(seamCurve * PI);
  srgb = clamp(srgb + vec3(0.16, 0.78, 0.86) * seamBand * 0.16, 0.0, 1.0);

  // Triangular temporal dithering with pure-white preservation
  float n1 = ign(gl_FragCoord.xy);
  float n2 = ign(gl_FragCoord.xy + vec2(37.0, 17.0));
  vec3 dithered = clamp(srgb + (n1 + n2 - 1.0) / 255.0, 0.0, 1.0);
  vec3 whitePreserve = step(vec3(0.9985), srgb);
  outC = vec4(mix(dithered, vec3(1.0), whitePreserve), 1.0);
}
`;
}

const ACT_SHADERS: readonly { body: string; livePass: boolean }[] = [
  { body: ACT0_BODY, livePass: false },
  { body: ACT1_BODY, livePass: false },
  { body: ACT2_BODY, livePass: false },
  { body: ACT3_BODY, livePass: true },
  { body: ACT4_BODY, livePass: true },
  { body: ACT5_BODY, livePass: true },
];

export function createIntroProloguePass(): IntroProloguePass {
  const fsGeo = new THREE.BufferGeometry();
  fsGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));

  const dummyCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const sharedRes = new THREE.Vector2(1280, 720);
  const sharedPtr = new THREE.Vector2(0.5, 0.5);
  const sharedClickUv = new THREE.Vector2(0.5, 0.5);
  const sharedGrade = new THREE.Vector4(1.02, 0.14, 0.002, 0.014);
  const sharedBeat = new THREE.Vector4(0, 0, 0, 0);
  const sharedBeatMeta = new THREE.Vector4(0, 0, 0, 0);

  let state: IntroShaderState = {
    active: false,
    act: 0,
    actP: 0,
    nextBlend: 0,
    enterBlend: 0,
    time: 0,
    canonicalT: 0,
    hold: 0,
    slitHold: 0,
    liveAlpha: 0,
    toneMix: 0,
    ptrX: 0.5,
    ptrY: 0.5,
    clickU: 0.5,
    clickV: 0.5,
    clickPulse: 0,
    lowSpec: false,
    exposure: 1.02,
    halation: 0.14,
    ca: 0.002,
    grain: 0.014,
    beat: [0, 0, 0, 0],
    beatMeta: [0, 0, 0, 0],
  };

  interface ActPass {
    material: THREE.RawShaderMaterial;
    scene: THREE.Scene;
    uniforms: Record<string, { value: unknown }>;
  }

  const passes: Array<ActPass | null> = new Array(ACT_SHADERS.length).fill(null);

  const ensureActPass = (idx: number): ActPass => {
    const safe = Math.max(0, Math.min(ACT_SHADERS.length - 1, idx));
    const existing = passes[safe];
    if (existing) return existing;

    const spec = ACT_SHADERS[safe];
    const uniforms: Record<string, { value: unknown }> = {
      tLive: { value: null },
      uRes: { value: sharedRes },
      uTime: { value: 0 },
      uCanonicalT: { value: 0 },
      uActP: { value: 0 },
      uNextBlend: { value: 0 },
      uEnterBlend: { value: 0 },
      uHold: { value: 0 },
      uSlitHold: { value: 0 },
      uLiveAlpha: { value: 0 },
      uToneMix: { value: 0 },
      uLowSpec: { value: 0 },
      uPtr: { value: sharedPtr },
      uClickUv: { value: sharedClickUv },
      uClickPulse: { value: 0 },
      uGrade: { value: sharedGrade },
      uBeat: { value: sharedBeat },
      uBeatMeta: { value: sharedBeatMeta },
    };

    const material = new THREE.RawShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: makeActFragment(spec.body, spec.livePass),
      uniforms,
      glslVersion: THREE.GLSL3,
      depthTest: false,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(fsGeo, material);
    mesh.frustumCulled = false;
    const passScene = new THREE.Scene();
    passScene.matrixWorldAutoUpdate = false;
    passScene.add(mesh);

    const created: ActPass = { material, scene: passScene, uniforms };
    passes[safe] = created;
    return created;
  };

  const syncUniforms = (pass: ActPass, liveTex: THREE.Texture | null, width: number, height: number): void => {
    sharedRes.set(Math.max(1, width), Math.max(1, height));
    sharedPtr.set(state.ptrX, state.ptrY);
    sharedClickUv.set(state.clickU, state.clickV);
    sharedGrade.set(state.exposure, state.halation, state.ca, state.grain);
    sharedBeat.set(state.beat[0], state.beat[1], state.beat[2], state.beat[3]);
    sharedBeatMeta.set(state.beatMeta[0], state.beatMeta[1], state.beatMeta[2], state.beatMeta[3]);

    const u = pass.uniforms;
    u.tLive.value = liveTex;
    u.uTime.value = state.time;
    u.uCanonicalT.value = state.canonicalT;
    u.uActP.value = state.actP;
    u.uNextBlend.value = state.nextBlend;
    u.uEnterBlend.value = state.enterBlend;
    u.uHold.value = state.hold;
    u.uSlitHold.value = state.slitHold;
    u.uLiveAlpha.value = state.liveAlpha;
    u.uToneMix.value = state.toneMix;
    u.uLowSpec.value = state.lowSpec ? 1 : 0;
    u.uClickPulse.value = state.clickPulse;
  };

  let disposed = false;

  return {
    get active(): boolean {
      return !disposed && state.active;
    },
    get needsLiveScene(): boolean {
      return !disposed && state.active && (state.act >= 3 || state.liveAlpha > 0.005);
    },
    setState(next: Readonly<IntroShaderState>): void {
      state = {
        ...next,
        beat: [next.beat[0], next.beat[1], next.beat[2], next.beat[3]],
        beatMeta: [next.beatMeta[0], next.beatMeta[1], next.beatMeta[2], next.beatMeta[3]],
      };
    },
    warmAct(renderer: THREE.WebGLRenderer, actIdx: number): void {
      if (disposed) return;
      const pass = ensureActPass(actIdx);
      const prevTarget = renderer.getRenderTarget();
      const prevAutoClear = renderer.autoClear;
      const prevTone = renderer.toneMapping;
      try {
        renderer.autoClear = false;
        renderer.toneMapping = THREE.NoToneMapping;
        renderer.compile(pass.scene, dummyCam);
      } finally {
        renderer.setRenderTarget(prevTarget);
        renderer.autoClear = prevAutoClear;
        renderer.toneMapping = prevTone;
      }
    },
    render(
      renderer: THREE.WebGLRenderer,
      liveTex: THREE.Texture | null,
      dst: THREE.WebGLRenderTarget | null,
      width: number,
      height: number,
    ): void {
      if (disposed || !state.active) return;
      const pass = ensureActPass(state.act);
      syncUniforms(pass, liveTex, width, height);
      renderer.setRenderTarget(dst);
      renderer.setViewport(0, 0, Math.max(1, width), Math.max(1, height));
      renderer.render(pass.scene, dummyCam);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (let i = 0; i < passes.length; i++) {
        passes[i]?.material.dispose();
        passes[i] = null;
      }
      fsGeo.dispose();
    },
  };
}

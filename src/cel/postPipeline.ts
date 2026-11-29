/**
 * postPipeline.ts — Linear HDR (HalfFloatType) Cinema Post-Processing Pipeline.
 *
 * Replaces the old sRGB EffectComposer + 116-lane neon speed-line spaghetti
 * with an oversized single-triangle GLSL3 RawShaderMaterial cinema pipeline:
 *   1. PrePass (LAYER_INK normals + depth)
 *   2. Main Linear HDR scene render into HalfFloatType target (with LAYER_ENERGY
 *      + private guide/energy layers enabled so emissives bloom in 1 scene pass)
 *   3. Optional MeniscusPass (submerged waterline + wet-visor droplets, parked 2x2 when dry)
 *   4. Sobel interior EdgePass (reusing prePass normals/depth + device-pixel scaling)
 *   5. 6-level Karis-weighted Bloom (4 levels in performance mode, 2 quarter-res on software GL)
 *   6. Cinema Composite: warm halation, optical peripheral zoom blur, micro CA,
 *      radial slam shock-ring, replay optical bokeh-DOF & anamorphic flare,
 *      Blender AgX (day) <-> ACES (night), midtone grain
 *   7. Optional TransitionDirector composite + Triangular Temporal Dither present
 *   8. Optional CinemaTypography overlay rendered crisp onto final post-dithered target/screen
 */
import * as THREE from 'three';
import type { BoatState, RacePhase } from '../contracts';
import { LAYER_ENERGY } from '../contracts';
import type { PrePass } from '../core/prePass';
import type { RenderQualityProfile } from '../core/stage';
import { PALETTE } from '../core/palette';
import type { TransitionDirector } from './transitions';

export type ImpactPulse =
  | 'ready'
  | 'boost'
  | 'launch'
  | 'gate'
  | 'overtake'
  | 'lost'
  | 'collision'
  | 'defeat'
  | 'finish';

export interface MeniscusState {
  submersion: number;
  wetLens: number;
  wetElapsed?: number;
  nightBlend?: number;
  time?: number;
  sunDir?: THREE.Vector3;
  meniscusThickness?: number;
  lensDist?: number;
}

export interface MeniscusPassParams extends MeniscusState {
  time: number;
}

export interface MeniscusPassLike {
  render(
    renderer: THREE.WebGLRenderer,
    src: THREE.WebGLRenderTarget,
    dst: THREE.WebGLRenderTarget | null,
    camera: THREE.Camera,
    params: MeniscusPassParams,
  ): void;
  setSize?(w: number, h: number): void;
  park?(sleep: boolean): void;
  warmup?(renderer: THREE.WebGLRenderer): void;
}

export interface TypographyPassLike {
  render(
    renderer: THREE.WebGLRenderer,
    dstOrNull: THREE.WebGLRenderTarget | null,
    width: number,
    height: number,
  ): void;
  warmup?(renderer: THREE.WebGLRenderer): void;
}

export interface IntroProloguePassLike {
  readonly active: boolean;
  readonly needsLiveScene: boolean;
  render(
    renderer: THREE.WebGLRenderer,
    liveTex: THREE.Texture | null,
    dst: THREE.WebGLRenderTarget | null,
    width: number,
    height: number,
  ): void;
}

export interface PostPipeline {
  render(): void;
  renderToTexture(): THREE.Texture;
  update(dt: number, t: number, state: BoatState, phase: RacePhase): void;
  pulse(kind: ImpactPulse, strength?: number): void;
  setSize(w: number, h: number, pr: number): void;
  /** 0 = day, 1 = night; shifts bloom threshold, halation, and AgX->ACES blend. */
  setNightBlend(value: number): void;
  setMeniscusState(state: MeniscusState): void;
  setTransitionDirector(td: TransitionDirector | null): void;
  setTypographyPass(pass: TypographyPassLike | null): void;
  setIntroProloguePass(pass: IntroProloguePassLike | null): void;
  setReplayOptics(active: boolean, slowMo01?: number): void;
  getGradedTarget(): THREE.WebGLRenderTarget;
  warmup(renderer: THREE.WebGLRenderer): void;
  dispose?(): void;
}

export interface PostPipelineLayers {
  /** Normal-pass layer for this camera's private flight guidance. */
  guideLayer?: number;
  /** Matching private energy layer; shared LAYER_ENERGY stays enabled. */
  energyLayer?: number;
  /** Optional split-waterline & wet-visor pass. */
  meniscusPass?: MeniscusPassLike;
  /** Optional scene transition director. */
  transitionDirector?: TransitionDirector;
  /** Optional post-dither crisp WebGL typography pass. */
  typographyPass?: TypographyPassLike;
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

const FRAG_HEAD = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 vUv;
out vec4 o;
uniform vec2 uRes;
uniform float uTime;
`;

const GLSL_HASH = /* glsl */ `
float hash12(vec2 p){
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float hash13(vec3 p3){
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}
`;

const GLSL_COLOR = /* glsl */ `
vec3 toLin(vec3 c){return mix(c/12.92,pow((c+.055)/1.055,vec3(2.4)),step(.04045,c));}
vec3 toSrgb(vec3 c){c=max(c,0.);return mix(c*12.92,1.055*pow(c,vec3(1./2.4))-.055,step(.0031308,c));}
float luma(vec3 c){return dot(c,vec3(.2126,.7152,.0722));}
`;

const EDGE_HDR_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform sampler2D tNormal;
uniform sampler2D tDepth;
uniform float uCameraNear;
uniform float uCameraFar;
uniform vec3 uInkLin;
uniform float uNormalThreshold;
uniform float uDepthThreshold;
uniform float uSilhouetteDepth;
uniform float uStrength;
uniform float uLineFadeNear;
uniform float uLineFadeFar;

float linearDepth(vec2 uv) {
  float d = texture(tDepth, uv).x;
  float viewZ = (uCameraNear * uCameraFar) / ((uCameraFar - uCameraNear) * d - uCameraFar);
  return -viewZ;
}

void main() {
  vec2 texel = 1.0 / max(uRes, vec2(1.0));
  vec3 col = texture(tDiffuse, vUv).rgb;

  vec2 uvL  = vUv - vec2(texel.x, 0.0);
  vec2 uvR  = vUv + vec2(texel.x, 0.0);
  vec2 uvT  = vUv + vec2(0.0, texel.y);
  vec2 uvB  = vUv - vec2(0.0, texel.y);
  vec2 uvTL = vUv + vec2(-texel.x,  texel.y);
  vec2 uvTR = vUv + texel;
  vec2 uvBL = vUv - texel;
  vec2 uvBR = vUv + vec2(texel.x, -texel.y);

  vec4 nC  = texture(tNormal, vUv);
  vec4 nL  = texture(tNormal, uvL);
  vec4 nR  = texture(tNormal, uvR);
  vec4 nT  = texture(tNormal, uvT);
  vec4 nB  = texture(tNormal, uvB);
  vec4 nTL = texture(tNormal, uvTL);
  vec4 nTR = texture(tNormal, uvTR);
  vec4 nBL = texture(tNormal, uvBL);
  vec4 nBR = texture(tNormal, uvBR);

  vec3 gx = (nTR.rgb + 2.0 * nR.rgb + nBR.rgb) - (nTL.rgb + 2.0 * nL.rgb + nBL.rgb);
  vec3 gy = (nBL.rgb + 2.0 * nB.rgb + nBR.rgb) - (nTL.rgb + 2.0 * nT.rgb + nTR.rgb);
  float normalGrad = length(gx) + length(gy);
  float normalEdge = step(uNormalThreshold, normalGrad);

  float dTL = linearDepth(uvTL);
  float dTR = linearDepth(uvTR);
  float dBL = linearDepth(uvBL);
  float dBR = linearDepth(uvBR);
  float depthGrad = abs(dTL - dBR) + abs(dTR - dBL);
  float depthEdge = step(uDepthThreshold, depthGrad)
                  * (1.0 - step(uSilhouetteDepth, depthGrad));

  float mask = step(0.5, min(min(min(nL.a, nR.a), min(nT.a, nB.a)), nC.a));
  float dC = linearDepth(vUv);
  float nearFade = 1.0 - smoothstep(uLineFadeNear, uLineFadeFar, dC);
  float edge = max(normalEdge, depthEdge) * mask * nearFade * uStrength;

  vec3 inked = col * uInkLin;
  col = mix(col, inked, clamp(edge, 0.0, 1.0));
  o = vec4(col, 1.0);
}
`;

const BLOOM_DOWNSAMPLE_FRAG = /* glsl */ `
uniform sampler2D tA;
uniform vec2 uPx;
uniform float uThr, uFirst;
vec3 s(vec2 d){
  vec3 c = texture(tA, clamp(vUv + d * uPx, 0.0005, 0.9995)).rgb;
  c = min(max(c, 0.0), vec3(400.0));
  if (uFirst > 0.5) {
    float l = max(c.r, max(c.g, c.b));
    float k = max(0.0, l - uThr) / max(l, 1e-4);
    c *= k;
    c /= 1.0 + dot(c, vec3(0.2126, 0.7152, 0.0722)) * 0.12;
  }
  return c;
}
void main(){
  vec3 c = s(vec2(0.0)) * 0.125;
  c += (s(vec2(-1.0,-1.0)) + s(vec2(1.0,-1.0)) + s(vec2(-1.0,1.0)) + s(vec2(1.0,1.0))) * 0.125;
  c += (s(vec2(-2.0,0.0)) + s(vec2(2.0,0.0)) + s(vec2(0.0,-2.0)) + s(vec2(0.0,2.0))) * 0.0625;
  c += (s(vec2(-2.0,-2.0)) + s(vec2(2.0,-2.0)) + s(vec2(-2.0,2.0)) + s(vec2(2.0,2.0))) * 0.03125;
  o = vec4(c, 1.0);
}
`;

const BLOOM_UPSAMPLE_FRAG = /* glsl */ `
uniform sampler2D tA, tB;
uniform vec2 uPx;
uniform float uR;
void main(){
  vec3 c = vec3(0.0);
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      float w = (x == 0 ? 2.0 : 1.0) * (y == 0 ? 2.0 : 1.0);
      c += w * texture(tA, clamp(vUv + vec2(float(x), float(y)) * uPx, 0.0005, 0.9995)).rgb;
    }
  }
  o = vec4(texture(tB, vUv).rgb + (c / 16.0) * uR, 1.0);
}
`;

const COMPOSITE_CINEMA_FRAG =
  GLSL_COLOR +
  GLSL_HASH +
  /* glsl */ `
uniform sampler2D tA, tB;
uniform float uExp, uBloom, uCon, uSat, uVig, uGrain, uCA, uHal;
uniform float uNight, uBoost, uFlight, uPressure, uAirBrake, uDrift;
uniform float uImpact, uFlash, uWarning, uBattle, uReduced;
uniform float uSlamRing, uSlamAmp;
uniform float uReplayOptics, uReplaySlowMo;
uniform vec3 uLift, uGain;

vec3 agx(vec3 v){
  const mat3 M = mat3(
    0.842479062253094, 0.0423282422610123, 0.0423756549057051,
    0.0784335999999992, 0.878468636469772, 0.0784336,
    0.0792237451477643, 0.0791661274605434, 0.879142973793104
  );
  v = M * v;
  v = clamp(log2(max(v, 1e-10)), -12.47393, 4.026069);
  v = (v + 12.47393) / (4.026069 + 12.47393);
  vec3 x2 = v * v, x4 = x2 * x2;
  v = 15.5 * x4 * x2 - 40.14 * x4 * v + 31.96 * x4 - 6.868 * x2 * v + 0.4298 * x2 + 0.1191 * v - 0.00232;
  const mat3 I = mat3(
    1.19687900512017, -0.0528968517574562, -0.0529716355144438,
    -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
    -0.0990297440797205, -0.0989611768448433, 1.15107367264116
  );
  return pow(max(I * v, 0.0), vec3(2.2));
}

vec3 aces(vec3 x){
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main(){
  float motion = 1.0 - uReduced;
  vec2 d = vUv - 0.5;
  float aspect = uRes.x / max(uRes.y, 1.0);
  vec2 aspD = vec2(d.x * aspect, d.y);
  float r = length(aspD);
  vec2 dir = r > 1e-4 ? aspD / r : vec2(0.0);

  // Radial slam pressure shock-ring refraction on boost / launch / collision
  float ringDx = r - uSlamRing;
  float ringEnv = exp(-ringDx * ringDx * 72.0) * uSlamAmp * motion;
  float ringWave = sin(ringDx * 28.0) * ringEnv;
  vec2 baseUv = vUv - dir * (ringWave * 0.008 + uImpact * 0.0035 * motion);

  // Optical peripheral zoom blur (keeps center craft sharp, streaks edges)
  float zoomAmt = clamp(uBoost * 0.018 + uFlight * (0.006 + uPressure * 0.008) + uImpact * 0.012, 0.0, 0.032) * motion;
  float edgeWeight = smoothstep(0.24, 0.78, r);
  vec2 aberr = d * (dot(d, d) * uCA + ringEnv * 0.008) * motion;

  vec3 c;
  if (zoomAmt * edgeWeight > 0.0005) {
    vec3 acc = vec3(0.0);
    float wSum = 0.0;
    for (int i = 0; i < 5; i++) {
      float f = float(i) * 0.25;
      float w = 1.0 - f * 0.55;
      vec2 suv = clamp(baseUv - d * (f * zoomAmt * edgeWeight), 0.001, 0.999);
      vec3 tap;
      tap.r = texture(tA, clamp(suv - aberr, 0.001, 0.999)).r;
      tap.g = texture(tA, suv).g;
      tap.b = texture(tA, clamp(suv + aberr, 0.001, 0.999)).b;
      acc += tap * w;
      wSum += w;
    }
    c = acc / wSum;
  } else if (uCA > 0.0 || ringEnv > 0.001) {
    c.r = texture(tA, clamp(baseUv - aberr, 0.001, 0.999)).r;
    c.g = texture(tA, clamp(baseUv, 0.001, 0.999)).g;
    c.b = texture(tA, clamp(baseUv + aberr, 0.001, 0.999)).b;
  } else {
    c = texture(tA, vUv).rgb;
  }

  // Highlight replay optical peripheral bokeh-DOF blur (0 cost when uReplayOptics == 0)
  if (uReplayOptics > 0.001 && motion > 0.01) {
    float dofMask = smoothstep(0.22, 0.76, r) * uReplayOptics;
    if (dofMask > 0.001) {
      float dofRad = (0.0055 + 0.0045 * uReplaySlowMo) * dofMask;
      float j = hash12(gl_FragCoord.xy) * 6.28318;
      vec3 bAcc = c;
      float bW = 1.0;
      for (int i = 0; i < 8; i++) {
        float f = (float(i) + 0.5) / 8.0;
        float a = float(i) * 2.399963 + j;
        vec2 off = vec2(cos(a) / aspect, sin(a)) * sqrt(f) * dofRad;
        vec3 s = max(texture(tA, clamp(baseUv + off, 0.001, 0.999)).rgb, 0.0);
        float hi = 1.0 + 1.6 * pow(clamp(luma(s), 0.0, 2.0), 2.0);
        bAcc += s * hi;
        bW += hi;
      }
      c = mix(c, bAcc / bW, smoothstep(0.0, 0.5, dofMask));
    }
  }

  c = max(c, 0.0);

  // 6-level Karis bloom + warm optical halation
  vec3 b = max(texture(tB, vUv).rgb, 0.0);
  c += b * uBloom * vec3(1.0 + uHal * 0.35, 1.0, 1.0 - uHal * 0.35);

  // Highlight replay subtle horizontal anamorphic lens flare (0 cost when uReplayOptics == 0)
  if (uReplayOptics > 0.001) {
    vec3 streakL = max(texture(tB, clamp(vUv - vec2(0.045, 0.0), 0.001, 0.999)).rgb, 0.0);
    vec3 streakR = max(texture(tB, clamp(vUv + vec2(0.045, 0.0), 0.001, 0.999)).rgb, 0.0);
    vec3 streakFarL = max(texture(tB, clamp(vUv - vec2(0.11, 0.0), 0.001, 0.999)).rgb, 0.0);
    vec3 streakFarR = max(texture(tB, clamp(vUv + vec2(0.11, 0.0), 0.001, 0.999)).rgb, 0.0);
    float flareLuma = luma((streakL + streakR) * 0.35 + (streakFarL + streakFarR) * 0.15);
    c += vec3(0.28, 0.66, 1.0) * flareLuma * (0.20 + 0.14 * uReplaySlowMo) * uReplayOptics * motion;
  }

  // Subtle optical shockwave shimmer & air-brake peripheral refraction rim
  c += vec3(0.55, 0.92, 1.0) * max(0.0, ringEnv) * 0.22 * smoothstep(0.15, 0.65, r);
  float brakeRim = smoothstep(0.45, 0.85, abs(aspD.x)) * uAirBrake * motion;
  c += vec3(0.28, 0.72, 1.0) * brakeRim * 0.14;

  // Overtake sky celebration pulse (upper sky band only, preserves track clarity)
  float skyMask = smoothstep(0.72, 0.84, vUv.y);
  c += mix(vec3(0.22, 0.82, 1.0), vec3(0.95, 0.85, 0.42), vUv.x) * uBattle * skyMask * 0.16;

  // Exposure & AgX (day) -> ACES (night) cinema tone mapping
  c *= uExp;
  vec3 mapped = mix(agx(c), aces(c), uNight);
  c = toSrgb(mapped);

  // Calibrated contrast, saturation, lift & gain
  c = (c - 0.5) * uCon + 0.5;
  c = mix(vec3(luma(c)), c, uSat);
  c = c * uGain + uLift * (1.0 - c);

  // Optical vignette + replay 2.39:1 soft edge darkening + warning/flash overlays
  float vigMask = smoothstep(0.25, 1.05, length(d * vec2(aspect, 1.0) * 1.1));
  c *= 1.0 - (uVig + uBoost * 0.06 + uDrift * 0.04) * vigMask;
  if (uReplayOptics > 0.001) {
    float cineEdge = smoothstep(0.36, 0.495, abs(d.y));
    c *= 1.0 - cineEdge * (0.58 + 0.10 * uReplaySlowMo) * uReplayOptics;
  }
  c = mix(c, vec3(1.0, 0.16, 0.42), uWarning * vigMask * 0.38);
  float flashMask = uFlash * (1.0 - smoothstep(0.15, 0.72, r)) * 0.26;
  c = mix(c, vec3(0.94, 0.99, 1.0), flashMask);

  // Midtone-protected film grain
  if (uGrain > 0.0) {
    float n = hash13(vec3(gl_FragCoord.xy, fract(uTime * 7.3) * 97.0));
    c += (n - 0.5) * uGrain * (1.0 - abs(luma(c) - 0.5)) * mix(1.0, 0.35, uReduced);
  }

  o = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`;

const PRESENT_DITHER_FRAG =
  GLSL_HASH +
  /* glsl */ `
uniform sampler2D tA;
void main(){
  vec3 c = texture(tA, vUv).rgb;
  float n1 = hash13(vec3(gl_FragCoord.xy, fract(uTime) * 61.0));
  float n2 = hash13(vec3(gl_FragCoord.xy, fract(uTime) * 61.0 + 7.0));
  vec3 d = c + (n1 + n2 - 1.0) / 255.0;
  o = vec4(all(greaterThan(c, vec3(0.9985))) ? vec3(1.0) : clamp(d, 0.0, 1.0), 1.0);
}
`;

interface PassUniforms {
  uRes: { value: THREE.Vector2 };
  uTime: { value: number };
  [key: string]: { value: unknown };
}

interface FullscreenPass {
  u: PassUniforms;
  material: THREE.RawShaderMaterial;
  scene: THREE.Scene;
  render(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null, w: number, h: number): void;
  dispose(): void;
}

function makeHdrTarget(w: number, h: number, samples = 0, depth = false): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(Math.max(1, w), Math.max(1, h), {
    type: THREE.HalfFloatType,
    samples,
    depthBuffer: depth,
    stencilBuffer: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
  });
}

function makeSrgbTarget(w: number, h: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(Math.max(1, w), Math.max(1, h), {
    type: THREE.UnsignedByteType,
    depthBuffer: false,
    stencilBuffer: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
  });
}

function isSoftwareWebGL(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  const rendererStr = String(gl.getParameter(gl.RENDERER) ?? '');
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const unmasked = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) ?? '') : '';
  return /SwiftShader|llvmpipe|Software|Basic Render/i.test(`${rendererStr} ${unmasked}`);
}

export function createPostPipeline(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  prePass: PrePass,
  quality: RenderQualityProfile,
  layers: PostPipelineLayers = {},
): PostPipeline {
  const guideLayer = layers.guideLayer ?? 0;
  const energyLayer = layers.energyLayer ?? (guideLayer + 2);
  if (guideLayer !== 0) camera.layers.enable(guideLayer);
  camera.layers.enable(LAYER_ENERGY);
  if (energyLayer !== LAYER_ENERGY) camera.layers.enable(energyLayer);

  const gl = renderer.getContext();
  gl.getExtension('EXT_color_buffer_float');
  gl.getExtension('EXT_color_buffer_half_float');
  gl.getExtension('OES_texture_float_linear');

  const initSize = renderer.getDrawingBufferSize(new THREE.Vector2());
  let dw = Math.max(1, Math.floor(initSize.x));
  let dh = Math.max(1, Math.floor(initSize.y));

  const fsGeo = new THREE.BufferGeometry();
  fsGeo.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
  );
  const dummyCam = new THREE.Camera();
  const allPasses: FullscreenPass[] = [];

  let timeAccum = 0;
  const createPass = (fragmentBody: string, uniforms: Record<string, unknown>): FullscreenPass => {
    const u: PassUniforms = {
      uRes: { value: new THREE.Vector2(dw, dh) },
      uTime: { value: 0 },
    };
    for (const key of Object.keys(uniforms)) {
      const val = uniforms[key];
      u[key] =
        val && typeof val === 'object' && 'value' in val
          ? (val as { value: unknown })
          : { value: val };
    }
    const material = new THREE.RawShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: FRAG_HEAD + fragmentBody,
      uniforms: u,
      glslVersion: THREE.GLSL3,
      depthTest: false,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(fsGeo, material);
    mesh.frustumCulled = false;
    const passScene = new THREE.Scene();
    passScene.matrixWorldAutoUpdate = false;
    passScene.add(mesh);

    const pass: FullscreenPass = {
      u,
      material,
      scene: passScene,
      render(r, target, w, h) {
        u.uRes.value.set(w, h);
        u.uTime.value = timeAccum;
        r.setRenderTarget(target);
        r.setViewport(0, 0, w, h);
        r.render(passScene, dummyCam);
      },
      dispose() {
        material.dispose();
      },
    };
    allPasses.push(pass);
    return pass;
  };

  const hdrTarget = makeHdrTarget(dw, dh, quality.samples, true);
  const meniscusTarget = makeHdrTarget(2, 2, 0, false);
  let meniscusParked = true;
  const inkTarget = makeHdrTarget(dw, dh, 0, false);
  const gradedTarget = makeSrgbTarget(dw, dh);
  const transitionTarget = makeSrgbTarget(2, 2);
  let transitionParked = true;
  const presentTarget = makeSrgbTarget(2, 2);
  let presentParked = true;

  const softwareGl = isSoftwareWebGL(gl);
  const bloomLevels = softwareGl ? 2 : quality.mode === 'performance' ? 4 : 6;
  const bloomDivShift = softwareGl ? 4 : 2;
  const downTargets: THREE.WebGLRenderTarget[] = [];
  const upTargets: THREE.WebGLRenderTarget[] = [];
  for (let i = 0; i < bloomLevels; i++) {
    const bw = Math.max(1, Math.floor(dw / (bloomDivShift << i)));
    const bh = Math.max(1, Math.floor(dh / (bloomDivShift << i)));
    downTargets.push(makeHdrTarget(bw, bh, 0, false));
    upTargets.push(makeHdrTarget(bw, bh, 0, false));
  }

  const inkBase = new THREE.Color().setHex(PALETTE.ink, THREE.NoColorSpace);
  const inkLinVec = new THREE.Vector3();
  const updateEdgeScaling = (heightPx: number): void => {
    const resScale = Math.min(1.5, Math.max(1.0, Math.sqrt(900 / Math.max(1, heightPx))));
    const inkGain = 1.5 / resScale;
    inkLinVec.set(
      Math.pow(Math.min(1, inkBase.r * inkGain), 2.2),
      Math.pow(Math.min(1, inkBase.g * inkGain), 2.2),
      Math.pow(Math.min(1, inkBase.b * inkGain), 2.2),
    );
    edgePass.u.uNormalThreshold.value = 1.6 * resScale;
    edgePass.u.uDepthThreshold.value = 3.0 * resScale;
    edgePass.u.uStrength.value = Math.min(1.0, Math.max(0.45, Math.pow(heightPx / 900, 1.5)));
  };

  const persp = camera as Partial<THREE.PerspectiveCamera>;
  const edgePass = createPass(EDGE_HDR_FRAG, {
    tDiffuse: null,
    tNormal: prePass.normalTexture,
    tDepth: prePass.depthTexture,
    uCameraNear: persp.near ?? 0.1,
    uCameraFar: persp.far ?? 6000,
    uInkLin: inkLinVec,
    uNormalThreshold: 1.6,
    uDepthThreshold: 3.0,
    uSilhouetteDepth: 80.0,
    uStrength: 1.0,
    uLineFadeNear: 6.5,
    uLineFadeFar: 18.0,
  });
  updateEdgeScaling(dh);

  const bloomDownPass = createPass(BLOOM_DOWNSAMPLE_FRAG, {
    tA: null,
    uPx: new THREE.Vector2(),
    uThr: 1.25,
    uFirst: 1,
  });

  const bloomUpPass = createPass(BLOOM_UPSAMPLE_FRAG, {
    tA: null,
    tB: null,
    uPx: new THREE.Vector2(),
    uR: 0.88,
  });

  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 1
      : 0;

  const compositePass = createPass(COMPOSITE_CINEMA_FRAG, {
    tA: inkTarget.texture,
    tB: upTargets[0].texture,
    uExp: 1.06,
    uBloom: 0.14,
    uCon: 1.04,
    uSat: 1.12,
    uVig: 0.18,
    uGrain: 0.022,
    uCA: 0.0,
    uHal: 0.42,
    uNight: 0.0,
    uBoost: 0.0,
    uFlight: 0.0,
    uPressure: 0.0,
    uAirBrake: 0.0,
    uDrift: 0.0,
    uImpact: 0.0,
    uFlash: 0.0,
    uWarning: 0.0,
    uBattle: 0.0,
    uReduced: reducedMotion,
    uSlamRing: 0.0,
    uSlamAmp: 0.0,
    uReplayOptics: 0.0,
    uReplaySlowMo: 0.0,
    uLift: new THREE.Vector3(0.002, 0.004, 0.008),
    uGain: new THREE.Vector3(1.02, 1.01, 0.99),
  });

  const presentDitherPass = createPass(PRESENT_DITHER_FRAG, {
    tA: gradedTarget.texture,
  });

  let meniscusPass: MeniscusPassLike | null = layers.meniscusPass ?? null;
  let transitionDirector: TransitionDirector | null = layers.transitionDirector ?? null;
  let typographyPass: TypographyPassLike | null = layers.typographyPass ?? null;
  let introProloguePass: IntroProloguePassLike | null = null;
  let meniscusState: MeniscusState = { submersion: 0, wetLens: 0, wetElapsed: 0 };
  const resolvedMeniscusParams: MeniscusPassParams = {
    submersion: 0,
    wetLens: 0,
    wetElapsed: 0,
    nightBlend: 0,
    time: 0,
  };

  let nightBlend = 0;
  let impact = 0;
  let flash = 0;
  let warning = 0;
  let battle = 0;
  let boost = 0;
  let flight = 0;
  let slamRingRadius = 0;
  let slamRingAmp = 0;
  let slamRingSpeed = 2.6;
  let replayOpticsActive = false;
  let replayOpticsBlend = 0;
  let replaySlowMo01 = 0;

  const savedClearColor = new THREE.Color();
  const savedViewport = new THREE.Vector4();
  const savedScissor = new THREE.Vector4();
  let disposed = false;

  const renderPipeline = (toScreen: boolean): THREE.Texture => {
    const introActive = Boolean(introProloguePass?.active);
    const introNeedsLive = Boolean(introActive && introProloguePass?.needsLiveScene);
    if (!introActive || introNeedsLive) {
      prePass.render(renderer, scene, camera);
    }

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevTone = renderer.toneMapping;
    const prevAlpha = renderer.getClearAlpha();
    renderer.getClearColor(savedClearColor);
    renderer.getViewport(savedViewport);
    renderer.getScissor(savedScissor);
    const prevScissorTest = renderer.getScissorTest();

    try {
      renderer.autoClear = false;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.setScissorTest(false);

      if (introActive && !introNeedsLive && introProloguePass) {
        if (toScreen) {
          if (!presentParked) {
            presentTarget.setSize(2, 2);
            presentParked = true;
          }
          introProloguePass.render(renderer, null, null, dw, dh);
          return gradedTarget.texture;
        }
        if (presentParked || presentTarget.width !== dw || presentTarget.height !== dh) {
          presentTarget.setSize(dw, dh);
          presentParked = false;
        }
        introProloguePass.render(renderer, null, presentTarget, dw, dh);
        return presentTarget.texture;
      }

      renderer.setRenderTarget(hdrTarget);
      renderer.setViewport(0, 0, dw, dh);
      renderer.setClearColor(0x000000, 1);
      renderer.clear(true, true, false);
      renderer.render(scene, camera);

      let sceneTex: THREE.Texture = hdrTarget.texture;
      const meniscusActive =
        meniscusPass !== null &&
        (meniscusState.submersion > 0.001 || meniscusState.wetLens > 0.001);
      if (meniscusActive && meniscusPass) {
        if (meniscusParked || meniscusTarget.width !== dw || meniscusTarget.height !== dh) {
          meniscusTarget.setSize(dw, dh);
          meniscusParked = false;
        }
        meniscusPass.park?.(false);
        meniscusPass.setSize?.(dw, dh);
        resolvedMeniscusParams.submersion = meniscusState.submersion;
        resolvedMeniscusParams.wetLens = meniscusState.wetLens;
        resolvedMeniscusParams.wetElapsed = meniscusState.wetElapsed;
        resolvedMeniscusParams.nightBlend = meniscusState.nightBlend ?? nightBlend;
        resolvedMeniscusParams.time = meniscusState.time ?? timeAccum;
        resolvedMeniscusParams.sunDir = meniscusState.sunDir;
        resolvedMeniscusParams.meniscusThickness = meniscusState.meniscusThickness;
        resolvedMeniscusParams.lensDist = meniscusState.lensDist;
        meniscusPass.render(renderer, hdrTarget, meniscusTarget, camera, resolvedMeniscusParams);
        sceneTex = meniscusTarget.texture;
      } else {
        meniscusPass?.park?.(true);
        if (!meniscusParked) {
          meniscusTarget.setSize(2, 2);
          meniscusParked = true;
        }
      }

      edgePass.u.tDiffuse.value = sceneTex;
      edgePass.u.tNormal.value = prePass.normalTexture;
      edgePass.u.tDepth.value = prePass.depthTexture;
      edgePass.render(renderer, inkTarget, dw, dh);

      const threshold = 1.25 + (0.78 - 1.25) * nightBlend;
      let inputTarget = inkTarget;
      for (let i = 0; i < bloomLevels; i++) {
        const dt = downTargets[i];
        bloomDownPass.u.tA.value = inputTarget.texture;
        (bloomDownPass.u.uPx.value as THREE.Vector2).set(
          1 / Math.max(1, inputTarget.width),
          1 / Math.max(1, inputTarget.height),
        );
        bloomDownPass.u.uFirst.value = i === 0 ? 1 : 0;
        bloomDownPass.u.uThr.value = threshold;
        bloomDownPass.render(renderer, dt, dt.width, dt.height);
        inputTarget = dt;
      }

      let upInput = downTargets[bloomLevels - 1];
      for (let i = bloomLevels - 2; i >= 0; i--) {
        const ut = upTargets[i];
        bloomUpPass.u.tA.value = upInput.texture;
        bloomUpPass.u.tB.value = downTargets[i].texture;
        (bloomUpPass.u.uPx.value as THREE.Vector2).set(
          1 / Math.max(1, upInput.width),
          1 / Math.max(1, upInput.height),
        );
        bloomUpPass.u.uR.value = 0.88;
        bloomUpPass.render(renderer, ut, ut.width, ut.height);
        upInput = ut;
      }

      const cu = compositePass.u;
      cu.tA.value = inkTarget.texture;
      cu.tB.value = upTargets[0].texture;
      cu.uNight.value = nightBlend;
      cu.uHal.value = 0.42 + (0.50 - 0.42) * nightBlend;
      cu.uExp.value = 1.06 + (1.12 - 1.06) * nightBlend;
      cu.uCon.value = 1.04 + (1.06 - 1.04) * nightBlend;
      cu.uSat.value = 1.12 + (1.08 - 1.12) * nightBlend;
      cu.uBloom.value = ((0.46 + 0.14 * nightBlend) / bloomLevels) * 1.6;
      (cu.uLift.value as THREE.Vector3).set(
        0.002 + (0.004 - 0.002) * nightBlend,
        0.004 + (0.008 - 0.004) * nightBlend,
        0.008 + (0.018 - 0.008) * nightBlend,
      );
      (cu.uGain.value as THREE.Vector3).set(
        1.02 + (0.96 - 1.02) * nightBlend,
        1.01 + (1.00 - 1.01) * nightBlend,
        0.99 + (1.06 - 0.99) * nightBlend,
      );
      cu.uCA.value = impact * 0.018 + boost * 0.008 + flight * 0.005;
      cu.uSlamRing.value = slamRingRadius;
      cu.uSlamAmp.value = slamRingAmp;
      cu.uReplayOptics.value = replayOpticsBlend;
      cu.uReplaySlowMo.value = replaySlowMo01;
      compositePass.render(renderer, gradedTarget, dw, dh);

      if (introActive && introNeedsLive && introProloguePass) {
        if (toScreen) {
          if (!presentParked) {
            presentTarget.setSize(2, 2);
            presentParked = true;
          }
          introProloguePass.render(renderer, gradedTarget.texture, null, dw, dh);
          return gradedTarget.texture;
        }
        if (presentParked || presentTarget.width !== dw || presentTarget.height !== dh) {
          presentTarget.setSize(dw, dh);
          presentParked = false;
        }
        introProloguePass.render(renderer, gradedTarget.texture, presentTarget, dw, dh);
        return presentTarget.texture;
      }

      let presentInputTex = gradedTarget.texture;
      if (transitionDirector?.active) {
        if (transitionParked || transitionTarget.width !== dw || transitionTarget.height !== dh) {
          transitionTarget.setSize(dw, dh);
          transitionParked = false;
        }
        transitionDirector.render(renderer, gradedTarget.texture, transitionTarget);
        presentInputTex = transitionTarget.texture;
      } else if (!transitionParked) {
        transitionTarget.setSize(2, 2);
        transitionParked = true;
      }

      presentDitherPass.u.tA.value = presentInputTex;
      if (toScreen) {
        if (!presentParked) {
          presentTarget.setSize(2, 2);
          presentParked = true;
        }
        presentDitherPass.render(renderer, null, dw, dh);
        typographyPass?.render(renderer, null, dw, dh);
        return gradedTarget.texture;
      }

      if (presentParked || presentTarget.width !== dw || presentTarget.height !== dh) {
        presentTarget.setSize(dw, dh);
        presentParked = false;
      }
      presentDitherPass.render(renderer, presentTarget, dw, dh);
      typographyPass?.render(renderer, presentTarget, dw, dh);
      return presentTarget.texture;
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = prevAutoClear;
      renderer.toneMapping = prevTone;
      renderer.setClearColor(savedClearColor, prevAlpha);
      renderer.setViewport(savedViewport);
      renderer.setScissor(savedScissor);
      renderer.setScissorTest(prevScissorTest);
    }
  };

  return {
    render(): void {
      if (disposed) return;
      renderPipeline(true);
    },
    renderToTexture(): THREE.Texture {
      if (disposed) return presentTarget.texture;
      return renderPipeline(false);
    },
    update(dt: number, t: number, state: BoatState, phase: RacePhase): void {
      timeAccum = t;
      impact *= Math.exp(-6.8 * dt);
      flash *= Math.exp(-11.5 * dt);
      warning *= Math.exp(-3.9 * dt);
      battle *= Math.exp(-4.2 * dt);
      boost += ((state.boosting ? 1 : 0) - boost) * (1 - Math.exp(-(state.boosting ? 14 : 3.4) * dt));
      const flightTarget = state.flightPhase === 'surface' ? 0 : Math.max(0.35, state.flightThrust);
      flight += (flightTarget - flight) * (1 - Math.exp(-(flightTarget > flight ? 10 : 3.6) * dt));

      if (slamRingAmp > 0.001) {
        slamRingRadius += slamRingSpeed * dt;
        slamRingAmp *= Math.exp(-5.4 * dt);
        if (slamRingRadius > 1.6) slamRingAmp = 0;
      } else {
        slamRingAmp = 0;
      }

      const replayTarget = replayOpticsActive ? 1 : 0;
      replayOpticsBlend += (replayTarget - replayOpticsBlend) * (1 - Math.exp(-8.5 * Math.max(0, dt)));
      if (!replayOpticsActive && replayOpticsBlend < 0.002) {
        replayOpticsBlend = 0;
      }

      transitionDirector?.update(dt);

      const cu = compositePass.u;
      cu.uBoost.value = boost;
      cu.uFlight.value = flight;
      cu.uPressure.value = state.flightPressure;
      cu.uAirBrake.value = state.flightAirBrake;
      cu.uDrift.value = state.drifting ? Math.max(0.25, state.boostCharge) : 0;
      cu.uImpact.value = impact;
      cu.uFlash.value = flash;
      cu.uWarning.value = phase === 'defeated' ? Math.max(0.2, warning) : warning;
      cu.uBattle.value = battle;
      cu.uReplayOptics.value = replayOpticsBlend;
      cu.uReplaySlowMo.value = replaySlowMo01;
    },
    pulse(kind: ImpactPulse, strength = 1): void {
      const s = Math.max(0, Math.min(1.5, strength));
      const impactGain =
        kind === 'gate'
          ? 0.2
          : kind === 'ready'
            ? 0.38
            : kind === 'lost'
              ? 0.34
              : kind === 'overtake'
                ? 0.32
                : kind === 'collision'
                  ? 0.48
                  : 1;
      impact = Math.max(impact, s * impactGain);
      const flashGain =
        kind === 'defeat'
          ? 0.72
          : kind === 'gate'
            ? 0.14
            : kind === 'overtake'
              ? 0.15
              : kind === 'lost'
                ? 0.12
                : 0.48;
      flash = Math.max(flash, s * flashGain);
      if (kind === 'overtake') battle = Math.max(battle, s);
      if (kind === 'defeat' || kind === 'lost') warning = Math.max(warning, s);
      if (kind === 'boost' || kind === 'launch' || kind === 'collision' || kind === 'defeat' || kind === 'finish') {
        slamRingRadius = 0.04;
        slamRingAmp = Math.max(slamRingAmp, Math.min(1.1, s * (kind === 'collision' ? 0.95 : 0.75)));
        slamRingSpeed = kind === 'launch' ? 3.1 : 2.5;
      }
    },
    setSize(w: number, h: number, pr: number): void {
      dw = Math.max(1, Math.floor(w * pr));
      dh = Math.max(1, Math.floor(h * pr));
      hdrTarget.setSize(dw, dh);
      inkTarget.setSize(dw, dh);
      gradedTarget.setSize(dw, dh);
      if (!meniscusParked) meniscusTarget.setSize(dw, dh);
      if (!transitionParked) transitionTarget.setSize(dw, dh);
      if (!presentParked) presentTarget.setSize(dw, dh);
      for (let i = 0; i < bloomLevels; i++) {
        const bw = Math.max(1, Math.floor(dw / (bloomDivShift << i)));
        const bh = Math.max(1, Math.floor(dh / (bloomDivShift << i)));
        downTargets[i].setSize(bw, bh);
        upTargets[i].setSize(bw, bh);
      }
      updateEdgeScaling(dh);
      meniscusPass?.setSize?.(dw, dh);
    },
    setNightBlend(value: number): void {
      nightBlend = Math.max(0, Math.min(1, value));
    },
    setMeniscusState(state: MeniscusState): void {
      meniscusState = state;
    },
    setTransitionDirector(td: TransitionDirector | null): void {
      transitionDirector = td;
      td?.attachRenderer(renderer);
    },
    setTypographyPass(pass: TypographyPassLike | null): void {
      typographyPass = pass;
    },
    setIntroProloguePass(pass: IntroProloguePassLike | null): void {
      introProloguePass = pass;
    },
    setReplayOptics(active: boolean, slowMo01 = 0): void {
      replayOpticsActive = active;
      replaySlowMo01 = Math.max(0, Math.min(1, slowMo01));
    },
    getGradedTarget(): THREE.WebGLRenderTarget {
      return gradedTarget;
    },
    warmup(r: THREE.WebGLRenderer): void {
      if (disposed) return;
      const prevTarget = r.getRenderTarget();
      const prevAutoClear = r.autoClear;
      const prevTone = r.toneMapping;
      r.getViewport(savedViewport);
      const prevScissorTest = r.getScissorTest();
      try {
        r.autoClear = false;
        r.toneMapping = THREE.NoToneMapping;
        r.setScissorTest(false);
        for (const p of allPasses) {
          r.setRenderTarget(inkTarget);
          r.setViewport(0, 0, inkTarget.width, inkTarget.height);
          r.compile(p.scene, dummyCam);
        }
        meniscusPass?.warmup?.(r);
        transitionDirector?.warmup(r);
        typographyPass?.warmup?.(r);
      } finally {
        r.setRenderTarget(prevTarget);
        r.autoClear = prevAutoClear;
        r.toneMapping = prevTone;
        r.setViewport(savedViewport);
        r.setScissorTest(prevScissorTest);
      }
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const p of allPasses) p.dispose();
      allPasses.length = 0;
      fsGeo.dispose();
      hdrTarget.dispose();
      meniscusTarget.dispose();
      inkTarget.dispose();
      gradedTarget.dispose();
      transitionTarget.dispose();
      presentTarget.dispose();
      for (const t of downTargets) t.dispose();
      for (const t of upTargets) t.dispose();
    },
  };
}

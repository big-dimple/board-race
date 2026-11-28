/**
 * toonMaterial.ts — Linear HDR Stylized 3-Layer cel surface shader.
 *
 * Color pipeline: THREE.ColorManagement.enabled = false, so palette hex values
 * are loaded verbatim into uniforms and converted to Linear HDR via toLin()
 * inside the shader before lighting, wetness, underwater caustics, and haze.
 * Outputs Linear HDR for the AgX/ACES cinema post pipeline.
 */
import * as THREE from 'three';
import { PALETTE } from '../core/palette';
import { NIGHT_PALETTE } from '../core/nightPalette';
import type { TimeOfDay } from '../core/timeOfDay';
import { WAVES_GLSL } from '../water/waves';
import type { OceanField } from '../water/oceanField';

/** The ONE light direction: world space, pointing TOWARD the sun/moon. Shared by sky, water spec and every toon material. */
export const SUN_DIR: THREE.Vector3 = new THREE.Vector3(
  PALETTE.sunDir[0],
  PALETTE.sunDir[1],
  PALETTE.sunDir[2],
).normalize();

/**
 * The visible sun sits low over the horizon (NFS-style "race into the sun"
 * key light) so the chase view reads a real sun disc, warm haze and a
 * sunward reflection lane on the water. Sky presentation and sun-facing
 * camera scenarios use this source; scene materials continue to use SUN_DIR.
 */
export const VISIBLE_SUN_DIR: THREE.Vector3 = new THREE.Vector3(
  SUN_DIR.x,
  SUN_DIR.y * 0.3,
  SUN_DIR.z,
).normalize();

export interface ToonOptions {
  color: number;
  map?: THREE.Texture;
  rimColor?: number; rimStrength?: number; rimPower?: number; rimThreshold?: number;
  specColor?: number; specThreshold?: number;
  emissive?: number; emissiveIntensity?: number;
  /** Multiply the uniform albedo by the geometry's RGB color attribute. */
  vertexColors?: boolean;
}

/** Palette hex -> THREE.Color verbatim (sRGB numbers converted in-shader via toLin). */
function flat(hex: number): THREE.Color {
  return new THREE.Color().setHex(hex, THREE.NoColorSpace);
}

const daySunDir = new THREE.Vector3(PALETTE.sunDir[0], PALETTE.sunDir[1], PALETTE.sunDir[2]).normalize();
const nightMoonDir = new THREE.Vector3(NIGHT_PALETTE.moonDir[0], NIGHT_PALETTE.moonDir[1], NIGHT_PALETTE.moonDir[2]).normalize();

const fallbackCauTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
fallbackCauTex.needsUpdate = true;

const sharedSunDir = SUN_DIR;
const sharedSkyMid = flat(PALETTE.skyMid);
const sharedShadowFloor = flat(0x1e1b3a);
const sharedUpTintColor = flat(PALETTE.skyHorizon);
const sharedFogColor = flat(PALETTE.skyHorizon);
const sharedNightBlend = { value: 0.0 };
const sharedWetness = { value: 0.0 };
const sharedTime = { value: 0.0 };
const sharedCauTex: THREE.IUniform<THREE.Texture> = { value: fallbackCauTex };
const sharedHasCau = { value: 0.0 };

const daySkyMid = flat(PALETTE.skyMid);
const nightSkyMid = flat(NIGHT_PALETTE.skyMid);
const dayShadowFloor = flat(0x1e1b3a);
const nightShadowFloor = flat(0x14223d);
const dayUpTintColor = flat(PALETTE.skyHorizon);
const nightUpTintColor = flat(0x2a4e78);
const dayFogColor = flat(PALETTE.skyHorizon);
const nightFogColor = flat(NIGHT_PALETTE.skyHorizon);

export function setToonTimeOfDay(tod: TimeOfDay, blend?: number): void {
  const b = blend !== undefined ? blend : tod === 'night' ? 1.0 : 0.0;
  const clamped = Math.max(0, Math.min(1, b));
  sharedNightBlend.value = clamped;
  sharedSunDir.lerpVectors(daySunDir, nightMoonDir, clamped).normalize();
  sharedSkyMid.lerpColors(daySkyMid, nightSkyMid, clamped);
  sharedShadowFloor.lerpColors(dayShadowFloor, nightShadowFloor, clamped);
  sharedUpTintColor.lerpColors(dayUpTintColor, nightUpTintColor, clamped);
  sharedFogColor.lerpColors(dayFogColor, nightFogColor, clamped);
}

export function updateToonTimeOfDay(tod: TimeOfDay, blend?: number): void {
  setToonTimeOfDay(tod, blend);
}

export function setToonOceanField(field: OceanField | null): void {
  if (field) {
    sharedCauTex.value = field.textures.tCau;
    sharedHasCau.value = 1.0;
  } else {
    sharedCauTex.value = fallbackCauTex;
    sharedHasCau.value = 0.0;
  }
}

export function setPlayerWetness(wetness: number): void {
  sharedWetness.value = Math.max(0, Math.min(1, wetness));
}

export function setToonTime(time: number): void {
  sharedTime.value = time;
}

const vertexShader = /* glsl */ `
varying vec3 vWorldNormal;
varying vec3 vWorldPos;
#ifdef USE_ALBEDO_MAP
varying vec2 vUv;
#endif

#ifdef USE_VERTEX_COLOR
varying vec3 vVertexColor;
#endif

#include <skinning_pars_vertex>

void main() {
  #ifdef USE_ALBEDO_MAP
  vUv = uv;
  #endif
  vec3 transformed = vec3(position);
  vec3 objectNormal = vec3(normal);
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <skinning_vertex>

  vWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
  vec4 worldPos = modelMatrix * vec4(transformed, 1.0);
  vWorldPos = worldPos.xyz;
  #ifdef USE_VERTEX_COLOR
  vVertexColor = color.rgb;
  #endif
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const fragmentShader = /* glsl */ `
#ifdef USE_ALBEDO_MAP
uniform sampler2D uMap;
varying vec2 vUv;
#endif
uniform vec3 uColor;
uniform vec3 uSunDir;
uniform vec3 uSkyMid;
uniform float uShadowTint;
uniform vec3 uShadowFloor;
uniform vec3 uRimColor;
uniform float uRimStrength;
uniform float uRimPower;
uniform float uRimThreshold;
uniform vec3 uSpecColor;
uniform float uSpecPower;
uniform float uSpecThreshold;
uniform float uSpecThreshold2;
uniform vec3 uEmissive;
uniform float uEmissiveIntensity;
uniform vec3 uUpTintColor;
uniform float uUpTint;
uniform vec3 uFogColor;
uniform float uFogBand1;
uniform float uFogBand2;
uniform float uFogStrength;
uniform float uNightBlend;

uniform float uWetness;
uniform float uPlayerWetness;
uniform float uTime;
uniform sampler2D uCauTex;
uniform float uHasCau;

varying vec3 vWorldNormal;
varying vec3 vWorldPos;
#ifdef USE_VERTEX_COLOR
varying vec3 vVertexColor;
#endif

${WAVES_GLSL}

vec3 toLin(vec3 c) {
  return pow(max(c, 0.0), vec3(2.2));
}

void main() {
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);

  vec3 albedo = toLin(uColor);
  #ifdef USE_ALBEDO_MAP
  albedo *= toLin(texture2D(uMap, vUv).rgb);
  #endif
  #ifdef USE_VERTEX_COLOR
  albedo *= toLin(vVertexColor);
  #endif

  float seaH = waveHeight(vWorldPos.xz, uTime);
  float dep = seaH - vWorldPos.y;
  float under = smoothstep(-0.02, 0.06, dep);
  float splashWet = smoothstep(0.22, -0.02, -dep) * 0.65;
  float wet = clamp(max(max(uWetness, uPlayerWetness), splashWet), 0.0, 1.0);

  // Layer 1: 8-band cel diffuse in Linear HDR with hue-shifted shadow
  float ndl = clamp(dot(N, L) * 0.5 + 0.5, 0.0, 1.0);
  float band = 0.46
    + step(0.125, ndl) * 0.08
    + step(0.250, ndl) * 0.08
    + step(0.375, ndl) * 0.08
    + step(0.500, ndl) * 0.08
    + step(0.625, ndl) * 0.08
    + step(0.750, ndl) * 0.07
    + step(0.875, ndl) * 0.07;

  float shadowTintEffective = mix(uShadowTint, 0.55, uNightBlend);
  vec3 skyMidLin = toLin(uSkyMid);
  vec3 shadowAlbedo = albedo * mix(vec3(1.0), skyMidLin, shadowTintEffective);
  shadowAlbedo += albedo * vec3(0.018, 0.036, 0.072) * uNightBlend;

  vec3 sunGain = mix(vec3(1.16, 1.08, 0.96), vec3(0.60, 0.72, 0.94), uNightBlend);
  vec3 color = mix(shadowAlbedo, albedo * sunGain, band);

  // Layer 2: Hemisphere sky/ocean bounce + crisp upward tint + shadow floor
  vec3 upTintLin = toLin(uUpTintColor);
  vec3 skyBounce = mix(upTintLin, vec3(0.14, 0.30, 0.58), 0.35);
  skyBounce = mix(skyBounce, vec3(0.035, 0.09, 0.22), uNightBlend);
  vec3 oceanBounce = mix(vec3(0.028, 0.13, 0.16), vec3(0.012, 0.055, 0.095), uNightBlend);
  vec3 hemi = mix(oceanBounce, skyBounce, N.y * 0.5 + 0.5);
  color += albedo * hemi * 0.28;

  float up = step(mix(0.72, 0.65, uNightBlend), N.y) * (uUpTint + 0.04 * uNightBlend);
  color = mix(color, upTintLin * 1.08, up);
  color = max(color, toLin(uShadowFloor));

  // Layer 3: Banded specular + wet surface sheen + warm/cool Fresnel rim + emissive
  vec3 H = normalize(L + V);
  float spec = pow(max(dot(N, H), 0.0), uSpecPower);
  float specBand = step(uSpecThreshold, spec) * 0.45
                 + step(uSpecThreshold2, spec) * 0.55;
  vec3 specColLin = mix(toLin(uSpecColor) * 1.45, vec3(0.68, 0.90, 1.20), uNightBlend * 0.5);
  color += specColLin * specBand;

  // Wetness darkens porous/painted albedo slightly and adds crisp specular sheen
  color *= mix(1.0, 0.74, wet * 0.65);
  float wetSheen = pow(max(dot(N, H), 0.0), 22.0) * wet * 0.50;
  color += mix(vec3(1.15, 0.94, 0.68), vec3(0.45, 0.82, 1.15), uNightBlend) * wetSheen;

  float fresnel = pow(1.0 - max(dot(N, V), 0.0), mix(uRimPower, 2.2, uNightBlend));
  float rimThresh = mix(uRimThreshold, 0.50, uNightBlend);
  float rim = step(rimThresh, fresnel) * (uRimStrength + 0.35 * uNightBlend);
  vec3 dayRimWarm = mix(toLin(uRimColor), vec3(1.30, 0.92, 0.50), 0.35);
  vec3 nightRimHue = vec3(0.18, 0.82, 1.12);
  vec3 effectiveRimColor = mix(dayRimWarm, nightRimHue, uNightBlend * 0.85);
  color += effectiveRimColor * rim;

  color += toLin(uEmissive) * uEmissiveIntensity * 1.35;

  // Below live wave height: Beer-Lambert teal absorption + tCau caustics
  if (under > 0.001) {
    float subDepth = max(dep, 0.0);
    vec3 ab = exp(-vec3(0.30, 0.085, 0.10) * subDepth * 1.2);
    float cau = 1.0;
    if (uHasCau > 0.5) {
      vec2 sunW = normalize(vec2(L.x, L.z) + vec2(1e-5)) * 0.4;
      vec2 q = vWorldPos.xz - sunW * subDepth;
      float lodC = clamp(1.2 + subDepth * 0.22, 0.0, 4.0);
      float cA = textureLod(uCauTex, q / 5.7, lodC).x;
      float cB = textureLod(uCauTex, mat2(0.8, 0.6, -0.6, 0.8) * q / (5.7 * 1.73) + 0.37, lodC).x;
      cau = pow(max(cA * 0.55 + cB * 0.55, 0.0), 1.5);
    }
    vec3 sunWater = mix(vec3(0.82, 0.98, 0.88), vec3(0.16, 0.42, 0.52), uNightBlend);
    vec3 underCol = albedo * ab * (
      sunWater * (0.45 + 0.55 * max(dot(N, L), 0.0)) * mix(0.62, cau, 0.72) +
      vec3(0.015, 0.068, 0.078)
    );
    color = mix(color, underCol, under);
  }

  // Smooth exponential horizon haze matching sky/ocean horizon
  float dist = distance(vWorldPos, cameraPosition);
  float fogExp = (1.0 - exp(-max(dist - 40.0, 0.0) * 0.00085)) * uFogStrength;
  vec3 fogLin = mix(
    toLin(uFogColor) * mix(1.02, 0.85, uNightBlend),
    mix(vec3(0.45, 0.48, 0.50), vec3(0.012, 0.032, 0.082), uNightBlend),
    0.35
  );
  color = mix(color, fogLin, clamp(fogExp, 0.0, 0.88));

  gl_FragColor = vec4(color, 1.0);
}
`;

/**
 * Build a cel-shaded material. The sun is a baked uniform (SUN_DIR) — no
 * three.js lights involved. All thresholds/strengths live in
 * `material.uniforms` for screenshot-driven tuning.
 */

export interface SharedToonUniforms {
  readonly uSunDir: { value: THREE.Vector3 };
  readonly uSkyMid: { value: THREE.Color };
  readonly uShadowFloor: { value: THREE.Color };
  readonly uUpTintColor: { value: THREE.Color };
  readonly uFogColor: { value: THREE.Color };
  readonly uNightBlend: { value: number };
  readonly uPlayerWetness: { value: number };
  readonly uTime: { value: number };
  readonly uCauTex: THREE.IUniform<THREE.Texture>;
  readonly uHasCau: { value: number };
}

export function getSharedToonUniforms(): SharedToonUniforms {
  return {
    uSunDir: { value: sharedSunDir },
    uSkyMid: { value: sharedSkyMid },
    uShadowFloor: { value: sharedShadowFloor },
    uUpTintColor: { value: sharedUpTintColor },
    uFogColor: { value: sharedFogColor },
    uNightBlend: sharedNightBlend,
    uPlayerWetness: sharedWetness,
    uTime: sharedTime,
    uCauTex: sharedCauTex,
    uHasCau: sharedHasCau,
  };
}

export function createToonMaterial(opts: ToonOptions): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'CelToon',
    defines: { ...(opts.vertexColors ? { USE_VERTEX_COLOR: 1 } : {}), ...(opts.map ? { USE_ALBEDO_MAP: 1 } : {}) },
    vertexColors: opts.vertexColors ?? false,
    toneMapped: false,
    uniforms: {
      uMap: { value: opts.map ?? null },
      uColor: { value: flat(opts.color) },
      uSunDir: { value: sharedSunDir },
      uSkyMid: { value: sharedSkyMid },
      uShadowTint: { value: 0.42 },
      uShadowFloor: { value: sharedShadowFloor },
      uRimColor: { value: flat(opts.rimColor ?? PALETTE.sparkle) },
      uRimStrength: { value: (opts.rimStrength ?? 0.9) * 0.82 },
      uRimPower: { value: opts.rimPower ?? 2.6 },
      uRimThreshold: { value: opts.rimThreshold ?? 0.58 },
      uSpecColor: { value: flat(opts.specColor ?? 0xffffff) },
      uSpecPower: { value: 72.0 },
      uSpecThreshold: { value: Math.max(opts.specThreshold ?? 0.95, 0.95) },
      uSpecThreshold2: { value: 0.995 },
      uEmissive: { value: flat(opts.emissive ?? 0x000000) },
      uEmissiveIntensity: { value: opts.emissiveIntensity ?? 1.0 },
      uUpTintColor: { value: sharedUpTintColor },
      uUpTint: { value: 0.096 },
      uFogColor: { value: sharedFogColor },
      uFogBand1: { value: 260.0 },
      uFogBand2: { value: 760.0 },
      uFogStrength: { value: 1.0 },
      uNightBlend: sharedNightBlend,
      uWetness: { value: 0.0 },
      uPlayerWetness: sharedWetness,
      uTime: sharedTime,
      uCauTex: sharedCauTex,
      uHasCau: sharedHasCau,
    },
    vertexShader,
    fragmentShader,
  });
}

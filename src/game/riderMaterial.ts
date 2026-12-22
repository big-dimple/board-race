/**
 * riderMaterial.ts — Linear HDR Arcane-inspired PBR-cel materials with
 * fragment-shader crisp racing liveries & procedural woven carbon neoprene.
 *
 * Keeps 1 draw-call material for all 6 skinned riders, 1 for all rigid helmet
 * shells, and 1 for all iridium visors. Fragment-level `fwidth()` anti-aliasing
 * renders razor-sharp chevrons, piping, gauntlets, knee pucks, and carbon weave
 * at full screen resolution without blurry vertex-color gradients.
 *
 * Vertex attributes:
 *   - `color`    : saturated driver team color (constant per rider, zero smudge)
 *   - `aSurface` : [roughnessBase, metalnessBase, clearcoatOrSheen, bakedAO]
 *   - `aLivery`  : [uRadialOrAngle, vAlong, zoneId (0=torso,1=arm,2=leg,3=helmet), accentBias]
 */
import * as THREE from 'three';
import { PALETTE } from '../core/palette';
import { WAVES_GLSL } from '../water/waves';
import { getSharedToonUniforms } from '../cel/toonMaterial';
import { withViewGhost } from '../cel/viewGhost';

const suitVertexShader = /* glsl */ `
attribute vec4 aSurface;
attribute vec4 aLivery;

varying vec3 vWorldNormal;
varying vec3 vWorldPos;
varying vec3 vTeamColor;
varying vec4 vSurface;
varying vec4 vLivery;

#include <skinning_pars_vertex>

void main() {
  vec3 transformed = vec3(position);
  vec3 objectNormal = vec3(normal);
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <skinning_vertex>

  vWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
  vec4 worldPos = modelMatrix * vec4(transformed, 1.0);
  vWorldPos = worldPos.xyz;
  vTeamColor = color.rgb;
  vSurface = aSurface;
  vLivery = aLivery;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const suitFragmentShader = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSkyMid;
uniform vec3 uShadowFloor;
uniform vec3 uUpTintColor;
uniform vec3 uFogColor;
uniform float uNightBlend;
uniform float uPlayerWetness;
uniform float uWetness;
uniform float uTime;
uniform sampler2D uCauTex;
uniform float uHasCau;

varying vec3 vWorldNormal;
varying vec3 vWorldPos;
varying vec3 vTeamColor;
varying vec4 vSurface;
varying vec4 vLivery;

${WAVES_GLSL}

vec3 toLin(vec3 c) {
  return pow(max(c, 0.0), vec3(2.2));
}

// Anti-aliased band helper using screen-space derivatives
float bandMask(float val, float edge) {
  float w = max(fwidth(val) * 1.15, 0.004);
  return smoothstep(edge - w, edge + w, val);
}

void main() {
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(L + V);

  vec3 teamLin = toLin(vTeamColor);
  vec3 pearlLin = toLin(vec3(0.95, 0.97, 1.00));
  vec3 carbonLin = toLin(vec3(0.11, 0.14, 0.21));
  vec3 titaniumLin = toLin(vec3(0.58, 0.65, 0.75));
  vec3 tintBody = mix(pearlLin, teamLin, 0.11);

  float u = vLivery.x;
  float v = vLivery.y;
  float zone = floor(vLivery.z + 0.5);
  float variant = vLivery.w; // per-zone channel flag (e.g. >0.5 = matte carbon attachment/metal)

  float rough = vSurface.x;
  float metal = vSurface.y;
  float coat = vSurface.z;
  float bakedAO = clamp(vSurface.w, 0.35, 1.0);

  vec3 albedo = tintBody;
  float isWeave = 0.0;

  // Fragment-evaluated crisp MotoGP racing livery per anatomical zone
  if (zone < 0.5) {
    // TORSO (u = sin(theta)*cos? Actually u = cos(theta) side [-1..1], v = height [0..1], variant = rear [-1=front..+1=back])
    float rear = variant;
    float side = abs(u);
    float darkFlank = bandMask(side, 0.54) * (1.0 - bandMask(v, 0.78)) * bandMask(v, 0.14);
    float lowerPelvis = 1.0 - bandMask(v, 0.21);
    float collar = bandMask(v, 0.85);
    float collarTrim = bandMask(v, 0.81) * (1.0 - collar);

    // Back speed hump crisp V-chevron & central racing spine (visible to chase camera)
    float isBack = bandMask(rear, 0.32);
    float vDist = abs(side - clamp((v - 0.48) * 1.15, 0.0, 0.42));
    float backV = isBack * (1.0 - bandMask(vDist, 0.072)) * bandMask(v, 0.49) * (1.0 - bandMask(v, 0.81));
    float spineStripe = isBack * (1.0 - bandMask(side, 0.075)) * bandMask(v, 0.58) * (1.0 - bandMask(v, 0.81));
    float chestZip = (1.0 - bandMask(rear, -0.55)) * (1.0 - bandMask(side, 0.04)) * bandMask(v, 0.30) * (1.0 - bandMask(v, 0.80));
    float chestChevron = (1.0 - bandMask(rear, -0.45)) * (1.0 - bandMask(abs(v - 0.69 + side * 0.22), 0.040)) * (1.0 - bandMask(side, 0.58));

    // Sleek collarbone trim stripe flowing cleanly onto shoulders without thick bib collar
    float shStripe = bandMask(v, 0.775) * (1.0 - bandMask(v, 0.815)) * bandMask(side, 0.42);

    float carbonMask = clamp(max(max(darkFlank, lowerPelvis), max(collar, chestZip)), 0.0, 1.0);
    float accentMask = clamp(max(max(backV, spineStripe), max(chestChevron, max(shStripe, collarTrim))), 0.0, 1.0);

    albedo = mix(tintBody, carbonLin, carbonMask);
    albedo = mix(albedo, teamLin, accentMask);
    // Thin crisp titanium/carbon piping border around accent panels
    rough = mix(0.32, 0.62, carbonMask);
    rough = mix(rough, 0.24, accentMask);
    coat = mix(0.68, 0.16, carbonMask);
    coat = mix(coat, 0.86, accentMask);
    isWeave = carbonMask;
  } else if (zone < 1.5) {
    // ARM + GAUNTLET + GRIPPING GLOVE (u = outer[-1..+1], v = shoulder 0 -> fingers 1)
    float innerWear = 1.0 - bandMask(u, -0.22);
    float forearmAccent = (1.0 - bandMask(abs(v - 0.48), 0.11)) * bandMask(u, 0.15) * (1.0 - bandMask(abs(u - 0.55), 0.22));
    float cuff = bandMask(v, 0.61) * (1.0 - bandMask(v, 0.67));
    float glove = bandMask(v, 0.67);
    // Dorsal knuckle guard (variant > 0.3 = dorsal side)
    float knuckle = bandMask(v, 0.74) * (1.0 - bandMask(v, 0.84)) * bandMask(variant, 0.25);

    float carbonMask = clamp(max(max(innerWear * (1.0 - glove), cuff), knuckle), 0.0, 1.0);
    float accentMask = clamp(max(forearmAccent * (1.0 - cuff), glove * (1.0 - knuckle)), 0.0, 1.0);

    albedo = mix(tintBody, carbonLin, carbonMask);
    albedo = mix(albedo, teamLin, accentMask);
    rough = mix(0.32, 0.62, carbonMask);
    rough = mix(rough, 0.26, accentMask);
    coat = mix(0.66, 0.18, carbonMask);
    coat = mix(coat, 0.80, accentMask);
    isWeave = carbonMask;
  } else if (zone < 2.5) {
    // LEG + KNEE SLIDER + SCULPTED MOTOGP BOOT (u = outer[-1..+1], v = hip 0 -> toe 1)
    float innerGrip = (1.0 - bandMask(u, -0.26)) * (1.0 - bandMask(v, 0.62));
    float thighStripe = (1.0 - bandMask(abs(u - 0.62), 0.14)) * bandMask(v, 0.08) * (1.0 - bandMask(v, 0.27));
    float kneePuck = bandMask(v, 0.29) * (1.0 - bandMask(v, 0.39)) * bandMask(u, 0.22);
    float boot = bandMask(v, 0.63);
    float bootAccent = bandMask(v, 0.64) * (1.0 - bandMask(v, 0.72)) * bandMask(u, 0.05);
    float toeSlider = bandMask(v, 0.90) * bandMask(u, -0.35);

    float carbonMask = clamp(max(innerGrip, boot * (1.0 - bootAccent) * (1.0 - toeSlider)), 0.0, 1.0);
    float accentMask = clamp(max(max(thighStripe, kneePuck), bootAccent), 0.0, 1.0);

    albedo = mix(tintBody, carbonLin, carbonMask);
    albedo = mix(albedo, teamLin, accentMask);
    albedo = mix(albedo, titaniumLin, toeSlider);
    rough = mix(0.32, 0.60, carbonMask);
    rough = mix(rough, 0.25, accentMask);
    rough = mix(rough, 0.20, toeSlider);
    metal = mix(0.04, 0.84, toeSlider);
    coat = mix(0.66, 0.20, carbonMask);
    coat = mix(coat, 0.84, max(accentMask, toeSlider));
    isWeave = carbonMask * (1.0 - toeSlider);
  } else {
    // HELMET SHELL (u = |atan2(x,z)| [0=front..PI=back], v = normalized height [0..1], variant = sub-part [0=shell, 1=spoiler, 2=metal])
    if (variant > 1.5) {
      // Metallic visor pivot pods
      albedo = titaniumLin;
      rough = 0.20;
      metal = 0.86;
      coat = 0.72;
    } else if (variant > 0.5) {
      // Sculpted aero wing/peak/fin (crisp pearl-white secondary with thin team edge)
      albedo = mix(pearlLin, teamLin, 0.12);
      rough = 0.22;
      metal = 0.06;
      coat = 0.88;
    } else {
      // Full-face MotoGP dome shell + crisp racing spine + chin vent + eyeport gasket
      float frontDist = u; // 0 = front centerline, 3.14 = rear nape
      float rearMask = bandMask(frontDist, 2.74) * bandMask(v, 0.16);
      float sideStripe = (1.0 - bandMask(abs(frontDist - 1.52), 0.19)) * bandMask(v, 0.18) * (1.0 - bandMask(v, 0.78));
      float crownTip = bandMask(v, 0.84) * bandMask(frontDist, 0.95);
      float neckRoll = 1.0 - bandMask(v, 0.12);
      float chinVent = (1.0 - bandMask(frontDist, 0.40)) * (1.0 - bandMask(v, 0.23));
      // Eyeport rubber seal framing the recessed visor opening
      float eyeportRim = (1.0 - bandMask(frontDist, 0.98)) * bandMask(v, 0.21) * (1.0 - bandMask(v, 0.64));

      float pearlMask = clamp(max(max(rearMask, sideStripe), crownTip), 0.0, 1.0);
      float carbonMask = clamp(max(max(neckRoll, chinVent), eyeportRim), 0.0, 1.0);

      albedo = mix(teamLin, pearlLin, pearlMask);
      albedo = mix(albedo, carbonLin, carbonMask);
      rough = mix(0.18, 0.66, carbonMask);
      metal = mix(0.08, 0.04, carbonMask);
      coat = mix(0.92, 0.16, carbonMask);
      isWeave = carbonMask;
    }
  }

  // Procedural subtle woven carbon micro-pattern on neoprene/carbon panels
  if (isWeave > 0.01) {
    float wx = fract(vWorldPos.x * 54.0 + vWorldPos.z * 54.0);
    float wy = fract(vWorldPos.y * 54.0 - vWorldPos.z * 54.0);
    float twill = step(0.5, wx) * step(0.5, wy) + (1.0 - step(0.5, wx)) * (1.0 - step(0.5, wy));
    albedo *= mix(1.0, 0.86 + 0.26 * twill, isWeave * 0.75);
    rough = mix(rough, rough * (0.85 + 0.28 * twill), isWeave * 0.6);
  }

  float seaH = waveHeight(vWorldPos.xz, uTime);
  float dep = seaH - vWorldPos.y;
  float under = smoothstep(-0.02, 0.06, dep);
  float splashWet = smoothstep(0.24, -0.02, -dep) * 0.72;
  float wet = clamp(max(max(uWetness, uPlayerWetness), splashWet), 0.0, 1.0);

  albedo *= mix(1.0, 0.78, wet * (1.0 - metal) * 0.55);
  rough = mix(rough, max(0.10, rough * 0.42), wet * 0.85);

  float NoL = dot(N, L);
  float NoV = max(dot(N, V), 0.001);
  float NoH = max(dot(N, H), 0.0);
  float VoH = max(dot(V, H), 0.0);

  float wrap = clamp((NoL + 0.58) / 1.58, 0.0, 1.0);
  float softRamp = smoothstep(0.06, 0.92, wrap);
  float terminatorWrap = exp(-pow((NoL + 0.14) / 0.30, 2.0));

  vec3 skyMidLin = toLin(uSkyMid);
  vec3 shadowHue = mix(
    albedo * mix(vec3(0.42, 0.46, 0.64), skyMidLin * 0.72, 0.55),
    albedo * vec3(0.22, 0.30, 0.52),
    uNightBlend
  );
  vec3 terminatorTint = mix(vec3(0.11, 0.055, 0.03), vec3(0.02, 0.06, 0.12), uNightBlend);
  vec3 directSun = mix(vec3(1.22, 1.12, 0.98), vec3(0.58, 0.74, 0.98), uNightBlend);

  vec3 diffBase = albedo * (1.0 - metal * 0.85);
  vec3 color = mix(shadowHue, diffBase * directSun, softRamp) * mix(0.50, 1.0, bakedAO);
  color += diffBase * terminatorTint * terminatorWrap * bakedAO;

  vec3 upTintLin = toLin(uUpTintColor);
  vec3 skyBounce = mix(upTintLin * 0.72, vec3(0.14, 0.32, 0.64), 0.38);
  skyBounce = mix(skyBounce, vec3(0.04, 0.11, 0.25), uNightBlend);
  vec3 oceanBounce = mix(vec3(0.045, 0.20, 0.23), vec3(0.015, 0.075, 0.125), uNightBlend);
  vec3 hemi = mix(oceanBounce, skyBounce, N.y * 0.5 + 0.5);
  color += diffBase * hemi * 0.42 * bakedAO;

  float a = rough * rough;
  float a2 = a * a;
  float denom = NoH * NoH * (a2 - 1.0) + 1.0;
  float D = a2 / max(3.14159 * denom * denom, 0.0015);
  vec3 F0 = mix(vec3(0.045), albedo, metal);
  vec3 F = F0 + (1.0 - F0) * pow(1.0 - VoH, 5.0);
  float specNorm = clamp(D * 0.14, 0.0, 2.8);
  vec3 sunSpecCol = mix(vec3(1.38, 1.24, 1.04), vec3(0.68, 0.88, 1.22), uNightBlend);
  color += F * specNorm * sunSpecCol * (0.25 + 0.75 * softRamp) * bakedAO;

  float fresnel = pow(1.0 - NoV, 2.8);
  float isClearcoat = step(0.48, coat);
  float sheenWeight = (1.0 - isClearcoat) * (0.35 + 0.65 * (1.0 - coat));
  vec3 velvetCol = mix(albedo * 1.35 + vec3(0.10, 0.14, 0.22), vec3(0.16, 0.42, 0.62), uNightBlend * 0.5);
  color += velvetCol * pow(1.0 - NoV, 2.2) * 0.22 * sheenWeight * bakedAO;

  float coatPower = mix(24.0, 92.0, max(coat, wet));
  float coatGlint = pow(NoH, coatPower) * (isClearcoat * (coat - 0.35) * 0.85 + wet * 0.65);
  vec3 R = reflect(-V, N);
  float skyEnvUp = clamp(R.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 envRefl = mix(oceanBounce * 1.4, mix(upTintLin * 0.9, vec3(0.24, 0.48, 0.88), 0.45), pow(skyEnvUp, 0.7));
  envRefl = mix(envRefl, vec3(0.04, 0.14, 0.30), uNightBlend * 0.75);
  color += mix(vec3(1.0), envRefl, 0.45) * (coatGlint + fresnel * (0.32 * isClearcoat + 0.26 * wet));

  float sunRimAlign = clamp(dot(-V, L) * 0.5 + 0.7, 0.25, 1.0);
  vec3 rimTint = mix(vec3(0.88, 0.96, 1.15), vec3(0.24, 0.82, 1.16), uNightBlend);
  float rimAmt = pow(1.0 - NoV, 2.6) * mix(0.32, 0.55, uNightBlend) * sunRimAlign * bakedAO;
  color += rimTint * rimAmt;

  color = max(color, toLin(uShadowFloor) * 0.78 * bakedAO);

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
      sunWater * (0.45 + 0.55 * max(NoL, 0.0)) * mix(0.62, cau, 0.72) +
      vec3(0.015, 0.068, 0.078)
    );
    color = mix(color, underCol, under);
  }

  float dist = distance(vWorldPos, cameraPosition);
  float fogExp = 1.0 - exp(-max(dist - 40.0, 0.0) * 0.00085);
  vec3 fogLin = mix(
    toLin(uFogColor) * mix(1.02, 0.85, uNightBlend),
    mix(vec3(0.45, 0.48, 0.50), vec3(0.012, 0.032, 0.082), uNightBlend),
    0.35
  );
  color = mix(color, fogLin, clamp(fogExp, 0.0, 0.88));

  gl_FragColor = vec4(color, 1.0);
}
`;

const visorVertexShader = /* glsl */ `
attribute vec4 aSurface;

varying vec3 vWorldNormal;
varying vec3 vWorldPos;
varying vec3 vVertexColor;
varying vec4 vSurface;

void main() {
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPos.xyz;
  vVertexColor = color.rgb;
  vSurface = aSurface;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const visorFragmentShader = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uUpTintColor;
uniform vec3 uFogColor;
uniform float uNightBlend;
uniform float uPlayerWetness;
uniform float uWetness;
uniform float uTime;

varying vec3 vWorldNormal;
varying vec3 vWorldPos;
varying vec3 vVertexColor;
varying vec4 vSurface;

${WAVES_GLSL}

vec3 toLin(vec3 c) {
  return pow(max(c, 0.0), vec3(2.2));
}

void main() {
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);
  vec3 R = reflect(-V, N);
  vec3 H = normalize(L + V);

  vec3 iridiumTint = toLin(vVertexColor);
  float ao = clamp(vSurface.w, 0.4, 1.0);

  float seaH = waveHeight(vWorldPos.xz, uTime);
  float under = smoothstep(-0.02, 0.06, seaH - vWorldPos.y);
  float wet = clamp(max(uWetness, uPlayerWetness), 0.0, 1.0);

  vec3 glassBase = vec3(0.010, 0.014, 0.028) * ao;
  vec3 skyTop = mix(vec3(0.16, 0.42, 0.86), vec3(0.02, 0.06, 0.16), uNightBlend);
  vec3 horizonBand = mix(toLin(uUpTintColor) * 1.18, vec3(0.08, 0.24, 0.42), uNightBlend);
  vec3 seaRefl = mix(vec3(0.03, 0.20, 0.26), vec3(0.01, 0.06, 0.11), uNightBlend);

  float ry = R.y;
  vec3 env = ry >= 0.0
    ? mix(horizonBand, skyTop, pow(clamp(ry * 1.4, 0.0, 1.0), 0.65))
    : mix(horizonBand * 0.72, seaRefl, pow(clamp(-ry * 2.2, 0.0, 1.0), 0.55));

  float horizonStreak = exp(-abs(ry) * 14.0) * mix(0.68, 0.28, uNightBlend);
  float sunGlint = pow(max(dot(R, L), 0.0), mix(92.0, 48.0, wet)) * mix(1.9, 0.75, uNightBlend);
  float blinnBand = pow(max(dot(N, H), 0.0), 58.0) * 0.55;

  float NoV = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = mix(0.28, 0.94, pow(1.0 - NoV, 3.0));

  vec3 chromatic = mix(vec3(0.55, 0.82, 1.05), iridiumTint * 1.65, 0.78);
  vec3 color = glassBase + (env + vec3(horizonStreak)) * chromatic * fresnel * 0.74;
  color += mix(vec3(1.35, 1.25, 1.05), vec3(0.60, 0.88, 1.25), uNightBlend) * (sunGlint + blinnBand);

  if (under > 0.001) {
    color = mix(color, vec3(0.02, 0.10, 0.14) + glassBase, under * 0.8);
  }

  float dist = distance(vWorldPos, cameraPosition);
  float fogExp = 1.0 - exp(-max(dist - 40.0, 0.0) * 0.00085);
  vec3 fogLin = mix(
    toLin(uFogColor) * mix(1.02, 0.85, uNightBlend),
    mix(vec3(0.45, 0.48, 0.50), vec3(0.012, 0.032, 0.082), uNightBlend),
    0.35
  );
  color = mix(color, fogLin, clamp(fogExp, 0.0, 0.88));

  gl_FragColor = vec4(color, 1.0);
}
`;

function buildSharedUniforms(): Record<string, THREE.IUniform> {
  const shared = getSharedToonUniforms();
  return {
    uSunDir: shared.uSunDir,
    uSkyMid: shared.uSkyMid,
    uShadowFloor: shared.uShadowFloor,
    uUpTintColor: shared.uUpTintColor,
    uFogColor: shared.uFogColor,
    uNightBlend: shared.uNightBlend,
    uPlayerWetness: shared.uPlayerWetness,
    uWetness: { value: 0.0 },
    uTime: shared.uTime,
    uCauTex: shared.uCauTex,
    uHasCau: shared.uHasCau,
  };
}

let cachedSuitMat: THREE.ShaderMaterial | null = null;
export function createRiderSuitMaterial(): THREE.ShaderMaterial {
  if (cachedSuitMat) return cachedSuitMat;
  cachedSuitMat = withViewGhost(new THREE.ShaderMaterial({
    name: 'RiderAnatomicalSuit',
    vertexColors: true,
    toneMapped: false,
    uniforms: buildSharedUniforms(),
    vertexShader: suitVertexShader,
    fragmentShader: suitFragmentShader,
  }));
  return cachedSuitMat;
}

let cachedHelmetShellMat: THREE.ShaderMaterial | null = null;
export function createRiderHelmetShellMaterial(): THREE.ShaderMaterial {
  if (cachedHelmetShellMat) return cachedHelmetShellMat;
  cachedHelmetShellMat = withViewGhost(new THREE.ShaderMaterial({
    name: 'RiderHelmetShellPBR',
    vertexColors: true,
    toneMapped: false,
    uniforms: buildSharedUniforms(),
    vertexShader: suitVertexShader,
    fragmentShader: suitFragmentShader,
  }));
  return cachedHelmetShellMat;
}

let cachedVisorMat: THREE.ShaderMaterial | null = null;
export function createRiderVisorMaterial(): THREE.ShaderMaterial {
  if (cachedVisorMat) return cachedVisorMat;
  const shared = getSharedToonUniforms();
  cachedVisorMat = withViewGhost(new THREE.ShaderMaterial({
    name: 'RiderHelmetIridiumVisor',
    vertexColors: true,
    toneMapped: false,
    uniforms: {
      uSunDir: shared.uSunDir,
      uUpTintColor: shared.uUpTintColor,
      uFogColor: shared.uFogColor,
      uNightBlend: shared.uNightBlend,
      uPlayerWetness: shared.uPlayerWetness,
      uWetness: { value: 0.0 },
      uTime: shared.uTime,
    },
    vertexShader: visorVertexShader,
    fragmentShader: visorFragmentShader,
  }));
  void PALETTE;
  return cachedVisorMat;
}

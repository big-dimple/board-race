/**
 * Shared water spray (Linear HDR). Allocation-free multi-archetype fluid pools:
 *  1) Four-archetype fluid particles sharing one instanced draw call (`OceanField`
 *     mip-mapped Worley + fBm breakup, zero salt-and-pepper grain):
 *       - KIND_MIST (0): silky expanding sea-mist / vapor clouds
 *       - KIND_STREAK (1): velocity-stretched fluid whips (mist poof on re-entry)
 *       - KIND_BEAD (2): crisp sunlit refractive diamond droplets
 *       - KIND_PLUME (3): feathered directional rooster-tail / chine spray fans
 *  2) Open horseshoe landing crown + asymmetric side water wings + waveHeight-snapped
 *     surface boil apron (reserved cleanly for true impacts so wave chop stays crisp).
 *
 * Smoothly attenuates via setSubmersion() so underwater splash-dive stays unobstructed.
 */

import * as THREE from 'three';
import type { ISpray } from '../contracts';
import type { RenderQualityMode } from '../core/stage';
import { PALETTE } from '../core/palette';
import { NIGHT_PALETTE } from '../core/nightPalette';
import type { TimeOfDay } from '../core/timeOfDay';
import { WAVES_GLSL, waterHeight } from './waves';
import type { OceanField } from './oceanField';

const GRAVITY = 14;
const POOF_SPEED = -2.5;
const KIND_MIST = 0;
const KIND_STREAK = 1;
const KIND_BEAD = 2;
const KIND_PLUME = 3;

const LANDING_VOLUME_CAPACITY = 14;
const LANDING_DROPLETS: Record<RenderQualityMode, number> = {
  performance: 22,
  auto: 32,
  high: 44,
};

export interface SprayDebugState {
  activeDroplets: number;
  activeLandingVolumes: number;
  dropletCapacity: number;
  landingVolumeCapacity: number;
  landingEvents: number;
  playerLandingEvents: number;
  lastPlayerLandingBias: number;
  lastPlayerPortMultiplier: number;
  lastPlayerStarboardMultiplier: number;
  lastPlayerPortCount: number;
  lastPlayerStarboardCount: number;
  lastPlayerPortMeanLateralSpeed: number;
  lastPlayerStarboardMeanLateralSpeed: number;
}

function markActive(attribute: THREE.InstancedBufferAttribute, count: number): void {
  attribute.clearUpdateRanges();
  if (count > 0) attribute.addUpdateRange(0, count * attribute.itemSize);
  attribute.needsUpdate = true;
}

const DROPLET_VERT = /* glsl */ `
attribute vec3 aPos;
attribute vec3 aVelocity;
attribute float aSize;
attribute float aShade;
attribute float aAspect;
attribute float aAge;
attribute float aKind;

varying vec2 vUv;
varying float vShade;
varying float vAge;
varying float vKind;
varying float vSeed;
varying vec3 vViewDir;

void main() {
  vUv = uv;
  vShade = aShade;
  vAge = clamp(aAge, 0.0, 1.0);
  vKind = floor(aKind + 0.01);
  vSeed = fract(aKind);

  vec4 worldPos = modelMatrix * vec4(aPos, 1.0);
  vViewDir = normalize(worldPos.xyz - cameraPosition);
  vec4 center = viewMatrix * worldPos;

  vec2 along;
  vec2 across;
  if (vKind < 0.5) {
    // Sea-mist gently rolls in screen space instead of elongating like bullets
    float angle = vSeed * 6.2831853 + vAge * (vSeed - 0.5) * 1.1;
    float cs = cos(angle);
    float sn = sin(angle);
    along = vec2(-sn, cs);
    across = vec2(cs, sn);
  } else {
    vec2 travel = (mat3(viewMatrix * modelMatrix) * aVelocity).xy;
    along = length(travel) > 0.01 ? normalize(travel) : vec2(0.0, 1.0);
    across = vec2(along.y, -along.x);
  }

  center.xy += across * position.x * aSize + along * position.y * aSize * aAspect;
  gl_Position = projectionMatrix * center;
}
`;

const DROPLET_FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform float uNightBlend;
uniform float uTime;
uniform float uSubmersion;
uniform sampler2D uTN;
uniform float uHasField;

varying vec2 vUv;
varying float vShade;
varying float vAge;
varying float vKind;
varying float vSeed;
varying vec3 vViewDir;

vec3 toLin(vec3 c) {
  return pow(max(c, 0.0), vec3(2.2));
}

void main() {
  float subFade = 1.0 - smoothstep(0.22, 0.65, uSubmersion);
  if (subFade < 0.01) discard;

  vec2 p = vUv * 2.0 - 1.0;
  vec3 viewDir = normalize(vViewDir);
  vec3 sunDir = normalize(uSunDir);
  float sunBack = pow(max(dot(viewDir, sunDir), 0.0), 3.2);

  vec3 foamDay = toLin(vec3(0.96, 0.99, 1.0));
  vec3 waterDay = toLin(vec3(0.24, 0.72, 0.88));
  vec3 deepDay = toLin(vec3(0.08, 0.42, 0.58));

  // Moonlit silver-cerulean at night with restrained coastal cyan froth
  vec3 foamNight = toLin(vec3(0.54, 0.78, 0.86));
  vec3 waterNight = toLin(vec3(0.10, 0.28, 0.42));
  vec3 deepNight = toLin(vec3(0.04, 0.14, 0.24));

  vec3 foamCol = mix(foamDay, foamNight, uNightBlend);
  vec3 waterCol = mix(waterDay, waterNight, uNightBlend);
  vec3 deepCol = mix(deepDay, deepNight, uNightBlend);
  vec3 rimTint = mix(vec3(1.25, 0.94, 0.52), vec3(0.28, 0.56, 0.86), uNightBlend);

  vec3 col = foamCol;
  float alpha = 0.0;

  if (vKind < 0.5) {
    // ---- Archetype 0: Silky Sea-Mist / Vapor Cloud (zero high-freq grain) ----
    float distSq = dot(p, p);
    if (distSq > 1.0) discard;
    float r = sqrt(distSq);
    float radial = smoothstep(1.0, 0.16, r);
    float gauss = exp(-distSq * 2.6) * radial;

    float fbm = 0.56;
    float worley = 0.54;
    if (uHasField > 0.5) {
      vec2 nUv = vUv * 0.48 + vec2(vSeed * 3.13, vSeed * 1.87 - vAge * 0.26);
      fbm = texture2D(uTN, nUv).r;
      worley = texture2D(uTN, vUv * 0.78 + vec2(vSeed * 2.1, uTime * 0.08)).g;
    } else {
      fbm = 0.5 + 0.3 * sin(p.x * 3.6 + vSeed * 6.0) * cos(p.y * 3.6);
      worley = fbm;
    }

    float cloudDensity = mix(fbm, worley, 0.48);
    float erode = 0.18 + vAge * 0.40;
    float cloud = gauss * smoothstep(erode, erode + 0.48, cloudDensity + 0.22 * radial);
    float lifeEnv = smoothstep(0.0, 0.16, vAge) * (1.0 - smoothstep(0.28, 1.0, vAge));
    // Airy mist opacity avoids opaque white smudge while layering lush vapor
    alpha = cloud * lifeEnv * mix(0.34, 0.24, uNightBlend);

    float lit = clamp(0.50 + p.y * 0.28 + cloudDensity * 0.24, 0.0, 1.0);
    col = mix(waterCol, foamCol, 0.45 + 0.55 * lit);
    col += rimTint * sunBack * (0.20 + 0.34 * (1.0 - radial));
    col += vec3(0.02, 0.10, 0.11) * (uNightBlend * (1.0 - vAge) * 0.4);
  } else if (vKind < 1.5) {
    // ---- Archetype 1: Torn Velocity-Stretched Fluid Whip ----
    float headBias = smoothstep(-0.90, 0.68, p.y);
    float widthAtY = mix(0.18, 0.44, pow(headBias, 0.78));

    float worley = 0.55;
    float fbm = 0.55;
    if (uHasField > 0.5) {
      vec2 fUv = vec2(vUv.x * 0.65 + vSeed * 2.3, vUv.y * 1.15 - vAge * 0.45);
      worley = texture2D(uTN, fUv).g;
      fbm = texture2D(uTN, fUv * 0.65 + vec2(0.27, vSeed)).r;
    }

    float dx = abs(p.x) / max(widthAtY + (fbm - 0.5) * 0.18, 0.06);
    float dy = abs(p.y - 0.08);
    float r = length(vec2(dx, dy));
    if (r > 1.0) discard;
    float shape = smoothstep(1.0, 0.34, r);

    float tailBreak = mix(smoothstep(0.24 + vAge * 0.26, 0.74, worley * 0.68 + fbm * 0.40), 1.0, headBias * 0.76);
    float fade = smoothstep(0.0, 0.08, vAge) * (1.0 - smoothstep(0.50, 1.0, vAge));
    alpha = shape * tailBreak * fade * mix(0.76, 0.64, uNightBlend);

    float foamAmt = smoothstep(0.25, 0.88, shape * (0.42 + 0.58 * headBias));
    col = mix(waterCol, foamCol, foamAmt);
    col += rimTint * sunBack * (0.24 + 0.40 * (1.0 - foamAmt));
    col += vec3(0.02, 0.12, 0.13) * (uNightBlend * 0.35);
  } else if (vKind < 2.5) {
    // ---- Archetype 2: Pinpoint Sparkling Diamond Water Bead ----
    float r = length(vec2(p.x * 1.45, p.y));
    if (r > 1.0) discard;
    float bead = smoothstep(1.0, 0.28, r);
    float fade = 1.0 - smoothstep(0.58, 1.0, vAge);
    alpha = bead * fade * 0.90;

    col = mix(waterCol, foamCol, 0.55 + 0.45 * clamp(p.y + 0.3, 0.0, 1.0));
    float specCenter = exp(-dot(p - vec2(0.06, 0.18), p - vec2(0.06, 0.18)) * 10.0);
    float glint = (1.45 + 1.35 * sunBack) * mix(1.0, 0.45, uNightBlend);
    col += vec3(1.0, 0.97, 0.90) * specCenter * glint;
  } else {
    // ---- Archetype 3: Feathered Directional Spray Fan / Rooster-Tail Plume ----
    // Asymmetric fan: dense frothy core near -p.y shifting into soft Worley spray fingers toward +p.y
    float distSq = dot(p, p);
    if (distSq > 1.0) discard;
    float fanPos = clamp(p.y * 0.5 + 0.5, 0.0, 1.0); // 0 = hull root, 1 = outer spray tip
    float fanWidth = mix(0.46, 0.86, pow(fanPos, 0.65));
    float rFan = length(vec2(p.x / fanWidth, (p.y + 0.10) * 1.08));
    float env = smoothstep(1.0, 0.20, rFan) * smoothstep(1.0, 0.62, sqrt(distSq));

    float fbm = 0.56;
    float worleyA = 0.58;
    float worleyB = 0.54;
    if (uHasField > 0.5) {
      // Anisotropic along-velocity UV stretch reads as silky hydro ribbons instead of round foam cells
      vec2 pUv = vec2(vUv.x * 1.48 + vSeed * 2.71, vUv.y * 0.44 - vAge * 0.68 - uTime * 0.35);
      fbm = texture2D(uTN, pUv * 0.58).r;
      worleyA = texture2D(uTN, pUv * 0.92 + vec2(0.21, vSeed)).g;
      worleyB = texture2D(uTN, pUv * 1.55 - vec2(vAge * 0.36, 0.13)).g;
    }

    // Silky wind-sheared hydro spray: smooth fBm mist base modulated by soft Worley tendrils
    float sprayTex = fbm * 0.56 + worleyA * 0.30 + worleyB * 0.14;
    float thresh = 0.18 + vAge * 0.34 + fanPos * 0.16;
    float tendrils = smoothstep(thresh, thresh + 0.54, sprayTex + (1.0 - fanPos) * 0.22);
    float lifeEnv = smoothstep(0.0, 0.12, vAge) * (1.0 - smoothstep(0.42, 1.0, vAge));

    alpha = env * tendrils * lifeEnv * mix(0.62, 0.48, uNightBlend);

    float crestMix = clamp((1.0 - fanPos) * 0.25 + sprayTex * 0.72 + fanPos * 0.28, 0.0, 1.0);
    col = mix(deepCol, waterCol, smoothstep(0.12, 0.48, crestMix));
    col = mix(col, foamCol, smoothstep(0.42, 0.88, crestMix));
    col += rimTint * sunBack * (0.24 + 0.42 * fanPos);
    col += vec3(0.02, 0.14, 0.14) * (uNightBlend * (0.3 + 0.7 * crestMix) * 0.45);
  }

  if (alpha < 0.008) discard;
  if (vShade > 1.5) col *= 0.82;
  else if (vShade > 0.5) col *= 0.90;

  gl_FragColor = vec4(col, alpha * subFade);
}
`;

function smoothstepVal(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function buildLandingVolumeGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const parts: number[] = [];
  const edges: number[] = [];
  const crests: number[] = [];
  const indices: number[] = [];
  const push = (
    x: number,
    y: number,
    z: number,
    u: number,
    v: number,
    part: number,
    edge: number,
    crest: number,
  ): number => {
    const index = positions.length / 3;
    positions.push(x, y, z);
    uvs.push(u, v);
    parts.push(part);
    edges.push(edge);
    crests.push(crest);
    return index;
  };

  // Part 0: Open U-shaped bow & lateral splash crown (open aft wedge so chase camera sees the transom clearly)
  const crownSegments = 28;
  const crownRows = [
    { radius: 0.44, height: -0.08, edge: 0.20, crest: 0.0 },
    { radius: 0.72, height: 0.42, edge: 0.80, crest: 0.45 },
    { radius: 0.92, height: 0.94, edge: 1.0, crest: 0.82 },
    { radius: 1.12, height: 1.16, edge: 0.94, crest: 1.0 },
    { radius: 1.30, height: 0.88, edge: 0.68, crest: 0.86 },
    { radius: 1.46, height: 0.12, edge: 0.08, crest: 0.24 },
  ];
  const crownGrid: number[][] = [];
  // Sweep from starboard-aft (-PI*0.18) around bow (+PI*0.5) to port-aft (PI*1.18) — completely open directly behind stern!
  const startAng = -Math.PI * 0.14;
  const sweepAng = Math.PI * 1.28;
  for (let along = 0; along <= crownSegments; along++) {
    const u = along / crownSegments;
    const angle = startAng + u * sweepAng;
    const endFade = Math.pow(Math.sin(u * Math.PI), 0.55);
    const scallop = 0.86
      + 0.12 * Math.cos(angle * 7.0 + 0.4)
      + 0.07 * Math.sin(angle * 13.0 - 0.9);
    const row: number[] = [];
    for (let r = 0; r < crownRows.length; r++) {
      const band = crownRows[r];
      const rad = band.radius * (0.94 + 0.06 * scallop);
      const ht = band.height * scallop * (0.55 + 0.45 * endFade);
      row.push(push(
        Math.cos(angle) * rad,
        ht,
        Math.sin(angle) * rad * 0.82 + 0.15,
        u * 2.0,
        r / (crownRows.length - 1),
        0,
        band.edge * endFade,
        band.crest,
      ));
    }
    crownGrid.push(row);
  }
  for (let along = 0; along < crownSegments; along++) {
    for (let band = 0; band < crownRows.length - 1; band++) {
      const a = crownGrid[along][band];
      const b = crownGrid[along + 1][band];
      const c = crownGrid[along][band + 1];
      const d = crownGrid[along + 1][band + 1];
      indices.push(a, b, c, c, b, d);
    }
  }

  // Part 1: Broad curved asymmetric port/starboard side splash wings
  for (const side of [-1, 1]) {
    const plumeSegments = 16;
    const plumeBands = 5;
    const plumeGrid: number[][] = [];
    for (let along = 0; along <= plumeSegments; along++) {
      const u = along / plumeSegments;
      const arc = Math.sin(u * Math.PI);
      const taper = Math.pow(arc, 0.55);
      const centerX = side * (0.64 + u * 0.92);
      const centerY = 0.05 + Math.pow(arc, 0.78) * 0.88;
      const centerZ = 0.25 - u * 0.96;
      const halfSpan = 0.05 + taper * 0.22;
      const row: number[] = [];
      for (let b = 0; b < plumeBands; b++) {
        const bf = b / (plumeBands - 1);
        const off = bf * 2.0 - 1.0;
        const archOut = (1.0 - off * off) * 0.14 * taper;
        const crestVal = smoothstepVal(0.15, 0.92, bf) * (0.55 + 0.45 * taper);
        const edgeVal = Math.sin(bf * Math.PI) * taper * (0.45 + 0.55 * bf);
        row.push(push(
          centerX + side * (off * halfSpan * 0.65 + archOut),
          centerY + off * halfSpan * 0.88,
          centerZ - bf * 0.18 * taper,
          u,
          bf,
          1,
          Math.max(0.08, edgeVal),
          crestVal,
        ));
      }
      plumeGrid.push(row);
    }
    for (let along = 0; along < plumeSegments; along++) {
      for (let band = 0; band < plumeBands - 1; band++) {
        const a = plumeGrid[along][band];
        const b = plumeGrid[along + 1][band];
        const c = plumeGrid[along][band + 1];
        const d = plumeGrid[along + 1][band + 1];
        if (side < 0) indices.push(a, b, c, c, b, d);
        else indices.push(a, c, b, c, d, b);
      }
    }
  }

  // Part 2: Annular outer surface whitewater boil (hollow core r>=0.75 so boat stern stays crisp!)
  const boilSegments = 32;
  const boilRadii = [
    { r: 0.75, edge: 0.10, crest: 0.35 },
    { r: 1.08, edge: 0.82, crest: 0.84 },
    { r: 1.52, edge: 0.88, crest: 0.94 },
    { r: 1.98, edge: 0.04, crest: 0.50 },
  ];
  const boilGrid: number[][] = [];
  for (let along = 0; along <= boilSegments; along++) {
    const u = along / boilSegments;
    const ang = u * Math.PI * 2;
    const wobble = 0.92 + 0.08 * Math.sin(ang * 5.0 + 0.7);
    const row: number[] = [];
    for (let b = 0; b < boilRadii.length; b++) {
      const band = boilRadii[b];
      const rad = band.r * wobble;
      row.push(push(
        Math.cos(ang) * rad,
        0.04,
        Math.sin(ang) * rad,
        u * 2.0,
        b / (boilRadii.length - 1),
        2,
        band.edge,
        band.crest,
      ));
    }
    boilGrid.push(row);
  }
  for (let along = 0; along < boilSegments; along++) {
    for (let band = 0; band < boilRadii.length - 1; band++) {
      const a = boilGrid[along][band];
      const b = boilGrid[along + 1][band];
      const c = boilGrid[along][band + 1];
      const d = boilGrid[along + 1][band + 1];
      indices.push(a, b, c, c, b, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('aPart', new THREE.Float32BufferAttribute(parts, 1));
  geometry.setAttribute('aEdge', new THREE.Float32BufferAttribute(edges, 1));
  geometry.setAttribute('aCrest', new THREE.Float32BufferAttribute(crests, 1));
  geometry.setIndex(indices);
  return geometry;
}

const LANDING_VERT = /* glsl */ `
uniform float uTime;

attribute float aPart;
attribute float aEdge;
attribute float aCrest;
attribute vec3 aOrigin;
attribute vec2 aForward;
attribute vec2 aRight;
attribute float aStrength;
attribute float aAge;
attribute float aScale;
attribute float aLateralBias;
attribute float aHeavy;

varying float vPart;
varying float vAlpha;
varying float vHeight;
varying float vCrest;
varying vec2 vFlowCoord;
varying float vAge;
varying float vHeavy;
varying vec3 vViewDir;

${WAVES_GLSL}

void main() {
  float age = clamp(aAge, 0.0, 1.0);
  float heavy = clamp(aHeavy, 0.0, 1.0);
  float attack = mix(0.28, 1.0, smoothstep(0.0, 0.08, age));
  float crownDecay = 1.0 - smoothstep(0.40, 0.92, age);
  float sheetDecay = 1.0 - smoothstep(0.32, 0.82, age);
  float boilDecay = 1.0 - smoothstep(0.44, 0.98, age);

  float isWing = step(0.5, aPart) * (1.0 - step(1.5, aPart));
  float isBoil = step(1.5, aPart);
  float decay = mix(mix(crownDecay, sheetDecay, isWing), boilDecay, isBoil);

  vec3 local = position;
  float spread = mix(0.72, 1.48 + heavy * 0.22, smoothstep(0.0, 0.68, age));
  float heightScale = attack * decay * mix(0.42, 1.18, heavy) * mix(0.84, 1.18, aStrength);

  if (isBoil > 0.5) {
    float boilSpread = mix(0.68, 1.56 + heavy * 0.28, smoothstep(0.0, 0.85, age));
    local.xz *= boilSpread * mix(0.82, 1.14, aStrength);
    local.y = 0.03;
  } else if (isWing > 0.5) {
    float plumeSide = sign(position.x);
    float biasMul = 1.0 + clamp(plumeSide * aLateralBias, -0.35, 0.45);
    local.x *= mix(0.88, 1.38, smoothstep(0.0, 0.72, age)) * biasMul;
    local.y *= heightScale * mix(0.78, 1.14, heavy) * biasMul;
    local.z -= age * (0.30 + aStrength * 0.22);
    local.y -= max(0.0, age - 0.36) * max(0.0, age - 0.36) * (1.45 + heavy * 0.40);
  } else {
    local.xz *= spread * mix(0.88, 1.12, aStrength);
    local.y *= heightScale;
    local.y -= max(0.0, age - 0.46) * max(0.0, age - 0.46) * 0.80;
  }

  vFlowCoord = local.xz;
  local *= aScale;

  vec2 worldXZ = aOrigin.xz + aRight * local.x + aForward * local.z;
  float worldY = isBoil > 0.5
    ? waveHeight(worldXZ, uTime) + 0.045
    : aOrigin.y + local.y;

  vec4 wp = modelMatrix * vec4(worldXZ.x, worldY, worldXZ.y, 1.0);
  vViewDir = normalize(wp.xyz - cameraPosition);
  vPart = aPart;
  vHeight = clamp(local.y / max(0.1, aScale * 2.0), 0.0, 1.0);
  vCrest = aCrest;
  vHeavy = heavy;
  vAlpha = aEdge * attack * decay * mix(0.64, 0.96, aStrength);
  vAge = age;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const LANDING_FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform float uNightBlend;
uniform float uTime;
uniform float uSubmersion;
uniform sampler2D uTN;
uniform float uHasField;

varying float vPart;
varying float vAlpha;
varying float vHeight;
varying float vCrest;
varying vec2 vFlowCoord;
varying float vAge;
varying float vHeavy;
varying vec3 vViewDir;

vec3 toLin(vec3 c) {
  return pow(max(c, 0.0), vec3(2.2));
}

void main() {
  float subFade = 1.0 - smoothstep(0.22, 0.65, uSubmersion);
  float alphaIn = vAlpha * subFade;
  if (alphaIn < 0.008) discard;

  vec3 water = mix(toLin(vec3(0.22, 0.68, 0.86)), toLin(vec3(0.09, 0.26, 0.40)), uNightBlend);
  vec3 foam = mix(toLin(vec3(0.97, 0.99, 1.0)), toLin(vec3(0.50, 0.78, 0.86)), uNightBlend);

  float isWing = step(0.5, vPart) * (1.0 - step(1.5, vPart));
  float isBoil = step(1.5, vPart);

  float laceA = 0.55;
  float laceB = 0.50;
  float fbm = 0.55;
  if (uHasField > 0.5) {
    vec2 uvA = vFlowCoord * 0.40 + vec2(0.0, -vAge * 0.30 - uTime * 0.10);
    vec2 uvB = vFlowCoord * 0.95 + vec2(vAge * 0.16, -uTime * 0.22);
    laceA = texture2D(uTN, uvA).g;
    laceB = texture2D(uTN, uvB).g;
    fbm = texture2D(uTN, vFlowCoord * 0.22).r;
  }

  float laceField = laceA * 0.56 + laceB * 0.32 + fbm * 0.16;
  float thresh = mix(0.20 + vAge * 0.28, 0.26 + vAge * 0.34, isBoil);
  float breakup = smoothstep(thresh, thresh + 0.42, laceField);

  float body = smoothstep(0.04, 0.34, vCrest) * (1.0 - smoothstep(0.62, 0.94, vCrest));
  float crest = smoothstep(0.48, 0.92, vCrest);

  float bodyAlpha = mix(mix(0.18, 0.10, isWing), 0.08, isBoil) * body;
  float crestAlpha = mix(mix(0.72, 0.62, isWing), 0.48, isBoil) * crest * breakup;
  float alpha = alphaIn * (bodyAlpha + crestAlpha) * mix(0.72, 1.0, vHeavy);
  if (alpha < 0.008) discard;

  float foamMix = clamp(mix(0.18, 0.94, crest) + laceA * 0.16, 0.0, 1.0);
  vec3 col = mix(water, foam, foamMix);
  col = mix(col, foam, crest * 0.06 + vHeight * 0.05);

  float sunBack = pow(max(dot(normalize(vViewDir), normalize(uSunDir)), 0.0), 3.4);
  vec3 rimTint = mix(vec3(1.25, 0.92, 0.48), vec3(0.28, 0.56, 0.86), uNightBlend);
  col += rimTint * sunBack * (0.16 + 0.38 * crest);
  col += vec3(0.02, 0.13, 0.14) * (uNightBlend * (0.25 + 0.75 * crest) * 0.42);

  gl_FragColor = vec4(col, alpha);
}
`;

export class SpraySystem implements ISpray {
  readonly object: THREE.Object3D;

  private readonly capacity: number;
  private readonly quality: RenderQualityMode;

  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly life: Float32Array;
  private readonly maxLife: Float32Array;
  private readonly size0: Float32Array;
  private readonly shade: Float32Array;
  private readonly renderSize: Float32Array;
  private readonly aspect: Float32Array;
  private readonly partAge: Float32Array;
  private readonly partKind: Float32Array;
  private readonly attrPos: THREE.InstancedBufferAttribute;
  private readonly attrVelocity: THREE.InstancedBufferAttribute;
  private readonly attrSize: THREE.InstancedBufferAttribute;
  private readonly attrShade: THREE.InstancedBufferAttribute;
  private readonly attrAspect: THREE.InstancedBufferAttribute;
  private readonly attrAge: THREE.InstancedBufferAttribute;
  private readonly attrKind: THREE.InstancedBufferAttribute;
  private readonly dropletGeometry: THREE.InstancedBufferGeometry;
  private readonly dropletMesh: THREE.Mesh;
  private activeCount = 0;
  private replacementCursor = 0;

  private readonly volumeOrigin = new Float32Array(LANDING_VOLUME_CAPACITY * 3);
  private readonly volumeForward = new Float32Array(LANDING_VOLUME_CAPACITY * 2);
  private readonly volumeRight = new Float32Array(LANDING_VOLUME_CAPACITY * 2);
  private readonly volumeStrength = new Float32Array(LANDING_VOLUME_CAPACITY);
  private readonly volumeLateralBias = new Float32Array(LANDING_VOLUME_CAPACITY);
  private readonly volumeAge = new Float32Array(LANDING_VOLUME_CAPACITY);
  private readonly volumeDuration = new Float32Array(LANDING_VOLUME_CAPACITY);
  private readonly volumeScale = new Float32Array(LANDING_VOLUME_CAPACITY);
  private readonly volumeHeavy = new Float32Array(LANDING_VOLUME_CAPACITY);
  private readonly attrVolumeOrigin: THREE.InstancedBufferAttribute;
  private readonly attrVolumeForward: THREE.InstancedBufferAttribute;
  private readonly attrVolumeRight: THREE.InstancedBufferAttribute;
  private readonly attrVolumeStrength: THREE.InstancedBufferAttribute;
  private readonly attrVolumeLateralBias: THREE.InstancedBufferAttribute;
  private readonly attrVolumeAge: THREE.InstancedBufferAttribute;
  private readonly attrVolumeScale: THREE.InstancedBufferAttribute;
  private readonly attrVolumeHeavy: THREE.InstancedBufferAttribute;
  private readonly volumeGeometry: THREE.InstancedBufferGeometry;
  private readonly volumeMesh: THREE.Mesh;
  private activeVolumes = 0;
  private volumeReplacementCursor = 0;
  private volumeStaticDirty = false;

  private landingEvents = 0;
  private playerLandingEvents = 0;
  private lastPlayerLandingBias = 0;
  private lastPlayerPortMultiplier = 1;
  private lastPlayerStarboardMultiplier = 1;
  private lastPlayerPortCount = 0;
  private lastPlayerStarboardCount = 0;
  private lastPlayerPortMeanLateralSpeed = 0;
  private lastPlayerStarboardMeanLateralSpeed = 0;
  private rngState = 0x51f15e7d;

  private readonly daySunDir = new THREE.Vector3(PALETTE.sunDir[0], PALETTE.sunDir[1], PALETTE.sunDir[2]).normalize();
  private readonly nightMoonDir = new THREE.Vector3(
    NIGHT_PALETTE.moonDir[0],
    NIGHT_PALETTE.moonDir[1],
    NIGHT_PALETTE.moonDir[2],
  ).normalize();
  private readonly sharedSunDir = this.daySunDir.clone();
  private readonly sharedNightBlend = { value: 0 };
  private readonly sharedTime = { value: 0 };
  private readonly sharedSubmersion = { value: 0 };
  private readonly fallbackTex: THREE.DataTexture;
  private readonly sharedTN: THREE.IUniform<THREE.Texture>;
  private readonly sharedHasField = { value: 0 };

  constructor(quality: RenderQualityMode = 'auto', capacity = 2600) {
    this.quality = quality;
    this.capacity = capacity;
    this.pos = new Float32Array(capacity * 3);
    this.vel = new Float32Array(capacity * 3);
    this.life = new Float32Array(capacity);
    this.maxLife = new Float32Array(capacity);
    this.size0 = new Float32Array(capacity);
    this.shade = new Float32Array(capacity);
    this.renderSize = new Float32Array(capacity);
    this.aspect = new Float32Array(capacity);
    this.partAge = new Float32Array(capacity);
    this.partKind = new Float32Array(capacity);

    this.fallbackTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 128]), 1, 1, THREE.RGBAFormat);
    this.fallbackTex.needsUpdate = true;
    this.sharedTN = { value: this.fallbackTex };

    const dyn = THREE.DynamicDrawUsage;

    const droplets = new THREE.InstancedBufferGeometry();
    droplets.setAttribute('position', new THREE.Float32BufferAttribute([
      -0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0,
    ], 3));
    droplets.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    droplets.setIndex([0, 1, 2, 0, 2, 3]);
    this.attrPos = new THREE.InstancedBufferAttribute(this.pos, 3).setUsage(dyn);
    this.attrVelocity = new THREE.InstancedBufferAttribute(this.vel, 3).setUsage(dyn);
    this.attrSize = new THREE.InstancedBufferAttribute(this.renderSize, 1).setUsage(dyn);
    this.attrShade = new THREE.InstancedBufferAttribute(this.shade, 1).setUsage(dyn);
    this.attrAspect = new THREE.InstancedBufferAttribute(this.aspect, 1).setUsage(dyn);
    this.attrAge = new THREE.InstancedBufferAttribute(this.partAge, 1).setUsage(dyn);
    this.attrKind = new THREE.InstancedBufferAttribute(this.partKind, 1).setUsage(dyn);
    droplets.setAttribute('aPos', this.attrPos);
    droplets.setAttribute('aVelocity', this.attrVelocity);
    droplets.setAttribute('aSize', this.attrSize);
    droplets.setAttribute('aShade', this.attrShade);
    droplets.setAttribute('aAspect', this.attrAspect);
    droplets.setAttribute('aAge', this.attrAge);
    droplets.setAttribute('aKind', this.attrKind);
    droplets.instanceCount = 0;
    this.dropletGeometry = droplets;

    this.dropletMesh = new THREE.Mesh(droplets, new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: this.sharedSunDir },
        uNightBlend: this.sharedNightBlend,
        uTime: this.sharedTime,
        uSubmersion: this.sharedSubmersion,
        uTN: this.sharedTN,
        uHasField: this.sharedHasField,
      },
      vertexShader: DROPLET_VERT,
      fragmentShader: DROPLET_FRAG,
      side: THREE.FrontSide,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    }));
    this.dropletMesh.name = 'spray-droplets';
    this.dropletMesh.frustumCulled = false;
    this.dropletMesh.visible = false;
    this.dropletMesh.renderOrder = 7;

    const volumeBase = buildLandingVolumeGeometry();
    const volumes = new THREE.InstancedBufferGeometry();
    volumes.index = volumeBase.index;
    for (const [name, attribute] of Object.entries(volumeBase.attributes)) volumes.setAttribute(name, attribute);
    this.attrVolumeOrigin = new THREE.InstancedBufferAttribute(this.volumeOrigin, 3).setUsage(dyn);
    this.attrVolumeForward = new THREE.InstancedBufferAttribute(this.volumeForward, 2).setUsage(dyn);
    this.attrVolumeRight = new THREE.InstancedBufferAttribute(this.volumeRight, 2).setUsage(dyn);
    this.attrVolumeStrength = new THREE.InstancedBufferAttribute(this.volumeStrength, 1).setUsage(dyn);
    this.attrVolumeLateralBias = new THREE.InstancedBufferAttribute(this.volumeLateralBias, 1).setUsage(dyn);
    this.attrVolumeAge = new THREE.InstancedBufferAttribute(this.volumeAge, 1).setUsage(dyn);
    this.attrVolumeScale = new THREE.InstancedBufferAttribute(this.volumeScale, 1).setUsage(dyn);
    this.attrVolumeHeavy = new THREE.InstancedBufferAttribute(this.volumeHeavy, 1).setUsage(dyn);
    volumes.setAttribute('aOrigin', this.attrVolumeOrigin);
    volumes.setAttribute('aForward', this.attrVolumeForward);
    volumes.setAttribute('aRight', this.attrVolumeRight);
    volumes.setAttribute('aStrength', this.attrVolumeStrength);
    volumes.setAttribute('aLateralBias', this.attrVolumeLateralBias);
    volumes.setAttribute('aAge', this.attrVolumeAge);
    volumes.setAttribute('aScale', this.attrVolumeScale);
    volumes.setAttribute('aHeavy', this.attrVolumeHeavy);
    volumes.instanceCount = 0;
    this.volumeGeometry = volumes;

    this.volumeMesh = new THREE.Mesh(volumes, new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: this.sharedSunDir },
        uNightBlend: this.sharedNightBlend,
        uTime: this.sharedTime,
        uSubmersion: this.sharedSubmersion,
        uTN: this.sharedTN,
        uHasField: this.sharedHasField,
      },
      vertexShader: LANDING_VERT,
      fragmentShader: LANDING_FRAG,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    }));
    this.volumeMesh.name = 'landing-splash-volume';
    this.volumeMesh.frustumCulled = false;
    this.volumeMesh.visible = false;
    this.volumeMesh.renderOrder = 6;

    const root = new THREE.Group();
    root.add(this.volumeMesh, this.dropletMesh);
    this.object = root;
  }

  setOceanField(field: OceanField | null): void {
    if (field) {
      this.sharedTN.value = field.textures.tN;
      this.sharedHasField.value = 1;
    } else {
      this.sharedTN.value = this.fallbackTex;
      this.sharedHasField.value = 0;
    }
  }

  setTimeOfDay(tod: TimeOfDay, blend?: number): void {
    const b = blend !== undefined ? blend : tod === 'night' ? 1.0 : 0.0;
    const clamped = Math.max(0, Math.min(1, b));
    this.sharedNightBlend.value = clamped;
    this.sharedSunDir.lerpVectors(this.daySunDir, this.nightMoonDir, clamped).normalize();
  }

  setSubmersion(submersion: number): void {
    this.sharedSubmersion.value = Math.max(0, Math.min(1, submersion));
  }

  warmup(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    const meshes = [this.volumeMesh, this.dropletMesh];
    const geometries = [this.volumeGeometry, this.dropletGeometry];
    const prevCounts = [this.activeVolumes, this.activeCount];
    const prevVis = meshes.map((m) => m.visible);
    for (let i = 0; i < meshes.length; i++) {
      geometries[i].instanceCount = 1;
      meshes[i].visible = true;
    }
    renderer.compile(this.object, camera);
    for (let i = 0; i < meshes.length; i++) {
      geometries[i].instanceCount = prevCounts[i];
      meshes[i].visible = prevVis[i] && prevCounts[i] > 0;
    }
  }

  burst(pos: THREE.Vector3, count: number, speed: number): void {
    const n = Math.min(count, this.capacity);
    for (let i = 0; i < n; i++) {
      const az = this.random() * Math.PI * 2;
      const r = 0.25 + this.random() * 0.75;
      const dx = Math.cos(az) * r;
      const dy = 0.55 + this.random() * 0.65;
      const dz = Math.sin(az) * r;
      const il = 1 / Math.hypot(dx, dy, dz);
      const s = speed * (0.48 + this.random() * 0.62) * il;

      const roll = this.random();
      if (roll < 0.36) {
        this.spawn(
          pos.x + (this.random() - 0.5) * 0.32,
          pos.y + 0.08 + this.random() * 0.14,
          pos.z + (this.random() - 0.5) * 0.32,
          dx * s * 0.54, dy * s * 0.45, dz * s * 0.54,
          0.34 + this.random() * 0.28,
          Math.min(0.68, (0.20 + 0.018 * speed) * (0.8 + this.random() * 0.42)),
          this.random() < 0.3 ? 1 : 0,
          1.0 + this.random() * 0.20,
          KIND_MIST,
        );
      } else if (roll < 0.66) {
        this.spawn(
          pos.x + (this.random() - 0.5) * 0.26,
          pos.y + 0.08,
          pos.z + (this.random() - 0.5) * 0.26,
          dx * s * 0.85, dy * s * 0.88, dz * s * 0.85,
          0.38 + this.random() * 0.26,
          Math.min(0.62, (0.18 + 0.016 * speed) * (0.78 + this.random() * 0.44)),
          this.random() < 0.25 ? 1 : 0,
          1.3 + this.random() * 0.4,
          KIND_PLUME,
        );
      } else if (roll < 0.88) {
        this.spawn(
          pos.x + (this.random() - 0.5) * 0.24,
          pos.y + 0.06,
          pos.z + (this.random() - 0.5) * 0.24,
          dx * s, dy * s, dz * s,
          0.46 + this.random() * 0.30,
          Math.min(0.32, (0.09 + 0.012 * speed) * (0.75 + this.random() * 0.42)),
          this.random() < 0.25 ? 1 : 0,
          1.9 + this.random() * 0.85,
          KIND_STREAK,
        );
      } else {
        this.spawn(
          pos.x + (this.random() - 0.5) * 0.22,
          pos.y + 0.08,
          pos.z + (this.random() - 0.5) * 0.22,
          dx * s * 1.15, dy * s * 1.12, dz * s * 1.15,
          0.52 + this.random() * 0.32,
          Math.min(0.085, 0.038 + 0.0024 * speed),
          0,
          1.25 + this.random() * 0.45,
          KIND_BEAD,
        );
      }
    }

    if (count >= 35 && speed >= 12) {
      const heavy = THREE.MathUtils.clamp((speed - 10) / 14, 0.45, 1.0);
      const fwd = _tmpFwd.set(0, 0, 1);
      const rgt = _tmpRight.set(1, 0, 0);
      this.spawnLandingVolume(pos, fwd, rgt, Math.min(1, speed / 22), 1.0 + heavy * 0.38, 0, heavy, 0.82);
    }
  }

  chine(
    pos: THREE.Vector3,
    forward: THREE.Vector3,
    right: THREE.Vector3,
    side: number,
    forwardSpeed: number,
    count = 1,
    turnIntensity = 0,
  ): void {
    const speedRatio = Math.max(0.25, Math.min(1.45, Math.max(0, forwardSpeed) / 34));
    const turn = THREE.MathUtils.clamp(turnIntensity, 0, 1);
    const rivalScale = count <= 1 && turn < 0.15 ? 0.68 : count <= 2 ? 0.84 : 1.0;

    // 1. Primary feathery hydro-spray plumes fanning continuously along the chine
    const plumeCount = turn > 0.2 ? 3 : 2;
    for (let k = 0; k < plumeCount; k++) {
      const longJitter = (k / Math.max(1, plumeCount)) * 1.15 - 0.35 + (this.random() - 0.5) * 0.25;
      const latSpeed = (2.1 + speedRatio * 2.2 + turn * 2.9) * (0.8 + this.random() * 0.4);
      const upSpeed = (1.35 + speedRatio * 1.2 + turn * 2.6) * (0.78 + this.random() * 0.42);
      const aftSpeed = (1.2 + speedRatio * 2.0 + turn * 1.4) * (0.8 + this.random() * 0.35);
      const inheritFwd = Math.min(4.2, forwardSpeed * 0.11);

      const ox = pos.x + right.x * side * (0.04 + this.random() * 0.14) - forward.x * longJitter;
      const oy = pos.y + 0.04 + this.random() * (0.08 + turn * 0.12);
      const oz = pos.z + right.z * side * (0.04 + this.random() * 0.14) - forward.z * longJitter;

      const vx = right.x * side * latSpeed + forward.x * (inheritFwd - aftSpeed);
      const vy = upSpeed;
      const vz = right.z * side * latSpeed + forward.z * (inheritFwd - aftSpeed);

      this.spawn(
        ox, oy, oz,
        vx, vy, vz,
        0.24 + this.random() * (0.14 + turn * 0.16),
        (0.26 + 0.14 * speedRatio + 0.28 * turn) * rivalScale * (0.82 + this.random() * 0.36),
        this.random() < 0.2 ? 1 : 0,
        1.55 + turn * 0.55 + this.random() * 0.35,
        KIND_PLUME,
      );
    }

    // 2. Trailing vapor sea-mist, torn liquid whips (turning), and pinpoint sun-glint beads
    const n = Math.min(count, this.capacity);
    for (let i = 0; i < n; i++) {
      const lateral = side * (0.70 + this.random() * (0.50 + turn * 0.38));
      const up = 0.28 + this.random() * (0.30 + turn * 0.48);
      const aft = 0.36 + this.random() * 0.42;
      const ejectSpeed = (2.5 + speedRatio * 3.6 + turn * 2.5) * (0.8 + this.random() * 0.4);
      const inheritFwd = Math.min(3.5, forwardSpeed * 0.09);
      const vx = right.x * lateral * ejectSpeed + forward.x * (inheritFwd - aft * ejectSpeed);
      const vy = up * ejectSpeed;
      const vz = right.z * lateral * ejectSpeed + forward.z * (inheritFwd - aft * ejectSpeed);

      if (i % 3 === 0) {
        this.spawn(
          pos.x + right.x * side * (0.34 + this.random() * 0.30) - forward.x * (0.12 + this.random() * 0.42),
          pos.y + 0.07 + this.random() * (0.10 + turn * 0.12),
          pos.z + right.z * side * (0.34 + this.random() * 0.30) - forward.z * (0.12 + this.random() * 0.42),
          vx * 0.62,
          vy * 0.42 + 0.24,
          vz * 0.62,
          0.26 + this.random() * (0.18 + turn * 0.14),
          (0.22 + 0.13 * speedRatio + 0.16 * turn) * rivalScale * (0.8 + this.random() * 0.32),
          this.random() < 0.22 ? 1 : 0,
          1.0 + this.random() * 0.18,
          KIND_MIST,
        );
      } else if (turn > 0.22 && i % 3 === 1) {
        this.spawn(
          pos.x + right.x * side * (0.16 + this.random() * 0.22) - forward.x * this.random() * 0.6,
          pos.y + 0.06 + this.random() * 0.12,
          pos.z + right.z * side * (0.16 + this.random() * 0.22) - forward.z * this.random() * 0.6,
          vx * 1.06,
          vy * 1.12,
          vz * 1.06,
          0.34 + this.random() * 0.20,
          (0.095 + 0.048 * speedRatio + 0.05 * turn) * rivalScale * (0.8 + this.random() * 0.4),
          this.random() < 0.2 ? 1 : 0,
          1.85 + this.random() * 0.85,
          KIND_STREAK,
        );
      } else {
        this.spawn(
          pos.x + (this.random() - 0.5) * 0.24,
          pos.y + 0.07 + this.random() * 0.14,
          pos.z + (this.random() - 0.5) * 0.24,
          vx * 1.15,
          vy * 1.20,
          vz * 1.15,
          0.36 + this.random() * 0.24,
          (0.036 + 0.022 * speedRatio + 0.016 * turn) * (0.75 + this.random() * 0.5),
          0,
          1.2 + this.random() * 0.45,
          KIND_BEAD,
        );
      }
    }
  }

  takeoff(pos: THREE.Vector3, forward: THREE.Vector3, right: THREE.Vector3, count: number, speed: number): void {
    this.spawnLandingVolume(pos, forward, right, 0.42, 0.84, 0, 0.08, 0.54);

    const n = Math.min(count, this.capacity);
    for (let i = 0; i < n; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const lateral = side * (0.65 + this.random() * 0.72);
      const aft = 0.65 + this.random() * 0.75;
      const up = 0.34 + this.random() * 0.42;
      const s = speed * (0.72 + this.random() * 0.45);
      const ox = pos.x + right.x * side * (0.35 + this.random() * 0.65) - forward.x * this.random() * 1.6;
      const oy = pos.y + 0.04 + this.random() * 0.14;
      const oz = pos.z + right.z * side * (0.35 + this.random() * 0.65) - forward.z * this.random() * 1.6;
      const vx = (right.x * lateral - forward.x * aft) * s;
      const vy = up * s;
      const vz = (right.z * lateral - forward.z * aft) * s;

      if (i % 4 === 0) {
        this.spawn(
          ox, oy + 0.08, oz,
          vx * 0.58, vy * 0.54 + 0.45, vz * 0.58,
          0.44 + this.random() * 0.26,
          Math.min(0.74, 0.36 + this.random() * 0.22),
          this.random() < 0.25 ? 1 : 0,
          1.02 + this.random() * 0.16,
          KIND_MIST,
        );
      } else if (i % 4 === 1) {
        this.spawn(
          ox, oy + 0.04, oz,
          vx * 0.90, vy * 0.88, vz * 0.90,
          0.42 + this.random() * 0.24,
          Math.min(0.68, 0.32 + speed * 0.025 + this.random() * 0.16),
          this.random() < 0.22 ? 1 : 0,
          1.25 + this.random() * 0.35,
          KIND_PLUME,
        );
      } else if (i % 4 === 2) {
        this.spawn(
          ox, oy, oz,
          vx, vy, vz,
          0.48 + this.random() * 0.28,
          Math.min(0.32, 0.12 + speed * 0.012 + this.random() * 0.06),
          this.random() < 0.28 ? 1 : 0,
          1.95 + this.random() * 0.85,
          KIND_STREAK,
        );
      } else {
        this.spawn(
          ox, oy + 0.05, oz,
          vx * 1.15, vy * 1.2, vz * 1.15,
          0.52 + this.random() * 0.28,
          0.046 + this.random() * 0.032,
          0,
          1.25 + this.random() * 0.5,
          KIND_BEAD,
        );
      }
    }
  }

  landing(
    pos: THREE.Vector3,
    forward: THREE.Vector3,
    right: THREE.Vector3,
    impact: number,
    forwardSpeed: number,
    visualScale = 1,
    sourceId = -1,
    lateralBias = 0,
    fromFlight = false,
  ): void {
    if (impact <= 0.5 || visualScale <= 0) return;
    const clampedBias = THREE.MathUtils.clamp(lateralBias ?? 0, -1, 1);
    const strength = THREE.MathUtils.clamp((impact - 3.5) / 10.5, 0.18, 1);
    const heavyFromImpact = THREE.MathUtils.smoothstep(impact, 7.2, 13.5);
    const heavy = fromFlight ? Math.max(0.75, heavyFromImpact) : heavyFromImpact;
    const scale = THREE.MathUtils.clamp(visualScale, 0.3, 1) * (0.84 + strength * 0.28 + heavy * 0.20) * 1.08;
    const volDur = 0.56 + strength * 0.22 + heavy * 0.28;

    // Reserve sculpted 3D crown volumes for meaningful impacts; gentle wave skips emit crisp droplets/plumes
    if (heavy >= 0.28 || sourceId === 0) {
      this.spawnLandingVolume(pos, forward, right, strength, scale, clampedBias, heavy, volDur);
    }
    this.landingEvents++;
    if (sourceId === 0) this.playerLandingEvents++;

    const count = Math.max(8, Math.round(LANDING_DROPLETS[this.quality] * visualScale * (0.86 + 0.26 * heavy)));
    const eject = (4.8 + strength * 4.4 + heavy * 1.6) * 1.08;
    let portCount = 0;
    let starboardCount = 0;
    let portSpeedSum = 0;
    let starboardSpeedSum = 0;
    let pairedLateralMagnitude = 0;
    let pairedAftMagnitude = 0;
    let pairedUpMagnitude = 0;
    let pairedOriginSide = 0;
    let pairedOriginAft = 0;
    let pairedKind = KIND_PLUME;

    for (let i = 0; i < count; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const biasMul = 1 + THREE.MathUtils.clamp(side * clampedBias, -0.3, 0.4);
      if (i % 2 === 0) {
        const pairIdx = i >> 1;
        pairedKind = pairIdx % 4 === 0 ? KIND_MIST
          : pairIdx % 4 === 1 ? KIND_PLUME
          : pairIdx % 4 === 2 ? KIND_STREAK
          : KIND_BEAD;
        pairedLateralMagnitude = 0.52 + this.random() * 0.80;
        pairedAftMagnitude = 0.48 + this.random() * 0.70;
        pairedUpMagnitude = 0.58 + this.random() * 0.60;
        pairedOriginSide = 0.42 + this.random() * 0.58;
        pairedOriginAft = (this.random() - 0.35) * 1.5;
      }

      const lateral = side * pairedLateralMagnitude * biasMul;
      const inherit = Math.min(4.2, Math.max(0, forwardSpeed) * 0.08);
      const originSide = side * pairedOriginSide;

      if (sourceId === 0) {
        const latSpeed = Math.abs(lateral * eject);
        if (side > 0) {
          portCount++;
          portSpeedSum += latSpeed;
        } else {
          starboardCount++;
          starboardSpeedSum += latSpeed;
        }
      }

      const vx = right.x * lateral * eject + forward.x * (inherit - pairedAftMagnitude * eject);
      const vy = pairedUpMagnitude * eject;
      const vz = right.z * lateral * eject + forward.z * (inherit - pairedAftMagnitude * eject);
      const ox = pos.x + right.x * originSide - forward.x * pairedOriginAft;
      const oy = pos.y + 0.12 + this.random() * 0.16;
      const oz = pos.z + right.z * originSide - forward.z * pairedOriginAft;

      if (pairedKind === KIND_MIST) {
        this.spawn(
          ox, oy + 0.1, oz,
          vx * 0.54, vy * 0.48, vz * 0.54,
          0.50 + this.random() * (0.28 + heavy * 0.24),
          (0.30 + strength * 0.22 + heavy * 0.18) * scale * 0.72,
          this.random() < 0.24 ? 1 : 0,
          1.02 + this.random() * 0.18,
          KIND_MIST,
        );
      } else if (pairedKind === KIND_PLUME) {
        this.spawn(
          ox, oy + 0.06, oz,
          vx * 0.82, vy * 0.84, vz * 0.82,
          0.46 + this.random() * (0.24 + heavy * 0.16),
          (0.28 + strength * 0.20 + heavy * 0.22) * scale * 0.78,
          this.random() < 0.22 ? 1 : 0,
          1.25 + strength * 0.3 + this.random() * 0.35,
          KIND_PLUME,
        );
      } else if (pairedKind === KIND_BEAD) {
        this.spawn(
          ox, oy + 0.05, oz,
          vx * 1.15, vy * 1.18, vz * 1.15,
          0.60 + this.random() * 0.30,
          (0.044 + strength * 0.022) * scale * 0.72,
          0,
          1.25 + this.random() * 0.45,
          KIND_BEAD,
        );
      } else {
        this.spawn(
          ox, oy, oz,
          vx, vy, vz,
          0.54 + this.random() * 0.28,
          (0.095 + strength * 0.055 + heavy * 0.03) * (0.78 + this.random() * 0.4) * scale * 0.85,
          this.random() < 0.25 ? 1 : 0,
          1.95 + strength * 0.45 + this.random() * 0.8,
          KIND_STREAK,
        );
      }
    }

    if (sourceId === 0) {
      this.lastPlayerLandingBias = clampedBias;
      this.lastPlayerPortMultiplier = 1 + THREE.MathUtils.clamp(1 * clampedBias, -0.3, 0.4);
      this.lastPlayerStarboardMultiplier = 1 + THREE.MathUtils.clamp(-1 * clampedBias, -0.3, 0.4);
      this.lastPlayerPortCount = portCount;
      this.lastPlayerStarboardCount = starboardCount;
      this.lastPlayerPortMeanLateralSpeed = portCount > 0 ? portSpeedSum / portCount : 0;
      this.lastPlayerStarboardMeanLateralSpeed = starboardCount > 0 ? starboardSpeedSum / starboardCount : 0;
    }
  }

  update(dt: number, t: number): void {
    this.sharedTime.value = t;
    this.updateDroplets(dt, t);
    this.updateLandingVolumes(dt);
  }

  clear(): void {
    this.activeCount = 0;
    this.activeVolumes = 0;
    this.replacementCursor = 0;
    this.volumeReplacementCursor = 0;
    this.volumeStaticDirty = false;
    this.landingEvents = 0;
    this.playerLandingEvents = 0;
    this.lastPlayerLandingBias = 0;
    this.lastPlayerPortMultiplier = 1;
    this.lastPlayerStarboardMultiplier = 1;
    this.lastPlayerPortCount = 0;
    this.lastPlayerStarboardCount = 0;
    this.lastPlayerPortMeanLateralSpeed = 0;
    this.lastPlayerStarboardMeanLateralSpeed = 0;
    this.rngState = 0x51f15e7d;
    this.dropletGeometry.instanceCount = 0;
    this.volumeGeometry.instanceCount = 0;
    this.dropletMesh.visible = false;
    this.volumeMesh.visible = false;
  }

  debugState(): SprayDebugState {
    return {
      activeDroplets: this.activeCount,
      activeLandingVolumes: this.activeVolumes,
      dropletCapacity: this.capacity,
      landingVolumeCapacity: LANDING_VOLUME_CAPACITY,
      landingEvents: this.landingEvents,
      playerLandingEvents: this.playerLandingEvents,
      lastPlayerLandingBias: this.lastPlayerLandingBias,
      lastPlayerPortMultiplier: this.lastPlayerPortMultiplier,
      lastPlayerStarboardMultiplier: this.lastPlayerStarboardMultiplier,
      lastPlayerPortCount: this.lastPlayerPortCount,
      lastPlayerStarboardCount: this.lastPlayerStarboardCount,
      lastPlayerPortMeanLateralSpeed: this.lastPlayerPortMeanLateralSpeed,
      lastPlayerStarboardMeanLateralSpeed: this.lastPlayerStarboardMeanLateralSpeed,
    };
  }

  private updateDroplets(dt: number, t: number): void {
    const dragMist = Math.max(0, 1 - 2.6 * dt);
    const dragPlume = Math.max(0, 1 - 1.55 * dt);
    const dragStreak = Math.max(0, 1 - 0.78 * dt);
    const dragBead = Math.max(0, 1 - 0.42 * dt);

    let i = 0;
    while (i < this.activeCount) {
      const i3 = i * 3;
      const rawKind = this.partKind[i];
      const kind = rawKind | 0;

      if (kind === KIND_MIST) {
        this.vel[i3 + 1] -= GRAVITY * 0.20 * dt;
        this.vel[i3] *= dragMist;
        this.vel[i3 + 1] *= dragMist;
        this.vel[i3 + 2] *= dragMist;
      } else if (kind === KIND_PLUME) {
        this.vel[i3 + 1] -= GRAVITY * 0.64 * dt;
        this.vel[i3] *= dragPlume;
        this.vel[i3 + 1] *= dragPlume;
        this.vel[i3 + 2] *= dragPlume;
      } else if (kind === KIND_BEAD) {
        this.vel[i3 + 1] -= GRAVITY * 1.12 * dt;
        this.vel[i3] *= dragBead;
        this.vel[i3 + 1] *= dragBead;
        this.vel[i3 + 2] *= dragBead;
      } else {
        this.vel[i3 + 1] -= GRAVITY * dt;
        this.vel[i3] *= dragStreak;
        this.vel[i3 + 1] *= dragStreak;
        this.vel[i3 + 2] *= dragStreak;
      }

      this.pos[i3] += this.vel[i3] * dt;
      this.pos[i3 + 1] += this.vel[i3 + 1] * dt;
      this.pos[i3 + 2] += this.vel[i3 + 2] * dt;
      this.life[i] -= dt;

      const surface = waterHeight(this.pos[i3], this.pos[i3 + 2], t);
      if ((kind === KIND_STREAK || kind === KIND_PLUME) &&
          this.pos[i3 + 1] < surface && this.vel[i3 + 1] < POOF_SPEED && this.shade[i] < 2) {
        const seed = rawKind - kind;
        this.pos[i3 + 1] = surface + 0.06;
        this.vel[i3] = (this.random() - 0.5) * 1.1;
        this.vel[i3 + 1] = 0.85 + this.random() * 0.45;
        this.vel[i3 + 2] = (this.random() - 0.5) * 1.1;
        this.life[i] = 0.30;
        this.maxLife[i] = 0.30;
        this.size0[i] = Math.min(0.42, Math.max(0.22, this.size0[i] * 1.15));
        this.aspect[i] = 1.05;
        this.shade[i] = 2;
        this.partKind[i] = KIND_MIST + seed;
      } else if (this.life[i] <= 0 || this.pos[i3 + 1] < surface - 0.04) {
        this.removeDroplet(i);
        continue;
      }

      const age = Math.max(0, Math.min(1, 1 - this.life[i] / this.maxLife[i]));
      this.partAge[i] = age;
      if ((this.partKind[i] | 0) === KIND_MIST) {
        this.renderSize[i] = this.size0[i] * (0.60 + age * 1.38);
      } else if ((this.partKind[i] | 0) === KIND_PLUME) {
        this.renderSize[i] = this.size0[i] * (0.76 + age * 0.78);
      } else {
        const fade = age < 0.68 ? 1 : Math.max(0, 1 - (age - 0.68) / 0.32);
        this.renderSize[i] = this.size0[i] * fade;
      }
      i++;
    }

    this.dropletGeometry.instanceCount = this.activeCount;
    this.dropletMesh.visible = this.activeCount > 0;
    if (this.activeCount > 0) {
      markActive(this.attrPos, this.activeCount);
      markActive(this.attrVelocity, this.activeCount);
      markActive(this.attrSize, this.activeCount);
      markActive(this.attrShade, this.activeCount);
      markActive(this.attrAspect, this.activeCount);
      markActive(this.attrAge, this.activeCount);
      markActive(this.attrKind, this.activeCount);
    }
  }

  private updateLandingVolumes(dt: number): void {
    let i = 0;
    while (i < this.activeVolumes) {
      this.volumeAge[i] += dt / this.volumeDuration[i];
      if (this.volumeAge[i] >= 1) {
        this.removeLandingVolume(i);
        continue;
      }
      i++;
    }
    this.volumeGeometry.instanceCount = this.activeVolumes;
    this.volumeMesh.visible = this.activeVolumes > 0;
    if (this.activeVolumes > 0) {
      if (this.volumeStaticDirty) {
        markActive(this.attrVolumeOrigin, this.activeVolumes);
        markActive(this.attrVolumeForward, this.activeVolumes);
        markActive(this.attrVolumeRight, this.activeVolumes);
        markActive(this.attrVolumeStrength, this.activeVolumes);
        markActive(this.attrVolumeLateralBias, this.activeVolumes);
        markActive(this.attrVolumeScale, this.activeVolumes);
        markActive(this.attrVolumeHeavy, this.activeVolumes);
        this.volumeStaticDirty = false;
      }
      markActive(this.attrVolumeAge, this.activeVolumes);
    }
  }

  private spawn(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    life: number, size: number, shade: number, aspect: number,
    kind = KIND_STREAK,
  ): void {
    const i = this.activeCount < this.capacity
      ? this.activeCount++
      : this.replacementCursor++ % this.capacity;
    const i3 = i * 3;
    this.pos[i3] = x;
    this.pos[i3 + 1] = y;
    this.pos[i3 + 2] = z;
    this.vel[i3] = vx;
    this.vel[i3 + 1] = vy;
    this.vel[i3 + 2] = vz;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.size0[i] = size;
    this.renderSize[i] = kind === KIND_MIST ? size * 0.60 : kind === KIND_PLUME ? size * 0.76 : size;
    this.shade[i] = shade;
    this.aspect[i] = aspect;
    this.partAge[i] = 0;
    this.partKind[i] = kind + Math.min(0.999, this.random());
  }

  private spawnLandingVolume(
    pos: THREE.Vector3,
    forward: THREE.Vector3,
    right: THREE.Vector3,
    strength: number,
    scale: number,
    lateralBias: number,
    heavy: number,
    duration: number,
  ): void {
    const i = this.activeVolumes < LANDING_VOLUME_CAPACITY
      ? this.activeVolumes++
      : this.volumeReplacementCursor++ % LANDING_VOLUME_CAPACITY;
    const i3 = i * 3;
    const i2 = i * 2;
    this.volumeOrigin[i3] = pos.x;
    this.volumeOrigin[i3 + 1] = pos.y;
    this.volumeOrigin[i3 + 2] = pos.z;
    this.volumeForward[i2] = forward.x;
    this.volumeForward[i2 + 1] = forward.z;
    this.volumeRight[i2] = right.x;
    this.volumeRight[i2 + 1] = right.z;
    this.volumeStrength[i] = strength;
    this.volumeLateralBias[i] = lateralBias;
    this.volumeAge[i] = 0;
    this.volumeDuration[i] = duration;
    this.volumeScale[i] = scale;
    this.volumeHeavy[i] = heavy;
    this.volumeStaticDirty = true;
  }

  private removeDroplet(index: number): void {
    const last = --this.activeCount;
    if (index === last) return;
    const to3 = index * 3;
    const from3 = last * 3;
    for (let axis = 0; axis < 3; axis++) {
      this.pos[to3 + axis] = this.pos[from3 + axis];
      this.vel[to3 + axis] = this.vel[from3 + axis];
    }
    this.life[index] = this.life[last];
    this.maxLife[index] = this.maxLife[last];
    this.size0[index] = this.size0[last];
    this.renderSize[index] = this.renderSize[last];
    this.shade[index] = this.shade[last];
    this.aspect[index] = this.aspect[last];
    this.partAge[index] = this.partAge[last];
    this.partKind[index] = this.partKind[last];
  }

  private removeLandingVolume(index: number): void {
    const last = --this.activeVolumes;
    if (index === last) return;
    const to3 = index * 3;
    const from3 = last * 3;
    const to2 = index * 2;
    const from2 = last * 2;
    for (let axis = 0; axis < 3; axis++) this.volumeOrigin[to3 + axis] = this.volumeOrigin[from3 + axis];
    for (let axis = 0; axis < 2; axis++) {
      this.volumeForward[to2 + axis] = this.volumeForward[from2 + axis];
      this.volumeRight[to2 + axis] = this.volumeRight[from2 + axis];
    }
    this.volumeStrength[index] = this.volumeStrength[last];
    this.volumeLateralBias[index] = this.volumeLateralBias[last];
    this.volumeAge[index] = this.volumeAge[last];
    this.volumeDuration[index] = this.volumeDuration[last];
    this.volumeScale[index] = this.volumeScale[last];
    this.volumeHeavy[index] = this.volumeHeavy[last];
    this.volumeStaticDirty = true;
  }

  private random(): number {
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return this.rngState / 4294967296;
  }
}

const _tmpFwd = new THREE.Vector3();
const _tmpRight = new THREE.Vector3();

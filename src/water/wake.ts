/**
 * wake.ts — persistent stylized wake ribbon behind a boat (Linear HDR).
 *
 * Ring buffer of ~360 deposited stern points (min spacing 0.45 m), rendered
 * as a single triangle strip — one draw call, one preallocated geometry,
 * zero per-frame allocation (attributes are rewritten in place only when a
 * new deposit lands).
 *
 * Uses Worley foam lace (tN.y) from OceanField when attached, converts palette
 * colors via toLin() into Linear HDR, and adapts cleanly to day/night.
 */

import * as THREE from 'three';
import type { IWake } from '../contracts';
import { PALETTE } from '../core/palette';
import { NIGHT_PALETTE } from '../core/nightPalette';
import type { TimeOfDay } from '../core/timeOfDay';
import { WAVES_GLSL } from './waves';
import type { OceanField } from './oceanField';

const MAX_POINTS = 360;
const MIN_SPACING = 0.45;
const TELEPORT_DIST = 8.0;
const INTERACTION_LIFE = 2.35;
const INTERACTION_SAMPLES = 96;

function smooth01(value: number): number {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

const VERT = /* glsl */ `
uniform float uTime;
uniform float uLife;
uniform float uWidth0;
uniform float uSpread;
uniform float uWidthMin;
uniform float uWidthMax;
uniform float uLift;
uniform float uHeadAlong;
uniform float uVisualScale;

attribute vec2 aPerp;
attribute float aSide;
attribute float aBirth;
attribute float aIntensity;
attribute float aAlong;

varying float vLat;
varying float vAgeF;
varying float vIntensity;
varying float vAlong;
varying float vHalfW;
varying float vDist;
varying float vBehind;
varying vec3 vWorldPos;

${WAVES_GLSL}

void main() {
  float age = uTime - aBirth;
  float f = clamp(age / uLife, 0.0, 1.0);
  float behind = max(uHeadAlong - aAlong, 0.0);

  float wCap = mix(uWidthMin, uWidthMax, aIntensity);
  float halfW = min(uWidth0 + uSpread * behind, wCap) * uVisualScale;

  vec2 wxz = position.xz + aPerp * (aSide * halfW);
  float y = waveHeight(wxz, uTime) + uLift;

  vLat = aSide;
  vAgeF = f;
  vIntensity = (age >= uLife || age < 0.0) ? 0.0 : aIntensity;
  vAlong = aAlong;
  vHalfW = halfW;
  vBehind = behind;

  vec4 mv = modelViewMatrix * vec4(wxz.x, y, wxz.y, 1.0);
  vWorldPos = (modelMatrix * vec4(wxz.x, y, wxz.y, 1.0)).xyz;
  vDist = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`;

const FRAG = /* glsl */ `
uniform vec3 uColorFoam;
uniform vec3 uColorWash;
uniform vec3 uColorAged;
uniform vec3 uSunDir;
uniform float uNightBlend;
uniform float uTime;
uniform float uStamp;
uniform float uVisualScale;
uniform sampler2D uTN;
uniform float uHasField;

varying float vLat;
varying float vAgeF;
varying float vIntensity;
varying float vAlong;
varying float vHalfW;
varying float vDist;
varying float vBehind;
varying vec3 vWorldPos;

${WAVES_GLSL}

vec3 toLin(vec3 c) {
  return pow(max(c, 0.0), vec3(2.2));
}

void main() {
  float signedLat = vLat;
  float lat = abs(vLat);
  float f = vAgeF;
  float emitted = step(0.03, vIntensity);
  float farField = step(180.0, vDist);
  float farVisible = 1.0 - farField * step(0.45, lat);

  vec3 foamLin = toLin(uColorFoam);
  vec3 washLin = toLin(uColorWash);
  vec3 agedLin = toLin(uColorAged);

  if (farField > 0.5) {
    float af = (f < 0.5 ? 0.5 : 0.25) * mix(0.78, 1.0, uVisualScale);
    vec3 farCol = foamLin * mix(1.0, 0.45, uNightBlend) + vec3(0.04, 0.22, 0.20) * uNightBlend;
    gl_FragColor = vec4(farCol, af * emitted * farVisible);
    return;
  }

  float centerWidth = mix(0.58, 0.28, smoothstep(0.0, 78.0, vBehind));
  float center = 1.0 - smoothstep(centerWidth * 0.34, centerWidth, lat);
  float centerFade = 1.0 - smoothstep(54.0, 138.0, vBehind);
  float longFlow = 0.5 + 0.28 * sin(vBehind * 0.47 - uTime * 1.35) +
    0.14 * sin(vBehind * 0.19 + lat * 4.2 + uTime * 0.62) +
    0.08 * sin(vBehind * 0.91 - lat * 2.7 - uTime * 1.8);
  float crossFlow = 0.5 + 0.32 * sin(vBehind * 0.31 + lat * 5.1 - uTime * 1.0) +
    0.18 * sin(vBehind * 0.73 - lat * 3.4 + uTime * 1.55);
  float pocket = smoothstep(0.52, 0.71, longFlow);
  float edgeTurbulence = smoothstep(0.38, 0.68, crossFlow);
  float churn = pocket * mix(0.48, 1.0, edgeTurbulence);

  // Worley foam lace breakup from OceanField tN.y
  float worleyMask = 1.0;
  if (uHasField > 0.5) {
    float lod = clamp(log2(max(vDist * 0.0025 * 512.0, 1.0)), 0.0, 5.0);
    float wA = textureLod(uTN, vWorldPos.xz * 0.075 + uTime * vec2(0.005, -0.003), lod).y;
    float wB = textureLod(uTN, vWorldPos.xz * 0.19 - uTime * vec2(0.008, 0.005), lod + 1.0).y;
    float wMacro = textureLod(uTN, vWorldPos.xz * 0.022, 0.0).x;
    float lace = (wA * 0.62 + wB * 0.48) * (0.65 + 0.7 * wMacro);
    worleyMask = smoothstep(0.24, 0.68, lace + (1.0 - smoothstep(0.0, 16.0, vBehind)) * 0.28);
    churn *= mix(0.65, 1.25, worleyMask);
  }

  float sidePhase = signedLat < 0.0 ? -0.92 : 1.46;
  float shoulderCenter = mix(0.72, 0.55, smoothstep(0.0, 62.0, vBehind));
  shoulderCenter += 0.035 * sin(vBehind * 0.16 + sin(vBehind * 0.045) * 1.4);
  float shoulderDistance = abs(lat - shoulderCenter);
  float shoulderWidth = mix(0.105, 0.052, smoothstep(0.0, 36.0, vBehind));
  float shoulderShape = 1.0 - smoothstep(shoulderWidth * 0.42, shoulderWidth, shoulderDistance);
  float shoulderBeat = 0.5 + 0.32 * sin(vBehind * 0.31 - uTime * 0.95 + sidePhase) +
    0.16 * sin(vBehind * 0.14 + uTime * 0.38 - sidePhase * 0.67);
  float shoulderBreak = smoothstep(0.62, 0.77, shoulderBeat) * mix(1.0, worleyMask, 0.5);
  float shoulder = shoulderShape * shoulderBreak * (1.0 - smoothstep(16.0, 42.0, vBehind));

  float contactBeat = 0.5 + 0.34 * sin(vBehind * 1.18 - uTime * 1.7 + lat * 3.2) +
    0.16 * sin(vBehind * 2.3 + uTime * 1.1 - lat * 4.6);
  float contact = (1.0 - smoothstep(0.4, 4.2, vBehind)) *
    (1.0 - smoothstep(0.52, 0.92, lat)) * smoothstep(0.34, 0.62, contactBeat);
  float body = center * centerFade * churn;
  float coverage = max(body, max(shoulder, contact));
  float coverageMask = smoothstep(0.12, 0.32, coverage);

  float ageFade = (1.0 - smoothstep(64.0, 142.0, vBehind)) *
    (1.0 - smoothstep(0.62, 1.0, f));

  vec3 waterN = gerstnerNormal(vWorldPos.xz, uTime);
  float ridge = sin(vBehind * 0.62 - uTime * 1.15 + lat * 2.4);
  vec3 foamN = normalize(vec3(ridge * 0.075, 1.0, cos(vBehind * 0.38 + uTime * 0.72) * 0.065));
  vec3 n = normalize(mix(waterN, foamN, 0.52));
  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  vec3 lightDir = normalize(uSunDir);
  float ndl = clamp(dot(n, lightDir) * 0.5 + 0.5, 0.0, 1.0);
  float fresnel = pow(1.0 - max(dot(n, viewDir), 0.0), 2.0);
  float specular = pow(max(dot(reflect(-lightDir, n), viewDir), 0.0), 30.0);

  float freshness = 1.0 - smoothstep(8.0, 30.0, vBehind);
  vec3 baseFoam = mix(agedLin, foamLin, freshness);
  float innerFroth = body * (1.0 - smoothstep(centerWidth * 0.18, centerWidth * 0.62, lat));
  float shoulderOnly = shoulder * (1.0 - smoothstep(0.08, 0.3, body));
  float crestMix = clamp(0.28 + body * 0.18 + shoulderOnly * 0.16 + contact * 0.2 +
    innerFroth * 0.34 + ndl * 0.26 + specular * 0.14 + fresnel * 0.08, 0.0, 1.0);
  vec3 col = mix(washLin, baseFoam, crestMix);
  col = mix(col, foamLin, innerFroth * 0.24);

  // Linear HDR sun/moon illumination + bioluminescent night glow
  vec3 sunMod = mix(vec3(0.88, 0.86, 0.82) + vec3(0.32, 0.26, 0.18) * ndl, vec3(0.26, 0.40, 0.56), uNightBlend);
  col *= sunMod;
  col += vec3(0.05, 0.32, 0.30) * (uNightBlend * (0.35 + 0.65 * freshness));

  float bodyAlpha = body * (0.29 + 0.32 * freshness + 0.11 * ndl) + innerFroth * 0.1;
  float crestAlpha = shoulderOnly * (0.008 + 0.018 * freshness + 0.008 * ndl + 0.005 * specular);
  float contactAlpha = contact * (0.16 + 0.18 * freshness + 0.08 * ndl);
  float a = (bodyAlpha + crestAlpha + contactAlpha) * ageFade * coverageMask * emitted;
  a *= (vIntensity > 0.5 ? 1.0 : 0.82) * mix(0.78, 1.0, uVisualScale);
  gl_FragColor = vec4(col, a);
}
`;

export class WakeRibbon implements IWake {
  readonly object: THREE.Object3D;

  private readonly uniforms: Record<string, THREE.IUniform>;
  private readonly fallbackTex: THREE.DataTexture;

  private readonly dayFoam = new THREE.Color().setHex(PALETTE.foam, THREE.NoColorSpace);
  private readonly dayWash = new THREE.Color().setHex(PALETTE.foam, THREE.NoColorSpace).lerp(
    new THREE.Color().setHex(PALETTE.waterMid, THREE.NoColorSpace),
    0.34,
  );
  private readonly dayAged = new THREE.Color().setHex(PALETTE.foam, THREE.NoColorSpace).lerp(
    new THREE.Color().setHex(PALETTE.waterMid, THREE.NoColorSpace),
    0.58,
  );
  private readonly daySunDir = new THREE.Vector3(PALETTE.sunDir[0], PALETTE.sunDir[1], PALETTE.sunDir[2]).normalize();

  private readonly nightFoam = new THREE.Color().setHex(NIGHT_PALETTE.foam, THREE.NoColorSpace);
  private readonly nightWash = new THREE.Color().setHex(NIGHT_PALETTE.foam, THREE.NoColorSpace).lerp(
    new THREE.Color().setHex(NIGHT_PALETTE.waterMid, THREE.NoColorSpace),
    0.34,
  );
  private readonly nightAged = new THREE.Color().setHex(NIGHT_PALETTE.foam, THREE.NoColorSpace).lerp(
    new THREE.Color().setHex(NIGHT_PALETTE.waterMid, THREE.NoColorSpace),
    0.58,
  );
  private readonly nightMoonDir = new THREE.Vector3(
    NIGHT_PALETTE.moonDir[0],
    NIGHT_PALETTE.moonDir[1],
    NIGHT_PALETTE.moonDir[2],
  ).normalize();

  private readonly cx = new Float32Array(MAX_POINTS);
  private readonly cz = new Float32Array(MAX_POINTS);
  private readonly px = new Float32Array(MAX_POINTS);
  private readonly pz = new Float32Array(MAX_POINTS);
  private readonly birth = new Float32Array(MAX_POINTS);
  private readonly inten = new Float32Array(MAX_POINTS);
  private readonly along = new Float32Array(MAX_POINTS);

  private readonly aPos = new Float32Array(MAX_POINTS * 2 * 3);
  private readonly aPerp = new Float32Array(MAX_POINTS * 2 * 2);
  private readonly aSide = new Float32Array(MAX_POINTS * 2);
  private readonly aBirth = new Float32Array(MAX_POINTS * 2);
  private readonly aInten = new Float32Array(MAX_POINTS * 2);
  private readonly aAlong = new Float32Array(MAX_POINTS * 2);
  private readonly attrPos: THREE.BufferAttribute;
  private readonly attrPerp: THREE.BufferAttribute;
  private readonly attrSide: THREE.BufferAttribute;
  private readonly attrBirth: THREE.BufferAttribute;
  private readonly attrInten: THREE.BufferAttribute;
  private readonly attrAlong: THREE.BufferAttribute;

  private readonly geometry: THREE.BufferGeometry;
  private cursor = 0;
  private count = 0;
  private lastX = 0;
  private lastZ = 0;
  private lastAlong = 0;
  private hasLast = false;
  private time = 0;
  private dirty = true;

  constructor() {
    const geometry = new THREE.BufferGeometry();
    this.geometry = geometry;

    const dyn = THREE.DynamicDrawUsage;
    this.attrPos = new THREE.BufferAttribute(this.aPos, 3).setUsage(dyn);
    this.attrPerp = new THREE.BufferAttribute(this.aPerp, 2).setUsage(dyn);
    this.attrSide = new THREE.BufferAttribute(this.aSide, 1).setUsage(dyn);
    this.attrBirth = new THREE.BufferAttribute(this.aBirth, 1).setUsage(dyn);
    this.attrInten = new THREE.BufferAttribute(this.aInten, 1).setUsage(dyn);
    this.attrAlong = new THREE.BufferAttribute(this.aAlong, 1).setUsage(dyn);
    this.aBirth.fill(-1e9);
    geometry.setAttribute('position', this.attrPos);
    geometry.setAttribute('aPerp', this.attrPerp);
    geometry.setAttribute('aSide', this.attrSide);
    geometry.setAttribute('aBirth', this.attrBirth);
    geometry.setAttribute('aIntensity', this.attrInten);
    geometry.setAttribute('aAlong', this.attrAlong);

    const indices: number[] = [];
    for (let i = 0; i < MAX_POINTS - 1; i++) {
      const v = i * 2;
      indices.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
    }
    geometry.setIndex(indices);
    geometry.setDrawRange(0, 0);

    this.fallbackTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 128]), 1, 1, THREE.RGBAFormat);
    this.fallbackTex.needsUpdate = true;

    this.uniforms = {
      uTime: { value: 0 },
      uLife: { value: 5.2 },
      uWidth0: { value: 0.78 },
      uSpread: { value: 0.13 },
      uWidthMin: { value: 1.35 },
      uWidthMax: { value: 2.35 },
      uLift: { value: 0.14 },
      uHeadAlong: { value: 0 },
      uVisualScale: { value: 1 },
      uStamp: { value: 2.4 },
      uColorFoam: { value: this.dayFoam.clone() },
      uColorWash: { value: this.dayWash.clone() },
      uColorAged: { value: this.dayAged.clone() },
      uSunDir: { value: this.daySunDir.clone() },
      uNightBlend: { value: 0 },
      uTN: { value: this.fallbackTex },
      uHasField: { value: 0 },
    };

    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERT,
      fragmentShader: FRAG,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 2;

    this.object = mesh;
  }

  setOceanField(field: OceanField | null): void {
    if (field) {
      this.uniforms.uTN.value = field.textures.tN;
      this.uniforms.uHasField.value = 1;
    } else {
      this.uniforms.uTN.value = this.fallbackTex;
      this.uniforms.uHasField.value = 0;
    }
  }

  setTimeOfDay(tod: TimeOfDay, blend?: number): void {
    const b = blend !== undefined ? blend : tod === 'night' ? 1.0 : 0.0;
    const clamped = Math.max(0, Math.min(1, b));
    this.uniforms.uNightBlend.value = clamped;
    (this.uniforms.uColorFoam.value as THREE.Color).lerpColors(this.dayFoam, this.nightFoam, clamped);
    (this.uniforms.uColorWash.value as THREE.Color).lerpColors(this.dayWash, this.nightWash, clamped);
    (this.uniforms.uColorAged.value as THREE.Color).lerpColors(this.dayAged, this.nightAged, clamped);
    (this.uniforms.uSunDir.value as THREE.Vector3).lerpVectors(this.daySunDir, this.nightMoonDir, clamped).normalize();
  }

  setVisualScale(scale: number): void {
    this.uniforms.uVisualScale.value = Math.min(1, Math.max(0, scale));
  }

  push(pos: THREE.Vector3, dirX: number, dirZ: number, intensity: number): void {
    const dx = pos.x - this.lastX;
    const dz = pos.z - this.lastZ;
    if (this.hasLast) {
      const d2 = dx * dx + dz * dz;
      if (d2 < MIN_SPACING * MIN_SPACING) return;
      if (d2 > TELEPORT_DIST * TELEPORT_DIST) this.clear();
    }
    const i = this.cursor;
    const dist = this.hasLast ? Math.sqrt(dx * dx + dz * dz) : 0;
    this.lastAlong += dist;

    this.cx[i] = pos.x;
    this.cz[i] = pos.z;
    this.px[i] = -dirZ;
    this.pz[i] = dirX;
    this.birth[i] = this.time;
    this.inten[i] = Math.min(1, Math.max(0, intensity));
    this.along[i] = this.lastAlong;

    this.cursor = (this.cursor + 1) % MAX_POINTS;
    if (this.count < MAX_POINTS) this.count++;
    this.lastX = pos.x;
    this.lastZ = pos.z;
    this.hasLast = true;
    this.dirty = true;
  }

  sampleInteraction(x: number, z: number, t: number, out: THREE.Vector3): void {
    let lift = 0;
    let side = 0;
    let strength = 0;
    const samples = Math.min(this.count, INTERACTION_SAMPLES);
    for (let n = 0; n < samples; n++) {
      const slot = (this.cursor - 1 - n + MAX_POINTS) % MAX_POINTS;
      const age = t - this.birth[slot];
      if (age < 0 || age > INTERACTION_LIFE) continue;

      const dx = x - this.cx[slot];
      const dz = z - this.cz[slot];
      const forwardX = this.pz[slot];
      const forwardZ = -this.px[slot];
      const behind = -(dx * forwardX + dz * forwardZ);
      if (behind < -1.8 || behind > 22) continue;

      const cross = dx * this.px[slot] + dz * this.pz[slot];
      const radius = 1.25 + this.inten[slot] * 0.9 + Math.min(0.75, Math.max(behind, 0) * 0.035);
      const corridor = 1 - smooth01(Math.abs(cross) / radius);
      if (corridor <= 0) continue;
      const fresh = 1 - smooth01(age / INTERACTION_LIFE);
      const distanceFade = 1 - smooth01(Math.max(behind, 0) / 22);
      const hit = corridor * fresh * distanceFade * this.inten[slot];
      if (hit <= 0) continue;

      const crest = 0.5 + 0.5 * Math.sin(Math.max(behind, 0) * 0.62 - t * 1.65 + slot * 0.17);
      const crestLift = hit * (0.08 + crest * 0.22);
      lift = Math.min(0.42, lift + crestLift);
      side += (cross / Math.max(radius, 0.001)) * hit;
      strength = Math.min(1, strength + hit * 0.72);
    }
    out.set(lift, Math.max(-1, Math.min(1, side)), strength);
  }

  update(dt: number, t: number): void {
    void dt;
    this.time = t;
    this.uniforms.uTime.value = t;
    this.uniforms.uHeadAlong.value = this.lastAlong;
    if (!this.dirty) return;
    this.dirty = false;

    const n = this.count;
    for (let i = 0; i < n; i++) {
      const slot = (this.cursor - n + i + MAX_POINTS) % MAX_POINTS;
      const v = i * 2;
      this.aPos[v * 3] = this.cx[slot];
      this.aPos[v * 3 + 1] = 0;
      this.aPos[v * 3 + 2] = this.cz[slot];
      this.aPos[v * 3 + 3] = this.cx[slot];
      this.aPos[v * 3 + 4] = 0;
      this.aPos[v * 3 + 5] = this.cz[slot];
      this.aPerp[v * 2] = this.px[slot];
      this.aPerp[v * 2 + 1] = this.pz[slot];
      this.aPerp[v * 2 + 2] = this.px[slot];
      this.aPerp[v * 2 + 3] = this.pz[slot];
      this.aSide[v] = -1;
      this.aSide[v + 1] = 1;
      this.aBirth[v] = this.birth[slot];
      this.aBirth[v + 1] = this.birth[slot];
      this.aInten[v] = this.inten[slot];
      this.aInten[v + 1] = this.inten[slot];
      this.aAlong[v] = this.along[slot];
      this.aAlong[v + 1] = this.along[slot];
    }
    this.attrPos.needsUpdate = true;
    this.attrPerp.needsUpdate = true;
    this.attrSide.needsUpdate = true;
    this.attrBirth.needsUpdate = true;
    this.attrInten.needsUpdate = true;
    this.attrAlong.needsUpdate = true;
    this.geometry.setDrawRange(0, n >= 2 ? (n - 1) * 6 : 0);
  }

  clear(): void {
    this.count = 0;
    this.cursor = 0;
    this.hasLast = false;
    this.lastAlong = 0;
    this.dirty = true;
  }
}

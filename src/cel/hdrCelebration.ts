import * as THREE from 'three';
import { LAYER_ENERGY } from '../contracts';

export type CelebrationTier = 'ordinary' | 'excellent' | 'finale';

const RING_POOL = 6;
const EMBER_POOL = 96;
const SPEAR_POOL = 40;
const TAU = Math.PI * 2;
const UP = new THREE.Vector3(0, 1, 0);

const CELEBRATION_QUAD_VERT = /* glsl */ `
attribute vec4 aInstance;
varying vec2 vUv;
varying vec4 vData;

void main() {
  vUv = uv;
  vData = aInstance;
  vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const RING_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
varying vec4 vData;
uniform float uTime;

void main() {
  float age = vData.x;
  float intensity = vData.y;
  float hueMix = vData.z;
  float seed = vData.w;
  if (intensity <= 0.001 || age >= 1.0) discard;

  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;

  float angle = atan(p.y, p.x);
  float wave = 0.018 * sin(angle * 8.0 + uTime * 5.0 + seed * 6.28318);
  float rWave = r + wave;

  float outerRing = exp(-pow((rWave - 0.84) * 14.5, 2.0));
  float innerRing = exp(-pow((rWave - 0.58) * 18.0, 2.0)) * 0.45;
  float halo = smoothstep(1.0, 0.42, r) * smoothstep(0.18, 0.78, r) * 0.16;

  float env = smoothstep(0.0, 0.08, age) * pow(max(0.0, 1.0 - age), 1.35);
  float shimmer = 0.84 + 0.16 * sin(angle * 12.0 - age * 10.0 + seed * 9.0);

  vec3 cyanHdr = vec3(0.22, 2.35, 3.25);
  vec3 goldHdr = vec3(3.45, 2.22, 0.44);
  vec3 ivoryHdr = vec3(3.80, 3.45, 2.55);

  vec3 baseCol = mix(cyanHdr, goldHdr, hueMix);
  vec3 col = mix(baseCol, ivoryHdr, outerRing * 0.55) * (outerRing + innerRing + halo) * env * intensity * shimmer;
  float alpha = clamp((outerRing + innerRing * 0.7 + halo) * env, 0.0, 1.0);
  gl_FragColor = vec4(col, alpha);
}
`;

const EMBER_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
varying vec4 vData;

void main() {
  float life01 = vData.x;
  float intensity = vData.y;
  float hueMix = vData.z;
  float seed = vData.w;
  if (intensity <= 0.001 || life01 >= 1.0) discard;

  // Crossed quad streak: vUv.x across width, vUv.y along vertical rise (0=tail, 1=head)
  float across = abs(vUv.x * 2.0 - 1.0);
  float headMask = smoothstep(1.0, 0.68, vUv.y) * smoothstep(0.0, 0.85, vUv.y);
  float core = exp(-across * across * 9.0) * headMask;
  float tip = exp(-across * across * 24.0) * smoothstep(0.55, 0.92, vUv.y) * smoothstep(1.0, 0.88, vUv.y);

  float fade = smoothstep(0.0, 0.10, life01) * pow(max(0.0, 1.0 - life01), 1.25);
  float pulse = 0.82 + 0.18 * sin(life01 * 18.0 + seed * 12.566);

  vec3 cyanHdr = vec3(0.28, 2.55, 3.45);
  vec3 goldHdr = vec3(3.60, 2.30, 0.48);
  vec3 coreHdr = vec3(4.10, 3.75, 2.85);

  vec3 col = mix(mix(cyanHdr, goldHdr, hueMix), coreHdr, tip * 0.72) * (core * 1.15 + tip * 0.95) * fade * intensity * pulse;
  float alpha = clamp((core + tip) * fade, 0.0, 1.0);
  gl_FragColor = vec4(col, alpha);
}
`;

const SPEAR_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
varying vec4 vData;

void main() {
  float life01 = vData.x;
  float intensity = vData.y;
  float hueMix = vData.z;
  if (intensity <= 0.001 || life01 >= 1.0) discard;

  float axial = smoothstep(0.0, 0.25, vUv.y) * smoothstep(1.0, 0.18, vUv.y);
  float env = smoothstep(0.0, 0.07, life01) * pow(max(0.0, 1.0 - life01), 1.45);

  vec3 cyanHdr = vec3(0.32, 2.40, 3.30);
  vec3 goldHdr = vec3(3.85, 2.45, 0.52);
  vec3 hotCore = vec3(4.20, 3.90, 3.10);

  vec3 col = mix(mix(cyanHdr, goldHdr, hueMix), hotCore, axial * 0.55) * (0.45 + axial * 1.15) * env * intensity;
  float alpha = clamp((0.35 + axial * 0.65) * env, 0.0, 1.0);
  gl_FragColor = vec4(col, alpha);
}
`;

function createCrossedStreakGeometry(): THREE.BufferGeometry {
  // Two orthogonal tapered quads along Y so ember streaks read from every azimuth.
  const positions = new Float32Array([
    // Plane A (XY)
    -0.5, 0, 0,  0.5, 0, 0,  0.5, 1, 0,  -0.5, 1, 0,
    // Plane B (ZY)
    0, 0, -0.5,  0, 0, 0.5,  0, 1, 0.5,  0, 1, -0.5,
  ]);
  const uvs = new Float32Array([
    0, 0,  1, 0,  1, 1,  0, 1,
    0, 0,  1, 0,  1, 1,  0, 1,
  ]);
  const indices = new Uint16Array([
    0, 1, 2,  0, 2, 3,
    4, 5, 6,  4, 6, 7,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  return geo;
}

function createLightSpearGeometry(): THREE.BufferGeometry {
  // Slender 4-sided diamond needle extending from y=0 to y=1.
  const w = 0.5;
  const waist = 0.24;
  const positions = new Float32Array([
    0, 0, 0,         // 0 base
    -w, waist, 0,    // 1 -X
    0, waist, w,     // 2 +Z
    w, waist, 0,     // 3 +X
    0, waist, -w,    // 4 -Z
    0, 1, 0,         // 5 tip
  ]);
  const uvs = new Float32Array([
    0.5, 0,
    0.0, 0.24,
    0.5, 0.24,
    1.0, 0.24,
    0.5, 0.24,
    0.5, 1.0,
  ]);
  const indices = new Uint16Array([
    0, 1, 2,  0, 2, 3,  0, 3, 4,  0, 4, 1,
    1, 5, 2,  2, 5, 3,  3, 5, 4,  4, 5, 1,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  return geo;
}

function configureEnergyMesh(mesh: THREE.Object3D): void {
  mesh.userData.noInk = true;
  mesh.userData.noOutline = true;
  mesh.frustumCulled = false;
  mesh.layers.enable(LAYER_ENERGY);
}

export class HdrCelebrationSystem {
  readonly object: THREE.Group;

  private readonly ringGeo: THREE.PlaneGeometry;
  private readonly ringMat: THREE.ShaderMaterial;
  private readonly ringMesh: THREE.InstancedMesh;
  private readonly ringAttrData = new Float32Array(RING_POOL * 4);
  private readonly ringAttr: THREE.InstancedBufferAttribute;
  private readonly ringActive = new Uint8Array(RING_POOL);
  private readonly ringAge = new Float32Array(RING_POOL);
  private readonly ringLife = new Float32Array(RING_POOL);
  private readonly ringRadius0 = new Float32Array(RING_POOL);
  private readonly ringRadius1 = new Float32Array(RING_POOL);
  private readonly ringDelay = new Float32Array(RING_POOL);
  private readonly ringIntensity = new Float32Array(RING_POOL);
  private readonly ringHue = new Float32Array(RING_POOL);
  private readonly ringSeed = new Float32Array(RING_POOL);
  private ringCursor = 0;

  private readonly emberGeo: THREE.BufferGeometry;
  private readonly emberMat: THREE.ShaderMaterial;
  private readonly emberMesh: THREE.InstancedMesh;
  private readonly emberAttrData = new Float32Array(EMBER_POOL * 4);
  private readonly emberAttr: THREE.InstancedBufferAttribute;
  private readonly emberActive = new Uint8Array(EMBER_POOL);
  private readonly emberAge = new Float32Array(EMBER_POOL);
  private readonly emberLife = new Float32Array(EMBER_POOL);
  private readonly emberDelay = new Float32Array(EMBER_POOL);
  private readonly emberAngle0 = new Float32Array(EMBER_POOL);
  private readonly emberOmega = new Float32Array(EMBER_POOL);
  private readonly emberRadius0 = new Float32Array(EMBER_POOL);
  private readonly emberRadiusRate = new Float32Array(EMBER_POOL);
  private readonly emberRiseSpeed = new Float32Array(EMBER_POOL);
  private readonly emberLength = new Float32Array(EMBER_POOL);
  private readonly emberWidth = new Float32Array(EMBER_POOL);
  private readonly emberIntensity = new Float32Array(EMBER_POOL);
  private readonly emberHue = new Float32Array(EMBER_POOL);
  private readonly emberSeed = new Float32Array(EMBER_POOL);
  private emberCursor = 0;

  private readonly spearGeo: THREE.BufferGeometry;
  private readonly spearMat: THREE.ShaderMaterial;
  private readonly spearMesh: THREE.InstancedMesh;
  private readonly spearAttrData = new Float32Array(SPEAR_POOL * 4);
  private readonly spearAttr: THREE.InstancedBufferAttribute;
  private readonly spearActive = new Uint8Array(SPEAR_POOL);
  private readonly spearAge = new Float32Array(SPEAR_POOL);
  private readonly spearLife = new Float32Array(SPEAR_POOL);
  private readonly spearDirX = new Float32Array(SPEAR_POOL);
  private readonly spearDirY = new Float32Array(SPEAR_POOL);
  private readonly spearDirZ = new Float32Array(SPEAR_POOL);
  private readonly spearSpeed = new Float32Array(SPEAR_POOL);
  private readonly spearDist0 = new Float32Array(SPEAR_POOL);
  private readonly spearLength = new Float32Array(SPEAR_POOL);
  private readonly spearWidth = new Float32Array(SPEAR_POOL);
  private readonly spearIntensity = new Float32Array(SPEAR_POOL);
  private readonly spearHue = new Float32Array(SPEAR_POOL);
  private spearCursor = 0;

  // Scratch math objects (zero allocations in trigger/update/clear)
  private readonly _mat = new THREE.Matrix4();
  private readonly _pos = new THREE.Vector3();
  private readonly _quat = new THREE.Quaternion();
  private readonly _scale = new THREE.Vector3();
  private readonly _dir = new THREE.Vector3();
  private readonly _zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
  private hasActive = false;
  private rngState = 0x9e3779b9;

  constructor() {
    this.object = new THREE.Group();
    this.object.name = 'hdr-celebration';
    this.object.visible = false;
    this.object.userData.noInk = true;
    this.object.userData.noOutline = true;

    // 1. Radial water shock rings
    this.ringGeo = new THREE.PlaneGeometry(1, 1);
    this.ringGeo.rotateX(-Math.PI / 2);
    this.ringAttr = new THREE.InstancedBufferAttribute(this.ringAttrData, 4);
    this.ringAttr.setUsage(THREE.DynamicDrawUsage);
    this.ringGeo.setAttribute('aInstance', this.ringAttr);

    this.ringMat = new THREE.ShaderMaterial({
      name: 'HdrCelebrationRings',
      uniforms: { uTime: { value: 0 } },
      vertexShader: CELEBRATION_QUAD_VERT,
      fragmentShader: RING_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });

    this.ringMesh = new THREE.InstancedMesh(this.ringGeo, this.ringMat, RING_POOL);
    this.ringMesh.name = 'hdr-celebration-rings';
    this.ringMesh.renderOrder = 6;
    configureEnergyMesh(this.ringMesh);

    // 2. Ascending helical ember streaks
    this.emberGeo = createCrossedStreakGeometry();
    this.emberAttr = new THREE.InstancedBufferAttribute(this.emberAttrData, 4);
    this.emberAttr.setUsage(THREE.DynamicDrawUsage);
    this.emberGeo.setAttribute('aInstance', this.emberAttr);

    this.emberMat = new THREE.ShaderMaterial({
      name: 'HdrCelebrationEmbers',
      uniforms: {},
      vertexShader: CELEBRATION_QUAD_VERT,
      fragmentShader: EMBER_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });

    this.emberMesh = new THREE.InstancedMesh(this.emberGeo, this.emberMat, EMBER_POOL);
    this.emberMesh.name = 'hdr-celebration-embers';
    this.emberMesh.renderOrder = 7;
    configureEnergyMesh(this.emberMesh);

    // 3. 3D star-burst light spears
    this.spearGeo = createLightSpearGeometry();
    this.spearAttr = new THREE.InstancedBufferAttribute(this.spearAttrData, 4);
    this.spearAttr.setUsage(THREE.DynamicDrawUsage);
    this.spearGeo.setAttribute('aInstance', this.spearAttr);

    this.spearMat = new THREE.ShaderMaterial({
      name: 'HdrCelebrationSpears',
      uniforms: {},
      vertexShader: CELEBRATION_QUAD_VERT,
      fragmentShader: SPEAR_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });

    this.spearMesh = new THREE.InstancedMesh(this.spearGeo, this.spearMat, SPEAR_POOL);
    this.spearMesh.name = 'hdr-celebration-spears';
    this.spearMesh.renderOrder = 7;
    configureEnergyMesh(this.spearMesh);

    this.object.add(this.ringMesh, this.emberMesh, this.spearMesh);
    this.clear();
  }

  private rand(): number {
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return this.rngState / 4294967296;
  }

  trigger(tier: CelebrationTier, origin: THREE.Vector3): void {
    this.object.position.copy(origin);
    this.object.visible = true;
    this.hasActive = true;

    const ringCount = tier === 'finale' ? 4 : tier === 'excellent' ? 3 : 2;
    const emberCount = tier === 'finale' ? 72 : tier === 'excellent' ? 48 : 30;
    const spearCount = tier === 'finale' ? 32 : tier === 'excellent' ? 20 : 12;
    const intensityMult = tier === 'finale' ? 1.35 : tier === 'excellent' ? 1.1 : 0.9;

    for (let i = 0; i < ringCount; i++) {
      const idx = this.ringCursor;
      this.ringCursor = (this.ringCursor + 1) % RING_POOL;
      this.ringActive[idx] = 1;
      this.ringDelay[idx] = i * 0.14;
      this.ringAge[idx] = -this.ringDelay[idx];
      this.ringLife[idx] = tier === 'finale' ? 1.55 + i * 0.16 : 1.2 + i * 0.14;
      this.ringRadius0[idx] = 2.6 + i * 0.8;
      this.ringRadius1[idx] = (tier === 'finale' ? 26.0 : tier === 'excellent' ? 19.0 : 14.5) + i * 3.8;
      this.ringIntensity[idx] = intensityMult * (1.0 - i * 0.12);
      this.ringHue[idx] = tier === 'ordinary' ? (i % 2 === 0 ? 0.15 : 0.72) : i % 2 === 0 ? 0.92 : 0.28;
      this.ringSeed[idx] = this.rand();
    }

    const helixArmCount = tier === 'finale' ? 4 : 3;
    for (let i = 0; i < emberCount; i++) {
      const idx = this.emberCursor;
      this.emberCursor = (this.emberCursor + 1) % EMBER_POOL;
      const arm = i % helixArmCount;
      const frac = i / emberCount;
      this.emberActive[idx] = 1;
      this.emberDelay[idx] = frac * (tier === 'finale' ? 0.52 : 0.34);
      this.emberAge[idx] = -this.emberDelay[idx];
      this.emberLife[idx] = (tier === 'finale' ? 1.65 : 1.25) + this.rand() * 0.65;
      this.emberAngle0[idx] = (arm / helixArmCount) * TAU + (this.rand() - 0.5) * 0.32;
      this.emberOmega[idx] = (arm % 2 === 0 ? 1 : -1) * (2.6 + this.rand() * 1.4);
      this.emberRadius0[idx] = 1.6 + this.rand() * 1.8;
      this.emberRadiusRate[idx] = 2.2 + this.rand() * 2.8;
      this.emberRiseSpeed[idx] = (tier === 'finale' ? 9.5 : 7.2) + this.rand() * 5.2;
      this.emberLength[idx] = 1.35 + this.rand() * 1.65;
      this.emberWidth[idx] = 0.16 + this.rand() * 0.14;
      this.emberIntensity[idx] = intensityMult * (0.85 + this.rand() * 0.5);
      this.emberHue[idx] = tier === 'ordinary'
        ? (i % 3 === 0 ? 0.85 : 0.18)
        : (i % 4 === 0 ? 0.15 : 0.94);
      this.emberSeed[idx] = this.rand();
    }

    for (let i = 0; i < spearCount; i++) {
      const idx = this.spearCursor;
      this.spearCursor = (this.spearCursor + 1) % SPEAR_POOL;
      const phi = (i / spearCount) * TAU + (this.rand() - 0.5) * 0.18;
      const elev = 0.24 + this.rand() * 0.92;
      const cosE = Math.cos(elev);
      this.spearActive[idx] = 1;
      this.spearAge[idx] = -(i % 4) * 0.045;
      this.spearLife[idx] = (tier === 'finale' ? 1.15 : 0.88) + this.rand() * 0.35;
      this.spearDirX[idx] = Math.cos(phi) * cosE;
      this.spearDirY[idx] = Math.sin(elev);
      this.spearDirZ[idx] = Math.sin(phi) * cosE;
      this.spearSpeed[idx] = (tier === 'finale' ? 17.5 : 13.0) + this.rand() * 7.5;
      this.spearDist0[idx] = 1.2 + this.rand() * 1.1;
      this.spearLength[idx] = (tier === 'finale' ? 4.4 : 3.1) + this.rand() * 1.8;
      this.spearWidth[idx] = 0.20 + this.rand() * 0.14;
      this.spearIntensity[idx] = intensityMult * (1.0 + this.rand() * 0.45);
      this.spearHue[idx] = i % 3 === 0 ? 0.2 : 0.95;
    }

    this.update(0, 0);
  }

  update(dt: number, t: number, followPos?: THREE.Vector3): void {
    if (followPos && this.hasActive) {
      this.object.position.copy(followPos);
    }
    if (!this.hasActive) return;

    this.ringMat.uniforms.uTime.value = t;
    let alive = 0;

    // 1. Update radial water shock rings
    for (let i = 0; i < RING_POOL; i++) {
      const base = i * 4;
      if (!this.ringActive[i]) {
        this.ringAttrData[base] = 1;
        this.ringAttrData[base + 1] = 0;
        continue;
      }
      this.ringAge[i] += dt;
      const age = this.ringAge[i];
      if (age < 0) {
        alive++;
        this.ringMesh.setMatrixAt(i, this._zeroMat);
        this.ringAttrData[base] = 0;
        this.ringAttrData[base + 1] = 0;
        continue;
      }
      const life01 = age / this.ringLife[i];
      if (life01 >= 1) {
        this.ringActive[i] = 0;
        this.ringMesh.setMatrixAt(i, this._zeroMat);
        this.ringAttrData[base] = 1;
        this.ringAttrData[base + 1] = 0;
        continue;
      }
      alive++;
      const easeOut = 1 - Math.pow(1 - life01, 2.4);
      const radius = this.ringRadius0[i] + (this.ringRadius1[i] - this.ringRadius0[i]) * easeOut;
      this._pos.set(0, 0.25 + life01 * 0.35, 0);
      this._quat.identity();
      this._scale.set(radius * 2, 1, radius * 2);
      this._mat.compose(this._pos, this._quat, this._scale);
      this.ringMesh.setMatrixAt(i, this._mat);
      this.ringAttrData[base] = life01;
      this.ringAttrData[base + 1] = this.ringIntensity[i];
      this.ringAttrData[base + 2] = this.ringHue[i];
      this.ringAttrData[base + 3] = this.ringSeed[i];
    }

    // 2. Update ascending helical ember streaks
    for (let i = 0; i < EMBER_POOL; i++) {
      const base = i * 4;
      if (!this.emberActive[i]) {
        this.emberAttrData[base] = 1;
        this.emberAttrData[base + 1] = 0;
        continue;
      }
      this.emberAge[i] += dt;
      const age = this.emberAge[i];
      if (age < 0) {
        alive++;
        this.emberMesh.setMatrixAt(i, this._zeroMat);
        this.emberAttrData[base] = 0;
        this.emberAttrData[base + 1] = 0;
        continue;
      }
      const life01 = age / this.emberLife[i];
      if (life01 >= 1) {
        this.emberActive[i] = 0;
        this.emberMesh.setMatrixAt(i, this._zeroMat);
        this.emberAttrData[base] = 1;
        this.emberAttrData[base + 1] = 0;
        continue;
      }
      alive++;
      const angle = this.emberAngle0[i] + this.emberOmega[i] * age;
      const radius = this.emberRadius0[i] + this.emberRadiusRate[i] * age;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const px = cosA * radius;
      const py = 0.5 + this.emberRiseSpeed[i] * age - 1.15 * age * age;
      const pz = sinA * radius;

      // Tangent velocity vector along helix for streak alignment
      const vx = this.emberRadiusRate[i] * cosA - radius * this.emberOmega[i] * sinA;
      const vy = this.emberRiseSpeed[i] - 2.3 * age;
      const vz = this.emberRadiusRate[i] * sinA + radius * this.emberOmega[i] * cosA;
      this._dir.set(vx, vy, vz);
      if (this._dir.lengthSq() > 1e-6) this._dir.normalize();
      else this._dir.copy(UP);

      this._pos.set(px, py, pz);
      this._quat.setFromUnitVectors(UP, this._dir);
      const stretch = 0.55 + Math.sin(Math.min(1, life01 * 1.4) * Math.PI) * 0.75;
      this._scale.set(this.emberWidth[i], this.emberLength[i] * stretch, this.emberWidth[i]);
      this._mat.compose(this._pos, this._quat, this._scale);
      this.emberMesh.setMatrixAt(i, this._mat);
      this.emberAttrData[base] = life01;
      this.emberAttrData[base + 1] = this.emberIntensity[i];
      this.emberAttrData[base + 2] = this.emberHue[i];
      this.emberAttrData[base + 3] = this.emberSeed[i];
    }

    // 3. Update 3D star-burst light spears
    for (let i = 0; i < SPEAR_POOL; i++) {
      const base = i * 4;
      if (!this.spearActive[i]) {
        this.spearAttrData[base] = 1;
        this.spearAttrData[base + 1] = 0;
        continue;
      }
      this.spearAge[i] += dt;
      const age = this.spearAge[i];
      if (age < 0) {
        alive++;
        this.spearMesh.setMatrixAt(i, this._zeroMat);
        this.spearAttrData[base] = 0;
        this.spearAttrData[base + 1] = 0;
        continue;
      }
      const life01 = age / this.spearLife[i];
      if (life01 >= 1) {
        this.spearActive[i] = 0;
        this.spearMesh.setMatrixAt(i, this._zeroMat);
        this.spearAttrData[base] = 1;
        this.spearAttrData[base + 1] = 0;
        continue;
      }
      alive++;
      const ease = 1 - Math.pow(1 - life01, 2.2);
      const dist = this.spearDist0[i] + this.spearSpeed[i] * this.spearLife[i] * 0.65 * ease;
      this._dir.set(this.spearDirX[i], this.spearDirY[i], this.spearDirZ[i]);
      this._pos.copy(this._dir).multiplyScalar(dist);
      this._pos.y += 1.1;
      this._quat.setFromUnitVectors(UP, this._dir);
      const widthScale = this.spearWidth[i] * (1.0 - life01 * 0.55);
      const lenScale = this.spearLength[i] * (0.45 + ease * 0.95);
      this._scale.set(widthScale, lenScale, widthScale);
      this._mat.compose(this._pos, this._quat, this._scale);
      this.spearMesh.setMatrixAt(i, this._mat);
      this.spearAttrData[base] = life01;
      this.spearAttrData[base + 1] = this.spearIntensity[i];
      this.spearAttrData[base + 2] = this.spearHue[i];
      this.spearAttrData[base + 3] = 0;
    }

    this.ringMesh.instanceMatrix.needsUpdate = true;
    this.ringAttr.needsUpdate = true;
    this.emberMesh.instanceMatrix.needsUpdate = true;
    this.emberAttr.needsUpdate = true;
    this.spearMesh.instanceMatrix.needsUpdate = true;
    this.spearAttr.needsUpdate = true;

    this.hasActive = alive > 0;
    this.object.visible = this.hasActive;
  }

  clear(): void {
    this.ringActive.fill(0);
    this.emberActive.fill(0);
    this.spearActive.fill(0);
    this.ringAttrData.fill(0);
    this.emberAttrData.fill(0);
    this.spearAttrData.fill(0);
    for (let i = 0; i < RING_POOL; i++) {
      this.ringAttrData[i * 4] = 1;
      this.ringMesh.setMatrixAt(i, this._zeroMat);
    }
    for (let i = 0; i < EMBER_POOL; i++) {
      this.emberAttrData[i * 4] = 1;
      this.emberMesh.setMatrixAt(i, this._zeroMat);
    }
    for (let i = 0; i < SPEAR_POOL; i++) {
      this.spearAttrData[i * 4] = 1;
      this.spearMesh.setMatrixAt(i, this._zeroMat);
    }
    this.ringMesh.instanceMatrix.needsUpdate = true;
    this.ringAttr.needsUpdate = true;
    this.emberMesh.instanceMatrix.needsUpdate = true;
    this.emberAttr.needsUpdate = true;
    this.spearMesh.instanceMatrix.needsUpdate = true;
    this.spearAttr.needsUpdate = true;
    this.hasActive = false;
    this.object.visible = false;
  }

  warmup(renderer: THREE.WebGLRenderer): void {
    const warmScene = new THREE.Scene();
    const warmCam = new THREE.PerspectiveCamera(50, 1, 0.1, 20);
    warmCam.position.set(0, 1, 5);
    warmCam.layers.enable(LAYER_ENERGY);

    const r = new THREE.InstancedMesh(this.ringGeo, this.ringMat, 1);
    const e = new THREE.InstancedMesh(this.emberGeo, this.emberMat, 1);
    const s = new THREE.InstancedMesh(this.spearGeo, this.spearMat, 1);
    configureEnergyMesh(r);
    configureEnergyMesh(e);
    configureEnergyMesh(s);
    warmScene.add(r, e, s);
    renderer.compile(warmScene, warmCam);
    warmScene.clear();
  }

  dispose(): void {
    this.clear();
    this.ringGeo.dispose();
    this.ringMat.dispose();
    this.emberGeo.dispose();
    this.emberMat.dispose();
    this.spearGeo.dispose();
    this.spearMat.dispose();
  }
}

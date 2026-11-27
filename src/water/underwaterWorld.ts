/**
 * underwaterWorld.ts — procedural zero-asset underwater ecosystem.
 *
 * Rendered ONLY when `submersion > 0.001`. Contains:
 *  - World-snapped caustic seabed (120x120m snapped to 2m grid, y = -5.8m)
 *  - Toroidally world-anchored swaying kelp blades (KIND==3)
 *  - Toroidally world-anchored faceted seabed boulders (KIND==2)
 *  - Darting silver fish schools with sinusoidal tail wag (KIND==4)
 *  - Instanced 3D rising bubble plumes (burst + ambient) & marine snow motes
 *  - Full day/night adaptation via nightBlend + Beer-Lambert absorption
 */
import * as THREE from 'three';
import type { RenderQualityMode } from '../core/stage';

export interface OceanFieldLike {
  readonly textures: {
    readonly tN: THREE.Texture;
    readonly tA: THREE.Texture;
    readonly tB: THREE.Texture;
    readonly tCau: THREE.Texture;
    readonly tSky: THREE.Texture;
  };
}

const SEABED_Y = -5.8;
const KELP_TILE = 72.0;
const ROCK_TILE = 84.0;
const BURST_POOL_PER_SLOT = 160;
const BURST_SLOTS = 2;
const AMBIENT_BUBBLE_COUNT = 140;
const TOTAL_BUBBLES = BURST_POOL_PER_SLOT * BURST_SLOTS + AMBIENT_BUBBLE_COUNT;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createFallbackTexture(r: number, g: number, b: number, a: number): THREE.DataTexture {
  const data = new Uint8Array([
    r, g, b, a, r, g, b, a,
    r, g, b, a, r, g, b, a,
  ]);
  const tex = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function buildRockGeometry(seed: number): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1, 2);
  const pos = geo.attributes.position;
  const n = new THREE.Vector3();
  const rng = mulberry32(seed);
  const planes: THREE.Vector3[] = [];
  const dists: number[] = [];
  for (let i = 0; i < 9; i++) {
    planes.push(new THREE.Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5).normalize());
    dists.push(0.55 + rng() * 0.40);
  }
  for (let i = 0; i < pos.count; i++) {
    n.fromBufferAttribute(pos, i).normalize();
    let l = 1.0;
    for (let k = 0; k < planes.length; k++) {
      const f = n.dot(planes[k]);
      if (f > 0) l = Math.min(l, dists[k] / f);
    }
    l *= 1.0 + 0.04 * Math.sin(n.x * 9 + n.y * 7) * Math.sin(n.z * 8);
    pos.setXYZ(i, n.x * l, n.y * l * 0.7, n.z * l);
  }
  geo.computeVertexNormals();
  return geo;
}

function buildKelpGeometry(segments = 10): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(1, 1, 2, segments);
  geo.translate(0, 0.5, 0);
  return geo;
}

function buildFishGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const norm: number[] = [];
  const uvs: number[] = [];
  const TAU = Math.PI * 2;
  const radiusAt = (c: number): number =>
    c < 0.78 ? 0.17 * Math.pow(Math.sin(Math.PI * Math.pow(c / 0.8, 0.72)), 0.8) + 0.012 : 0.02;
  const pt = (c: number, u: number): [number, number, number] => {
    const f = (c / 10) * 0.8;
    const h = (u / 8) * TAU;
    const d = radiusAt(f);
    return [0.5 - f, Math.sin(h) * d, Math.cos(h) * d * 0.42];
  };
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const pushTri = (p0: [number, number, number], p1: [number, number, number], p2: [number, number, number]): void => {
    a.set(p0[0], p0[1], p0[2]);
    b.set(p1[0], p1[1], p1[2]);
    c.set(p2[0], p2[1], p2[2]);
    ab.copy(b).sub(a);
    ac.copy(c).sub(a);
    ab.cross(ac).normalize();
    for (const p of [p0, p1, p2]) {
      pos.push(p[0], p[1], p[2]);
      norm.push(ab.x, ab.y, ab.z);
      uvs.push(p[0] + 0.5, p[1] + 0.5);
    }
  };
  for (let i = 0; i < 10; i++) {
    for (let j = 0; j < 8; j++) {
      const p00 = pt(i, j);
      const p10 = pt(i + 1, j);
      const p11 = pt(i + 1, j + 1);
      const p01 = pt(i, j + 1);
      pushTri(p00, p10, p11);
      pushTri(p00, p11, p01);
    }
  }
  pushTri([-0.28, 0, 0], [-0.50, 0.15, 0], [-0.43, 0, 0]);
  pushTri([-0.28, 0, 0], [-0.43, 0, 0], [-0.50, -0.15, 0]);
  pushTri([0.12, 0.14, 0], [-0.10, 0.22, 0], [-0.14, 0.10, 0]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  return geo;
}

const UNDERWATER_COMMON_GLSL = /* glsl */ `
const vec3 SIG = vec3(0.30, 0.085, 0.10);

float sandDune(vec2 p) {
  return sin(p.x * 0.075 + 0.4) * cos(p.y * 0.068 - 0.3) * 0.28
       + sin(p.x * 0.19 - p.y * 0.14) * 0.11;
}

float causticProj(vec3 p, float depth, sampler2D tCau, vec3 sunW) {
  vec2 q = p.xz - sunW.xz / max(sunW.y, 0.25) * p.y;
  float l = clamp(1.2 + depth * 0.22, 0.0, 4.0);
  float a = textureLod(tCau, q / 5.7, l).x;
  float b = textureLod(tCau, mat2(0.8, 0.6, -0.6, 0.8) * q / (5.7 * 1.73) + 0.37, l).x;
  return pow(max(a * 0.55 + b * 0.55, 0.0), 1.5);
}

vec3 underwaterFogColor(vec3 rd, float depth, vec3 sunW, float nightBlend) {
  float up = rd.y * 0.5 + 0.5;
  vec3 dayCol = mix(vec3(0.004, 0.024, 0.038), vec3(0.022, 0.145, 0.165), smoothstep(0.18, 0.72, up));
  float g = max(dot(rd, sunW), 0.0);
  dayCol += vec3(0.015, 0.052, 0.046) * pow(g, 4.0) + vec3(0.065, 0.105, 0.070) * pow(g, 18.0);
  vec3 nightCol = mix(vec3(0.002, 0.008, 0.022), vec3(0.008, 0.042, 0.068), smoothstep(0.18, 0.72, up));
  nightCol += vec3(0.008, 0.036, 0.052) * pow(g, 5.0);
  vec3 base = mix(dayCol, nightCol, nightBlend);
  return base * exp(-max(depth, 0.0) * vec3(0.14, 0.065, 0.06));
}

vec3 applyUnderwaterFog(vec3 col, vec3 worldP, vec3 camP, vec3 sunW, float nightBlend) {
  vec3 d = worldP - camP;
  float dist = length(d);
  vec3 rd = d / max(dist, 1e-4);
  float dep = max(-worldP.y, 0.0);
  vec3 tr = exp(-SIG * min(dist, 70.0) * 0.28 - min(dist, 70.0) * 0.014);
  vec3 fog = underwaterFogColor(rd, dep * 0.35, sunW, nightBlend);
  return col * tr + fog * (1.0 - tr);
}
`;

export class UnderwaterWorld {
  readonly object: THREE.Group;

  private readonly quality: RenderQualityMode;
  private readonly fallbackN: THREE.DataTexture;
  private readonly fallbackCau: THREE.DataTexture;

  private readonly seabedMesh: THREE.Mesh;
  private readonly seabedMat: THREE.ShaderMaterial;
  private readonly kelpMesh: THREE.InstancedMesh;
  private readonly kelpMat: THREE.ShaderMaterial;
  private readonly rockMesh: THREE.InstancedMesh;
  private readonly rockMat: THREE.ShaderMaterial;
  private readonly fishMesh: THREE.InstancedMesh;
  private readonly fishMat: THREE.ShaderMaterial;
  private readonly bubbleMesh: THREE.Mesh;
  private readonly bubbleMat: THREE.ShaderMaterial;
  private readonly snowMesh: THREE.Mesh;
  private readonly snowMat: THREE.ShaderMaterial;

  private readonly sharedUniforms: {
    uTime: { value: number };
    uCam: { value: THREE.Vector3 };
    uBoatPos: { value: THREE.Vector3 };
    uSunW: { value: THREE.Vector3 };
    uNight: { value: number };
    uSubmersion: { value: number };
    tN: { value: THREE.Texture };
    tCau: { value: THREE.Texture };
    uBurstPos: { value: THREE.Vector3[] };
    uBurstDir: { value: THREE.Vector3[] };
    uBurstAge: { value: number[] };
    uBurstStrength: { value: number[] };
  };

  private nextBurstSlot = 0;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  constructor(quality: RenderQualityMode = 'auto') {
    this.quality = quality;
    this.object = new THREE.Group();
    this.object.name = 'underwater-world';
    this.object.visible = false;

    this.fallbackN = createFallbackTexture(128, 128, 128, 128);
    this.fallbackCau = createFallbackTexture(128, 128, 128, 255);

    this.sharedUniforms = {
      uTime: { value: 0 },
      uCam: { value: new THREE.Vector3() },
      uBoatPos: { value: new THREE.Vector3() },
      uSunW: { value: new THREE.Vector3(0.32, 0.88, 0.35).normalize() },
      uNight: { value: 0 },
      uSubmersion: { value: 0 },
      tN: { value: this.fallbackN },
      tCau: { value: this.fallbackCau },
      uBurstPos: { value: [new THREE.Vector3(), new THREE.Vector3()] },
      uBurstDir: { value: [new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 1)] },
      uBurstAge: { value: [-1, -1] },
      uBurstStrength: { value: [1, 1] },
    };

    const dummyMat = new THREE.Matrix4();

    // 1. World-snapped Caustic Seabed (120x120m, snapped to 2m grid in update)
    const seabedGeo = new THREE.PlaneGeometry(120, 120, 48, 48);
    seabedGeo.rotateX(-Math.PI / 2);
    this.geometries.push(seabedGeo);

    this.seabedMat = new THREE.ShaderMaterial({
      name: 'UnderwaterSeabed',
      glslVersion: THREE.GLSL3,
      uniforms: this.sharedUniforms,
      vertexShader: /* glsl */ `
        out vec3 vWorldP;
        ${UNDERWATER_COMMON_GLSL}
        void main() {
          vec4 w = modelMatrix * vec4(position, 1.0);
          w.y += sandDune(w.xz);
          vWorldP = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        precision highp sampler2D;
        in vec3 vWorldP;
        out vec4 o;
        uniform vec3 uCam;
        uniform vec3 uBoatPos;
        uniform vec3 uSunW;
        uniform float uTime;
        uniform float uNight;
        uniform sampler2D tN;
        uniform sampler2D tCau;
        ${UNDERWATER_COMMON_GLSL}

        void main() {
          vec2 p = vWorldP.xz;
          float w = textureLod(tN, p * 0.045 + uTime * 0.002, 1.0).x * 4.5;
          float ph = p.x * 7.8 + p.y * 3.1 + w * 2.6;
          float rip = sin(ph) + 0.35 * sin(ph * 2.1 + 1.0);
          vec2 rs = vec2(7.8, 3.1) * cos(ph) * 0.022;
          vec2 e = vec2(0.2, 0.0);
          vec2 duneGrad = vec2(
            sandDune(p + e) - sandDune(p - e),
            sandDune(p + e.yx) - sandDune(p - e.yx)
          ) / (2.0 * e.x);
          vec2 slope = duneGrad + rs;
          vec3 N = normalize(vec3(-slope.x, 1.0, -slope.y));

          float gr = textureLod(tN, p * 1.6, 0.0).z;
          vec3 daySand = mix(vec3(0.28, 0.25, 0.17), vec3(0.46, 0.42, 0.30), 0.5 + 0.24 * rip + 0.28 * (gr - 0.5));
          daySand *= 0.8 + 0.4 * textureLod(tN, p * 0.35, 0.0).x;
          vec3 nightSand = daySand * vec3(0.32, 0.48, 0.65);
          vec3 alb = mix(daySand, nightSand, uNight);

          float dep = max(-vWorldP.y, 0.0);
          float cau = causticProj(vWorldP, dep, tCau, uSunW);
          vec3 ab = exp(-vec3(0.32, 0.16, 0.145) * dep * 0.82);

          float boatDist = length((p - uBoatPos.xz) * vec2(1.0, 0.65));
          float ao = mix(0.45, 1.0, smoothstep(0.2, 2.8, boatDist));

          vec3 daySun = vec3(0.84, 0.98, 0.80) * ab * max(dot(N, uSunW), 0.0) * mix(0.30, cau, 0.90) * 1.15;
          vec3 dayAmb = vec3(0.020, 0.075, 0.078) * exp(-dep * vec3(0.20, 0.09, 0.08));
          vec3 nightSun = vec3(0.14, 0.38, 0.48) * ab * max(dot(N, uSunW), 0.0) * mix(0.25, cau, 0.85);
          vec3 nightAmb = vec3(0.008, 0.032, 0.052) * exp(-dep * vec3(0.18, 0.09, 0.06));

          vec3 col = alb * mix(daySun + dayAmb, nightSun + nightAmb, uNight) * ao;
          col = applyUnderwaterFog(col, vWorldP, uCam, uSunW, uNight);

          float radial = length(p - uCam.xz);
          vec3 farFog = underwaterFogColor(normalize(vWorldP - uCam), dep * 0.35, uSunW, uNight);
          col = mix(col, farFog, smoothstep(42.0, 57.0, radial));
          o = vec4(min(max(col, 0.0), vec3(40.0)), 1.0);
        }
      `,
    });
    this.materials.push(this.seabedMat);
    this.seabedMesh = new THREE.Mesh(seabedGeo, this.seabedMat);
    this.seabedMesh.name = 'underwater-seabed';
    this.seabedMesh.position.set(0, SEABED_Y, 0);
    this.seabedMesh.frustumCulled = false;
    this.object.add(this.seabedMesh);

    // 2. Instanced Swaying Kelp (KIND==3)
    const kelpCount = this.quality === 'high' ? 140 : this.quality === 'performance' ? 45 : 90;
    const kelpGeo = buildKelpGeometry(10);
    const kelpRng = mulberry32(4109);
    const kelpAnchors = new Float32Array(kelpCount * 4);
    const kelpStyles = new Float32Array(kelpCount * 4);
    const clusterCount = Math.max(6, Math.floor(kelpCount / 6));
    const clusters: Array<[number, number]> = [];
    for (let i = 0; i < clusterCount; i++) {
      clusters.push([kelpRng() * KELP_TILE, kelpRng() * KELP_TILE]);
    }
    for (let i = 0; i < kelpCount; i++) {
      const cl = clusters[i % clusterCount];
      const ang = kelpRng() * Math.PI * 2;
      const rad = Math.sqrt(kelpRng()) * 3.4;
      const ax = ((cl[0] + Math.cos(ang) * rad) % KELP_TILE + KELP_TILE) % KELP_TILE;
      const az = ((cl[1] + Math.sin(ang) * rad) % KELP_TILE + KELP_TILE) % KELP_TILE;
      kelpAnchors[i * 4] = ax;
      kelpAnchors[i * 4 + 1] = az;
      kelpAnchors[i * 4 + 2] = kelpRng();
      kelpAnchors[i * 4 + 3] = 2.2 + kelpRng() * kelpRng() * 2.8;
      kelpStyles[i * 4] = 0.14 + kelpRng() * 0.16;
      kelpStyles[i * 4 + 1] = kelpRng() * Math.PI * 2;
      kelpStyles[i * 4 + 2] = (kelpRng() - 0.5) * 0.28;
      kelpStyles[i * 4 + 3] = kelpRng();
    }
    kelpGeo.setAttribute('aAnchor', new THREE.InstancedBufferAttribute(kelpAnchors, 4));
    kelpGeo.setAttribute('aStyle', new THREE.InstancedBufferAttribute(kelpStyles, 4));
    this.geometries.push(kelpGeo);

    this.kelpMat = new THREE.ShaderMaterial({
      name: 'UnderwaterKelp',
      glslVersion: THREE.GLSL3,
      side: THREE.DoubleSide,
      uniforms: this.sharedUniforms,
      vertexShader: /* glsl */ `
        in vec4 aAnchor;
        in vec4 aStyle;
        out vec3 vWorldP;
        out vec3 vWorldN;
        out float vH;
        uniform vec3 uCam;
        uniform float uTime;
        ${UNDERWATER_COMMON_GLSL}
        void main() {
          vec2 cellXZ = aAnchor.xy + floor((uCam.xz - aAnchor.xy) / ${KELP_TILE.toFixed(1)} + 0.5) * ${KELP_TILE.toFixed(1)};
          float baseY = ${(SEABED_Y - 0.08).toFixed(2)} + sandDune(cellXZ);

          vec3 p = position;
          float y = p.y;
          vH = y;
          float ph = aAnchor.z * 6.2831853;
          float yaw = aStyle.y;
          float cy = cos(yaw);
          float sy = sin(yaw);

          float sway = sin(uTime * 0.95 + ph + cellXZ.x * 0.55) * 0.22
                     + sin(uTime * 0.41 + ph * 2.0) * 0.16 + 0.10;
          float width = aStyle.x * (1.0 - y * 0.85) * (0.62 + 0.38 * sin(y * 9.5 + ph));
          p.x *= width;
          p.y *= aAnchor.w;

          vec3 lp = vec3(p.x * cy, p.y, -p.x * sy);
          lp.x += y * y * sway * (0.55 + aAnchor.w * 0.18);
          lp.z += y * y * sin(uTime * 0.72 + ph * 1.7) * 0.22 + 0.06 * sin(y * 8.0 + ph);

          vec3 worldP = vec3(cellXZ.x + lp.x, baseY + lp.y, cellXZ.y + lp.z);
          vec3 n = normalize(vec3(sy, 0.18, cy));
          vWorldP = worldP;
          vWorldN = n;
          gl_Position = projectionMatrix * viewMatrix * vec4(worldP, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        precision highp sampler2D;
        in vec3 vWorldP;
        in vec3 vWorldN;
        in float vH;
        out vec4 o;
        uniform vec3 uCam;
        uniform vec3 uSunW;
        uniform float uNight;
        uniform sampler2D tCau;
        ${UNDERWATER_COMMON_GLSL}
        void main() {
          vec3 N = normalize(vWorldN);
          float dep = max(-vWorldP.y, 0.0);
          float cau = causticProj(vWorldP, dep, tCau, uSunW);
          vec3 ab = exp(-vec3(0.32, 0.15, 0.14) * dep * 0.85);
          vec3 alb = mix(vec3(0.022, 0.062, 0.022), vec3(0.115, 0.175, 0.045), vH);
          alb = mix(alb, alb * vec3(0.42, 0.78, 0.92), uNight * 0.75);

          float tr = 0.55 + 0.45 * abs(dot(N, uSunW));
          vec3 sunW = mix(vec3(0.82, 0.98, 0.80), vec3(0.16, 0.42, 0.55), uNight) * ab;
          vec3 ambW = mix(vec3(0.015, 0.068, 0.062), vec3(0.006, 0.032, 0.055), uNight) * exp(-dep * 0.12);
          vec3 col = alb * (sunW * tr * mix(0.50, cau, 0.72) * 1.9 + ambW * 2.2);
          col += vec3(0.025, 0.22, 0.20) * smoothstep(0.45, 1.0, vH) * uNight;
          col = applyUnderwaterFog(col, vWorldP, uCam, uSunW, uNight);
          o = vec4(min(max(col, 0.0), vec3(40.0)), 1.0);
        }
      `,
    });
    this.materials.push(this.kelpMat);
    this.kelpMesh = new THREE.InstancedMesh(kelpGeo, this.kelpMat, kelpCount);
    this.kelpMesh.name = 'underwater-kelp';
    this.kelpMesh.frustumCulled = false;
    for (let i = 0; i < kelpCount; i++) {
      this.kelpMesh.setMatrixAt(i, dummyMat.identity());
    }
    this.kelpMesh.instanceMatrix.needsUpdate = true;
    this.object.add(this.kelpMesh);

    // 3. Instanced Seabed Boulders (KIND==2)
    const rockCount = 48;
    const rockGeo = buildRockGeometry(193);
    const rockRng = mulberry32(8317);
    const rockAnchors = new Float32Array(rockCount * 4);
    const rockScales = new Float32Array(rockCount * 4);
    for (let i = 0; i < rockCount; i++) {
      rockAnchors[i * 4] = rockRng() * ROCK_TILE;
      rockAnchors[i * 4 + 1] = rockRng() * ROCK_TILE;
      rockAnchors[i * 4 + 2] = 0.65 + rockRng() * rockRng() * 2.2;
      rockAnchors[i * 4 + 3] = rockRng() * Math.PI * 2;
      rockScales[i * 4] = 0.85 + rockRng() * 0.45;
      rockScales[i * 4 + 1] = 0.65 + rockRng() * 0.45;
      rockScales[i * 4 + 2] = 0.85 + rockRng() * 0.45;
      rockScales[i * 4 + 3] = rockRng();
    }
    rockGeo.setAttribute('aAnchor', new THREE.InstancedBufferAttribute(rockAnchors, 4));
    rockGeo.setAttribute('aScale', new THREE.InstancedBufferAttribute(rockScales, 4));
    this.geometries.push(rockGeo);

    this.rockMat = new THREE.ShaderMaterial({
      name: 'UnderwaterBoulders',
      glslVersion: THREE.GLSL3,
      uniforms: this.sharedUniforms,
      vertexShader: /* glsl */ `
        in vec4 aAnchor;
        in vec4 aScale;
        out vec3 vWorldP;
        out vec3 vWorldN;
        out vec3 vLocalP;
        uniform vec3 uCam;
        ${UNDERWATER_COMMON_GLSL}
        void main() {
          vec2 cellXZ = aAnchor.xy + floor((uCam.xz - aAnchor.xy) / ${ROCK_TILE.toFixed(1)} + 0.5) * ${ROCK_TILE.toFixed(1)};
          float s = aAnchor.z;
          float baseY = ${SEABED_Y.toFixed(2)} + sandDune(cellXZ) - 0.14 * s;
          float yaw = aAnchor.w;
          float cy = cos(yaw);
          float sy = sin(yaw);
          vec3 sp = position * (aScale.xyz * s);
          vec3 sn = normal / max(aScale.xyz, vec3(0.01));

          vec3 wp = vec3(
            cellXZ.x + sp.x * cy + sp.z * sy,
            baseY + sp.y,
            cellXZ.y - sp.x * sy + sp.z * cy
          );
          vec3 wn = normalize(vec3(sn.x * cy + sn.z * sy, sn.y, -sn.x * sy + sn.z * cy));
          vWorldP = wp;
          vWorldN = wn;
          vLocalP = position;
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        precision highp sampler2D;
        in vec3 vWorldP;
        in vec3 vWorldN;
        in vec3 vLocalP;
        out vec4 o;
        uniform vec3 uCam;
        uniform vec3 uSunW;
        uniform float uNight;
        uniform sampler2D tN;
        uniform sampler2D tCau;
        ${UNDERWATER_COMMON_GLSL}
        void main() {
          vec3 N = normalize(vWorldN);
          float n1 = textureLod(tN, vLocalP.xz * 0.7 + vLocalP.y * 0.4, 0.0).x;
          float n2 = textureLod(tN, vLocalP.xy * 2.1, 0.0).x;
          vec3 bn = normalize(N + (vec3(n2, n1, n2 * n1 * 2.0) - 0.5) * 0.75);
          vec3 alb = mix(vec3(0.055, 0.060, 0.052), vec3(0.125, 0.145, 0.085), n1 * smoothstep(0.0, 0.8, N.y));
          alb = mix(alb, alb * vec3(0.45, 0.68, 0.90), uNight * 0.7);

          float dep = max(-vWorldP.y, 0.0);
          float cau = causticProj(vWorldP, dep, tCau, uSunW);
          vec3 ab = exp(-vec3(0.32, 0.15, 0.14) * dep * 0.82);
          vec3 sunW = mix(vec3(0.84, 0.98, 0.80), vec3(0.15, 0.38, 0.52), uNight) * ab;
          vec3 ambW = mix(vec3(0.015, 0.062, 0.066), vec3(0.008, 0.028, 0.052), uNight) * exp(-dep * 0.12);
          float ao = mix(0.42, 1.0, smoothstep(-5.9, -4.9, vWorldP.y));

          vec3 col = alb * (sunW * max(dot(bn, uSunW), 0.0) * mix(0.4, cau, 0.85) * 1.5 + ambW * 1.9) * ao;
          col = applyUnderwaterFog(col, vWorldP, uCam, uSunW, uNight);
          o = vec4(min(max(col, 0.0), vec3(40.0)), 1.0);
        }
      `,
    });
    this.materials.push(this.rockMat);
    this.rockMesh = new THREE.InstancedMesh(rockGeo, this.rockMat, rockCount);
    this.rockMesh.name = 'underwater-boulders';
    this.rockMesh.frustumCulled = false;
    for (let i = 0; i < rockCount; i++) {
      this.rockMesh.setMatrixAt(i, dummyMat.identity());
    }
    this.rockMesh.instanceMatrix.needsUpdate = true;
    this.object.add(this.rockMesh);

    // 4. Instanced Darting Silver Fish (KIND==4)
    const fishCount = 60;
    const fishGeo = buildFishGeometry();
    const fishRng = mulberry32(2719);
    const fishSeeds = new Float32Array(fishCount * 4);
    for (let i = 0; i < fishCount * 4; i++) {
      fishSeeds[i] = fishRng();
    }
    fishGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(fishSeeds, 4));
    this.geometries.push(fishGeo);

    this.fishMat = new THREE.ShaderMaterial({
      name: 'UnderwaterFish',
      glslVersion: THREE.GLSL3,
      side: THREE.DoubleSide,
      uniforms: this.sharedUniforms,
      vertexShader: /* glsl */ `
        in vec4 aSeed;
        out vec3 vWorldP;
        out vec3 vWorldN;
        out float vU;
        uniform vec3 uBoatPos;
        uniform float uTime;
        void main() {
          float phase = aSeed.x * 6.2831853;
          float speed = 0.24 + 0.14 * aSeed.w;
          float a = uTime * speed + phase + float(gl_InstanceID) * 0.27;
          vec3 center = vec3(uBoatPos.x, -2.35, uBoatPos.z);
          float rx = 5.5 + aSeed.y * 9.5;
          float rz = 4.2 + aSeed.y * 8.0;
          vec3 c = center + vec3(
            cos(a) * rx,
            (aSeed.z - 0.5) * 2.8 + sin(a * 1.9 + aSeed.x * 9.0) * 0.45,
            sin(a) * rz
          );
          c.y = clamp(c.y, -4.9, -0.75 - 0.45 * aSeed.z);
          vec3 d = normalize(vec3(
            -sin(a) * rx,
            0.45 * 1.9 * cos(a * 1.9 + aSeed.x * 9.0) * 0.35,
            cos(a) * rz
          ));
          vec3 p = position;
          float sw = sin(uTime * (8.5 + aSeed.w * 3.5) + aSeed.x * 40.0 - p.x * 5.0) * 0.085 * (0.6 - p.x);
          p.z += sw;
          vec3 r = normalize(cross(vec3(0.0, 1.0, 0.0), d));
          vec3 u = cross(d, r);
          float sz = 0.22 + 0.16 * aSeed.w;
          vec3 q = c + (d * p.x + u * p.y + r * p.z) * sz;
          vWorldP = q;
          vWorldN = normalize(d * normal.x + u * normal.y + r * normal.z);
          vU = uv.y;
          gl_Position = projectionMatrix * viewMatrix * vec4(q, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        precision highp sampler2D;
        in vec3 vWorldP;
        in vec3 vWorldN;
        in float vU;
        out vec4 o;
        uniform vec3 uCam;
        uniform vec3 uSunW;
        uniform float uNight;
        uniform sampler2D tCau;
        ${UNDERWATER_COMMON_GLSL}
        void main() {
          vec3 V = normalize(uCam - vWorldP);
          vec3 N = normalize(vWorldN);
          if (dot(N, V) < 0.0) N = -N;
          float b = smoothstep(-0.35, 0.50, N.y);
          vec3 alb = mix(vec3(0.58, 0.64, 0.66), vec3(0.045, 0.095, 0.115), b);
          float dep = max(-vWorldP.y, 0.0);
          float cau = causticProj(vWorldP, dep, tCau, uSunW);
          vec3 ab = exp(-vec3(0.32, 0.15, 0.14) * dep * 0.82);
          vec3 sunW = mix(vec3(0.84, 0.98, 0.80), vec3(0.18, 0.45, 0.58), uNight) * ab;
          vec3 ambW = mix(vec3(0.015, 0.066, 0.068), vec3(0.008, 0.032, 0.055), uNight) * exp(-dep * 0.12);
          float sp = pow(max(dot(normalize(uSunW + V), N), 0.0), 24.0);
          vec3 col = alb * (sunW * max(dot(N, uSunW), 0.0) * cau * 1.15 + ambW * 1.85) + sunW * sp * 0.95 * cau;
          float stripe = exp(-pow((vU - 0.5) * 14.0, 2.0));
          col += vec3(0.05, 0.45, 0.58) * stripe * uNight;
          col = applyUnderwaterFog(col, vWorldP, uCam, uSunW, uNight);
          o = vec4(min(max(col, 0.0), vec3(40.0)), 1.0);
        }
      `,
    });
    this.materials.push(this.fishMat);
    this.fishMesh = new THREE.InstancedMesh(fishGeo, this.fishMat, fishCount);
    this.fishMesh.name = 'underwater-fish';
    this.fishMesh.frustumCulled = false;
    for (let i = 0; i < fishCount; i++) {
      this.fishMesh.setMatrixAt(i, dummyMat.identity());
    }
    this.fishMesh.instanceMatrix.needsUpdate = true;
    this.object.add(this.fishMesh);

    // 5. Instanced 3D Rising Bubble Plumes (qy/Wy refractive rings + highlight)
    const quadGeo = new THREE.PlaneGeometry(1, 1);
    const bubGeo = new THREE.InstancedBufferGeometry();
    bubGeo.index = quadGeo.index;
    bubGeo.setAttribute('position', quadGeo.attributes.position);
    const bubRng = mulberry32(5521);
    const bubA = new Float32Array(TOTAL_BUBBLES * 4);
    const bubC = new Float32Array(TOTAL_BUBBLES * 4);
    const bubMeta = new Float32Array(TOTAL_BUBBLES * 2);
    for (let i = 0; i < TOTAL_BUBBLES; i++) {
      bubA[i * 4] = bubRng();
      bubA[i * 4 + 1] = bubRng();
      bubA[i * 4 + 2] = bubRng();
      bubA[i * 4 + 3] = bubRng();
      bubC[i * 4] = bubRng();
      bubC[i * 4 + 1] = bubRng();
      bubC[i * 4 + 2] = bubRng();
      bubC[i * 4 + 3] = bubRng();
      if (i < BURST_POOL_PER_SLOT) {
        bubMeta[i * 2] = 0;
        bubMeta[i * 2 + 1] = 0;
      } else if (i < BURST_POOL_PER_SLOT * 2) {
        bubMeta[i * 2] = 1;
        bubMeta[i * 2 + 1] = 0;
      } else {
        bubMeta[i * 2] = 0;
        bubMeta[i * 2 + 1] = 1;
      }
    }
    bubGeo.setAttribute('aA', new THREE.InstancedBufferAttribute(bubA, 4));
    bubGeo.setAttribute('aC', new THREE.InstancedBufferAttribute(bubC, 4));
    bubGeo.setAttribute('aMeta', new THREE.InstancedBufferAttribute(bubMeta, 2));
    bubGeo.instanceCount = TOTAL_BUBBLES;
    this.geometries.push(quadGeo, bubGeo);

    this.bubbleMat = new THREE.ShaderMaterial({
      name: 'UnderwaterBubbles',
      glslVersion: THREE.GLSL3,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      uniforms: this.sharedUniforms,
      vertexShader: /* glsl */ `
        in vec4 aA;
        in vec4 aC;
        in vec2 aMeta;
        out vec2 vQ;
        out float vA;
        uniform vec3 uBoatPos;
        uniform vec3 uCam;
        uniform float uTime;
        uniform vec3 uBurstPos[2];
        uniform vec3 uBurstDir[2];
        uniform float uBurstAge[2];
        uniform float uBurstStrength[2];
        void main() {
          float T = 1.6 + aC.x * 1.9;
          bool isAmbient = aMeta.y > 0.5;
          float tau = -1.0;
          vec3 origin = uBoatPos;
          vec3 dir = vec3(0.0, 0.0, 1.0);
          float powScale = 1.0;
          if (isAmbient) {
            tau = mod(uTime * 0.65 + aA.w * T, T);
            origin = uBoatPos + vec3((aC.x - 0.5) * 4.2, -0.35, (aC.y - 0.5) * 4.2);
            powScale = 0.75;
          } else {
            int slot = aMeta.x > 0.5 ? 1 : 0;
            float age = uBurstAge[slot];
            if (age >= 0.0) {
              tau = age - aA.w * 0.45;
              origin = uBurstPos[slot];
              dir = uBurstDir[slot];
              powScale = uBurstStrength[slot];
            }
          }
          if (tau <= 0.0 || tau > T) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            vQ = vec2(2.0);
            vA = 0.0;
            return;
          }
          float an = aA.x * 6.2831853;
          vec3 v = vec3(cos(an) * aA.z, (aA.y - 0.38) * 1.9, sin(an) * aA.z) * powScale;
          vec3 p = origin
                 + (aC.xyz - 0.5) * vec3(2.1, 1.2, 1.4) * powScale * 0.36
                 + dir * aC.y * 1.3 * powScale
                 + v * (1.0 - exp(-2.2 * tau)) / 2.2
                 + vec3(sin(uTime * 5.0 + aC.z * 40.0) * 0.045, tau * (0.45 + 0.75 * aC.z), 0.0);
          vec4 c = viewMatrix * vec4(p, 1.0);
          float r = (0.012 + 0.052 * aC.z * aC.z * aC.z) * (isAmbient ? 0.85 : 1.05);
          c.xy += position.xy * 2.0 * r;
          vQ = position.xy * 2.0;
          float distFade = exp(-length(p - uCam) * 0.045);
          vA = smoothstep(0.0, 0.08, tau) * smoothstep(T, T * 0.68, tau) * step(p.y, 0.35) * distFade;
          gl_Position = projectionMatrix * c;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        in vec2 vQ;
        in float vA;
        out vec4 o;
        uniform float uNight;
        void main() {
          float r = length(vQ);
          if (r > 1.0 || vA <= 0.001) discard;
          float ring = smoothstep(0.45, 0.95, r) * smoothstep(1.0, 0.93, r);
          float hi = smoothstep(0.35, 0.0, length(vQ - vec2(-0.35, 0.45)));
          float a = (ring * 0.75 + hi + 0.08) * vA;
          vec3 col = mix(vec3(0.55, 0.92, 0.85), vec3(0.40, 0.88, 1.05), uNight);
          o = vec4(col * a * 1.25, a * 0.38);
        }
      `,
    });
    this.materials.push(this.bubbleMat);
    this.bubbleMesh = new THREE.Mesh(bubGeo, this.bubbleMat);
    this.bubbleMesh.name = 'underwater-bubbles';
    this.bubbleMesh.frustumCulled = false;
    this.bubbleMesh.renderOrder = 6;
    this.object.add(this.bubbleMesh);

    // 6. Toroidal Ambient Marine Snow Motes (IA/NA)
    const snowCount = this.quality === 'high' ? 720 : this.quality === 'performance' ? 320 : 520;
    const snowGeo = new THREE.InstancedBufferGeometry();
    snowGeo.index = quadGeo.index;
    snowGeo.setAttribute('position', quadGeo.attributes.position);
    const snowRng = mulberry32(9901);
    const snowA = new Float32Array(snowCount * 4);
    const snowC = new Float32Array(snowCount * 4);
    for (let i = 0; i < snowCount * 4; i++) {
      snowA[i] = snowRng();
      snowC[i] = snowRng();
    }
    snowGeo.setAttribute('aA', new THREE.InstancedBufferAttribute(snowA, 4));
    snowGeo.setAttribute('aC', new THREE.InstancedBufferAttribute(snowC, 4));
    snowGeo.instanceCount = snowCount;
    this.geometries.push(snowGeo);

    this.snowMat = new THREE.ShaderMaterial({
      name: 'UnderwaterMarineSnow',
      glslVersion: THREE.GLSL3,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: this.sharedUniforms,
      vertexShader: /* glsl */ `
        in vec4 aA;
        in vec4 aC;
        out vec2 vQ;
        out float vA;
        uniform vec3 uCam;
        uniform float uTime;
        void main() {
          vec3 B = vec3(14.0, 7.5, 14.0);
          vec3 p = aA.xyz * B;
          p += vec3(
            sin(uTime * 0.21 + aA.w * 30.0) * 0.4 + uTime * 0.10,
            -uTime * 0.045 + sin(uTime * 0.30 + aC.x * 20.0) * 0.2,
            cos(uTime * 0.17 + aC.y * 30.0) * 0.4
          );
          vec3 c0 = uCam + vec3(0.0, -0.8, 0.0);
          p = mod(p - c0 + B * 0.5, B) + c0 - B * 0.5;
          vec4 c = viewMatrix * vec4(p, 1.0);
          float d = -c.z;
          float r = (0.004 + 0.012 * aC.z * aC.z * aC.z) * (1.0 + 0.7 * smoothstep(2.4, 0.6, d));
          c.xy += position.xy * 2.0 * r;
          vQ = position.xy * 2.0;
          vA = smoothstep(0.4, 1.5, d) * exp(-d * 0.19) * step(p.y, 0.15) * step(-5.7, p.y) * (0.25 + 0.75 * aC.w);
          gl_Position = projectionMatrix * c;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        in vec2 vQ;
        in float vA;
        out vec4 o;
        uniform float uNight;
        void main() {
          float r = length(vQ);
          if (r > 1.0 || vA <= 0.001) discard;
          float a = smoothstep(1.0, 0.0, r);
          vec3 col = mix(vec3(0.42, 0.72, 0.62), vec3(0.28, 0.85, 0.95), uNight);
          o = vec4(col * a * a * vA * mix(1.0, 1.35, uNight), 0.0);
        }
      `,
    });
    this.materials.push(this.snowMat);
    this.snowMesh = new THREE.Mesh(snowGeo, this.snowMat);
    this.snowMesh.name = 'underwater-marine-snow';
    this.snowMesh.frustumCulled = false;
    this.snowMesh.renderOrder = 7;
    this.object.add(this.snowMesh);
  }

  setOceanField(field: OceanFieldLike | null): void {
    this.sharedUniforms.tN.value = field?.textures.tN ?? this.fallbackN;
    this.sharedUniforms.tCau.value = field?.textures.tCau ?? this.fallbackCau;
  }

  warmup(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    const prevVisible = this.object.visible;
    this.object.visible = true;
    renderer.compile(this.object, camera);
    this.object.visible = prevVisible;
  }

  triggerBubbleBurst(x: number, y: number, z: number, fx: number, fz: number, strength = 1): void {
    const slot = this.nextBurstSlot;
    this.nextBurstSlot = (this.nextBurstSlot + 1) % BURST_SLOTS;
    this.sharedUniforms.uBurstPos.value[slot].set(x, y, z);
    const len = Math.hypot(fx, fz);
    if (len > 1e-4) {
      this.sharedUniforms.uBurstDir.value[slot].set(fx / len, 0, fz / len);
    } else {
      this.sharedUniforms.uBurstDir.value[slot].set(0, 0, 1);
    }
    this.sharedUniforms.uBurstAge.value[slot] = 0;
    this.sharedUniforms.uBurstStrength.value[slot] = Math.max(0.4, Math.min(2.2, strength));
  }

  update(
    dt: number,
    t: number,
    camPos: THREE.Vector3,
    boatPos: THREE.Vector3,
    submersion: number,
    nightBlend: number,
  ): void {
    for (let i = 0; i < BURST_SLOTS; i++) {
      const age = this.sharedUniforms.uBurstAge.value[i];
      if (age >= 0) {
        const next = age + dt;
        this.sharedUniforms.uBurstAge.value[i] = next > 4.2 ? -1 : next;
      }
    }

    const visible = submersion > 0.001;
    this.object.visible = visible;
    if (!visible) return;

    this.sharedUniforms.uTime.value = t;
    this.sharedUniforms.uCam.value.copy(camPos);
    this.sharedUniforms.uBoatPos.value.copy(boatPos);
    this.sharedUniforms.uNight.value = Math.max(0, Math.min(1, nightBlend));
    this.sharedUniforms.uSubmersion.value = Math.max(0, Math.min(1, submersion));

    this.seabedMesh.position.set(
      Math.round(camPos.x * 0.5) * 2.0,
      SEABED_Y,
      Math.round(camPos.z * 0.5) * 2.0,
    );
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.fallbackN.dispose();
    this.fallbackCau.dispose();
  }
}

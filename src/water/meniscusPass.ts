/**
 * meniscusPass.ts — GLSL3 split-waterline meniscus, underwater volumetric
 * god-rays, Beer-Lambert underwater fog, and wet-visor glass droplets.
 *
 * Uses single fullscreen triangle [-1,-1,0, 3,-1,0, -1,3,0] with RawShaderMaterial.
 * Parks internal render targets at 2x2 whenever submersion / wetLens <= 0.001.
 */
import * as THREE from 'three';
import type { RenderQualityMode } from '../core/stage';
import { WAVES_GLSL } from './waves';
import type { OceanFieldLike } from './underwaterWorld';

export interface MeniscusParams {
  time: number;
  submersion: number;
  wetLens: number;
  wetElapsed?: number;
  nightBlend?: number;
  sunDir?: THREE.Vector3;
  meniscusThickness?: number;
  lensDist?: number;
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

const GLSL_HASH_NOISE = /* glsl */ `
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
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(
    mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x),
    mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}
`;

const GLSL_WATER_GLASS = /* glsl */ `
float ss(float a, float b, float x) { return smoothstep(a, b, x); }

float rivulets(vec2 q, float d, float p) {
  float h = 0.0;
  for (int L = 0; L < 2; L++) {
    float n = L == 0 ? 7.0 : 13.0;
    float x = q.x * n + float(L) * 3.7;
    float id0 = floor(x);
    for (int j = -1; j <= 1; j++) {
      float id = id0 + float(j);
      vec2 r = hash22(vec2(id, 17.0 + float(L)));
      if (r.x < 0.22) continue;
      float life = ss(0.0, 0.12, d) * (1.0 - ss(0.62 + 0.2 * r.y, 0.80 + 0.17 * r.y, p));
      float me = 0.20 * sin(q.y * (5.0 + 5.0 * r.x) + id * 1.7)
               + 0.09 * sin(q.y * 17.0 + id)
               + 0.30 * (vnoise(vec2(q.y * 3.0, id)) - 0.5);
      float cx = id + 0.5 + me + (r.y - 0.5) * 0.4;
      float wd = (L == 0 ? 0.115 : 0.085) * (0.6 + 0.6 * r.y)
               * (0.7 + 0.5 * vnoise(vec2(q.y * 6.0 + p * 9.0, id * 3.0)))
               * mix(1.0, 0.45, ss(0.5, 0.9, p));
      float e = (x - cx) / wd;
      float bead = 0.65 + 0.55 * ss(0.35, 0.8, vnoise(vec2(q.y * 9.0 + p * (10.0 + 8.0 * r.x), id * 5.0)));
      h = max(h, life * bead * sqrt(max(0.0, 1.0 - e * e)) * wd * (L == 0 ? 1.0 : 0.8));
    }
  }
  return h * 1.2;
}

float beads(vec2 q, float n, float seed, float d, float big, float p) {
  vec2 x = q * n;
  x.x += 0.5 * mod(floor(x.y), 2.0);
  vec2 id = floor(x), f = fract(x) - 0.5;
  vec2 r = hash22(id + seed), r2 = hash22(id + seed + 9.0);
  if (r.x < big) return 0.0;
  float dry = 0.60 + 0.36 * r.y;
  float rad = (0.13 + 0.30 * r2.y * r2.y) * (1.0 - ss(dry - 0.20, dry, p));
  rad *= ss(0.00, 0.10, d - 0.05 * r2.x);
  vec2 c = (r2 - 0.5) * 0.34;
  vec2 e = f - c;
  e.x *= 1.0 + 0.25 * (r.x - 0.5);
  e.y *= mix(1.0, 0.82, r2.x);
  float wob = 1.0 + 0.14 * (vnoise(normalize(e + 1e-4) * 1.3 + id * 7.0) - 0.5);
  float h = rad * rad * wob - dot(e, e);
  return h > 0.0 ? sqrt(h) / n * 1.5 : 0.0;
}

float sliders(vec2 q, float n, float seed, float p) {
  float x = q.x * n;
  float id = floor(x);
  float h = 0.0;
  for (int j = -1; j <= 1; j++) {
    float c = id + float(j);
    vec2 r = hash22(vec2(c, seed)), r2 = hash22(vec2(c, seed + 5.0));
    float t0 = 0.42 + 0.18 * r.y;
    float t = (p - t0) * 2.6;
    if (t < 0.0 || r.x < 0.25) continue;
    float go = t * (0.42 + 0.4 * r2.y) + 0.05 * sin(t * 9.0 + c) + 0.035 * sin(t * 21.0 + c * 2.0);
    float y = 1.12 - 0.35 * r2.x - go * 1.15;
    float sx = c + 0.5 + (r2.x - 0.5) * 0.5 + 0.12 * sin(y * 9.0 + c) + 0.06 * sin(y * 23.0);
    vec2 e = vec2((x - sx) / n, q.y - y);
    float rad = (0.010 + 0.014 * r2.y) * (1.0 - ss(0.80, 0.97, p));
    e.y *= e.y > 0.0 ? 0.62 : 1.0;
    float a = rad * rad - dot(e, e);
    h = max(h, a > 0.0 ? sqrt(a) : 0.0);
    float tx = c + 0.5 + (r2.x - 0.5) * 0.5 + 0.12 * sin(q.y * 9.0 + c) + 0.06 * sin(q.y * 23.0);
    float above = q.y - y;
    if (above > 0.0 && above < 0.55) {
      float cell = q.y * 64.0;
      vec2 b = hash22(vec2(floor(cell), c + seed));
      float rr = 0.0048 * b.x * b.x * (1.0 - above / 0.55) * (1.0 - ss(0.7, 0.92, p));
      vec2 g = vec2((x - tx) / n + (b.y - 0.5) * 0.006, (fract(cell) - 0.5) / 64.0);
      float z = rr * rr * 1.6 - dot(g, g);
      h = max(h, z > 0.0 ? sqrt(z) : 0.0);
      h = max(h, 0.0016 * ss(rad * 0.62, 0.0, abs(x - tx) / n) * ss(0.28, 0.0, above));
    }
  }
  return h * 1.35;
}
`;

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

export class MeniscusPass {
  private readonly quality: RenderQualityMode;
  private readonly shaftSteps: number;
  private glChecked = false;
  private isSoftwareGl = false;

  private width = 1;
  private height = 1;
  private shaftsWidth = 2;
  private shaftsHeight = 2;
  private wetWidth = 2;
  private wetHeight = 2;

  private readonly tS: THREE.WebGLRenderTarget;
  private readonly tWetH: THREE.WebGLRenderTarget;

  private readonly fallbackN: THREE.DataTexture;
  private readonly fallbackB: THREE.DataTexture;
  private readonly fallbackCau: THREE.DataTexture;
  private readonly fallbackSky: THREE.DataTexture;

  private readonly quadGeo: THREE.BufferGeometry;
  private readonly passScene: THREE.Scene;
  private readonly passCam: THREE.Camera;
  private readonly passMesh: THREE.Mesh;

  private readonly shaftsMat: THREE.RawShaderMaterial;
  private readonly wetMat: THREE.RawShaderMaterial;
  private readonly compositeMat: THREE.RawShaderMaterial;
  private readonly copyMat: THREE.RawShaderMaterial;

  private readonly uCam = new THREE.Vector3();
  private readonly uF = new THREE.Vector3();
  private readonly uR = new THREE.Vector3();
  private readonly uU = new THREE.Vector3();
  private readonly uTan = new THREE.Vector2(1, 1);
  private readonly uSunW = new THREE.Vector3(0.32, 0.88, 0.35).normalize();
  private readonly uRes = new THREE.Vector2(1, 1);

  private readonly prevClearColor = new THREE.Color();
  private readonly savedViewport = new THREE.Vector4();

  constructor(quality: RenderQualityMode = 'auto') {
    this.quality = quality;
    this.shaftSteps = quality === 'performance' ? 10 : 18;

    this.fallbackN = createFallbackTexture(128, 128, 128, 128);
    this.fallbackB = createFallbackTexture(0, 128, 128, 255);
    this.fallbackCau = createFallbackTexture(128, 128, 128, 255);
    this.fallbackSky = createFallbackTexture(110, 175, 225, 255);

    this.tS = new THREE.WebGLRenderTarget(2, 2, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });

    this.tWetH = new THREE.WebGLRenderTarget(2, 2, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });

    this.quadGeo = new THREE.BufferGeometry();
    this.quadGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
    );

    const sharedUniforms = {
      tSrc: { value: null as THREE.Texture | null },
      tS: { value: this.tS.texture },
      tWetH: { value: this.tWetH.texture },
      tN: { value: this.fallbackN as THREE.Texture },
      tB: { value: this.fallbackB as THREE.Texture },
      tCau: { value: this.fallbackCau as THREE.Texture },
      tSky: { value: this.fallbackSky as THREE.Texture },
      uCam: { value: this.uCam },
      uF: { value: this.uF },
      uR: { value: this.uR },
      uU: { value: this.uU },
      uTan: { value: this.uTan },
      uSunW: { value: this.uSunW },
      uRes: { value: this.uRes },
      uTime: { value: 0 },
      uLens: { value: 1.25 },
      uMen: { value: 0.032 },
      uSubmersion: { value: 0 },
      uWetLens: { value: 0 },
      uWetElapsed: { value: 0 },
      uAsp: { value: 16 / 9 },
      uNight: { value: 0 },
      uMaxSteps: { value: this.shaftSteps },
    };

    // Pass 1: Half-res Underwater Volumetric God-Rays (tS)
    this.shaftsMat = new THREE.RawShaderMaterial({
      name: 'MeniscusVolumetricShafts',
      glslVersion: THREE.GLSL3,
      depthTest: false,
      depthWrite: false,
      uniforms: sharedUniforms,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: /* glsl */ `
        precision highp float;
        precision highp sampler2D;
        in vec2 vUv;
        out vec4 o;
        uniform sampler2D tN, tB, tCau;
        uniform vec3 uCam, uF, uR, uU, uSunW;
        uniform float uTime, uLens, uMen, uNight;
        uniform int uMaxSteps;
        ${WAVES_GLSL}

        const vec3 SIG = vec3(0.30, 0.085, 0.10);

        float ign(vec2 p) {
          return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
        }

        void main() {
          vec2 n = vUv * 2.0 - 1.0;
          vec3 rd = normalize(uF + n.x * uR + n.y * uU);
          float z = max(dot(rd, uF), 1e-3);
          float t0 = uLens / z;
          vec3 lp = uCam + rd * t0;

          float cap = (textureLod(tB, lp.xz / 5.7, 1.0).x - 0.5) * 0.10;
          float rip = (textureLod(tN, lp.xz * 0.35 + uTime * 0.05, 1.0).x - 0.5) * 0.015;
          float hl = waveHeight(lp.xz, uTime) + cap + rip;
          float e = lp.y - hl;
          if (e > uMen * 2.5) {
            o = vec4(0.0);
            return;
          }

          float tm = 22.0;
          if (rd.y < -0.02) tm = min(tm, (-5.8 - uCam.y) / rd.y);
          if (rd.y > 0.004) tm = min(tm, max((0.25 - uCam.y) / rd.y, t0 + 0.4));
          tm = max(tm, t0 + 0.05);

          const int N = ${this.shaftSteps};
          int steps = max(1, min(N, uMaxSteps));
          float dt = (tm - t0) / float(steps);
          float j = ign(gl_FragCoord.xy + floor(fract(uTime * 3.1) * 8.0) * 5.588);
          vec3 s = vec3(0.0);
          vec2 sunRatio = uSunW.xz / max(uSunW.y, 0.22);

          for (int i = 0; i < N; i++) {
            if (i >= steps) break;
            float t = t0 + (float(i) + j) * dt;
            vec3 p = uCam + rd * t;
            float d = max(-p.y, 0.0);
            vec2 q = p.xz - sunRatio * p.y;
            float c = textureLod(tCau, q / (5.7 * 1.9), 3.4).x * 0.62
                    + textureLod(tCau, mat2(0.8, 0.6, -0.6, 0.8) * q / (5.7 * 0.9), 3.9).x * 0.38;
            c = max(c - 1.02, 0.0) * 3.0;
            float big = textureLod(tN, q * 0.028 + uTime * 0.004, 1.0).w;
            c *= smoothstep(0.30, 0.62, big) * 1.7;
            s += c * exp(-vec3(0.30, 0.20, 0.19) * d - SIG * t * 0.75) * dt;
          }
          float g = max(dot(rd, uSunW), 0.0);
          vec3 col = s * (0.35 + 1.4 * pow(g, 4.0)) * mix(1.0, 0.55, uNight);
          o = vec4(min(col, vec3(24.0)), 1.0);
        }
      `,
    });

    // Pass 2: 0.66x Wet-Visor Droplet Height Pass (tWetH)
    this.wetMat = new THREE.RawShaderMaterial({
      name: 'MeniscusWetVisorHeight',
      glslVersion: THREE.GLSL3,
      depthTest: false,
      depthWrite: false,
      uniforms: sharedUniforms,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: /* glsl */ `
        precision highp float;
        in vec2 vUv;
        out vec4 o;
        uniform float uTime, uAsp, uWetLens, uWetElapsed;
        ${GLSL_HASH_NOISE}
        ${GLSL_WATER_GLASS}
        void main() {
          vec2 q = vUv * vec2(uAsp, 1.0);
          float p = uWetElapsed > 0.001
            ? clamp(0.42 + uWetElapsed * 0.36, 0.42, 0.97)
            : mix(0.92, 0.46, uWetLens);
          float cycA = fract(uTime * 0.14);
          float w = rivulets(q + vec2(0.0, uTime * 0.04), 1.0, p) * 0.095;
          w = max(w, sliders(q, 11.0, 3.0, p));
          w = max(w, sliders(q, 13.0, 19.0, mix(0.43, 0.92, cycA)) * 0.65 * uWetLens);
          w = max(w, beads(q, 17.0, 1.0, 1.0, 0.42, p));
          w = max(w, beads(q, 38.0, 4.0, 1.0, 0.45, p));
          w = max(w, beads(q, 84.0, 8.0, 1.0, 0.62, p));
          o = vec4(w * uWetLens, 0.0, 0.0, 1.0);
        }
      `,
    });

    // Pass 3: Main Split-Waterline Meniscus & Wet-Glass Compositor
    this.compositeMat = new THREE.RawShaderMaterial({
      name: 'MeniscusComposite',
      glslVersion: THREE.GLSL3,
      depthTest: false,
      depthWrite: false,
      uniforms: sharedUniforms,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: /* glsl */ `
        precision highp float;
        precision highp sampler2D;
        in vec2 vUv;
        out vec4 o;
        uniform sampler2D tSrc, tS, tWetH, tN, tB, tSky;
        uniform vec3 uCam, uF, uR, uU, uSunW;
        uniform vec2 uTan, uRes;
        uniform float uTime, uLens, uMen, uSubmersion, uWetLens, uAsp, uNight;
        ${WAVES_GLSL}

        const vec3 SIG = vec3(0.30, 0.085, 0.10);

        vec2 proj(vec3 d) {
          float z = max(dot(d, uF), 1e-3);
          return vec2(
            dot(d, normalize(uR)) / z / max(uTan.x, 1e-3),
            dot(d, normalize(uU)) / z / max(uTan.y, 1e-3)
          ) * 0.5 + 0.5;
        }

        vec3 skyMap(vec3 d, float lod) {
          float y = max(d.y, 0.0);
          vec3 s = textureLod(tSky, vec2(atan(d.x, -d.z) / 6.2831853 + 0.5, sqrt(y)), lod).rgb;
          return max(s, vec3(0.0));
        }

        vec3 waterFog(vec3 rd, float depth) {
          float up = rd.y * 0.5 + 0.5;
          vec3 dayFog = mix(vec3(0.004, 0.025, 0.038), vec3(0.025, 0.140, 0.165), smoothstep(0.20, 0.64, up));
          float g = max(dot(rd, uSunW), 0.0);
          dayFog += vec3(0.015, 0.052, 0.045) * pow(g, 4.0) + vec3(0.065, 0.105, 0.065) * pow(g, 20.0);
          vec3 nightFog = mix(vec3(0.002, 0.008, 0.020), vec3(0.008, 0.042, 0.066), smoothstep(0.20, 0.64, up));
          nightFog += vec3(0.008, 0.032, 0.048) * pow(g, 5.0);
          return mix(dayFog, nightFog, uNight) * exp(-max(depth, 0.0) * vec3(0.16, 0.075, 0.07));
        }

        void main() {
          vec2 n = vUv * 2.0 - 1.0;
          vec3 rd0 = normalize(uF + n.x * uR + n.y * uU);
          float z = max(dot(rd0, uF), 1e-3);
          float t0 = uLens / z;
          vec3 lp = uCam + rd0 * t0;

          float cap = (textureLod(tB, lp.xz / 5.7, 1.0).x - 0.5) * 0.10;
          float rip = (textureLod(tN, lp.xz * 0.35 + uTime * 0.05, 1.0).x - 0.5) * 0.015;
          float hl = waveHeight(lp.xz, uTime) + cap + rip;
          float e = lp.y - hl;

          bool allowWater = uSubmersion > 0.001;
          float m = allowWater ? (1.0 - smoothstep(0.0, uMen, abs(e))) : 0.0;
          bool under = allowWater && (e < 0.0);

          vec3 rd = normalize(rd0 + normalize(uU) * (under ? -1.0 : 1.0) * m * m * 0.42);
          vec2 uv = m > 0.0 ? clamp(proj(rd), 0.001, 0.999) : vUv;

          vec3 col;
          if (under) {
            float disp = (0.0012 + 0.0022 * m);
            vec2 dispDir = vec2(0.0, 0.5) + (vUv - 0.5);
            vec2 dUv = dispDir * disp;
            vec3 sceneU;
            sceneU.r = texture(tSrc, clamp(uv - dUv, 0.001, 0.999)).r;
            sceneU.g = texture(tSrc, uv).g;
            sceneU.b = texture(tSrc, clamp(uv + dUv, 0.001, 0.999)).b;

            float dep = max(-lp.y, 0.0);
            vec3 fog = waterFog(rd, dep);
            vec3 tint = mix(vec3(0.76, 0.93, 0.94), vec3(0.58, 0.78, 0.96), uNight);
            vec3 ab = exp(-SIG * min(dep, 4.0) * 0.35);
            col = sceneU * tint * ab + fog * (1.0 - ab * 0.88);

            // 3x3 blurred volumetric god-rays
            vec2 sp = 2.0 / max(uRes, vec2(1.0));
            vec3 sh = vec3(0.0);
            for (int y = -1; y <= 1; y++) {
              for (int x = -1; x <= 1; x++) {
                sh += texture(tS, clamp(uv + vec2(float(x), float(y)) * sp, 0.001, 0.999)).rgb;
              }
            }
            sh /= 9.0;
            vec3 rayTint = mix(vec3(0.55, 1.0, 0.84), vec3(0.28, 0.68, 0.95), uNight);
            col += sh * rayTint * mix(0.048, 0.032, uNight);

            // Subtle underwater luminance contrast grading
            float l = dot(col, vec3(0.25, 0.60, 0.15));
            col *= mix(mix(0.45, 0.92, smoothstep(-0.08, 0.04, rd.y)), 1.0, smoothstep(-0.004, 0.085, l));
            col = max(mix(vec3(l), col, 1.08), 0.0) * mix(vec3(0.82, 0.90, 0.94), vec3(0.70, 0.82, 0.98), uNight);
          } else {
            col = texture(tSrc, uv).rgb;
            if (uWetLens > 0.001) {
              float h = texture(tWetH, vUv).r;
              vec2 tx = 1.0 / vec2(textureSize(tWetH, 0));
              float hlx = texture(tWetH, vUv - vec2(tx.x, 0.0)).r;
              float hrx = texture(tWetH, vUv + vec2(tx.x, 0.0)).r;
              float hdy = texture(tWetH, vUv - vec2(0.0, tx.y)).r;
              float huy = texture(tWetH, vUv + vec2(0.0, tx.y)).r;
              if (h > 0.0 || hlx + hrx + hdy + huy > 0.0) {
                vec2 gw = vec2(hrx - hlx, huy - hdy) / (2.0 * tx.y);
                float centerClear = mix(0.45, 1.0, smoothstep(0.16, 0.70, length(vUv - 0.5)));
                float isW = smoothstep(0.0, 0.0012, h) * uWetLens * 0.80 * centerClear;
                vec3 nw = normalize(vec3(-gw, 1.0));
                vec2 off = clamp(-clamp(gw, -2.5, 2.5) * 0.085 * isW, -0.35, 0.35);
                vec2 wuv = abs(uv + off / vec2(uAsp, 1.0));
                wuv = 1.0 - abs(1.0 - wuv);
                wuv = clamp(wuv, 0.001, 0.999);
                vec3 wc = vec3(
                  texture(tSrc, clamp(wuv - 0.0022 * nw.xy, 0.001, 0.999)).r,
                  texture(tSrc, wuv).g,
                  texture(tSrc, clamp(wuv + 0.0022 * nw.xy, 0.001, 0.999)).b
                );
                float fr = pow(1.0 - nw.z, 3.5);
                vec3 dropSky = mix(
                  mix(vec3(0.25, 0.42, 0.50), vec3(0.95, 1.00, 1.00), smoothstep(-0.3, 0.9, nw.y)),
                  mix(vec3(0.04, 0.09, 0.18), vec3(0.32, 0.48, 0.72), smoothstep(-0.3, 0.9, nw.y)),
                  uNight
                );
                wc = mix(wc, dropSky, clamp(fr * 0.75, 0.0, 0.6) * 0.75 * isW);
                vec3 hv = normalize(uSunW + vec3(0.0, 0.0, 1.0));
                float sp = pow(max(dot(nw, hv), 0.0), 90.0);
                wc += mix(vec3(1.0, 0.99, 0.96), vec3(0.65, 0.85, 1.0), uNight) * sp * 0.85 * isW;
                float rim = smoothstep(0.45, 1.6, length(gw));
                wc *= 1.0 - 0.50 * rim * smoothstep(-0.2, 0.9, nw.y) * isW;
                wc += isW * rim * smoothstep(0.1, 0.9, -nw.y) * vec3(0.16, 0.18, 0.19);
                col = mix(col, wc, isW);
              }
            }
          }

          if (allowWater && m > 0.0005) {
            float ed = e / uMen;
            vec3 menSky = skyMap(normalize(vec3(rd0.x, 0.12, rd0.z)), 3.0);
            if (dot(menSky, vec3(1.0)) < 0.02) {
              menSky = mix(vec3(0.42, 0.55, 0.62), vec3(0.06, 0.14, 0.28), uNight);
            }
            col = mix(col, col * 0.30 + vec3(0.004, 0.02, 0.022), exp(-pow((ed + 0.30) * 3.2, 2.0)) * 0.75);
            col += exp(-pow((ed - 0.05) * 9.0, 2.0)) * menSky * 0.55;
            col = mix(col, menSky * 0.34 + vec3(0.003, 0.014, 0.016), exp(-pow((ed - 0.10) * 4.6, 2.0)) * 0.9);
          }

          o = vec4(min(max(col, 0.0), vec3(80.0)), 1.0);
        }
      `,
    });

    this.copyMat = new THREE.RawShaderMaterial({
      name: 'MeniscusBypassCopy',
      glslVersion: THREE.GLSL3,
      depthTest: false,
      depthWrite: false,
      uniforms: sharedUniforms,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: /* glsl */ `
        precision highp float;
        precision highp sampler2D;
        in vec2 vUv;
        out vec4 o;
        uniform sampler2D tSrc;
        void main() {
          o = texture(tSrc, vUv);
        }
      `,
    });

    this.passScene = new THREE.Scene();
    this.passCam = new THREE.Camera();
    this.passMesh = new THREE.Mesh(this.quadGeo, this.compositeMat);
    this.passMesh.frustumCulled = false;
    this.passScene.add(this.passMesh);
  }

  setOceanField(field: OceanFieldLike | null): void {
    const u = this.compositeMat.uniforms;
    u.tN.value = field?.textures.tN ?? this.fallbackN;
    u.tB.value = field?.textures.tB ?? this.fallbackB;
    u.tCau.value = field?.textures.tCau ?? this.fallbackCau;
    u.tSky.value = field?.textures.tSky ?? this.fallbackSky;
  }

  setSize(w: number, h: number): void {
    this.width = Math.max(1, Math.floor(w));
    this.height = Math.max(1, Math.floor(h));
    this.uRes.set(this.width, this.height);
    this.compositeMat.uniforms.uAsp.value = this.width / Math.max(1, this.height);
  }

  private detectSoftwareGl(renderer: THREE.WebGLRenderer): void {
    if (this.glChecked) return;
    this.glChecked = true;
    try {
      const gl = renderer.getContext();
      let name = String(gl.getParameter(gl.RENDERER) ?? '');
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      if (dbg) {
        const unmasked = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL);
        if (unmasked) name += ' ' + String(unmasked);
      }
      this.isSoftwareGl = /swiftshader|llvmpipe|software|basic render/i.test(name);
    } catch {
      this.isSoftwareGl = false;
    }
    this.shaftsMat.uniforms.uMaxSteps.value = this.isSoftwareGl ? Math.min(6, this.shaftSteps) : this.shaftSteps;
  }

  park(sleep: boolean): void {
    if (sleep) {
      this.ensureShaftsSize(2, 2);
      this.ensureWetSize(2, 2);
    } else {
      const shaftsScale = this.isSoftwareGl ? 0.33 : 0.5;
      const wetScale = this.isSoftwareGl ? 0.45 : 0.66;
      this.ensureShaftsSize(Math.max(2, Math.floor(this.width * shaftsScale)), Math.max(2, Math.floor(this.height * shaftsScale)));
      this.ensureWetSize(Math.max(2, Math.floor(this.width * wetScale)), Math.max(2, Math.floor(this.height * wetScale)));
    }
  }

  warmup(renderer: THREE.WebGLRenderer): void {
    this.detectSoftwareGl(renderer);
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.getClearColor(this.prevClearColor);
    const prevAlpha = renderer.getClearAlpha();
    renderer.getViewport(this.savedViewport);

    renderer.autoClear = false;
    this.compositeMat.uniforms.tSrc.value = this.fallbackSky;

    this.passMesh.material = this.shaftsMat;
    renderer.setRenderTarget(this.tS);
    renderer.render(this.passScene, this.passCam);

    this.passMesh.material = this.wetMat;
    renderer.setRenderTarget(this.tWetH);
    renderer.render(this.passScene, this.passCam);

    // Compile composite & copy without writing over screen
    this.passMesh.material = this.compositeMat;
    renderer.compile(this.passScene, this.passCam);
    this.passMesh.material = this.copyMat;
    renderer.compile(this.passScene, this.passCam);

    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
    renderer.setClearColor(this.prevClearColor, prevAlpha);
    renderer.setViewport(this.savedViewport);
  }

  render(
    renderer: THREE.WebGLRenderer,
    src: THREE.WebGLRenderTarget | THREE.Texture,
    dst: THREE.WebGLRenderTarget | null,
    camera: THREE.Camera,
    params: MeniscusParams,
  ): void {
    this.detectSoftwareGl(renderer);
    const srcTex = 'isTexture' in src && src.isTexture ? src : (src as THREE.WebGLRenderTarget).texture;
    const submersion = Math.max(0, Math.min(1, params.submersion));
    const wetLens = Math.max(0, Math.min(1, params.wetLens));

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.getClearColor(this.prevClearColor);
    const prevAlpha = renderer.getClearAlpha();
    renderer.getViewport(this.savedViewport);
    renderer.autoClear = false;

    const u = this.compositeMat.uniforms;
    u.tSrc.value = srcTex;

    if (submersion <= 0.001 && wetLens <= 0.001) {
      this.park(true);
      if ((dst as unknown) !== (src as unknown)) {
        this.passMesh.material = this.copyMat;
        renderer.setRenderTarget(dst);
        renderer.render(this.passScene, this.passCam);
      }
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = prevAutoClear;
      renderer.setClearColor(this.prevClearColor, prevAlpha);
      renderer.setViewport(this.savedViewport);
      return;
    }

    // Extract camera basis & FOV without allocations
    camera.updateMatrixWorld();
    const e = camera.matrixWorld.elements;
    const persp = camera as THREE.PerspectiveCamera;
    const fovDeg = typeof persp.fov === 'number' ? persp.fov : 62;
    const aspect = typeof persp.aspect === 'number' ? persp.aspect : this.width / Math.max(1, this.height);
    const tanHalfY = Math.tan(THREE.MathUtils.degToRad(fovDeg) * 0.5);
    const tanHalfX = tanHalfY * aspect;

    this.uCam.set(e[12], e[13], e[14]);
    this.uR.set(e[0], e[1], e[2]).normalize().multiplyScalar(tanHalfX);
    this.uU.set(e[4], e[5], e[6]).normalize().multiplyScalar(tanHalfY);
    this.uF.set(-e[8], -e[9], -e[10]).normalize();
    this.uTan.set(tanHalfX, tanHalfY);

    u.uTime.value = params.time;
    u.uSubmersion.value = submersion;
    u.uWetLens.value = wetLens;
    u.uWetElapsed.value = params.wetElapsed ?? 0;
    u.uNight.value = Math.max(0, Math.min(1, params.nightBlend ?? 0));
    u.uLens.value = params.lensDist ?? 1.25;
    u.uMen.value = params.meniscusThickness ?? (0.024 + 0.012 * tanHalfY);
    u.uAsp.value = aspect;
    if (params.sunDir) {
      this.uSunW.copy(params.sunDir).normalize();
      if (this.uSunW.y < 0.22) {
        this.uSunW.y = 0.22;
        this.uSunW.normalize();
      }
    }

    const shaftsScale = this.isSoftwareGl ? 0.33 : 0.5;
    const wetScale = this.isSoftwareGl ? 0.45 : 0.66;

    if (submersion > 0.001) {
      this.ensureShaftsSize(Math.max(2, Math.floor(this.width * shaftsScale)), Math.max(2, Math.floor(this.height * shaftsScale)));
      this.passMesh.material = this.shaftsMat;
      renderer.setRenderTarget(this.tS);
      renderer.render(this.passScene, this.passCam);
    } else {
      this.ensureShaftsSize(2, 2);
    }

    if (wetLens > 0.001) {
      this.ensureWetSize(Math.max(2, Math.floor(this.width * wetScale)), Math.max(2, Math.floor(this.height * wetScale)));
      this.passMesh.material = this.wetMat;
      renderer.setRenderTarget(this.tWetH);
      renderer.render(this.passScene, this.passCam);
    } else {
      this.ensureWetSize(2, 2);
    }

    this.passMesh.material = this.compositeMat;
    renderer.setRenderTarget(dst);
    renderer.render(this.passScene, this.passCam);

    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
    renderer.setClearColor(this.prevClearColor, prevAlpha);
    renderer.setViewport(this.savedViewport);
  }

  private ensureShaftsSize(w: number, h: number): void {
    if (this.shaftsWidth === w && this.shaftsHeight === h) return;
    this.shaftsWidth = w;
    this.shaftsHeight = h;
    this.tS.setSize(w, h);
  }

  private ensureWetSize(w: number, h: number): void {
    if (this.wetWidth === w && this.wetHeight === h) return;
    this.wetWidth = w;
    this.wetHeight = h;
    this.tWetH.setSize(w, h);
  }

  dispose(): void {
    this.tS.dispose();
    this.tWetH.dispose();
    this.quadGeo.dispose();
    this.shaftsMat.dispose();
    this.wetMat.dispose();
    this.compositeMat.dispose();
    this.copyMat.dispose();
    this.fallbackN.dispose();
    this.fallbackB.dispose();
    this.fallbackCau.dispose();
    this.fallbackSky.dispose();
  }
}

/**
 * tribalCourseArt.ts — Avatar Metkayina aquatic-tribe architectural & VFX craft.
 *
 * Distills four 5MB/cinematic-webgl-craft techniques into Linear HDR Three.js:
 *  1) 3-layer physical lighting + OceanField tN driftwood/bone veins + capillary
 *     waterline wetness wicking (`03-boat`)
 *  2) Multi-frequency wind-fluttering backlit translucent woven reef-silk banners
 *     with analytical normals (`02-tower` wob())
 *  3) 3-scale decaying `attention()` bio-current wave fronts (`05-swarm`) + tCau
 *     caustics + volumetric hanging tendrils (`08-lamp`) for the Mist Bridge & racing line
 *  4) Spiraling golden-aqua Spirit-Sanctum vortex, waterline caustic ritual ring,
 *     and floating `Atokirina` seed motes for Start/Final & reef-totem buoys.
 *
 * Zero `.glb` models, zero `CanvasTexture` uploads, zero per-frame allocations.
 */

import * as THREE from 'three';
import { PALETTE } from '../core/palette';
import { NIGHT_PALETTE } from '../core/nightPalette';
import type { TimeOfDay } from '../core/timeOfDay';
import { LAYER_ENERGY } from '../contracts';
import { WAVES_GLSL } from '../water/waves';
import type { OceanField } from '../water/oceanField';

const TAU = Math.PI * 2;

export interface TribalArtContext {
  readonly uTime: THREE.IUniform<number>;
  readonly uNightBlend: THREE.IUniform<number>;
  readonly uSunDir: THREE.IUniform<THREE.Vector3>;
  readonly uTN: THREE.IUniform<THREE.Texture>;
  readonly uTCau: THREE.IUniform<THREE.Texture>;
  readonly uHasField: THREE.IUniform<number>;
  readonly fallbackTex: THREE.DataTexture;
  setOceanField(field: OceanField | null): void;
  setTime(t: number): void;
  setTimeOfDay(tod: TimeOfDay, blend?: number): void;
}

export function createTribalArtContext(): TribalArtContext {
  const daySun = new THREE.Vector3(PALETTE.sunDir[0], PALETTE.sunDir[1], PALETTE.sunDir[2]).normalize();
  const nightMoon = new THREE.Vector3(NIGHT_PALETTE.moonDir[0], NIGHT_PALETTE.moonDir[1], NIGHT_PALETTE.moonDir[2]).normalize();
  const sunVec = daySun.clone();
  const fallbackTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 128]), 1, 1, THREE.RGBAFormat);
  fallbackTex.needsUpdate = true;

  const uTime = { value: 0 };
  const uNightBlend = { value: 0 };
  const uSunDir = { value: sunVec };
  const uTN = { value: fallbackTex as THREE.Texture };
  const uTCau = { value: fallbackTex as THREE.Texture };
  const uHasField = { value: 0 };

  return {
    uTime,
    uNightBlend,
    uSunDir,
    uTN,
    uTCau,
    uHasField,
    fallbackTex,
    setOceanField(field: OceanField | null) {
      if (field) {
        uTN.value = field.textures.tN;
        uTCau.value = field.textures.tCau;
        uHasField.value = 1;
      } else {
        uTN.value = fallbackTex;
        uTCau.value = fallbackTex;
        uHasField.value = 0;
      }
    },
    setTime(t: number) {
      uTime.value = t;
    },
    setTimeOfDay(tod: TimeOfDay, blend?: number) {
      const b = blend !== undefined ? blend : tod === 'night' ? 1.0 : 0.0;
      const clamped = Math.max(0, Math.min(1, b));
      uNightBlend.value = clamped;
      sunVec.lerpVectors(daySun, nightMoon, clamped).normalize();
    },
  };
}

/** Attach `.color` & `.opacity` property proxies onto a ShaderMaterial so course.ts updates work seamlessly. */
export type ReactiveShaderMaterial = THREE.ShaderMaterial & {
  color: THREE.Color;
  opacity: number;
};

function attachReactiveProxies(
  mat: THREE.ShaderMaterial,
  colorUniformName: string | null,
  opacityUniformName: string,
): ReactiveShaderMaterial {
  if (colorUniformName && mat.uniforms[colorUniformName]) {
    Object.defineProperty(mat, 'color', {
      configurable: true,
      get() {
        return mat.uniforms[colorUniformName].value as THREE.Color;
      },
      set(val: THREE.Color) {
        (mat.uniforms[colorUniformName].value as THREE.Color).copy(val);
      },
    });
  }
  Object.defineProperty(mat, 'opacity', {
    configurable: true,
    get() {
      return Number(mat.uniforms[opacityUniformName].value);
    },
    set(val: number) {
      mat.uniforms[opacityUniformName].value = val;
    },
  });
  return mat as ReactiveShaderMaterial;
}

const SHARED_LIGHT_GLSL = /* glsl */ `
vec3 tToLin(vec3 c) {
  return pow(max(c, 0.0), vec3(2.2));
}
`;

// ---------------------------------------------------------------- Materials --

/**
 * Carved Driftwood / Whalebone / Living Reef-Coral Shader (Linear HDR):
 *  - 3-layer physical lighting (key + sky/ocean hemisphere + grazing Fresnel + aerial tint)
 *  - Dual-scale procedural wood/bone grain + tribal carved runes via tN
 *  - Capillary waterline wetness wicking near surface (`wetHeight > 0`)
 *  - Carved bioluminescent Pandora turquoise-aqua spirit veins (brightening on warn/night)
 */
export function createTribalWoodBoneMaterial(
  ctx: TribalArtContext,
  opts: {
    variant: 'driftwood' | 'bone' | 'totem';
    wetLine?: number;
    transparent?: boolean;
  },
): ReactiveShaderMaterial {
  const isBone = opts.variant === 'bone' ? 1.0 : 0.0;
  const isTotem = opts.variant === 'totem' ? 1.0 : 0.0;
  const wetLine = opts.wetLine ?? 0.0;

  const mat = new THREE.ShaderMaterial({
    name: `Tribal_${opts.variant}`,
    uniforms: {
      uTime: ctx.uTime,
      uNightBlend: ctx.uNightBlend,
      uSunDir: ctx.uSunDir,
      uTN: ctx.uTN,
      uHasField: ctx.uHasField,
      uWetLine: { value: wetLine },
      uIsBone: { value: isBone },
      uIsTotem: { value: isTotem },
      uWarn: { value: 0 },
      uPulse: { value: 0 },
      uColor: { value: new THREE.Color().setHex(PALETTE.flightMist, THREE.NoColorSpace) },
      uOpacity: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      varying vec2 vUv;
      varying float vLocalY;
      void main() {
        vUv = uv;
        vLocalY = position.y;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldN = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uNightBlend;
      uniform vec3 uSunDir;
      uniform sampler2D uTN;
      uniform float uHasField;
      uniform float uWetLine;
      uniform float uIsBone;
      uniform float uIsTotem;
      uniform float uWarn;
      uniform float uPulse;
      uniform vec3 uColor;
      uniform float uOpacity;

      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      varying vec2 vUv;
      varying float vLocalY;

      ${SHARED_LIGHT_GLSL}

      void main() {
        vec3 N = normalize(vWorldN);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);
        float dist = length(cameraPosition - vWorldPos);

        // Procedural organic grain + fluted carving from OceanField tN
        float grain = 0.5;
        float wear = 0.5;
        if (uHasField > 0.5) {
          vec2 gUv = vec2(vUv.x * 2.2, vUv.y * 5.8);
          grain = texture2D(uTN, gUv).r * 0.65 + texture2D(uTN, gUv * 2.7 + 0.19).b * 0.35;
          wear = texture2D(uTN, vUv * vec2(1.4, 2.2) + 0.31).g;
        } else {
          grain = 0.5 + 0.3 * sin(vUv.x * 28.0 + vUv.y * 9.0);
          wear = 0.5 + 0.3 * cos(vUv.y * 16.0);
        }

        // Base material palette: sun-bleached whalebone vs silver-teak driftwood vs carved reef totem
        vec3 woodAlb = mix(tToLin(vec3(0.28, 0.22, 0.17)), tToLin(vec3(0.48, 0.43, 0.37)), grain);
        vec3 boneAlb = mix(tToLin(vec3(0.68, 0.66, 0.58)), tToLin(vec3(0.92, 0.90, 0.84)), grain * 0.7 + wear * 0.3);
        float totemBand = sin(vUv.y * 28.0 + sin(vUv.x * 12.566) * 0.8);
        vec3 totemTint = mix(tToLin(vec3(0.10, 0.48, 0.50)), tToLin(vec3(0.76, 0.42, 0.24)), step(0.45, fract(vUv.y * 3.0)));
        vec3 alb = mix(woodAlb, boneAlb, uIsBone);
        alb = mix(alb, mix(woodAlb, totemTint, smoothstep(0.15, 0.65, totemBand) * 0.75), uIsTotem);

        // Carved bioluminescent Metkayina spirit veins & rings
        float spiralRune = sin(vUv.y * 22.0 + vUv.x * 12.56637 + wear * 2.6 - uTime * 1.4);
        float ringRune = sin(vUv.y * 42.0 - uTime * 2.1);
        float veinMask = smoothstep(0.86, 0.97, max(spiralRune, ringRune * 0.92));

        // Capillary waterline wetness wicking (darkens damp base + raises wet sheen)
        float wet = 0.0;
        if (uWetLine > 0.05) {
          float wick = uWetLine - vWorldPos.y + (grain - 0.5) * 0.35;
          wet = smoothstep(-0.25, 0.35, wick);
          alb *= mix(1.0, 0.54, wet);
        }

        // 3-Layer Physical Lighting (sun + sky/ocean bounce + Fresnel rim)
        float nl = dot(N, L);
        float sunWrap = max(nl, 0.0) * 0.88 + max(nl * 0.5 + 0.5, 0.0) * 0.22;
        vec3 keyDay = vec3(1.18, 1.04, 0.86) * sunWrap;
        vec3 keyNight = vec3(0.28, 0.42, 0.62) * (max(nl, 0.0) * 0.7 + 0.15);
        vec3 key = mix(keyDay, keyNight, uNightBlend);

        float up = N.y * 0.5 + 0.5;
        vec3 skyPole = mix(vec3(0.32, 0.48, 0.66), vec3(0.08, 0.14, 0.26), uNightBlend);
        vec3 oceanBounce = mix(vec3(0.08, 0.26, 0.28), vec3(0.04, 0.18, 0.20), uNightBlend);
        vec3 amb = mix(oceanBounce, skyPole, smoothstep(-0.15, 0.82, up));

        vec3 col = alb * (key + amb * 0.88);

        // Specular highlight enhanced by capillary wetness
        vec3 H = normalize(L + V);
        float specPow = mix(18.0, 64.0, max(uIsBone * 0.4, wet));
        float spec = pow(max(dot(N, H), 0.0), specPow) * mix(0.18, 0.68, wet);
        col += mix(vec3(1.1, 0.95, 0.76), vec3(0.45, 0.75, 1.0), uNightBlend) * spec;

        // Grazing Fresnel sky/water rim
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 4.0);
        col += mix(vec3(0.26, 0.48, 0.62), vec3(0.12, 0.36, 0.44), uNightBlend) * fresnel * 0.45;

        // Bioluminescent Metkayina spirit veins (subtle coastal teal by day, glowing Pandora at night)
        vec3 spiritAqua = mix(tToLin(uColor), vec3(0.18, 1.55, 1.48), 0.45 + 0.55 * uNightBlend);
        vec3 spiritWarn = tToLin(vec3(1.0, 0.42, 0.18)) * 1.95;
        vec3 glowCol = mix(spiritAqua, spiritWarn, clamp(uWarn, 0.0, 1.0));
        float glowBoost = mix(0.38, 1.45, uNightBlend) + uPulse * 0.85 + uWarn * 0.9;
        col += glowCol * veinMask * glowBoost;

        // Gentle aerial distance haze so silhouettes keep depth without washing out
        float fog = 1.0 - exp(-dist * 0.00055);
        vec3 haze = mix(tToLin(vec3(0.56, 0.68, 0.76)), tToLin(vec3(0.06, 0.11, 0.20)), uNightBlend);
        col = mix(col, haze, clamp(fog, 0.0, 0.35));

        gl_FragColor = vec4(col, uOpacity);
      }
    `,
    transparent: Boolean(opts.transparent),
    depthWrite: !opts.transparent,
    toneMapped: false,
  });

  return attachReactiveProxies(mat, 'uColor', 'uOpacity');
}

/**
 * Translucent Woven Reef-Silk Banner Shader (`02-tower` wob() + analytical normal + backlit SSS):
 * Renders fluttering palm/reef-silk sails and streamers anchored at top edge (`uv.y = 1`).
 */
export function createTribalSilkBannerMaterial(
  ctx: TribalArtContext,
  opts: {
    phaseOffset?: number;
    windAmp?: number;
    primaryHex?: number;
    accentHex?: number;
  } = {},
): ReactiveShaderMaterial {
  const mat = new THREE.ShaderMaterial({
    name: 'TribalReefSilkBanner',
    uniforms: {
      uTime: ctx.uTime,
      uNightBlend: ctx.uNightBlend,
      uSunDir: ctx.uSunDir,
      uTN: ctx.uTN,
      uHasField: ctx.uHasField,
      uPhase: { value: opts.phaseOffset ?? 0 },
      uWindAmp: { value: opts.windAmp ?? 0.24 },
      uPrimary: { value: new THREE.Color().setHex(opts.primaryHex ?? 0xebdcc0, THREE.NoColorSpace) },
      uColor: { value: new THREE.Color().setHex(opts.accentHex ?? PALETTE.flightMist, THREE.NoColorSpace) },
      uWarn: { value: 0 },
      uOpacity: { value: 0.96 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uPhase;
      uniform float uWindAmp;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldN;

      float bannerWob(vec2 uv, float t, float amp) {
        // Pinned along uv.y = 1.0 (anchor pole); free edge hangs/flutters toward uv.y = 0.0
        float free = smoothstep(0.0, 0.92, 1.0 - uv.y);
        return free * amp * (
          0.56 * sin(uv.y * 6.2 + t * 4.4 + uPhase)
          + 0.28 * sin(uv.x * 5.0 - uv.y * 10.5 - t * 6.8 + uPhase * 1.4)
          + 0.16 * cos(uv.y * 15.0 + t * 9.5 - uPhase * 0.7)
        );
      }

      void main() {
        vUv = uv;
        float w0 = bannerWob(uv, uTime, uWindAmp);
        float eps = 0.025;
        float wx = bannerWob(uv + vec2(eps, 0.0), uTime, uWindAmp) - w0;
        float wy = bannerWob(uv + vec2(0.0, eps), uTime, uWindAmp) - w0;

        vec3 n = normalize(normal + vec3(-wx / eps * 0.16, -wy / eps * 0.16, 0.0));
        vec3 p = position + normal * w0;
        // Billow gently aft in wind
        p.z -= (1.0 - uv.y) * (0.18 + 0.08 * sin(uTime * 3.1 + uPhase));

        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorldPos = wp.xyz;
        vWorldN = normalize(mat3(modelMatrix) * n);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uNightBlend;
      uniform vec3 uSunDir;
      uniform sampler2D uTN;
      uniform float uHasField;
      uniform vec3 uPrimary;
      uniform vec3 uColor;
      uniform float uWarn;
      uniform float uOpacity;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldN;

      ${SHARED_LIGHT_GLSL}

      void main() {
        // Woven reef-silk crosshatch + organic chevron dye patterns
        float fw = max(fwidth(vUv.x) + fwidth(vUv.y), 0.002);
        float weaveX = abs(fract(vUv.x * 26.0) - 0.5) * 2.0;
        float weaveY = abs(fract(vUv.y * 42.0) - 0.5) * 2.0;
        float weave = 0.90 + 0.12 * smoothstep(0.35 - fw, 0.65 + fw, max(weaveX, weaveY));

        float chev = sin((abs(vUv.x - 0.5) * 2.0 - vUv.y * 1.6) * 20.0);
        float diamond = cos((abs(vUv.x - 0.5) * 2.4 + vUv.y * 1.6) * 14.0);
        float borderBand = 1.0 - smoothstep(0.04, 0.14, abs(vUv.x - 0.5) * 2.0 - 0.66);
        float motif = smoothstep(0.28, 0.78, max(chev, diamond * 0.75)) * step(0.10, vUv.y) * (1.0 - step(0.90, vUv.y));
        float goldTip = 1.0 - smoothstep(0.0, 0.26, vUv.y);

        // Fringed bottom tassel cutout
        float fringe = step(0.16, abs(fract(vUv.x * 9.0) - 0.5) * 2.0 + smoothstep(0.0, 0.15, vUv.y) * 1.4);
        if (fringe < 0.5) discard;

        vec3 baseSilk = tToLin(uPrimary) * vec3(0.84, 0.90, 0.92);
        vec3 dyeCol = mix(tToLin(uColor), tToLin(vec3(1.0, 0.38, 0.16)), clamp(uWarn, 0.0, 1.0));
        vec3 goldDye = tToLin(vec3(1.00, 0.72, 0.22));

        vec3 alb = mix(baseSilk, dyeCol, clamp(motif * 0.88 + borderBand * 0.92, 0.0, 1.0));
        alb = mix(alb, goldDye, clamp(goldTip * 0.78 + borderBand * 0.25, 0.0, 1.0)) * weave;

        vec3 N = normalize(vWorldN);
        vec3 V = normalize(cameraPosition - vWorldPos);
        if (dot(N, V) < 0.0) N = -N;
        vec3 L = normalize(uSunDir);

        float nl = dot(N, L);
        float lit = max(nl, 0.0);
        float thru = max(-nl, 0.0) * 0.52; // 02-tower backlit cloth subsurface transmission!
        vec3 sun = mix(vec3(1.18, 1.02, 0.82), vec3(0.24, 0.38, 0.56), uNightBlend);
        vec3 amb = mix(vec3(0.32, 0.44, 0.54), vec3(0.08, 0.16, 0.26), uNightBlend);
        vec3 rim = sun * pow(max(dot(-V, L), 0.0), 5.0) * 0.24;

        vec3 col = alb * (sun * (lit * 0.92 + thru) + amb * 0.75) + rim;

        // Luminous Pandora bio-thread weaving glow at night / warning
        float bioGlow = max(motif, borderBand * 0.65) * (uNightBlend * 1.15 + uWarn * 0.95);
        col += dyeCol * bioGlow;

        float tipFade = smoothstep(0.0, 0.04, vUv.y);
        gl_FragColor = vec4(col, uOpacity * tipFade);
      }
    `,
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
    toneMapped: false,
  });

  return attachReactiveProxies(mat, 'uColor', 'uOpacity');
}

/** Bioluminescent Pearl / Abalone Shell Lantern Material (`08-lamp` warm-cyan glow). */
export function createTribalLanternMaterial(
  ctx: TribalArtContext,
  warmAmber = false,
): ReactiveShaderMaterial {
  const mat = new THREE.ShaderMaterial({
    name: warmAmber ? 'TribalShellLanternAmber' : 'TribalBioPearlCyan',
    uniforms: {
      uTime: ctx.uTime,
      uNightBlend: ctx.uNightBlend,
      uColor: {
        value: new THREE.Color().setHex(
          warmAmber ? PALETTE.sunFlare : PALETTE.flightMist,
          THREE.NoColorSpace,
        ),
      },
      uWarn: { value: 0 },
      uOpacity: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vNormalV;
      varying vec3 vViewV;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vNormalV = normalize(mat3(modelMatrix) * normal);
        vViewV = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uNightBlend;
      uniform vec3 uColor;
      uniform float uWarn;
      uniform float uOpacity;
      varying vec3 vNormalV;
      varying vec3 vViewV;
      ${SHARED_LIGHT_GLSL}
      void main() {
        float ndv = max(dot(normalize(vNormalV), normalize(vViewV)), 0.0);
        float core = smoothstep(0.15, 0.95, ndv);
        float pulse = 0.88 + 0.14 * sin(uTime * 3.4);
        vec3 base = mix(tToLin(uColor), tToLin(vec3(1.0, 0.36, 0.16)), clamp(uWarn, 0.0, 1.0));
        vec3 hot = mix(base, base * 1.42 + vec3(0.18, 0.16, 0.10), 0.42 * core);
        float gain = mix(1.02, 1.65, uNightBlend) * pulse;
        gl_FragColor = vec4(hot * gain, uOpacity * (0.52 + 0.48 * core));
      }
    `,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });

  return attachReactiveProxies(mat, 'uColor', 'uOpacity');
}

/** Rotating Tribal Mandala Target Sight-Halo (replaces flat black anchor ring). */
export function createTribalMandalaMaterial(ctx: TribalArtContext): ReactiveShaderMaterial {
  const mat = new THREE.ShaderMaterial({
    name: 'TribalMandalaHalo',
    uniforms: {
      uTime: ctx.uTime,
      uNightBlend: ctx.uNightBlend,
      uColor: { value: new THREE.Color().setHex(PALETTE.flightMist, THREE.NoColorSpace) },
      uWarn: { value: 0 },
      uOpacity: { value: 0.46 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vPos;
      void main() {
        vPos = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uNightBlend;
      uniform vec3 uColor;
      uniform float uWarn;
      uniform float uOpacity;
      varying vec2 vPos;
      ${SHARED_LIGHT_GLSL}
      void main() {
        float ang = atan(vPos.y, vPos.x);
        float petals = pow(0.5 + 0.5 * cos(ang * 8.0), 2.0);
        float fine = pow(0.5 + 0.5 * cos(ang * 24.0 - uTime * 2.4), 2.4);
        float ticks = smoothstep(0.32, 0.92, petals * 0.68 + fine * 0.52);
        vec3 baseCol = mix(tToLin(uColor), tToLin(vec3(1.0, 0.36, 0.16)), clamp(uWarn, 0.0, 1.0));
        vec3 col = mix(baseCol, vec3(1.05, 0.86, 0.42), fine * 0.45);
        col *= mix(1.02, 1.48, uNightBlend);
        gl_FragColor = vec4(col, uOpacity * (0.20 + 0.80 * ticks));
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });

  return attachReactiveProxies(mat, 'uColor', 'uOpacity');
}

/** Bioluminescent Braided Coral-Vine Rail Shader (`visual.rail` drop-in replacement). */
export function createMistBridgeRailMaterial(ctx: TribalArtContext): ReactiveShaderMaterial {
  const mat = new THREE.ShaderMaterial({
    name: 'TribalMistBridgeRail',
    uniforms: {
      uTime: ctx.uTime,
      uNightBlend: ctx.uNightBlend,
      uColor: { value: new THREE.Color().setHex(PALETTE.flightMist, THREE.NoColorSpace) },
      uOpacity: { value: 0.36 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uNightBlend;
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec2 vUv;
      ${SHARED_LIGHT_GLSL}
      void main() {
        float pulseA = pow(fract(vUv.x * 10.0 - uTime * 0.85), 2.2);
        float pulseB = 0.5 + 0.5 * sin(vUv.x * 46.0 - uTime * 4.5 + vUv.y * 6.283);
        vec3 base = tToLin(uColor);
        vec3 col = mix(base, vec3(0.85, 0.98, 1.0), pulseA * 0.55);
        col *= mix(0.95, 1.45, uNightBlend) * (0.75 + 0.45 * pulseB);
        float endFade = smoothstep(0.0, 0.06, vUv.x) * (1.0 - smoothstep(0.94, 1.0, vUv.x));
        gl_FragColor = vec4(col, uOpacity * endFade * mix(0.45, 0.28, uNightBlend) * (0.45 + 0.40 * pulseA));
      }
    `,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });

  return attachReactiveProxies(mat, 'uColor', 'uOpacity');
}

/**
 * Upgraded Avatar Pandora Spirit-Current Mist Bridge Ribbon Shader.
 * Preserves ALL existing FlightRoute uniform contracts + injects `OceanField` tN Worley/fBm,
 * `05-swarm` 3-scale `attention()` pulse fronts, and `tCau` caustic light filaments!
 */
export function createMistBridgeRibbonMaterial(
  ctx: TribalArtContext,
  uniforms: Record<string, THREE.IUniform>,
  endpointTaperF: number,
  endpointMinAlpha: number,
): THREE.ShaderMaterial {
  uniforms.uTN = ctx.uTN;
  uniforms.uTCau = ctx.uTCau;
  uniforms.uHasField = ctx.uHasField;

  const mat = new THREE.ShaderMaterial({
    name: 'FlightRoute',
    uniforms,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uRecovery;
      uniform float uRecoverySurface;
      uniform float uGateF;
      uniform float uEntryF;
      varying vec2 vUv;
      varying float vViewDepth;
      varying vec3 vWorldPos;
      ${WAVES_GLSL}
      void main() {
        vUv = uv;
        vec3 p = position;
        float approach = 1.0 - smoothstep(uEntryF, min(1.0, uEntryF + 0.03), uv.y);
        p.y = mix(p.y, waveHeight(p.xz, uTime) + 0.22, approach);
        float recoveryTail = uRecovery * uRecoverySurface * step(uGateF - 0.003, uv.y);
        p.y = mix(p.y, waveHeight(p.xz, uTime) + 0.22, recoveryTail);
        // Subtle breathing undulation on aerial mist bridge
        float breathe = sin(uv.y * 28.0 - uTime * 2.2 + uv.x * 3.14159) * 0.08 * (1.0 - approach);
        p.y += breathe;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorldPos = wp.xyz;
        vec4 viewPosition = viewMatrix * wp;
        vViewDepth = max(0.0, -viewPosition.z);
        gl_Position = projectionMatrix * viewPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uWarn;
      uniform float uDistress;
      uniform float uReady;
      uniform float uTurn;
      uniform float uHasTurn;
      uniform float uTurnFrom;
      uniform float uTurnTo;
      uniform float uRecovery;
      uniform float uRecoveryProgress;
      uniform float uGateF;
      uniform vec3 uFlight;
      uniform vec3 uFlightDeep;
      uniform vec3 uRecoveryColor;
      uniform vec3 uInk;
      uniform vec3 uFoam;
      uniform vec3 uTurnColor;
      uniform vec3 uWarnColor;
      uniform float uPanelAlpha;
      uniform float uPanelBeatAlpha;
      uniform float uCenterAlpha;
      uniform float uEdgeAlpha;
      uniform float uFlowAlpha;
      uniform float uFarStart;
      uniform float uFarEnd;
      uniform float uTurnTintMax;
      uniform float uNightBlend;
      uniform float uEmissiveFloor;
      uniform sampler2D uTN;
      uniform sampler2D uTCau;
      uniform float uHasField;

      varying vec2 vUv;
      varying float vViewDepth;
      varying vec3 vWorldPos;

      ${SHARED_LIGHT_GLSL}

      // Organic Pandora misty currents (flowing diagonal swells, zero harsh ladder bars)
      float spiritAttention(float along, float across, float t, float n1, float n2) {
        float vSweep = abs(across - 0.5) * 0.95;
        float sway = (n1 - 0.5) * 1.45 + sin(along * 6.0 - t * 1.1) * 0.25;
        float sA = 0.5 + 0.5 * sin((along * 18.0 + vSweep * 10.0 - t * 3.2) + sway * 3.5);
        float sB = 0.5 + 0.5 * cos((along * 32.0 - vSweep * 14.0 - t * 4.8) + n2 * 4.2);
        return pow(sA, 2.2) * 0.46 + pow(sB, 2.6) * 0.32;
      }

      void main() {
        float farBoost = smoothstep(uFarStart, uFarEnd, vViewDepth);
        float uvPixel = max(fwidth(vUv.x), 0.0005);
        float distress = uDistress;
        float stormDeep = smoothstep(0.42, 0.85, distress);

        float wuvX = vUv.x;
        float mistFbm = 0.58;
        float mistWorley = 0.55;
        float cau = 0.45;
        if (uHasField > 0.5) {
          vec2 mUv = vec2(vUv.x * 1.6, vUv.y * 9.5 - uTime * 0.38);
          mistFbm = texture2D(uTN, mUv * 0.72).r;
          mistWorley = texture2D(uTN, mUv * 1.35 + vec2(0.19, -uTime * 0.18)).g;
          cau = texture2D(uTCau, vec2(vUv.x * 2.2, vUv.y * 14.0 - uTime * 0.55)).r;
        } else {
          mistFbm = 0.5 + 0.25 * sin(vUv.y * 16.0 - uTime * 0.9 + vUv.x * 5.0);
          mistWorley = 0.5 + 0.25 * cos(vUv.y * 32.0 + vUv.x * 9.0);
        }

        if (distress > 0.001) {
          float thrash = sin(vUv.y * 84.0 + uTime * 19.0) * 0.62 +
            sin(vUv.y * 31.0 - uTime * 12.5 + 1.7) * 0.38;
          wuvX += thrash * (0.045 * distress + 0.05 * stormDeep);
        }

        float side = min(wuvX, 1.0 - wuvX);
        float centerDist = abs(wuvX - 0.5) * 2.0;

        // Luminous braided Metkayina edge currents (feathered sea-silk border instead of hard black box)
        float edgeGlow = exp(-pow(side / max(0.055, uvPixel * 2.8), 2.0));
        float softBorderMask = smoothstep(0.0, 0.035, side);

        // Twin sinusoidal spirit-current streams flanking center + multi-scale attention fronts
        float wave = sin(vUv.y * 36.0 - uTime * 3.4) * 0.016 + (mistFbm - 0.5) * 0.022;
        float flowWidth = max(0.024, uvPixel * 1.4);
        float flowA = 1.0 - smoothstep(flowWidth * 0.35, flowWidth, abs(wuvX - (0.38 + wave)));
        float flowB = 1.0 - smoothstep(flowWidth * 0.35, flowWidth, abs(wuvX - (0.62 - wave)));
        float att = spiritAttention(vUv.y, wuvX, uTime, mistFbm, mistWorley);
        float flow = max(flowA, flowB) * (0.28 + att * 0.85);

        // Volumetric billowing sea-mist deck (softened near edges, enriched by caustics & attention fronts)
        float mistBody = smoothstep(0.16, 0.88, mistFbm * 0.70 + mistWorley * 0.30) * softBorderMask;
        float cauRibbons = smoothstep(0.60, 2.1, cau) * (1.0 - centerDist * 0.58) * softBorderMask;

        if (distress > 0.001) {
          float shred = 0.5 + 0.5 * sin(vUv.y * 121.0 - uTime * 23.0 + vUv.x * 29.0) * sin(vUv.y * 47.0 + uTime * 9.0);
          mistBody *= 1.0 - max(distress * 0.6, stormDeep) * (0.28 + 0.5 * shred);
        }

        float turnIn = smoothstep(uTurnFrom, min(uTurnFrom + 0.025, uTurnTo), vUv.y);
        float turnOut = 1.0 - smoothstep(max(uTurnFrom, uTurnTo - 0.025), uTurnTo, vUv.y);
        float turnZone = uHasTurn * turnIn * turnOut;

        // Pandora palette: deep abyssal aqua mist + luminous Eywa spirit cyan + sunlit gold turn warmth
        vec3 baseDeep = mix(tToLin(uFlightDeep), vec3(0.03, 0.24, 0.32), 0.35);
        vec3 spiritCyan = mix(tToLin(uFlight), vec3(0.24, 0.92, 0.88), 0.45);
        vec3 goldSpark = vec3(1.18, 0.92, 0.44);
        vec3 nightBoost = mix(vec3(1.0), vec3(1.18, 1.32, 1.24), uNightBlend);

        vec3 color = mix(baseDeep, spiritCyan, mistBody * 0.58 + att * 0.32) * nightBoost;
        color = mix(color, vec3(0.45, 0.92, 0.95) * nightBoost, edgeGlow * (0.42 + farBoost * 0.16));
        color = mix(color, goldSpark, clamp(cauRibbons * 0.28 + flow * 0.30, 0.0, 0.58));

        float brakeTint = turnZone * (0.32 + att * 0.16);
        float turnTint = min(uTurnTintMax, brakeTint * 0.34 + uTurn * turnZone * 0.06);
        color = mix(color, tToLin(uTurnColor), turnTint);
        color *= uEmissiveFloor;

        float stormWarn = distress * (0.55 + 0.45 * sin(uTime * 16.0)) * (0.20 + 0.65 * edgeGlow) +
          stormDeep * 0.32 * (0.5 + 0.5 * sin(uTime * 20.0));
        color = mix(color, tToLin(uWarnColor), clamp(uWarn + stormWarn, 0.0, 1.0));

        float ready = uReady * step(0.5, fract(uTime * 4.0));
        float panelAlpha = mistBody * (uPanelAlpha * 0.78 + att * 0.12 + farBoost * 0.03);
        float centerVeil = (1.0 - smoothstep(0.06, 0.62, centerDist)) * mistBody * (uCenterAlpha + cauRibbons * 0.14);
        float alpha = panelAlpha + centerVeil +
          edgeGlow * (uEdgeAlpha * 0.58 + farBoost * 0.10) +
          flow * (uFlowAlpha * 0.84 + farBoost * 0.12 + ready * 0.08);
        alpha += turnZone * (0.055 + att * 0.05);
        alpha *= 1.0 - max(distress * 0.24, stormDeep * 0.42) * (0.5 + 0.5 * sin(uTime * 21.0 + vUv.y * 55.0));

        // Post-gate recovery funnel
        float recoveryT = smoothstep(uGateF, 1.0, vUv.y);
        float recoverySide = abs(vUv.x - 0.5);
        float recoveryHalf = mix(0.48, 0.14, recoveryT);
        float recoveryNorm = recoverySide / max(0.001, recoveryHalf);
        float recoveryEdge = exp(-pow((1.0 - recoveryNorm) / 0.14, 2.0)) * step(recoveryNorm, 1.08);
        float recoveryVeil = (1.0 - smoothstep(0.75, 1.02, recoveryNorm)) * mistBody;
        float recoveryFlow = (1.0 - smoothstep(0.015, 0.055, abs(recoverySide - recoveryHalf * 0.32))) * (0.25 + att * 0.75);
        float recoveryAlpha = recoveryVeil * (uPanelAlpha * 0.78 + uCenterAlpha * 0.3) +
          recoveryEdge * (uEdgeAlpha * 0.68 + farBoost * 0.12) +
          recoveryFlow * (uFlowAlpha * 0.85 + farBoost * 0.14);
        recoveryAlpha = min(recoveryAlpha, 0.84);

        float recoveryStart = max(uGateF - 0.003, uRecoveryProgress - 0.035);
        float recoveryVisibleHard = step(recoveryStart, vUv.y);
        float recoveryVisible = mix(recoveryVisibleHard, smoothstep(recoveryStart, min(1.0, recoveryStart + 0.035), vUv.y), 0.94);
        vec3 recoveryColor = mix(color, vec3(0.75, 0.96, 1.0) * nightBoost, recoveryEdge * 0.5);

        float recoveryMode = step(0.001, uRecovery);
        color = mix(color, recoveryColor, recoveryMode * recoveryVisible);
        alpha = mix(min(alpha, 0.84), recoveryAlpha * recoveryVisible * uRecovery, recoveryMode);

        float endpointDistance = min(vUv.y, 1.0 - vUv.y);
        float endpointFade = smoothstep(0.0, ${endpointTaperF.toFixed(3)}, endpointDistance);
        float endpointAlpha = mix(${endpointMinAlpha.toFixed(2)}, 1.0, endpointFade);
        gl_FragColor = vec4(color, min(alpha * endpointAlpha, 0.88));
      }
    `,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  mat.forceSinglePass = true;
  return mat;
}

/** Hanging Eywa Tendril & Volumetric Sea-Mist Curtain Shader flanking the Mist Bridge. */
export function createMistBridgeCurtainMaterial(
  ctx: TribalArtContext,
  markerHex: number,
): THREE.ShaderMaterial {
  const mat = new THREE.ShaderMaterial({
    name: 'FlightRouteCurtain',
    uniforms: {
      uTime: ctx.uTime,
      uColor: { value: new THREE.Color().setHex(markerHex, THREE.NoColorSpace) },
      uNightBlend: ctx.uNightBlend,
      uTN: ctx.uTN,
      uHasField: ctx.uHasField,
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec3 p = position;
        float hang = smoothstep(0.0, 1.0, uv.y);
        p.x += sin(uv.x * 48.0 - uTime * 1.9) * 0.14 * hang;
        p.z += cos(uv.x * 36.0 - uTime * 1.5) * 0.10 * hang;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uColor;
      uniform float uNightBlend;
      uniform sampler2D uTN;
      uniform float uHasField;
      varying vec2 vUv;

      ${SHARED_LIGHT_GLSL}

      void main() {
        float vFade = smoothstep(0.0, 0.08, vUv.y) * (1.0 - smoothstep(0.18, 1.0, vUv.y));
        float endFade = smoothstep(0.0, 0.045, vUv.x) * (1.0 - smoothstep(0.955, 1.0, vUv.x));
        float pulse = pow(fract(vUv.x * 14.0 - uTime * 1.25), 1.8);

        float mist = 0.56;
        if (uHasField > 0.5) {
          mist = texture2D(uTN, vec2(vUv.x * 8.0 - uTime * 0.14, vUv.y * 1.4 - uTime * 0.08)).r * 0.65
               + texture2D(uTN, vec2(vUv.x * 22.0 - uTime * 0.28, vUv.y * 2.2)).g * 0.35;
        }
        // Hanging vertical Eywa luminous sea-tendrils swaying along corridor rim
        float tendril = pow(0.5 + 0.5 * sin(vUv.x * 165.0 + mist * 3.8 - uTime * 1.4), 3.0);
        float wisp = smoothstep(0.24, 0.78, mist) * (0.45 + 0.55 * tendril);

        float alpha = vFade * endFade * wisp * (0.14 + pulse * 0.28);
        alpha *= mix(1.0, 1.55, uNightBlend);

        vec3 baseCol = mix(tToLin(uColor), vec3(0.26, 0.94, 0.90), tendril * 0.55);
        vec3 col = baseCol * mix(1.05, 1.55, uNightBlend) * (0.85 + pulse * 0.45);
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  mat.forceSinglePass = true;
  return mat;
}

// ---------------------------------------------------------------- Geometries & Builders --

function makeCurvedPylonGeometry(side: -1 | 1, passHalfWidth: number, halfHeight: number): THREE.BufferGeometry {
  const segs = 16;
  const ringPts = 9;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const totalSpanY = halfHeight * 2 + 2.4;
  const baseBottomY = -halfHeight - 1.2;
  const apexY = halfHeight + 1.15;

  for (let iy = 0; iy <= segs; iy++) {
    const f = iy / segs;
    // Curve inward smoothly at the upper arch while maintaining full `passHalfWidth + 0.56` clearance below!
    const archCurve = Math.pow(Math.max(0, (f - 0.42) / 0.58), 1.75);
    const swayX = side * (passHalfWidth + 0.58 + Math.sin(f * Math.PI * 0.65) * 0.38 - archCurve * (passHalfWidth * 0.55 + 0.45));
    const y = THREE.MathUtils.lerp(baseBottomY, apexY, Math.sin(f * Math.PI * 0.5) * 0.22 + f * 0.78);
    const zBow = -Math.sin(f * Math.PI) * 0.42;

    const rX = THREE.MathUtils.lerp(0.62, 0.24, Math.pow(f, 0.85));
    const rZ = THREE.MathUtils.lerp(0.84, 0.30, Math.pow(f, 0.85));

    for (let ip = 0; ip <= ringPts; ip++) {
      const ang = (ip / ringPts) * TAU;
      const flute = 1.0 + 0.10 * Math.cos(ang * 4.0 + f * 3.0);
      positions.push(
        swayX + Math.cos(ang) * rX * flute,
        y,
        zBow + Math.sin(ang) * rZ * flute,
      );
      uvs.push(ip / ringPts, f * (totalSpanY * 0.22));
    }
  }

  const stride = ringPts + 1;
  for (let iy = 0; iy < segs; iy++) {
    for (let ip = 0; ip < ringPts; ip++) {
      const a = iy * stride + ip;
      const b = a + 1;
      const c = (iy + 1) * stride + ip;
      const d = c + 1;
      if (side > 0) indices.push(a, c, b, b, c, d);
      else indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function makeCrownSpanArchGeometry(passHalfWidth: number, halfHeight: number): THREE.BufferGeometry {
  const segsX = 24;
  const ringPts = 8;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const halfSpan = passHalfWidth + 0.62;
  const baseCrownY = halfHeight + 0.92;
  for (let ix = 0; ix <= segsX; ix++) {
    const u = ix / segsX;
    const x = THREE.MathUtils.lerp(-halfSpan, halfSpan, u);
    const norm = Math.abs(x) / halfSpan;
    const cy = baseCrownY + (1.0 - norm * norm) * 1.15;
    const rad = THREE.MathUtils.lerp(0.48, 0.22, norm);
    for (let ip = 0; ip <= ringPts; ip++) {
      const a = (ip / ringPts) * TAU;
      const rib = 1.0 + 0.12 * Math.sin(a * 3.0 + u * 8.0);
      positions.push(x, cy + Math.cos(a) * rad * rib, Math.sin(a) * rad * 1.25 * rib - 0.18 * (1 - norm * norm));
      uvs.push(ip / ringPts, u * 3.5);
    }
  }
  const stride = ringPts + 1;
  for (let ix = 0; ix < segsX; ix++) {
    for (let ip = 0; ip < ringPts; ip++) {
      const a = ix * stride + ip;
      const b = a + 1;
      const c = (ix + 1) * stride + ip;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function makeHangingBannerGeometry(width: number, height: number): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(width, height, 6, 16);
  // Shift so top edge (anchor) sits at y = 0 and tail hangs down to y = -height, tapering naturally
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const fracDown = THREE.MathUtils.clamp((height * 0.5 - y) / height, 0, 1);
    const taper = 1.0 - Math.pow(fracDown, 1.4) * 0.72;
    pos.setXYZ(i, x * taper, -fracDown * height, Math.sin(fracDown * Math.PI) * 0.08);
  }
  geo.computeVertexNormals();
  return geo;
}

export interface TribalCourseAssets {
  ctx: TribalArtContext;
  woodMat: ReactiveShaderMaterial;
  boneMat: ReactiveShaderMaterial;
  totemMat: ReactiveShaderMaterial;
  silkBannerMatA: ReactiveShaderMaterial;
  silkBannerMatB: ReactiveShaderMaterial;
  amberLanternMat: ReactiveShaderMaterial;
  cyanPearlMat: ReactiveShaderMaterial;
  mandalaMat: ReactiveShaderMaterial;
  buoyFloatGeo: THREE.BufferGeometry;
  buoyLashGeo: THREE.BufferGeometry;
  buoyBodyGeo: THREE.BufferGeometry;
  buoyLanternGeo: THREE.BufferGeometry;
  buoyStreamerGeo: THREE.BufferGeometry;
}

export function createTribalCourseAssets(ctx: TribalArtContext): TribalCourseAssets {
  const woodMat = createTribalWoodBoneMaterial(ctx, { variant: 'driftwood', wetLine: 1.45 });
  const boneMat = createTribalWoodBoneMaterial(ctx, { variant: 'bone', wetLine: 0.0 });
  const totemMat = createTribalWoodBoneMaterial(ctx, { variant: 'totem', wetLine: 1.55 });
  const silkBannerMatA = createTribalSilkBannerMaterial(ctx, {
    phaseOffset: 0.4,
    windAmp: 0.26,
    primaryHex: 0xefe3c8,
    accentHex: 0x2de0d8,
  });
  const silkBannerMatB = createTribalSilkBannerMaterial(ctx, {
    phaseOffset: 2.3,
    windAmp: 0.28,
    primaryHex: 0xefe3c8,
    accentHex: PALETTE.sunFlare,
  });
  const amberLanternMat = createTribalLanternMaterial(ctx, true);
  const cyanPearlMat = createTribalLanternMaterial(ctx, false);
  const mandalaMat = createTribalMandalaMaterial(ctx);

  // Sculpted Bamboo-Raft Ring + Fluted Driftwood Totem Buoy Geometry
  const buoyFloatGeo = new THREE.TorusGeometry(0.90, 0.27, 10, 22);
  buoyFloatGeo.rotateX(Math.PI * 0.5);

  const buoyLashGeo = new THREE.TorusGeometry(0.30, 0.05, 6, 12);

  // Carved tapered tribal buoy shaft with subtle concave waist & flared coral crown
  const profile: THREE.Vector2[] = [
    new THREE.Vector2(0.58, 0.0),
    new THREE.Vector2(0.72, 0.35),
    new THREE.Vector2(0.62, 0.85),
    new THREE.Vector2(0.46, 1.35),
    new THREE.Vector2(0.54, 1.72),
    new THREE.Vector2(0.36, 2.08),
    new THREE.Vector2(0.52, 2.24),
    new THREE.Vector2(0.22, 2.42),
    new THREE.Vector2(0.01, 2.50),
  ];
  const buoyBodyGeo = new THREE.LatheGeometry(profile, 14);
  buoyBodyGeo.computeVertexNormals();

  const buoyLanternGeo = new THREE.OctahedronGeometry(0.34, 1);
  buoyLanternGeo.scale(1.0, 1.35, 1.0);

  const buoyStreamerGeo = makeHangingBannerGeometry(0.28, 0.95);

  return {
    ctx,
    woodMat,
    boneMat,
    totemMat,
    silkBannerMatA,
    silkBannerMatB,
    amberLanternMat,
    cyanPearlMat,
    mandalaMat,
    buoyFloatGeo,
    buoyLashGeo,
    buoyBodyGeo,
    buoyLanternGeo,
    buoyStreamerGeo,
  };
}

export function buildMetkayinaBuoyVisual(
  assets: TribalCourseAssets,
  foamRingGeo: THREE.BufferGeometry,
  foamRingMat: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();

  // 1. Bamboo / driftwood raft float ring + 4 woven lashing bands
  const floatRing = new THREE.Mesh(assets.buoyFloatGeo, assets.woodMat);
  floatRing.position.y = 0.32;
  g.add(floatRing);

  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI * 0.25;
    const lash = new THREE.Mesh(assets.buoyLashGeo, assets.boneMat);
    lash.position.set(Math.cos(a) * 0.90, 0.32, Math.sin(a) * 0.90);
    lash.rotation.y = -a + Math.PI * 0.5;
    lash.userData.noOutline = true;
    g.add(lash);
  }

  // 2. Sculpted driftwood-coral totem shaft
  const shaft = new THREE.Mesh(assets.buoyBodyGeo, assets.totemMat);
  shaft.position.y = 0.26;
  g.add(shaft);

  // 3. Glowing shell-lantern crown + twin tiny reef-silk streamers
  const lantern = new THREE.Mesh(assets.buoyLanternGeo, assets.amberLanternMat);
  lantern.position.y = 2.94;
  lantern.userData.noOutline = true;
  lantern.userData.noInk = true;
  lantern.layers.enable(LAYER_ENERGY);
  g.add(lantern);

  for (const side of [-1, 1]) {
    const streamer = new THREE.Mesh(assets.buoyStreamerGeo, assets.silkBannerMatB);
    streamer.position.set(side * 0.38, 2.48, 0);
    streamer.rotation.z = side * 0.14;
    streamer.userData.noOutline = true;
    streamer.userData.noInk = true;
    g.add(streamer);
  }

  // 4. Waterline organic foam collar
  const foamRing = new THREE.Mesh(foamRingGeo, foamRingMat);
  foamRing.position.y = 0.1;
  foamRing.userData.noOutline = true;
  foamRing.userData.isBuoyFoamRing = true;
  g.add(foamRing);

  return g;
}

export interface MetkayinaGateBuild {
  group: THREE.Group;
  anchor: THREE.Mesh;
  materials: ReactiveShaderMaterial[];
}

export function buildMetkayinaFlightGate(
  passHalfWidth: number,
  gateHalfHeight: number,
  assets: TribalCourseAssets,
  gateName: string,
): MetkayinaGateBuild {
  const gateGroup = new THREE.Group();
  gateGroup.name = gateName;

  const ctx = assets.ctx;
  const gateWood = createTribalWoodBoneMaterial(ctx, { variant: 'driftwood' });
  const gateBone = createTribalWoodBoneMaterial(ctx, { variant: 'bone' });
  const gateSilk = createTribalSilkBannerMaterial(ctx, {
    phaseOffset: (passHalfWidth + gateHalfHeight) * 0.37,
    windAmp: 0.30,
    primaryHex: 0xefe3c8,
    accentHex: 0x2ce4dc,
  });
  const pearlMat = createTribalLanternMaterial(ctx, false);
  const lanternMat = createTribalLanternMaterial(ctx, true);
  const mandalaMat = createTribalMandalaMaterial(ctx);

  // 1. Twin curved swept mangrove/whalebone primary pylons
  for (const side of [-1, 1] as const) {
    const pylon = new THREE.Mesh(makeCurvedPylonGeometry(side, passHalfWidth, gateHalfHeight), gateWood);
    gateGroup.add(pylon);

    // Inner glowing whalebone rib inlay along each pylon shoulder
    const rib = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.11, 7, 16, Math.PI * 0.68), gateBone);
    rib.position.set(side * (passHalfWidth + 0.85), gateHalfHeight * 0.65, 0.05);
    rib.rotation.z = side > 0 ? Math.PI * 0.62 : Math.PI * 0.08;
    gateGroup.add(rib);

    // Suspended glowing shell-lantern outside shoulder
    const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.85, 6), gateWood);
    cord.position.set(side * (passHalfWidth + 1.55), gateHalfHeight + 0.55, 0);
    cord.userData.noOutline = true;
    const pod = new THREE.Mesh(assets.buoyLanternGeo, lanternMat);
    pod.position.set(side * (passHalfWidth + 1.55), gateHalfHeight + 0.02, 0);
    pod.scale.setScalar(0.95);
    pod.userData.noOutline = true;
    pod.userData.noInk = true;
    pod.layers.enable(LAYER_ENERGY);
    gateGroup.add(cord, pod);

    // Long fluttering woven reef-silk banner streaming cleanly outside aperture
    const banner = new THREE.Mesh(makeHangingBannerGeometry(1.18, 5.1), gateSilk);
    banner.position.set(side * (passHalfWidth + 1.48), gateHalfHeight + 0.95, -0.18);
    banner.rotation.y = side * 0.28;
    banner.rotation.z = side * 0.08;
    banner.userData.noOutline = true;
    banner.userData.noInk = true;
    gateGroup.add(banner);
  }

  // 2. Sculpted arched whalebone vault + radial cathedral ribs overhead
  const crownArch = new THREE.Mesh(makeCrownSpanArchGeometry(passHalfWidth, gateHalfHeight), gateBone);
  gateGroup.add(crownArch);

  const ribGeo = new THREE.CylinderGeometry(0.10, 0.16, 1.85, 7);
  for (let i = -2; i <= 2; i++) {
    const frac = i / 2.2;
    const rx = frac * (passHalfWidth * 0.72);
    const crownRib = new THREE.Mesh(ribGeo, gateWood);
    crownRib.position.set(rx, gateHalfHeight + 2.02 - frac * frac * 0.58, -0.05);
    crownRib.rotation.z = -frac * 0.52;
    crownRib.rotation.x = 0.22;
    gateGroup.add(crownRib);
  }

  // 3. Center overhead luminous Metkayina bio-conch pearl crystal
  const centerGem = new THREE.Mesh(new THREE.OctahedronGeometry(0.56, 1), pearlMat);
  centerGem.position.set(0, gateHalfHeight + 1.48, 0.14);
  centerGem.scale.set(0.95, 1.48, 0.95);
  centerGem.userData.noOutline = true;
  centerGem.userData.noInk = true;
  centerGem.layers.enable(LAYER_ENERGY);
  gateGroup.add(centerGem);

  // 4. Rotating segmented tribal mandala sight halo (`anchor`) framing the gate clear zone
  const anchor = new THREE.Mesh(
    new THREE.RingGeometry(passHalfWidth + 0.96, passHalfWidth + 1.24, 48),
    mandalaMat,
  );
  anchor.position.z = 0.38;
  anchor.userData.noOutline = true;
  anchor.userData.noInk = true;
  gateGroup.add(anchor);

  gateGroup.renderOrder = 5;
  return {
    group: gateGroup,
    anchor,
    materials: [gateWood, gateBone, gateSilk, pearlMat, lanternMat, mandalaMat],
  };
}

/** Tribal carved spirit-vein material fusion + woven reef-silk pennants for Start Gantry. */
export function buildStartGantryTribalAccents(
  gantry: THREE.Group,
  assets: TribalCourseAssets,
): THREE.ShaderMaterial[] {
  const silkMats: THREE.ShaderMaterial[] = [];
  const ctx = assets.ctx;

  // Curved carved whalebone crest horns crowning visibly ABOVE the START gantry bridge
  const hornGeo = makeCrownSpanArchGeometry(8.05, 9.55);
  const hornMesh = new THREE.Mesh(hornGeo, assets.boneMat);
  hornMesh.name = 'start-tribal-crown-arch';
  hornMesh.scale.set(1.02, 0.96, 0.92);
  hornMesh.position.set(0, 0.35, -0.12);
  gantry.add(hornMesh);

  const crestGem = new THREE.Mesh(new THREE.OctahedronGeometry(0.55, 1), assets.cyanPearlMat);
  crestGem.name = 'start-tribal-crest-gem';
  crestGem.position.set(0, 12.28, -0.12);
  crestGem.scale.set(1.0, 1.45, 0.9);
  crestGem.userData.noOutline = true;
  crestGem.userData.noInk = true;
  crestGem.layers.enable(LAYER_ENERGY);
  gantry.add(crestGem);

  // Sculpted Metkayina driftwood/bone lower sheaths wrapping gantry pylons (r <= 1.38 < 2.1 collision radius)
  const sleeveGeo = new THREE.CylinderGeometry(1.06, 1.38, 3.2, 8, 1, false);
  for (const side of [-1, 1] as const) {
    const sleeve = new THREE.Mesh(sleeveGeo, assets.woodMat);
    sleeve.name = side < 0 ? 'start-tribal-sleeve-l' : 'start-tribal-sleeve-r';
    sleeve.position.set(side * 8.5, 2.15, 0);
    gantry.add(sleeve);
  }

  for (const side of [-1, 1] as const) {
    // Hanging outrigger shell-lanterns & woven banners on the gantry shoulders
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.14, 2.2, 8), assets.woodMat);
    arm.position.set(side * 9.55, 8.8, 0.05);
    arm.rotation.z = -side * 1.15;
    arm.userData.noOutline = true;
    gantry.add(arm);

    const lantern = new THREE.Mesh(assets.buoyLanternGeo, assets.amberLanternMat);
    lantern.position.set(side * 10.35, 8.05, 0.05);
    lantern.scale.setScalar(1.35);
    lantern.userData.noOutline = true;
    lantern.userData.noInk = true;
    lantern.layers.enable(LAYER_ENERGY);
    gantry.add(lantern);

    const silkMat = createTribalSilkBannerMaterial(ctx, {
      phaseOffset: side < 0 ? 0.2 : 2.1,
      windAmp: 0.34,
      primaryHex: 0xefe3c8,
      accentHex: side < 0 ? 0x2de0d8 : PALETTE.sunFlare,
    });
    silkMats.push(silkMat);
    const sail = new THREE.Mesh(makeHangingBannerGeometry(1.15, 5.2), silkMat);
    sail.name = side < 0 ? 'start-tribal-sail-l' : 'start-tribal-sail-r';
    sail.position.set(side * 9.85, 8.35, -0.2);
    sail.rotation.y = side * 0.22;
    sail.userData.noOutline = true;
    sail.userData.noInk = true;
    gantry.add(sail);
  }

  return silkMats;
}

/**
 * Grand Final Spirit-Sanctum (`final-station`):
 * Twin spiraling golden-aqua vortex columns + celestial reef-crown halo +
 * waveHeight-snapped caustic ritual ring + 28 spiraling `Atokirina` spirit seeds.
 */
export function buildMetkayinaFinalSanctum(
  ctx: TribalArtContext,
  gantry: THREE.Group,
): THREE.Group {
  const station = new THREE.Group();
  station.name = 'final-station';
  station.visible = false;

  const makeHelixMat = (primaryHex: number, secondaryHex: number, speed: number): THREE.ShaderMaterial =>
    new THREE.ShaderMaterial({
      name: 'FinalSanctumVortex',
      uniforms: {
        uTime: ctx.uTime,
        uNightBlend: ctx.uNightBlend,
        uTN: ctx.uTN,
        uHasField: ctx.uHasField,
        uPrimary: { value: new THREE.Color().setHex(primaryHex, THREE.NoColorSpace) },
        uSecondary: { value: new THREE.Color().setHex(secondaryHex, THREE.NoColorSpace) },
        uSpeed: { value: speed },
        uOpacity: { value: 0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uNightBlend;
        uniform sampler2D uTN;
        uniform float uHasField;
        uniform vec3 uPrimary;
        uniform vec3 uSecondary;
        uniform float uSpeed;
        uniform float uOpacity;
        varying vec2 vUv;
        ${SHARED_LIGHT_GLSL}
        void main() {
          float vEnv = smoothstep(0.0, 0.14, vUv.y) * (1.0 - smoothstep(0.64, 1.0, vUv.y));
          float helixA = 0.5 + 0.5 * sin(vUv.x * 12.56637 - vUv.y * 18.0 + uTime * uSpeed);
          float helixB = 0.5 + 0.5 * cos(vUv.x * 18.84955 + vUv.y * 14.0 - uTime * (uSpeed * 0.8));
          float worley = uHasField > 0.5
            ? texture2D(uTN, vec2(vUv.x * 2.2, vUv.y * 3.4 - uTime * 0.35)).g
            : 0.55;
          float core = max(pow(helixA, 2.6), pow(helixB, 2.4) * 0.85);
          float ribbon = smoothstep(0.38, 0.94, core * 0.78 + worley * 0.24);
          vec3 col = mix(tToLin(uSecondary) * 0.72, tToLin(uPrimary) * 1.25, ribbon);
          col *= mix(1.18, 1.72, uNightBlend);
          gl_FragColor = vec4(col, uOpacity * vEnv * (0.04 + 0.96 * ribbon));
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });

  const makeSeedMat = (hex: number): THREE.MeshBasicMaterial =>
    new THREE.MeshBasicMaterial({
      color: hex,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });

  const registerMesh = (mesh: THREE.Mesh, opacity: number, particleIdx = -1): void => {
    mesh.userData.noOutline = true;
    mesh.userData.noInk = true;
    mesh.userData.finalBaseOpacity = opacity;
    if (particleIdx >= 0) mesh.userData.finalParticle = particleIdx;
    mesh.layers.enable(LAYER_ENERGY);
    station.add(mesh);
  };

  const innerHelixGeo = new THREE.CylinderGeometry(0.45, 0.72, 13.4, 18, 12, true);
  const outerHelixGeo = new THREE.CylinderGeometry(1.15, 1.48, 14.0, 18, 12, true);
  const seedGeo = new THREE.OctahedronGeometry(0.16, 1);

  for (const side of [-1, 1]) {
    const outerCol = new THREE.Mesh(
      outerHelixGeo,
      makeHelixMat(0x18e0d8, 0x085c72, 3.2 * side),
    );
    outerCol.position.set(side * 7.25, 6.9, 0);
    registerMesh(outerCol, 0.56);

    const innerCol = new THREE.Mesh(
      innerHelixGeo,
      makeHelixMat(0xffb830, 0x16d4cc, -4.5 * side),
    );
    innerCol.position.set(side * 7.25, 6.7, 0);
    registerMesh(innerCol, 0.92);

    // 14 Atokirina spirit-seed motes rising per column (28 total)
    for (let i = 0; i < 14; i++) {
      const seed = new THREE.Mesh(
        seedGeo,
        makeSeedMat(i % 3 === 0 ? PALETTE.flightMist : i % 2 === 0 ? PALETTE.sunCore : PALETTE.sunFlare),
      );
      seed.scale.setScalar(0.85 + (i % 4) * 0.22);
      seed.position.x = side * (6.7 + (i % 5) * 0.26);
      registerMesh(seed, 0.85, i + (side > 0 ? 14 : 0));
    }
  }

  // Grand arched golden-aqua spirit halo spanning the finish crown
  const crownGeo = new THREE.TorusGeometry(6.2, 0.26, 10, 44, Math.PI * 1.15);
  crownGeo.rotateZ(-Math.PI * 0.075);
  const crownArch = new THREE.Mesh(crownGeo, makeHelixMat(PALETTE.sunCore, PALETTE.flightMist, 2.8));
  crownArch.position.y = 7.6;
  crownArch.scale.set(1.18, 0.72, 1.0);
  registerMesh(crownArch, 0.82);

  // Waterline Caustic Ritual Ring hugging live ocean waves across the finish portal
  const ritualGeo = new THREE.RingGeometry(4.8, 7.6, 48, 2);
  ritualGeo.rotateX(-Math.PI * 0.5);
  const ritualMat = new THREE.ShaderMaterial({
    name: 'FinalWaterRitualRing',
    uniforms: {
      uTime: ctx.uTime,
      uNightBlend: ctx.uNightBlend,
      uTN: ctx.uTN,
      uHasField: ctx.uHasField,
      uOpacity: { value: 0 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      varying vec2 vLocalXZ;
      ${WAVES_GLSL}
      void main() {
        vUv = uv;
        vLocalXZ = position.xz;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        wp.y = waveHeight(wp.xz, uTime) + 0.16;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uNightBlend;
      uniform sampler2D uTN;
      uniform float uHasField;
      uniform float uOpacity;
      varying vec2 vUv;
      varying vec2 vLocalXZ;
      ${SHARED_LIGHT_GLSL}
      void main() {
        float r = length(vLocalXZ);
        float band = smoothstep(4.8, 5.8, r) * (1.0 - smoothstep(6.8, 7.6, r));
        float ang = atan(vLocalXZ.y, vLocalXZ.x);
        float pulse = 0.5 + 0.5 * sin(ang * 12.0 - uTime * 3.5);
        float lace = uHasField > 0.5 ? texture2D(uTN, vLocalXZ * 0.18 - uTime * 0.08).g : 0.6;
        vec3 col = mix(tToLin(vec3(0.24, 0.94, 0.90)), vec3(1.55, 1.24, 0.48), pulse * 0.65);
        col *= mix(1.15, 1.65, uNightBlend);
        gl_FragColor = vec4(col, uOpacity * band * (0.35 + 0.65 * lace) * 0.85);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const ritualRing = new THREE.Mesh(ritualGeo, ritualMat);
  ritualRing.position.y = 0;
  ritualRing.renderOrder = 4;
  registerMesh(ritualRing, 0.78);

  station.traverse((object) => object.layers.enable(LAYER_ENERGY));
  gantry.add(station);
  return station;
}

/**
 * missileArt.ts — Hypersonic Tactical Interceptor 3D Craft, Volumetric Plasma Plume & Smoke Contrail.
 *
 * Replaces stacked Box/Cylinder primitives and unlit MeshBasicMaterial cones with:
 *   - Sculpted 16-ring indexed lofted supersonic airframe (ogive radome, chined waist, vector nozzle)
 *   - Airfoil beveled delta fins + forward canards with wingtip strobe emitters
 *   - 3-layer HDR PBR-cel Airframe Shader (GGX brushed titanium, Fresnel sky rim, fwidth() hazard chevrons)
 *   - Multi-spectral recessed Seeker Eye Shader (`uLockPhase` pulsed optical iris)
 *   - Volumetric Mach-diamond Plasma Plume Shader (`uTN` fBm turbulence + blackbody core -> crimson shear)
 *   - Zero-allocation ring-buffered `MissileContrail` ribbon mesh trailing diving interceptors
 */
import * as THREE from 'three';
import { PALETTE } from '../core/palette';
import { NIGHT_PALETTE } from '../core/nightPalette';
import type { OceanField } from '../water/oceanField';

const TAU = Math.PI * 2;

const DAY_SUN = new THREE.Vector3(PALETTE.sunDir[0], PALETTE.sunDir[1], PALETTE.sunDir[2]).normalize();
const NIGHT_MOON = new THREE.Vector3(
  NIGHT_PALETTE.moonDir[0],
  NIGHT_PALETTE.moonDir[1],
  NIGHT_PALETTE.moonDir[2],
).normalize();

export interface MissileArtContext {
  uTime: { value: number };
  uNightBlend: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uTN: { value: THREE.Texture };
  uHasField: { value: number };
  uLockPhase: { value: number };
  fallbackTex: THREE.DataTexture;
  setOceanField: (field: OceanField) => void;
  setTimeOfDay: (nightBlend: number) => void;
  update: (time: number, lockPhase?: number) => void;
}

export function createMissileArtContext(): MissileArtContext {
  const fallbackTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 128]), 1, 1, THREE.RGBAFormat);
  fallbackTex.needsUpdate = true;

  const uTime = { value: 0 };
  const uNightBlend = { value: 0 };
  const uSunDir = { value: DAY_SUN.clone() };
  const uTN: { value: THREE.Texture } = { value: fallbackTex };
  const uHasField = { value: 0 };
  const uLockPhase = { value: 0.2 };

  return {
    uTime,
    uNightBlend,
    uSunDir,
    uTN,
    uHasField,
    uLockPhase,
    fallbackTex,
    setOceanField(field: OceanField) {
      uTN.value = field.textures.tN;
      uHasField.value = 1;
    },
    setTimeOfDay(nightBlend: number) {
      const b = THREE.MathUtils.clamp(nightBlend, 0, 1);
      uNightBlend.value = b;
      uSunDir.value.copy(DAY_SUN).lerp(NIGHT_MOON, b).normalize();
    },
    update(time: number, lockPhase?: number) {
      uTime.value = time;
      if (lockPhase !== undefined) uLockPhase.value = THREE.MathUtils.clamp(lockPhase, 0, 1);
    },
  };
}

const SHARED_LIGHT_GLSL = /* glsl */ `
  vec3 mToLin(vec3 c) {
    return pow(max(c, 0.0), vec3(2.2));
  }
  float mDGGX(float ndh, float r) {
    float a = r * r;
    float a2 = a * a;
    float d = ndh * ndh * (a2 - 1.0) + 1.0;
    return a2 / max(3.14159265 * d * d, 0.0001);
  }
`;

// ------------------------------------------------------------------ Lofted Airframe Geometry

interface LoftStation {
  z: number;
  rx: number;
  ry: number;
  dorsal: number; // subtle dorsal avionics spine bulge (+Y)
  band: number;   // material zone: 0 = graphite fuselage, 1 = brushed titanium/ceramic nose, 2 = heat-blued nozzle
}

const INTERCEPTOR_STATIONS: readonly LoftStation[] = [
  { z: -3.22, rx: 0.36, ry: 0.36, dorsal: 0.00, band: 2.0 }, // nozzle lip
  { z: -2.88, rx: 0.28, ry: 0.28, dorsal: 0.00, band: 2.0 }, // throat constriction
  { z: -2.55, rx: 0.41, ry: 0.41, dorsal: 0.03, band: 2.0 }, // aft nozzle collar
  { z: -2.10, rx: 0.45, ry: 0.45, dorsal: 0.07, band: 0.0 }, // tail fin root
  { z: -0.95, rx: 0.46, ry: 0.46, dorsal: 0.08, band: 0.0 }, // mid body aft
  { z:  0.40, rx: 0.46, ry: 0.46, dorsal: 0.08, band: 0.0 }, // mid body fore
  { z:  1.45, rx: 0.45, ry: 0.45, dorsal: 0.06, band: 0.0 }, // canard section
  { z:  2.28, rx: 0.43, ry: 0.43, dorsal: 0.02, band: 1.0 }, // ogive shoulder
  { z:  3.05, rx: 0.37, ry: 0.37, dorsal: 0.00, band: 1.0 }, // ogive taper
  { z:  3.75, rx: 0.27, ry: 0.27, dorsal: 0.00, band: 1.0 }, // nose cone forward
  { z:  4.25, rx: 0.16, ry: 0.16, dorsal: 0.00, band: 1.0 }, // seeker rim
  { z:  4.40, rx: 0.12, ry: 0.12, dorsal: 0.00, band: 1.0 }, // seeker collar
];

let cachedFuselageGeo: THREE.BufferGeometry | null = null;
function getLoftedFuselageGeo(): THREE.BufferGeometry {
  if (cachedFuselageGeo) return cachedFuselageGeo;
  const segs = 20;
  const rows = INTERCEPTOR_STATIONS.length;
  const positions = new Float32Array(rows * (segs + 1) * 3);
  const uvs = new Float32Array(rows * (segs + 1) * 2);
  const bands = new Float32Array(rows * (segs + 1));
  const indices: number[] = [];

  for (let r = 0; r < rows; r++) {
    const st = INTERCEPTOR_STATIONS[r];
    const vCoord = r / (rows - 1);
    for (let s = 0; s <= segs; s++) {
      const uCoord = s / segs;
      const a = uCoord * TAU;
      const sinA = Math.sin(a);
      const cosA = Math.cos(a);
      // Subtle chined stealth flattening on flanks + dorsal ridge
      const dorsalLift = st.dorsal * Math.pow(Math.max(0, sinA), 3.0);
      const idx = r * (segs + 1) + s;
      positions[idx * 3] = cosA * st.rx;
      positions[idx * 3 + 1] = sinA * st.ry + dorsalLift;
      positions[idx * 3 + 2] = st.z;
      uvs[idx * 2] = uCoord;
      uvs[idx * 2 + 1] = vCoord;
      bands[idx] = st.band;
    }
  }

  const stride = segs + 1;
  for (let r = 0; r < rows - 1; r++) {
    for (let s = 0; s < segs; s++) {
      const a = r * stride + s;
      const b = a + 1;
      const c = (r + 1) * stride + s;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aBand', new THREE.BufferAttribute(bands, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  cachedFuselageGeo = geo;
  return geo;
}

/** Airfoil beveled swept fin wedge centered along +Y (root y=0, tip y=span), +Z forward. */
function makeBeveledFinGeometry(
  rootChord: number,
  tipChord: number,
  sweepZ: number,
  span: number,
  thickness: number,
): THREE.BufferGeometry {
  // 8 vertices forming a swept tapered airfoil wedge (diamond-hex cross section)
  const rHalf = rootChord * 0.5;
  const tHalf = tipChord * 0.5;
  const tRoot = thickness * 0.5;
  const tTip = thickness * 0.28;
  // Cross section at root (y=0) & tip (y=span): [LE, midLeft, TE, midRight]
  const pts = [
    // Root (0..3)
    [0, 0, rHalf],
    [-tRoot, 0, rHalf * 0.15],
    [0, 0, -rHalf],
    [tRoot, 0, rHalf * 0.15],
    // Tip (4..7)
    [0, span, -sweepZ + tHalf],
    [-tTip, span, -sweepZ + tHalf * 0.15],
    [0, span, -sweepZ - tHalf],
    [tTip, span, -sweepZ + tHalf * 0.15],
  ];

  const pos: number[] = [];
  const uv: number[] = [];
  const band: number[] = [];
  const pushTri = (a: number, b: number, c: number, isTip: boolean) => {
    for (const k of [a, b, c]) {
      pos.push(pts[k][0], pts[k][1], pts[k][2]);
      uv.push(k >= 4 ? 1 : 0, (pts[k][2] + rHalf) / rootChord);
      band.push(isTip ? 3.0 : 0.0);
    }
  };
  // Left bevel faces
  pushTri(0, 4, 5, false); pushTri(0, 5, 1, false);
  pushTri(1, 5, 6, true);  pushTri(1, 6, 2, true);
  // Right bevel faces
  pushTri(0, 3, 7, false); pushTri(0, 7, 4, false);
  pushTri(3, 2, 6, true);  pushTri(3, 6, 7, true);
  // Tip cap
  pushTri(4, 7, 5, true);  pushTri(5, 7, 6, true);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aBand', new THREE.Float32BufferAttribute(band, 1));
  geo.computeVertexNormals();
  return geo;
}

let cachedTailFinGeo: THREE.BufferGeometry | null = null;
let cachedCanardGeo: THREE.BufferGeometry | null = null;
let cachedPlumeConeGeo: THREE.BufferGeometry | null = null;
let cachedMachRingGeo: THREE.BufferGeometry | null = null;
let cachedStrobeGeo: THREE.BufferGeometry | null = null;

function getTailFinGeo(): THREE.BufferGeometry {
  if (!cachedTailFinGeo) cachedTailFinGeo = makeBeveledFinGeometry(1.38, 0.56, 0.52, 1.16, 0.11);
  return cachedTailFinGeo;
}
function getCanardGeo(): THREE.BufferGeometry {
  if (!cachedCanardGeo) cachedCanardGeo = makeBeveledFinGeometry(0.76, 0.28, 0.34, 0.44, 0.08);
  return cachedCanardGeo;
}

// ------------------------------------------------------------------ Shaders

function createAirframeMaterial(ctx: MissileArtContext): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'MissileAirframeShader',
    uniforms: {
      uTime: ctx.uTime,
      uNightBlend: ctx.uNightBlend,
      uSunDir: ctx.uSunDir,
      uLockPhase: ctx.uLockPhase,
    },
    vertexShader: /* glsl */ `
      attribute float aBand;
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      varying vec2 vUv;
      varying float vBand;
      void main() {
        vUv = uv;
        vBand = aBand;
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
      uniform float uLockPhase;
      varying vec3 vWorldPos;
      varying vec3 vWorldN;
      varying vec2 vUv;
      varying float vBand;
      ${SHARED_LIGHT_GLSL}

      void main() {
        vec3 N = normalize(vWorldN);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);
        float fw = max(fwidth(vUv.y) + fwidth(vUv.x), 0.002);

        // Tactical carbon-graphite fuselage -> aerospace ivory-titanium radome -> heat-blued nozzle
        vec3 graphite = mToLin(vec3(0.11, 0.14, 0.18));
        vec3 ceramic  = mToLin(vec3(0.82, 0.85, 0.89));
        vec3 nozzleCol = mToLin(vec3(0.16, 0.18, 0.24));
        vec3 crimson  = mToLin(vec3(0.95, 0.16, 0.24));
        vec3 amber    = mToLin(vec3(1.00, 0.68, 0.12));

        vec3 alb = graphite;
        float rough = 0.28;
        if (vBand > 2.5) {
          // Swept wingtip accent
          float tipMask = smoothstep(0.62, 0.80, vUv.x);
          alb = mix(graphite, crimson, tipMask);
          rough = 0.22;
        } else if (vBand > 1.5) {
          // Titanium exhaust bell with heat-blue iris sheen
          float heatRing = sin(vUv.y * 42.0) * 0.5 + 0.5;
          alb = mix(nozzleCol, mToLin(vec3(0.24, 0.34, 0.62)), heatRing * 0.45);
          rough = 0.18;
        } else if (vBand > 0.5) {
          alb = ceramic;
          rough = 0.20;
        }

        // Precision hazard chevrons near shoulder (vUv.y ~ 0.60..0.66) + fuselage accent band
        float chevBand = smoothstep(0.58 - fw, 0.59, vUv.y) * (1.0 - smoothstep(0.64, 0.65 + fw, vUv.y));
        float chevDiag = fract(vUv.x * 8.0 + vUv.y * 12.0);
        float chevStripe = smoothstep(0.45 - fw, 0.52 + fw, chevDiag);
        float collarBand = smoothstep(0.32 - fw, 0.33, vUv.y) * (1.0 - smoothstep(0.355, 0.365 + fw, vUv.y));
        if (vBand < 0.5) {
          alb = mix(alb, mix(mToLin(vec3(0.05, 0.06, 0.08)), amber, chevStripe), chevBand * 0.95);
          alb = mix(alb, crimson, collarBand * 0.92);
        }

        // Sub-pixel panel seam darkening
        float seam = 1.0 - smoothstep(0.0, 0.014 + fw, abs(fract(vUv.y * 10.0) - 0.5));
        alb *= (1.0 - seam * 0.32);

        // 3-layer linear HDR lighting + GGX metallic highlight + Fresnel sky reflection
        float nl = dot(N, L);
        float sunWrap = max(nl, 0.0) * 0.92 + max(nl * 0.5 + 0.5, 0.0) * 0.16;
        vec3 sunCol = mix(vec3(1.24, 1.12, 0.96), vec3(0.36, 0.52, 0.78), uNightBlend);

        float up = N.y * 0.5 + 0.5;
        vec3 skyPole = mix(vec3(0.36, 0.52, 0.70), vec3(0.08, 0.16, 0.28), uNightBlend);
        vec3 oceanBounce = mix(vec3(0.08, 0.28, 0.34), vec3(0.04, 0.16, 0.20), uNightBlend);
        vec3 amb = mix(oceanBounce, skyPole, smoothstep(-0.1, 0.85, up));

        vec3 H = normalize(L + V);
        float ndh = max(dot(N, H), 0.0);
        float ndv = max(dot(N, V), 0.0);
        float spec = mDGGX(ndh, rough) * 0.24 * max(nl, 0.0);
        float fres = 0.04 + 0.96 * pow(1.0 - ndv, 4.0);

        vec3 col = alb * (sunCol * sunWrap + amb * 0.85) + sunCol * spec;
        col = mix(col, skyPole * 1.15, fres * 0.38);

        // Tactical dorsal status pulse (glows sharp amber/red during lock-on)
        float spineLight = smoothstep(0.92, 0.99, sin(vUv.x * 6.283185)) * step(0.38, vUv.y) * step(vUv.y, 0.76) * step(vBand, 0.5);
        float pulse = 0.65 + 0.35 * sin(uTime * mix(6.0, 18.0, uLockPhase));
        col += mix(vec3(0.95, 0.55, 0.08), vec3(1.45, 0.15, 0.25), uLockPhase) * spineLight * pulse;

        gl_FragColor = vec4(col, 1.0);
      }
    `,
    toneMapped: false,
  });
}

function createSeekerMaterial(ctx: MissileArtContext): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'MissileSeekerEyeShader',
    uniforms: {
      uTime: ctx.uTime,
      uLockPhase: ctx.uLockPhase,
    },
    vertexShader: /* glsl */ `
      varying vec3 vNormalV;
      varying vec3 vViewV;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vNormalV = normalize(normalMatrix * normal);
        vViewV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uLockPhase;
      varying vec3 vNormalV;
      varying vec3 vViewV;
      void main() {
        float ndv = max(dot(normalize(vNormalV), normalize(vViewV)), 0.0);
        float iris = smoothstep(0.55, 0.98, ndv);
        float rim = pow(1.0 - ndv, 3.0);
        float strobe = 0.82 + 0.28 * sin(uTime * mix(8.0, 24.0, uLockPhase));
        vec3 core = mix(vec3(1.85, 0.32, 0.14), vec3(2.2, 0.12, 0.30), uLockPhase) * strobe;
        vec3 glassRim = vec3(0.42, 0.85, 1.0) * rim * 0.95;
        gl_FragColor = vec4(mix(vec3(0.18, 0.04, 0.06), core, iris) + glassRim, 1.0);
      }
    `,
    toneMapped: false,
  });
}

function createPlasmaPlumeMaterial(ctx: MissileArtContext): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'MissilePlumeShader',
    uniforms: {
      uTime: ctx.uTime,
      uTN: ctx.uTN,
      uHasField: ctx.uHasField,
      uNightBlend: ctx.uNightBlend,
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalV;
      varying vec3 vViewV;
      void main() {
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vNormalV = normalize(normalMatrix * normal);
        vViewV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform sampler2D uTN;
      uniform float uHasField;
      uniform float uNightBlend;
      varying vec2 vUv;
      varying vec3 vNormalV;
      varying vec3 vViewV;
      void main() {
        // ConeGeometry rotated -PI/2: vUv.y = 1 at base near nozzle, 0 at tail tip
        float along = 1.0 - vUv.y; // 0 = nozzle throat, 1 = plume tip
        float ndv = abs(dot(normalize(vNormalV), normalize(vViewV)));
        float edgeSoft = pow(clamp(ndv, 0.0, 1.0), 0.72);

        // Supersonic Mach standing shock diamonds along the jet axis
        float shock = pow(0.5 + 0.5 * cos(along * 26.0 - uTime * 22.0), 3.0) * (1.0 - along);
        float turb = 0.56;
        if (uHasField > 0.5) {
          turb = texture2D(uTN, vec2(vUv.x * 2.0, along * 1.4 - uTime * 3.8)).r;
        } else {
          turb = 0.5 + 0.35 * sin(along * 20.0 - uTime * 24.0 + vUv.x * 6.283);
        }

        // Blackbody thermal gradient: white-cyan core -> incandescent amber -> crimson shear tail
        float heat = clamp((1.0 - along * 0.88) * 0.75 + shock * 0.42 + (turb - 0.5) * 0.22, 0.0, 1.0);
        vec3 colCrimson = vec3(1.15, 0.18, 0.04);
        vec3 colAmber   = vec3(1.85, 0.78, 0.16);
        vec3 colCore    = vec3(2.20, 1.95, 1.55);
        vec3 col = mix(colCrimson, colAmber, smoothstep(0.15, 0.58, heat));
        col = mix(col, colCore, smoothstep(0.58, 0.94, heat));
        col *= mix(1.0, 1.28, uNightBlend);

        float rootFade = smoothstep(0.0, 0.08, along);
        float tipFade = 1.0 - smoothstep(0.45, 1.0, along);
        float alpha = edgeSoft * rootFade * tipFade * clamp(0.45 + 0.65 * turb + shock * 0.35, 0.0, 1.0);
        gl_FragColor = vec4(col, alpha * 0.92);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

function createMachVaporMaterial(ctx: MissileArtContext): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'MissileMachVaporShader',
    uniforms: {
      uTime: ctx.uTime,
      uNightBlend: ctx.uNightBlend,
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalV;
      varying vec3 vViewV;
      void main() {
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vNormalV = normalize(normalMatrix * normal);
        vViewV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uNightBlend;
      varying vec2 vUv;
      varying vec3 vNormalV;
      varying vec3 vViewV;
      void main() {
        float along = 1.0 - vUv.y;
        float ndv = abs(dot(normalize(vNormalV), normalize(vViewV)));
        float rim = smoothstep(0.05, 0.55, 1.0 - ndv) * smoothstep(0.0, 0.25, ndv);
        float shimmer = 0.78 + 0.22 * sin(vUv.x * 18.85 + along * 14.0 - uTime * 28.0);
        float env = smoothstep(0.0, 0.14, along) * (1.0 - smoothstep(0.35, 1.0, along));
        vec3 col = mix(vec3(0.95, 0.98, 1.0), vec3(1.15, 0.72, 0.35), (1.0 - along) * 0.45);
        col *= mix(1.0, 1.25, uNightBlend);
        gl_FragColor = vec4(col, rim * env * shimmer * 0.62);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

export interface BuiltMissileVisual {
  group: THREE.Group;
  flame?: THREE.Mesh;
  flameCore?: THREE.Mesh;
  flameOuter?: THREE.Mesh;
  machRing1?: THREE.Mesh;
  machRing2?: THREE.Mesh;
}

export function buildHypersonicInterceptor(ctx: MissileArtContext, includePlume: boolean): BuiltMissileVisual {
  const g = new THREE.Group();
  g.name = 'hypersonic-interceptor';
  g.userData.noInk = true;
  g.userData.noOutline = true;

  const airframeMat = createAirframeMaterial(ctx);
  const seekerMat = createSeekerMaterial(ctx);
  const fuselage = new THREE.Mesh(getLoftedFuselageGeo(), airframeMat);
  g.add(fuselage);

  // Optical recessed seeker dome at nose tip (+Z)
  const seekerGeo = new THREE.SphereGeometry(0.14, 14, 12);
  const seeker = new THREE.Mesh(seekerGeo, seekerMat);
  seeker.position.z = 4.44;
  g.add(seeker);

  // 4 Forward swept beveled control canards
  const canardGeo = getCanardGeo();
  for (let c = 0; c < 4; c++) {
    const canard = new THREE.Mesh(canardGeo, airframeMat);
    const angle = (c * Math.PI) / 2;
    canard.position.set(-Math.sin(angle) * 0.43, Math.cos(angle) * 0.43, 1.50);
    canard.rotation.z = angle;
    g.add(canard);
  }

  // 4 Swept beveled tail delta fins + glowing wingtip strobes
  const tailGeo = getTailFinGeo();
  if (!cachedStrobeGeo) cachedStrobeGeo = new THREE.SphereGeometry(0.065, 8, 8);
  const strobeMat = new THREE.MeshBasicMaterial({ color: 0xff3355, toneMapped: false });
  for (let f = 0; f < 4; f++) {
    const angle = (f * Math.PI) / 2;
    const fin = new THREE.Mesh(tailGeo, airframeMat);
    fin.position.set(-Math.sin(angle) * 0.43, Math.cos(angle) * 0.43, -2.02);
    fin.rotation.z = angle;
    g.add(fin);

    const strobe = new THREE.Mesh(cachedStrobeGeo, strobeMat);
    strobe.position.set(-Math.sin(angle) * 1.56, Math.cos(angle) * 1.56, -2.54);
    g.add(strobe);
  }

  let flame: THREE.Mesh | undefined;
  let flameCore: THREE.Mesh | undefined;
  let flameOuter: THREE.Mesh | undefined;
  let machRing1: THREE.Mesh | undefined;
  let machRing2: THREE.Mesh | undefined;

  if (includePlume) {
    if (!cachedPlumeConeGeo) {
      cachedPlumeConeGeo = new THREE.ConeGeometry(0.46, 5.8, 16, 6, true);
      cachedPlumeConeGeo.rotateX(-Math.PI / 2);
    }
    if (!cachedMachRingGeo) {
      cachedMachRingGeo = new THREE.ConeGeometry(0.95, 1.55, 20, 1, true);
      cachedMachRingGeo.rotateX(-Math.PI / 2);
    }

    const plumeMat = createPlasmaPlumeMaterial(ctx);
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xfff6dc,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const machMat = createMachVaporMaterial(ctx);

    const coreGeo = new THREE.ConeGeometry(0.22, 2.5, 12);
    coreGeo.rotateX(-Math.PI / 2);
    flameCore = new THREE.Mesh(coreGeo, coreMat);
    flameCore.position.z = -4.25;

    flame = new THREE.Mesh(cachedPlumeConeGeo, plumeMat);
    flame.position.z = -5.85;

    flameOuter = new THREE.Mesh(cachedPlumeConeGeo, plumeMat);
    flameOuter.position.z = -6.25;
    flameOuter.scale.set(1.36, 1.36, 1.15);

    // Swept Prandtl-Glauert supersonic vapor cones instead of rigid solid tori
    machRing1 = new THREE.Mesh(cachedMachRingGeo, machMat);
    machRing1.position.z = -3.85;
    machRing2 = new THREE.Mesh(cachedMachRingGeo, machMat);
    machRing2.position.z = -5.05;
    machRing2.scale.set(1.32, 1.32, 1.2);

    g.add(flameCore, flame, flameOuter, machRing1, machRing2);
  }

  return { group: g, flame, flameCore, flameOuter, machRing1, machRing2 };
}

// ------------------------------------------------------------------ Upgraded Shark (Duo odd launches)

export function buildUpgradedSharkMissile(ctx: MissileArtContext, includePlume: boolean): BuiltMissileVisual {
  const g = new THREE.Group();
  g.name = 'scud-chibi-shark';
  g.userData.noInk = true;
  g.userData.noOutline = true;

  // Use smooth lit Phong/Standard with clearcoat look + airframe highlights
  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0x1e88d8,
    roughness: 0.24,
    metalness: 0.15,
    emissive: 0x062040,
    emissiveIntensity: 0.35,
  });
  const bellyMat = new THREE.MeshStandardMaterial({ color: 0xf4f8ff, roughness: 0.32, metalness: 0.05 });
  const finMat = new THREE.MeshStandardMaterial({ color: 0x1055a2, roughness: 0.28, metalness: 0.2 });

  const bodyGeo = new THREE.CylinderGeometry(0.62, 0.52, 4.2, 16);
  bodyGeo.rotateX(Math.PI / 2);
  const body = new THREE.Mesh(bodyGeo, bodyMat);
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.62, 16, 14), bodyMat);
  nose.position.z = 2.0;

  const bellyGeo = new THREE.CylinderGeometry(0.625, 0.525, 3.5, 16, 1, false, Math.PI * 0.75, Math.PI * 0.5);
  bellyGeo.rotateX(Math.PI / 2);
  const belly = new THREE.Mesh(bellyGeo, bellyMat);
  belly.position.y = -0.08;

  const dorsal = new THREE.Mesh(getTailFinGeo(), finMat);
  dorsal.position.set(0, 0.55, -0.35);
  dorsal.scale.set(0.85, 0.85, 0.85);

  const pecGeo = getCanardGeo();
  const pecLeft = new THREE.Mesh(pecGeo, finMat);
  pecLeft.position.set(-0.56, -0.10, 0.35);
  pecLeft.rotation.z = Math.PI * 0.6;
  const pecRight = new THREE.Mesh(pecGeo, finMat);
  pecRight.position.set(0.56, -0.10, 0.35);
  pecRight.rotation.z = -Math.PI * 0.6;

  const eyeWhiteMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  const eyePupilMat = new THREE.MeshBasicMaterial({ color: 0x090d1a, toneMapped: false });
  const blushMat = new THREE.MeshBasicMaterial({ color: 0xff6b9e, transparent: true, opacity: 0.88, toneMapped: false });
  const eyeGeo = new THREE.SphereGeometry(0.21, 10, 10);
  const pupilGeo = new THREE.SphereGeometry(0.125, 10, 10);
  const sparkleGeo = new THREE.SphereGeometry(0.048, 8, 8);
  const blushGeo = new THREE.SphereGeometry(0.14, 8, 8);

  for (const s of [-1, 1]) {
    const e = new THREE.Mesh(eyeGeo, eyeWhiteMat); e.position.set(s * 0.48, 0.32, 1.6);
    const p = new THREE.Mesh(pupilGeo, eyePupilMat); p.position.set(s * 0.55, 0.32, 1.74);
    const sp = new THREE.Mesh(sparkleGeo, eyeWhiteMat); sp.position.set(s * 0.57, 0.38, 1.82);
    const bl = new THREE.Mesh(blushGeo, blushMat); bl.position.set(s * 0.55, -0.05, 1.35);
    g.add(e, p, sp, bl);
  }

  g.add(body, nose, belly, dorsal, pecLeft, pecRight);

  let flame: THREE.Mesh | undefined;
  let flameCore: THREE.Mesh | undefined;
  let flameOuter: THREE.Mesh | undefined;

  if (includePlume) {
    const plumeMat = createPlasmaPlumeMaterial(ctx);
    const plumeGeo = new THREE.ConeGeometry(0.46, 5.2, 14, 4, true);
    plumeGeo.rotateX(-Math.PI / 2);
    const coreGeo = new THREE.ConeGeometry(0.22, 2.4, 10);
    coreGeo.rotateX(-Math.PI / 2);
    flameCore = new THREE.Mesh(coreGeo, new THREE.MeshBasicMaterial({
      color: 0xfff6dc, transparent: true, opacity: 0.92, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    }));
    flameCore.position.z = -3.65;
    flame = new THREE.Mesh(plumeGeo, plumeMat);
    flame.position.z = -4.9;
    flameOuter = new THREE.Mesh(plumeGeo, plumeMat);
    flameOuter.position.z = -5.3;
    flameOuter.scale.set(1.3, 1.3, 1.15);
    g.add(flameCore, flame, flameOuter);
  }

  return { group: g, flame, flameCore, flameOuter };
}

// ------------------------------------------------------------------ Zero-Allocation Contrail Ribbon

const TRAIL_POINTS = 48;

export class MissileContrail {
  readonly mesh: THREE.Mesh;
  private readonly pts = new Float32Array(TRAIL_POINTS * 3);
  private readonly posAttr: THREE.BufferAttribute;
  private readonly uvAttr: THREE.BufferAttribute;
  private readonly alphaAttr: THREE.BufferAttribute;
  private readonly posBuf = new Float32Array(TRAIL_POINTS * 2 * 3);
  private readonly uvBuf = new Float32Array(TRAIL_POINTS * 2 * 2);
  private readonly alphaBuf = new Float32Array(TRAIL_POINTS * 2);
  private count = 0;
  private sampleAccum = 0;
  private fadeTimer = 0;
  private fading = false;

  constructor(ctx: MissileArtContext) {
    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.posBuf, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.uvAttr = new THREE.BufferAttribute(this.uvBuf, 2);
    this.uvAttr.setUsage(THREE.DynamicDrawUsage);
    this.alphaAttr = new THREE.BufferAttribute(this.alphaBuf, 1);
    this.alphaAttr.setUsage(THREE.DynamicDrawUsage);

    const indices: number[] = [];
    for (let i = 0; i < TRAIL_POINTS - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = (i + 1) * 2;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }

    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('uv', this.uvAttr);
    geo.setAttribute('aAlpha', this.alphaAttr);
    geo.setIndex(indices);
    geo.setDrawRange(0, 0);

    const mat = new THREE.ShaderMaterial({
      name: 'MissileContrailShader',
      uniforms: {
        uTime: ctx.uTime,
        uTN: ctx.uTN,
        uHasField: ctx.uHasField,
        uNightBlend: ctx.uNightBlend,
        uGlobalFade: { value: 1 },
      },
      vertexShader: /* glsl */ `
        attribute float aAlpha;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          vUv = uv;
          vAlpha = aAlpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform sampler2D uTN;
        uniform float uHasField;
        uniform float uNightBlend;
        uniform float uGlobalFade;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          float crossEdge = sin(vUv.x * 3.14159265);
          float softCross = pow(clamp(crossEdge, 0.0, 1.0), 1.35);
          float fbm = 0.62;
          if (uHasField > 0.5) {
            fbm = texture2D(uTN, vec2(vUv.x * 1.1, vUv.y * 5.0 - uTime * 0.45)).r;
          }
          float erode = smoothstep(0.18 + (1.0 - vUv.y) * 0.35, 0.86, fbm + softCross * 0.32);
          // Warm exhaust glow near head (vUv.y ~ 1), silvery sunlit smoke behind
          float headGlow = smoothstep(0.76, 0.99, vUv.y);
          vec3 smokeCol = mix(vec3(0.84, 0.90, 0.95), vec3(0.24, 0.38, 0.50), uNightBlend);
          vec3 headCol = vec3(1.55, 0.85, 0.35);
          vec3 col = mix(smokeCol, headCol, headGlow * 0.78);
          float a = softCross * erode * vAlpha * uGlobalFade * mix(0.62, 0.48, uNightBlend);
          if (a < 0.01) discard;
          gl_FragColor = vec4(col, a);
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });

    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.name = 'missile-contrail';
    this.mesh.frustumCulled = false;
    this.mesh.userData.noInk = true;
    this.mesh.userData.noOutline = true;
    this.mesh.renderOrder = 4;
    this.mesh.visible = false;
  }

  reset(): void {
    this.count = 0;
    this.sampleAccum = 0;
    this.fadeTimer = 0;
    this.fading = false;
    this.mesh.visible = false;
    this.mesh.geometry.setDrawRange(0, 0);
    ((this.mesh.material as THREE.ShaderMaterial).uniforms.uGlobalFade.value) = 1;
  }

  beginFade(): void {
    if (this.count >= 2 && !this.fading) {
      this.fading = true;
      this.fadeTimer = 0.75;
    }
  }

  push(dt: number, x: number, y: number, z: number): void {
    this.fading = false;
    ((this.mesh.material as THREE.ShaderMaterial).uniforms.uGlobalFade.value) = 1;
    this.sampleAccum += dt;
    if (this.count === 0) {
      this.appendPoint(x, y, z);
      return;
    }
    const lastIdx = (this.count - 1) * 3;
    const dx = x - this.pts[lastIdx];
    const dy = y - this.pts[lastIdx + 1];
    const dz = z - this.pts[lastIdx + 2];
    if (this.sampleAccum >= 0.032 || dx * dx + dy * dy + dz * dz >= 2.2) {
      this.sampleAccum = 0;
      this.appendPoint(x, y, z);
    } else {
      // Continuously update head position for seamless tracking behind nozzle
      this.pts[lastIdx] = x;
      this.pts[lastIdx + 1] = y;
      this.pts[lastIdx + 2] = z;
    }
    this.rebuild();
  }

  updateFade(dt: number): void {
    if (!this.fading) return;
    this.fadeTimer -= dt;
    if (this.fadeTimer <= 0) {
      this.reset();
      return;
    }
    ((this.mesh.material as THREE.ShaderMaterial).uniforms.uGlobalFade.value) = this.fadeTimer / 0.75;
  }

  private appendPoint(x: number, y: number, z: number): void {
    if (this.count >= TRAIL_POINTS) {
      this.pts.copyWithin(0, 3);
      this.count = TRAIL_POINTS - 1;
    }
    const idx = this.count * 3;
    this.pts[idx] = x;
    this.pts[idx + 1] = y;
    this.pts[idx + 2] = z;
    this.count++;
    this.mesh.visible = this.count >= 2;
  }

  private rebuild(): void {
    if (this.count < 2) return;
    for (let i = 0; i < this.count; i++) {
      const f = i / Math.max(1, this.count - 1); // 0 = oldest tail, 1 = head near nozzle
      const i3 = i * 3;
      const px = this.pts[i3];
      const py = this.pts[i3 + 1];
      const pz = this.pts[i3 + 2];

      const prevIdx = Math.max(0, i - 1) * 3;
      const nextIdx = Math.min(this.count - 1, i + 1) * 3;
      const tx = this.pts[nextIdx] - this.pts[prevIdx];
      const tz = this.pts[nextIdx + 2] - this.pts[prevIdx + 2];
      const len = Math.hypot(tx, tz) || 1;
      const rx = -tz / len;
      const rz = tx / len;

      // Expand from crisp 0.28m jet throat into billowing 1.35m smoke ribbon
      const halfW = THREE.MathUtils.lerp(1.35, 0.28, Math.pow(f, 0.65));
      const v0 = i * 2;
      const v1 = v0 + 1;

      this.posBuf[v0 * 3] = px - rx * halfW;
      this.posBuf[v0 * 3 + 1] = py;
      this.posBuf[v0 * 3 + 2] = pz - rz * halfW;

      this.posBuf[v1 * 3] = px + rx * halfW;
      this.posBuf[v1 * 3 + 1] = py;
      this.posBuf[v1 * 3 + 2] = pz + rz * halfW;

      this.uvBuf[v0 * 2] = 0;
      this.uvBuf[v0 * 2 + 1] = f;
      this.uvBuf[v1 * 2] = 1;
      this.uvBuf[v1 * 2 + 1] = f;

      const env = Math.pow(f, 1.3) * (1.0 - Math.pow(Math.max(0, (f - 0.96) / 0.04), 2.0) * 0.2);
      this.alphaBuf[v0] = env;
      this.alphaBuf[v1] = env;
    }

    this.posAttr.needsUpdate = true;
    this.uvAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
    this.mesh.geometry.setDrawRange(0, (this.count - 1) * 6);
  }
}

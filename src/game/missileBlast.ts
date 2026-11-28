import * as THREE from 'three';
import { WAVES_GLSL } from '../water/waves';
import { PALETTE } from '../core/palette';
import type { OceanField } from '../water/oceanField';

const POOL_SIZE = 4;
const BLAST_DURATION = 1.0;
const EMBER_COUNT = 16;

interface BlastSharedUniforms {
  uWorldTime: { value: number };
  uNightBlend: { value: number };
  uTN: { value: THREE.Texture };
  uHasField: { value: number };
}

const fireballGeo = new THREE.IcosahedronGeometry(1, 3);

// Flared ocean water-geyser cone open at both ends, base seated at y = 0 -> top y = 1
const geyserGeo = new THREE.CylinderGeometry(0.55, 1.95, 1.0, 24, 6, true);
geyserGeo.translate(0, 0.5, 0);

const shockRingGeo = new THREE.RingGeometry(0.45, 1.0, 48, 2);
shockRingGeo.rotateX(-Math.PI / 2);

const emberBaseGeo = new THREE.PlaneGeometry(0.18, 0.92);

function makeFireballMaterial(shared: BlastSharedUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'MissileBlastFireball',
    uniforms: {
      uAge: { value: 0 },
      uTN: shared.uTN,
      uHasField: shared.uHasField,
      uNightBlend: shared.uNightBlend,
    },
    vertexShader: /* glsl */ `
      uniform float uAge;
      varying vec3 vNormalV;
      varying vec3 vViewV;
      varying vec2 vUv;
      varying float vDisp;
      void main() {
        vUv = uv;
        float disp = sin(position.x * 5.2 + uAge * 9.0)
                   * cos(position.y * 4.8 - uAge * 7.5)
                   * sin(position.z * 5.6 + uAge * 6.0);
        vDisp = disp;
        vec3 displaced = position * (1.0 + disp * (0.14 + uAge * 0.22));
        vec4 mv = modelViewMatrix * vec4(displaced, 1.0);
        vNormalV = normalize(normalMatrix * normalize(displaced));
        vViewV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uAge;
      uniform sampler2D uTN;
      uniform float uHasField;
      uniform float uNightBlend;
      varying vec3 vNormalV;
      varying vec3 vViewV;
      varying vec2 vUv;
      varying float vDisp;
      void main() {
        float n = 0.58;
        if (uHasField > 0.5) {
          n = texture2D(uTN, vUv * 2.2 + vec2(uAge * 0.35, -uAge * 0.6)).r;
        } else {
          n = 0.55 + 0.35 * vDisp;
        }
        float ndv = clamp(abs(dot(normalize(vNormalV), normalize(vViewV))), 0.0, 1.0);
        float shell = pow(ndv, 0.62);
        // Erode outward cleanly over explosion lifetime
        float heat = clamp((1.0 - uAge * 1.15) * 0.92 + (n - 0.5) * 0.45 + vDisp * 0.18, 0.0, 1.0);
        if (heat < 0.08 + uAge * 0.42) discard;

        vec3 darkSmoke = vec3(0.14, 0.16, 0.20);
        vec3 crimson   = vec3(1.18, 0.20, 0.05);
        vec3 molten    = vec3(1.88, 0.84, 0.18);
        vec3 core      = vec3(2.40, 2.25, 1.85);

        vec3 col = mix(darkSmoke, crimson, smoothstep(0.12, 0.38, heat));
        col = mix(col, molten, smoothstep(0.36, 0.72, heat));
        col = mix(col, core, smoothstep(0.70, 0.94, heat));
        col *= mix(1.0, 1.25, uNightBlend);

        float alpha = shell * (1.0 - smoothstep(0.45, 0.98, uAge)) * 0.96;
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
}

function makeGeyserMaterial(shared: BlastSharedUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'MissileBlastWaterGeyser',
    uniforms: {
      uAge: { value: 0 },
      uTN: shared.uTN,
      uHasField: shared.uHasField,
      uNightBlend: shared.uNightBlend,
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
      uniform float uAge;
      uniform sampler2D uTN;
      uniform float uHasField;
      uniform float uNightBlend;
      varying vec2 vUv;
      varying vec3 vNormalV;
      varying vec3 vViewV;
      void main() {
        float h = vUv.y;
        float ndv = abs(dot(normalize(vNormalV), normalize(vViewV)));
        float soft = pow(clamp(ndv, 0.0, 1.0), 0.7);
        float tex = 0.62;
        if (uHasField > 0.5) {
          float fbm = texture2D(uTN, vec2(vUv.x * 2.8, h * 0.55 - uAge * 1.4)).r;
          float wor = texture2D(uTN, vec2(vUv.x * 4.2, h * 0.85 - uAge * 2.0)).g;
          tex = fbm * 0.6 + wor * 0.4;
        }
        float vEnv = smoothstep(0.0, 0.14, h) * (1.0 - smoothstep(0.52, 1.0, h));
        float lifeEnv = smoothstep(0.0, 0.12, uAge) * (1.0 - smoothstep(0.45, 1.0, uAge));
        float streaks = smoothstep(0.22 + uAge * 0.25, 0.82, tex + (1.0 - h) * 0.22);

        vec3 deepWater = mix(vec3(0.08, 0.42, 0.58), vec3(0.05, 0.18, 0.28), uNightBlend);
        vec3 foam = mix(vec3(0.95, 0.99, 1.02), vec3(0.48, 0.78, 0.88), uNightBlend);
        vec3 col = mix(deepWater, foam, clamp(h * 0.55 + tex * 0.55, 0.0, 1.0));
        // Warm blast light catching lower spray column early
        col += vec3(1.1, 0.52, 0.16) * (1.0 - h) * max(0.0, 1.0 - uAge * 2.2) * 0.55;

        float a = soft * vEnv * streaks * lifeEnv * 0.84;
        if (a < 0.01) discard;
        gl_FragColor = vec4(col, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

function makeShockRingMaterial(shared: BlastSharedUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'MissileBlastShockRing',
    uniforms: {
      uAge: { value: 0 },
      uWorldTime: shared.uWorldTime,
      uNightBlend: shared.uNightBlend,
    },
    vertexShader: /* glsl */ `
      uniform float uWorldTime;
      varying vec2 vLocalXZ;
      ${WAVES_GLSL}
      void main() {
        vLocalXZ = position.xz;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        wp.y = waveHeight(wp.xz, uWorldTime) + 0.24;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uAge;
      uniform float uNightBlend;
      varying vec2 vLocalXZ;
      void main() {
        float r = length(vLocalXZ);
        float fw = max(fwidth(r), 0.012);
        float front = smoothstep(0.98 - fw, 0.88, r) * smoothstep(0.50, 0.72, r);
        float shock = pow(front, 1.4);
        if (shock < 0.015) discard;
        vec3 col = mix(vec3(1.15, 0.86, 0.42), vec3(0.42, 0.96, 1.05), clamp((1.0 - r) * 1.4, 0.0, 1.0));
        col *= mix(1.0, 1.25, uNightBlend);
        float alpha = shock * (1.0 - smoothstep(0.25, 0.92, uAge)) * 0.9;
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

class Blast {
  readonly group: THREE.Group;
  private readonly fireball: THREE.Mesh;
  private readonly fireballMat: THREE.ShaderMaterial;
  private readonly geyser: THREE.Mesh;
  private readonly geyserMat: THREE.ShaderMaterial;
  private readonly ring: THREE.Mesh;
  private readonly ringMat: THREE.ShaderMaterial;
  private readonly embers: THREE.InstancedMesh;
  private readonly emberDirs: { vx: number; vy: number; vz: number }[] = [];
  private readonly dummy = new THREE.Object3D();

  /** Module-internal: the pool steals the oldest active slot on overflow. */
  age = Number.POSITIVE_INFINITY;

  constructor(shared: BlastSharedUniforms) {
    this.group = new THREE.Group();
    this.group.visible = false;
    this.group.userData.noInk = true;
    this.group.userData.noOutline = true;

    this.fireballMat = makeFireballMaterial(shared);
    this.fireball = new THREE.Mesh(fireballGeo, this.fireballMat);

    this.geyserMat = makeGeyserMaterial(shared);
    this.geyser = new THREE.Mesh(geyserGeo, this.geyserMat);
    this.geyser.renderOrder = 4;

    this.ringMat = makeShockRingMaterial(shared);
    this.ring = new THREE.Mesh(shockRingGeo, this.ringMat);
    this.ring.renderOrder = 5;

    const emberMat = new THREE.MeshBasicMaterial({
      color: PALETTE.sunFlare,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.embers = new THREE.InstancedMesh(emberBaseGeo, emberMat, EMBER_COUNT);
    this.embers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < EMBER_COUNT; i++) {
      const a = (i / EMBER_COUNT) * Math.PI * 2 + (i % 3) * 0.35;
      const spd = 9.0 + (i % 4) * 3.5;
      this.emberDirs.push({
        vx: Math.cos(a) * spd,
        vy: 14.0 + (i % 5) * 4.2,
        vz: Math.sin(a) * spd,
      });
    }

    this.group.add(this.geyser, this.fireball, this.ring, this.embers);
  }

  spawn(x: number, y: number, z: number): void {
    this.age = 0;
    this.group.position.set(x, y, z);
    this.group.visible = true;
    this.update(0);
  }

  update(dt: number): void {
    if (!this.group.visible) return;
    this.age += dt;
    const k = this.age / BLAST_DURATION;
    if (k >= 1) {
      this.group.visible = false;
      return;
    }

    this.fireballMat.uniforms.uAge.value = k;
    this.fireball.scale.setScalar(1.35 + Math.pow(k, 0.55) * 4.1);
    this.fireball.position.y = 1.2 + k * 4.5;

    this.geyserMat.uniforms.uAge.value = k;
    const gHeight = 2.6 + Math.sin(Math.min(1, k * 1.45) * Math.PI * 0.5) * 14.0;
    const gRadius = 0.90 + k * 1.55;
    this.geyser.scale.set(gRadius, gHeight, gRadius);

    this.ringMat.uniforms.uAge.value = k;
    const ringRadius = 2.2 + Math.pow(k, 0.65) * 20.0;
    this.ring.scale.set(ringRadius, 1, ringRadius);

    const emberOpacity = Math.max(0, 1 - k * 1.15);
    (this.embers.material as THREE.MeshBasicMaterial).opacity = emberOpacity;
    const gravity = 24.0;
    for (let i = 0; i < EMBER_COUNT; i++) {
      const d = this.emberDirs[i];
      const t = this.age;
      this.dummy.position.set(d.vx * t, Math.max(0.1, d.vy * t - 0.5 * gravity * t * t), d.vz * t);
      this.dummy.rotation.set(0, Math.atan2(d.vx, d.vz), k * 4.0);
      const s = 1.0 - k * 0.7;
      this.dummy.scale.set(s, s * (1.2 - k * 0.5), s);
      this.dummy.updateMatrix();
      this.embers.setMatrixAt(i, this.dummy.matrix);
    }
    this.embers.instanceMatrix.needsUpdate = true;
  }
}

export class MissileBlastPool {
  readonly object: THREE.Group;
  private readonly blasts: Blast[] = [];
  private readonly shared: BlastSharedUniforms;

  constructor() {
    this.object = new THREE.Group();
    this.object.name = 'missile-blast-pool';
    const fallbackTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 128]), 1, 1, THREE.RGBAFormat);
    fallbackTex.needsUpdate = true;
    this.shared = {
      uWorldTime: { value: 0 },
      uNightBlend: { value: 0 },
      uTN: { value: fallbackTex },
      uHasField: { value: 0 },
    };

    for (let i = 0; i < POOL_SIZE; i++) {
      const blast = new Blast(this.shared);
      this.blasts.push(blast);
      this.object.add(blast.group);
    }
  }

  setOceanField(field: OceanField): void {
    this.shared.uTN.value = field.textures.tN;
    this.shared.uHasField.value = 1;
  }

  setTimeOfDay(nightBlend: number): void {
    this.shared.uNightBlend.value = THREE.MathUtils.clamp(nightBlend, 0, 1);
  }

  /** Upload every blast material before the first race, not on the first explosion. */
  warmup(renderer: THREE.WebGLRenderer): void {
    const scene = new THREE.Scene();
    const preview = this.object.clone(true);
    preview.traverse((child) => { child.visible = true; child.frustumCulled = false; });
    scene.add(preview);
    const target = new THREE.WebGLRenderTarget(32, 32);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 6, 16);
    camera.lookAt(0, 0, 0);
    const previous = renderer.getRenderTarget();
    try {
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
    } finally {
      renderer.setRenderTarget(previous);
      target.dispose();
    }
  }

  /** Oldest-free slot wins; overlapping launches are bounded by the pool size. */
  spawn(x: number, y: number, z: number): void {
    let target = this.blasts[0];
    for (const blast of this.blasts) {
      if (!blast.group.visible) {
        target = blast;
        break;
      }
      if (blast.age > target.age) target = blast;
    }
    target.spawn(x, y, z);
  }

  update(dt: number, worldTime?: number): void {
    if (worldTime !== undefined) this.shared.uWorldTime.value = worldTime;
    else this.shared.uWorldTime.value += dt;
    for (const blast of this.blasts) blast.update(dt);
  }

  /** Harness-only lifecycle probe; production only spawns on real near-misses. */
  debugState(): { active: number } {
    let active = 0;
    for (const blast of this.blasts) if (blast.group.visible) active++;
    return { active };
  }
}

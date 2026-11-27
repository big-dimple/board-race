/**
 * sky.ts — Linear HDR marine sky dome powered by SKY_SHARED_GLSL and OceanField tN.
 *
 * Shares evalMarineSky() with OceanField's prefiltered tSky reflection map so the
 * sky dome and water reflections match seamlessly across day ("金辉海风") and night.
 * Supports seamless day/night transition via setTimeOfDay(tod, blend).
 * All per-frame state is preallocated — update() allocates nothing.
 */
import * as THREE from 'three';
import { NIGHT_PALETTE } from '../core/nightPalette';
import type { TimeOfDay } from '../core/timeOfDay';
import { VISIBLE_SUN_DIR } from './toonMaterial';
import { SKY_SHARED_GLSL, type OceanField } from '../water/oceanField';

const SKY_RADIUS = 4500;
const VISIBLE_MOON_DIR = new THREE.Vector3(
  NIGHT_PALETTE.moonDir[0],
  NIGHT_PALETTE.moonDir[1],
  NIGHT_PALETTE.moonDir[2],
).normalize();

const skyVertexShader = /* glsl */ `
varying vec3 vDir;

void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const skyFragmentShader = /* glsl */ `
uniform sampler2D uTN;
uniform float uHasField;
uniform vec3 uSunVisualDir;
uniform vec3 uMoonVisualDir;
uniform float uNightBlend;
uniform float uOpeningArt;
uniform float uTime;

varying vec3 vDir;

${SKY_SHARED_GLSL}

void main() {
  vec3 dir = normalize(vDir);
  vec3 col = evalMarineSkyCore(
    dir,
    uSunVisualDir,
    uMoonVisualDir,
    uNightBlend,
    uOpeningArt,
    uTime,
    uTN,
    uHasField
  );
  gl_FragColor = vec4(col, 1.0);
}
`;

export class Sky {
  readonly object: THREE.Object3D;

  private readonly skyUniforms: { [uniform: string]: THREE.IUniform };
  private readonly fallbackTex: THREE.DataTexture;

  constructor() {
    const group = new THREE.Group();
    group.name = 'sky';
    this.object = group;

    this.fallbackTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 128]), 1, 1, THREE.RGBAFormat);
    this.fallbackTex.needsUpdate = true;

    this.skyUniforms = {
      uTN: { value: this.fallbackTex },
      uHasField: { value: 0 },
      uSunVisualDir: { value: VISIBLE_SUN_DIR },
      uMoonVisualDir: { value: VISIBLE_MOON_DIR },
      uNightBlend: { value: 0 },
      uOpeningArt: { value: 0 },
      uTime: { value: 0 },
    };

    const skyMat = new THREE.ShaderMaterial({
      name: 'CelSky',
      uniforms: this.skyUniforms,
      vertexShader: skyVertexShader,
      fragmentShader: skyFragmentShader,
      side: THREE.BackSide,
      depthWrite: false,
      toneMapped: false,
    });

    const dome = new THREE.Mesh(new THREE.SphereGeometry(SKY_RADIUS, 32, 16), skyMat);
    dome.frustumCulled = false;
    dome.renderOrder = -1000;
    group.add(dome);

    this.update(0, new THREE.Vector3());
  }

  attachOceanField(field: OceanField): void {
    this.skyUniforms.uTN.value = field.textures.tN;
    this.skyUniforms.uHasField.value = 1;
  }

  /** Follow the camera and advance sky time. Allocates nothing. */
  update(t: number, camPos: THREE.Vector3): void {
    this.object.position.copy(camPos);
    this.skyUniforms.uTime.value = t;
  }

  setTimeOfDay(tod: TimeOfDay, blend?: number): void {
    const b = blend !== undefined ? blend : tod === 'night' ? 1.0 : 0.0;
    this.skyUniforms.uNightBlend.value = Math.max(0, Math.min(1, b));
  }

  setOpeningIntensity(value: number): void {
    this.skyUniforms.uOpeningArt.value = Math.max(0, Math.min(1, value));
  }
}

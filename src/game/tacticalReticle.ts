import * as THREE from 'three';

export interface TacticalReticleUpdate {
  targetPos: THREE.Vector3;
  targetQuat: THREE.Quaternion;
  distance: number;
  timeRemaining: number;
  isEvadeWindow: boolean;
  isPlayer: boolean;
  state: 'approaching' | 'deflected' | 'hit' | 'idle';
  elapsed: number;
}

const RETICLE_VERT = /* glsl */ `
  varying vec2 vLocal;
  void main() {
    vLocal = position.xz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const OUTER_RING_FRAG = /* glsl */ `
  uniform float uElapsed;
  uniform float uEvade;
  uniform float uDeflected;
  uniform vec3 uPrimary;
  uniform vec3 uSecondary;
  varying vec2 vLocal;

  void main() {
    float r = length(vLocal);
    float ang = atan(vLocal.y, vLocal.x);
    float fw = max(fwidth(r), 0.008);

    // 4 segmented outer arcs + crisp concentric range band + micro ticks
    float sector = abs(fract(ang / 1.5707963) - 0.5) * 2.0;
    float arcGap = smoothstep(0.08, 0.16, sector);

    float ringOuter = smoothstep(3.26 - fw, 3.20, r) * smoothstep(2.96, 3.02 + fw, r);
    float ringInner = smoothstep(2.58 - fw, 2.52, r) * smoothstep(2.40, 2.46 + fw, r);

    // 36 tactical azimuth ticks between outer and inner ring
    float tickWave = abs(fract(ang * 36.0 / 6.2831853) - 0.5) * 2.0;
    float ticks = smoothstep(0.32, 0.56, tickWave) * smoothstep(2.60, 2.66, r) * (1.0 - smoothstep(2.92, 2.98, r));

    // Rotating Doppler sweep wedge
    float sweepAng = mod(ang - uElapsed * mix(2.6, 5.2, uEvade), 6.2831853);
    float sweep = exp(-sweepAng * 1.35) * smoothstep(2.15, 2.30, r) * (1.0 - smoothstep(3.22, 3.30, r)) * 0.55;

    float mask = max(max(ringOuter * arcGap, ringInner), ticks * 0.75) + sweep;
    if (mask < 0.015) discard;

    float alertPulse = uDeflected > 0.5 ? 1.0 : (0.82 + 0.28 * sin(uElapsed * mix(8.0, 24.0, uEvade)));
    vec3 col = mix(uPrimary, uSecondary, ticks * 0.65 + sweep * 0.45) * alertPulse * 1.45;
    gl_FragColor = vec4(col * 1.15, clamp(mask * 0.98, 0.0, 1.0));
  }
`;

const INNER_IRIS_FRAG = /* glsl */ `
  uniform float uElapsed;
  uniform float uEvade;
  uniform float uDeflected;
  uniform vec3 uPrimary;
  uniform vec3 uSecondary;
  varying vec2 vLocal;

  void main() {
    float r = length(vLocal);
    float ang = atan(vLocal.y, vLocal.x);
    float fw = max(fwidth(r), 0.008);

    // Octagonal diamond crosshair & converging reticle teeth
    float oct = r * (0.92 + 0.08 * cos(ang * 4.0));
    float diamondBand = smoothstep(1.76 - fw, 1.70, oct) * smoothstep(1.52, 1.58 + fw, oct);

    // 4 directional converging chevrons
    float quad = abs(fract(ang / 1.5707963 + 0.5) - 0.5);
    float chev = smoothstep(0.14, 0.04, quad) * smoothstep(1.08, 1.14, r) * (1.0 - smoothstep(1.52, 1.58, r));

    float innerTick = smoothstep(1.16 - fw, 1.12, r) * smoothstep(1.04, 1.08 + fw, r) * 0.65;

    float mask = max(max(diamondBand, chev * 0.95), innerTick);
    if (mask < 0.015) discard;

    float pulse = 0.85 + 0.25 * sin(uElapsed * mix(10.0, 26.0, uEvade));
    vec3 col = mix(uSecondary, uPrimary, chev * 0.5 + uDeflected * 0.4) * pulse * 1.55;
    gl_FragColor = vec4(col * 1.15, clamp(mask * 0.98, 0.0, 1.0));
  }
`;

/**
 * Procedural Holographic Tactical Lock-On Reticle.
 * Uses fwidth() anti-aliased GLSL shader rings & converging orbital lock beacon
 * with zero `.map` canvas textures in solo mode (`lightweight = true`).
 */
export class TacticalReticle {
  readonly object: THREE.Group;
  private readonly outerRing: THREE.Mesh;
  private readonly innerIris: THREE.Mesh;
  private readonly beacon: THREE.Mesh;
  private readonly filaments: THREE.LineSegments | null = null;

  private readonly outerMat: THREE.ShaderMaterial;
  private readonly innerMat: THREE.ShaderMaterial;
  private readonly beaconMat: THREE.ShaderMaterial;

  private readonly badgeMesh!: THREE.Mesh;
  private readonly badgeCanvas!: HTMLCanvasElement;
  private readonly badgeCtx!: CanvasRenderingContext2D;
  private readonly badgeTexture!: THREE.CanvasTexture;
  private lastBadgeText = '';

  private readonly primaryCol = new THREE.Color(0xff2244);
  private readonly secondaryCol = new THREE.Color(0xffcc22);

  constructor(private readonly lightweight = false) {
    this.object = new THREE.Group();
    this.object.visible = false;
    this.object.name = lightweight ? 'solo-lock-light' : 'duo-lock';
    this.object.userData.noInk = true;
    this.object.userData.noOutline = true;

    const uPrimary = { value: this.primaryCol };
    const uSecondary = { value: this.secondaryCol };
    const uElapsed = { value: 0 };
    const uEvade = { value: 0 };
    const uDeflected = { value: 0 };

    // 1. children[0] — Rotating Outer Azimuth Ring (kept rotating on Y for harness contract, 0 .map)
    const outerGeo = new THREE.RingGeometry(2.1, 3.35, 64, 1);
    outerGeo.rotateX(-Math.PI / 2);
    this.outerMat = new THREE.ShaderMaterial({
      name: 'ReticleOuterShader',
      uniforms: { uElapsed, uEvade, uDeflected, uPrimary, uSecondary },
      vertexShader: RETICLE_VERT,
      fragmentShader: OUTER_RING_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.outerRing = new THREE.Mesh(outerGeo, this.outerMat);
    this.outerRing.renderOrder = 5;
    this.object.add(this.outerRing);

    // 2. children[1] — Counter-Rotating Inner Octagonal Iris
    const innerGeo = new THREE.RingGeometry(0.98, 1.92, 48, 1);
    innerGeo.rotateX(-Math.PI / 2);
    this.innerMat = new THREE.ShaderMaterial({
      name: 'ReticleInnerShader',
      uniforms: { uElapsed, uEvade, uDeflected, uPrimary, uSecondary },
      vertexShader: RETICLE_VERT,
      fragmentShader: INNER_IRIS_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.innerIris = new THREE.Mesh(innerGeo, this.innerMat);
    this.innerIris.renderOrder = 5;
    this.object.add(this.innerIris);

    // 3. Translucent Orbital Lock Column with rising holographic scanlines
    const beaconGeo = new THREE.CylinderGeometry(0.08, 0.36, 10.5, 16, 1, true);
    beaconGeo.translate(0, 5.25, 0);
    this.beaconMat = new THREE.ShaderMaterial({
      name: 'ReticleBeaconShader',
      uniforms: { uElapsed, uEvade, uDeflected, uPrimary, uSecondary },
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
        uniform float uElapsed;
        uniform float uEvade;
        uniform vec3 uPrimary;
        uniform vec3 uSecondary;
        varying vec2 vUv;
        varying vec3 vNormalV;
        varying vec3 vViewV;
        void main() {
          float vFade = smoothstep(0.0, 0.14, vUv.y) * (1.0 - smoothstep(0.32, 1.0, vUv.y));
          float scan = pow(0.5 + 0.5 * sin(vUv.y * 44.0 - uElapsed * mix(7.0, 18.0, uEvade)), 4.0);
          float colLine = smoothstep(0.92, 0.99, sin(vUv.x * 25.1327));
          float ndv = abs(dot(normalize(vNormalV), normalize(vViewV)));
          float wall = 0.35 + 0.65 * pow(1.0 - ndv, 1.8);
          vec3 col = mix(uPrimary, uSecondary, scan * 0.55 + colLine * 0.35);
          float alpha = vFade * wall * (0.08 + 0.22 * scan + 0.16 * colLine) * mix(0.65, 1.0, uEvade);
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(col * 1.4, alpha);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.beacon = new THREE.Mesh(beaconGeo, this.beaconMat);
    this.beacon.renderOrder = 4;
    this.object.add(this.beacon);

    if (lightweight) {
      this.filaments = null;
      return;
    }

    // 4. Duo Mode Floating Optical Glass Telemetry Badge (chamfered, zero emojis)
    this.badgeCanvas = document.createElement('canvas');
    this.badgeCanvas.width = 512;
    this.badgeCanvas.height = 148;
    const ctx = this.badgeCanvas.getContext('2d');
    if (!ctx) throw new Error('Failed to get 2d context for reticle badge');
    this.badgeCtx = ctx;
    this.badgeTexture = new THREE.CanvasTexture(this.badgeCanvas);
    this.badgeTexture.minFilter = THREE.LinearFilter;
    this.badgeTexture.magFilter = THREE.LinearFilter;

    const badgeMat = new THREE.MeshBasicMaterial({
      map: this.badgeTexture,
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    });
    const badgeGeo = new THREE.PlaneGeometry(3.6, 1.04);
    badgeGeo.translate(0, 2.75, 0);
    this.badgeMesh = new THREE.Mesh(badgeGeo, badgeMat);
    this.object.add(this.badgeMesh);
  }

  public setVisible(visible: boolean): void {
    this.object.visible = visible;
  }

  public update(info: TacticalReticleUpdate, camera: THREE.Camera): void {
    if (!this.object.visible) return;

    this.object.position.copy(info.targetPos);
    this.object.position.y += 0.42;
    if (!this.lightweight) this.object.quaternion.copy(info.targetQuat);
    if (!this.lightweight) this.badgeMesh.quaternion.copy(camera.quaternion);
    if (this.filaments) this.filaments.rotation.y = -info.elapsed * 2.6;

    const rotSpeed = info.isEvadeWindow ? 4.8 : 2.1;
    this.outerRing.rotation.y = info.elapsed * rotSpeed;
    this.innerIris.rotation.y = -info.elapsed * rotSpeed * 0.72;

    const pulseScale = info.isEvadeWindow
      ? 0.84 + 0.08 * Math.sin(info.elapsed * 20)
      : THREE.MathUtils.clamp(info.distance / 32, 0.86, 1.25);
    this.innerIris.scale.set(pulseScale, 1, pulseScale);

    const isDeflected = info.state === 'deflected';
    this.outerMat.uniforms.uElapsed.value = info.elapsed;
    this.outerMat.uniforms.uEvade.value = info.isEvadeWindow ? 1 : 0;
    this.outerMat.uniforms.uDeflected.value = isDeflected ? 1 : 0;

    if (isDeflected) {
      this.primaryCol.setHex(0x18ffa4);
      this.secondaryCol.setHex(0x55e7ff);
    } else if (info.isEvadeWindow) {
      const blink = Math.sin(info.elapsed * 22) > 0;
      this.primaryCol.setHex(blink ? 0xff1e42 : 0xffcc22);
      this.secondaryCol.setHex(blink ? 0xffcc22 : 0xff4568);
    } else {
      this.primaryCol.setHex(0xff284e);
      this.secondaryCol.setHex(0xffc942);
    }

    if (!this.lightweight) this.renderBadge(info);
  }

  private renderBadge(info: TacticalReticleUpdate): void {
    const key = `${info.isPlayer}-${info.isEvadeWindow}-${info.distance.toFixed(0)}-${info.state}-${Math.floor(info.elapsed * 6)}`;
    if (key === this.lastBadgeText) return;
    this.lastBadgeText = key;

    const ctx = this.badgeCtx;
    const w = this.badgeCanvas.width;
    const h = this.badgeCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const isDeflected = info.state === 'deflected';
    const isRedAlert = info.isEvadeWindow && !isDeflected;
    const accent = isDeflected ? '#2bffa4' : isRedAlert ? '#ff3860' : '#ffcf4a';

    // Chamfered obsidian tactical frame
    ctx.save();
    ctx.beginPath();
    const c = 14;
    ctx.moveTo(8 + c, 8);
    ctx.lineTo(w - 8, 8);
    ctx.lineTo(w - 8, h - 8 - c);
    ctx.lineTo(w - 8 - c, h - 8);
    ctx.lineTo(8, h - 8);
    ctx.lineTo(8, 8 + c);
    ctx.closePath();
    ctx.fillStyle = isDeflected ? 'rgba(6, 26, 22, 0.90)' : isRedAlert ? 'rgba(30, 6, 14, 0.92)' : 'rgba(8, 14, 28, 0.88)';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = accent;
    ctx.stroke();

    // Top luminous scanline bar
    ctx.fillStyle = accent;
    ctx.fillRect(28, 8, w - 56, 3);
    ctx.restore();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 22px Bahnschrift, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = accent;

    if (isDeflected) {
      ctx.fillText('DEFLECTED // 诱爆脱锁', w / 2, 42);
    } else if (info.isPlayer) {
      ctx.fillText(isRedAlert ? 'MISSILE LOCK-ON // 极度危险' : 'MISSILE TRACKING // 飞弹追踪', w / 2, 42);
    } else {
      ctx.fillText('TARGET ACQUIRED // 敌舰锁定', w / 2, 42);
    }

    ctx.font = '900 30px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
    ctx.fillStyle = '#f4feff';
    if (isDeflected) {
      ctx.fillText('涡轮冲刺已激活', w / 2, 96);
    } else if (info.isPlayer) {
      ctx.fillStyle = isRedAlert ? '#ffe055' : '#f4feff';
      ctx.fillText(
        isRedAlert ? `${info.distance.toFixed(1)}M · 立即漂移诱爆` : `${info.distance.toFixed(1)}M · 准备入弯`,
        w / 2,
        96,
      );
    } else {
      ctx.fillStyle = '#ff9cb0';
      ctx.fillText(`借刀引爆 [${info.distance.toFixed(1)}M]`, w / 2, 96);
    }

    this.badgeTexture.needsUpdate = true;
  }
}

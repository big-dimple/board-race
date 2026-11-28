/**
 * helmet.ts — six 11-ring wind-tunnel sculpted racing helmets + flush panoramic iridium visors.
 */
import * as THREE from 'three';
import { createRiderHelmetShellMaterial, createRiderVisorMaterial } from './riderMaterial';

export type HelmetStyle = 'round' | 'tailwing' | 'brim' | 'angular' | 'aerotail' | 'twinfin';

export interface HelmetLook {
  driverId: string;
}

export interface Helmet {
  object: THREE.Group;
  shell: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  visor: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  driverId: string;
  style: HelmetStyle;
  detailed: boolean;
}

const HELMET_STYLES: Record<string, HelmetStyle> = {
  axle: 'round',
  tide: 'tailwing',
  sol: 'brim',
  reef: 'angular',
  kai: 'aerotail',
  jinx: 'twinfin',
};

function helmetStyleFor(driverId: string): HelmetStyle {
  return HELMET_STYLES[driverId] ?? 'round';
}

class HelmetAssembler {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];
  private readonly surfaces: number[] = [];
  private readonly liveries: number[] = [];
  private readonly uvs: number[] = [];
  private readonly indices: number[] = [];

  private readonly _local = new THREE.Vector3();
  private readonly _normal = new THREE.Vector3();
  private readonly _normalMatrix = new THREE.Matrix3();
  private readonly teamColor: THREE.Color;

  constructor(teamHex: number) {
    this.teamColor = new THREE.Color().setHex(teamHex, THREE.NoColorSpace);
  }

  appendGeometry(
    geometry: THREE.BufferGeometry,
    localMatrix: THREE.Matrix4,
    liveryFn: (point: THREE.Vector3) => readonly [u: number, v: number, zone: number, variant: number, ao: number],
    overrideColor?: THREE.Color,
  ): void {
    const pos = geometry.getAttribute('position');
    if (geometry.getAttribute('normal') === undefined) geometry.computeVertexNormals();
    const nrm = geometry.getAttribute('normal');
    const index = geometry.getIndex();
    this._normalMatrix.getNormalMatrix(localMatrix);
    const base = this.positions.length / 3;
    const col = overrideColor ?? this.teamColor;

    for (let i = 0; i < pos.count; i++) {
      this._local.fromBufferAttribute(pos, i).applyMatrix4(localMatrix);
      this._normal.fromBufferAttribute(nrm, i).applyMatrix3(this._normalMatrix).normalize();
      this.positions.push(this._local.x, this._local.y, this._local.z);
      this.normals.push(this._normal.x, this._normal.y, this._normal.z);
      this.colors.push(col.r, col.g, col.b);

      const liv = liveryFn(this._local);
      this.surfaces.push(0.20, 0.08, 0.90, liv[4]);
      this.liveries.push(liv[0], liv[1], liv[2], liv[3]);

      const u = 0.5 + Math.atan2(this._local.x, this._local.z) / (Math.PI * 2);
      this.uvs.push(u - Math.floor(u), THREE.MathUtils.clamp((this._local.y + 0.04) / 0.30, 0, 1));
    }
    if (index) {
      for (let i = 0; i < index.count; i++) this.indices.push(base + index.getX(i));
    } else {
      for (let i = 0; i < pos.count; i++) this.indices.push(base + i);
    }
    geometry.dispose();
  }

  finish(name: string): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('aOutlineNormal', new THREE.Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.setAttribute('aSurface', new THREE.Float32BufferAttribute(this.surfaces, 4));
    geometry.setAttribute('aLivery', new THREE.Float32BufferAttribute(this.liveries, 4));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    geometry.setIndex(this.indices);
    geometry.computeBoundingSphere();
    geometry.name = name;
    return geometry;
  }
}

interface LoftRing {
  y: number;
  z: number;
  hw: number;
  hd: number;
  chinPush?: number;
}

function helmetLoft(rings: readonly LoftRing[], sides: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let ring = 0; ring < rings.length; ring++) {
    const { y, z, hw, hd, chinPush = 0 } = rings[ring];
    const ringFrac = ring / Math.max(1, rings.length - 1);
    for (let side = 0; side <= sides; side++) {
      const theta = (side / sides) * Math.PI * 2;
      const frontWeight = Math.pow(Math.max(0, Math.cos(theta)), 2.2);
      const jawSlope = -0.014 * Math.cos(theta) * Math.pow(1 - ringFrac, 1.6);
      positions.push(
        Math.sin(theta) * hw,
        y + jawSlope,
        z + Math.cos(theta) * hd + frontWeight * chinPush,
      );
    }
  }
  for (let ring = 0; ring < rings.length - 1; ring++) {
    for (let side = 0; side < sides; side++) {
      const a = ring * (sides + 1) + side;
      const b = a + 1;
      const c = a + sides + 1;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  const top = rings[rings.length - 1];
  const topCenter = positions.length / 3;
  positions.push(0, top.y + 0.008, top.z);
  const topBase = (rings.length - 1) * (sides + 1);
  for (let side = 0; side < sides; side++) indices.push(topCenter, topBase + side, topBase + side + 1);

  const bottom = rings[0];
  const bottomCenter = positions.length / 3;
  positions.push(0, bottom.y - 0.003, bottom.z);
  for (let side = 0; side < sides; side++) indices.push(bottomCenter, side + 1, side);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function sculptedWingLoft(
  sections: readonly { center: readonly [number, number, number]; rx: number; ry: number; rotX?: number; rotY?: number; rotZ?: number }[],
  sides: number,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const v = new THREE.Vector3();

  for (let r = 0; r < sections.length; r++) {
    const s = sections[r];
    e.set(s.rotX ?? 0, s.rotY ?? 0, s.rotZ ?? 0);
    q.setFromEuler(e);
    m.compose(new THREE.Vector3(s.center[0], s.center[1], s.center[2]), q, new THREE.Vector3(1, 1, 1));
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      const c = Math.cos(a);
      const sharp = c < 0 ? 1.0 - 0.35 * (-c) : 1.0;
      v.set(Math.sin(a) * s.rx * sharp, Math.cos(a) * s.ry, 0).applyMatrix4(m);
      positions.push(v.x, v.y, v.z);
    }
  }
  for (let r = 0; r < sections.length - 1; r++) {
    for (let k = 0; k < sides; k++) {
      const a = r * (sides + 1) + k;
      const b = a + 1;
      const c = a + sides + 1;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  const c0 = positions.length / 3;
  positions.push(sections[0].center[0], sections[0].center[1], sections[0].center[2]);
  for (let k = 0; k < sides; k++) indices.push(c0, k + 1, k);
  const c1 = positions.length / 3;
  const last = sections[sections.length - 1];
  positions.push(last.center[0], last.center[1], last.center[2]);
  const lastBase = (sections.length - 1) * (sides + 1);
  for (let k = 0; k < sides; k++) indices.push(c1, lastBase + k, lastBase + k + 1);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function arcBandLoft(rings: readonly LoftRing[], sides: number, span: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let ring = 0; ring < rings.length; ring++) {
    const { y, z, hw, hd, chinPush = 0 } = rings[ring];
    // Softly tuck temple edges and top/bottom lips flush into the eyeport gasket
    const vNorm = ring / (rings.length - 1);
    for (let side = 0; side <= sides; side++) {
      const uNorm = side / sides;
      const theta = -span * 0.5 + span * uNorm;
      const frontWeight = Math.pow(Math.max(0, Math.cos(theta)), 2.2);
      const edgeTuck = 1.0 - 0.015 * Math.pow(Math.abs(uNorm * 2 - 1), 3.0);
      const lipTuck = 1.0 - 0.012 * Math.pow(Math.abs(vNorm * 2 - 1), 3.0);
      const noseDip = ring === 0 ? -0.008 * Math.exp(-Math.pow(theta / 0.24, 2)) : 0;
      positions.push(
        Math.sin(theta) * hw * edgeTuck,
        y + noseDip,
        z + Math.cos(theta) * hd * lipTuck + frontWeight * chinPush,
      );
    }
  }
  for (let ring = 0; ring < rings.length - 1; ring++) {
    for (let side = 0; side < sides; side++) {
      const a = ring * (sides + 1) + side;
      const b = a + 1;
      const c = a + sides + 1;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  for (const end of [0, sides]) {
    const center = positions.length / 3;
    let cy = 0;
    let cz = 0;
    for (let ring = 0; ring < rings.length; ring++) {
      cy += positions[(ring * (sides + 1) + end) * 3 + 1];
      cz += positions[(ring * (sides + 1) + end) * 3 + 2];
    }
    positions.push(0, cy / rings.length, cz / rings.length);
    for (let ring = 0; ring < rings.length - 1; ring++) {
      const a = ring * (sides + 1) + end;
      const b = (ring + 1) * (sides + 1) + end;
      if (end === 0) indices.push(center, b, a);
      else indices.push(center, a, b);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

const VISOR_TINTS: Record<string, number> = {
  axle: 0x62b4ff,
  tide: 0x3ef0ff,
  sol: 0xffc64b,
  reef: 0xff6e54,
  kai: 0x4ef59f,
  jinx: 0xb985ff,
};

const RIM_Y = -0.044;
const APEX_Y = 0.230;

// Smooth 11-ring dome curve (eliminates polygonal side facets from the previous 6-ring profile)
function makeDomeRings(scaleHw: number, scaleHd: number, aftDrift: number, tallness: number): LoftRing[] {
  const specs = [
    { t: 0.00, hw: 0.112, hd: 0.122, chin: 0.022, z: -0.008 },
    { t: 0.12, hw: 0.124, hd: 0.130, chin: 0.026, z: -0.006 },
    { t: 0.26, hw: 0.132, hd: 0.136, chin: 0.022, z: -0.005 },
    { t: 0.42, hw: 0.137, hd: 0.138, chin: 0.012, z: -0.006 },
    { t: 0.56, hw: 0.135, hd: 0.136, chin: 0.006, z: -0.008 },
    { t: 0.68, hw: 0.129, hd: 0.130, chin: 0.002, z: -0.012 },
    { t: 0.78, hw: 0.118, hd: 0.120, chin: 0.000, z: -0.016 },
    { t: 0.87, hw: 0.102, hd: 0.106, chin: 0.000, z: -0.022 },
    { t: 0.94, hw: 0.080, hd: 0.086, chin: 0.000, z: -0.028 },
    { t: 0.985, hw: 0.048, hd: 0.056, chin: 0.000, z: -0.032 },
  ];
  return specs.map((s) => ({
    y: RIM_Y + s.t * (APEX_Y * tallness - RIM_Y),
    z: s.z - aftDrift * s.t,
    hw: s.hw * scaleHw,
    hd: s.hd * scaleHd,
    chinPush: s.chin,
  }));
}

const HELMET_SPECS: Record<HelmetStyle, LoftRing[]> = {
  round:    makeDomeRings(1.00, 1.00, 0.000, 1.00),
  tailwing: makeDomeRings(0.96, 1.01, 0.020, 0.98),
  brim:     makeDomeRings(1.01, 1.01, 0.004, 1.03),
  angular:  makeDomeRings(1.02, 0.98, 0.008, 0.98),
  aerotail: makeDomeRings(0.97, 1.01, 0.036, 0.94),
  twinfin:  makeDomeRings(1.00, 1.00, 0.006, 0.99),
};

const geometryCache = new Map<string, { shell: THREE.BufferGeometry; visor: THREE.BufferGeometry }>();

function buildHelmetGeometry(style: HelmetStyle, driverId: string, color: number, detailed: boolean): { shell: THREE.BufferGeometry; visor: THREE.BufferGeometry } {
  const key = `${style}|${driverId}|${color.toString(16)}|${detailed ? 'hi' : 'lo'}`;
  const cached = geometryCache.get(key);
  if (cached) return cached;

  const rings = HELMET_SPECS[style];
  const sides = detailed ? 24 : 14;
  const wingSides = detailed ? 14 : 10;
  const yMax = rings[rings.length - 1].y + 0.008;

  const out = new HelmetAssembler(color);

  out.appendGeometry(helmetLoft(rings, sides), new THREE.Matrix4(), (point) => {
    const theta = Math.abs(Math.atan2(point.x, point.z)); // 0 = face, PI = nape
    const v = THREE.MathUtils.clamp((point.y - RIM_Y) / Math.max(1e-6, yMax - RIM_Y), 0, 1);
    const ao = point.y < -0.01 ? 0.72 : 0.96;
    return [theta, v, 3, 0, ao];
  });

  // Brushed titanium visor temple pivot pods
  for (const sgn of [-1, 1]) {
    out.appendGeometry(
      new THREE.CylinderGeometry(0.020, 0.022, 0.010, detailed ? 14 : 8),
      new THREE.Matrix4().compose(
        new THREE.Vector3(0.130 * sgn, 0.062, 0.020),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, Math.PI * 0.5)),
        new THREE.Vector3(1, 1, 1),
      ),
      () => [0, 0.5, 3, 2, 0.94],
    );
  }

  const addWing = (
    sections: readonly { center: readonly [number, number, number]; rx: number; ry: number; rotX?: number; rotY?: number; rotZ?: number }[],
    variant = 1,
  ) => out.appendGeometry(
    sculptedWingLoft(sections, wingSides),
    new THREE.Matrix4(),
    (point) => {
      const theta = Math.abs(Math.atan2(point.x, point.z));
      const v = THREE.MathUtils.clamp((point.y - RIM_Y) / Math.max(1e-6, yMax - RIM_Y), 0, 1);
      return [theta, v, 3, variant, 0.94];
    },
  );

  switch (style) {
    case 'round':
      addWing([
        { center: [0, 0.208, 0.024], rx: 0.028, ry: 0.012, rotX: 0.35 },
        { center: [0, 0.228, -0.036], rx: 0.034, ry: 0.014, rotX: 0.05 },
        { center: [0, 0.206, -0.106], rx: 0.022, ry: 0.009, rotX: -0.35 },
      ], 1);
      break;
    case 'tailwing':
      for (const sgn of [-1, 1]) {
        addWing([
          { center: [0.040 * sgn, 0.160, -0.092], rx: 0.015, ry: 0.022, rotY: 0.24 * sgn },
          { center: [0.054 * sgn, 0.146, -0.144], rx: 0.017, ry: 0.030, rotY: 0.30 * sgn },
          { center: [0.062 * sgn, 0.120, -0.190], rx: 0.008, ry: 0.018, rotY: 0.32 * sgn },
        ], 1);
      }
      break;
    case 'brim':
      // Sleek tucked MX brow peak flush with brow curve + rear ducktail
      addWing([
        { center: [-0.096, 0.122, 0.082], rx: 0.012, ry: 0.007, rotY: 0.55, rotZ: -0.22 },
        { center: [0, 0.140, 0.158], rx: 0.058, ry: 0.011, rotX: 0.20 },
        { center: [0.096, 0.122, 0.082], rx: 0.012, ry: 0.007, rotY: -0.55, rotZ: 0.22 },
      ], 1);
      addWing([
        { center: [-0.060, 0.094, -0.132], rx: 0.018, ry: 0.011 },
        { center: [0, 0.114, -0.164], rx: 0.048, ry: 0.016, rotX: -0.35 },
        { center: [0.060, 0.094, -0.132], rx: 0.018, ry: 0.011 },
      ], 1);
      break;
    case 'angular':
      addWing([
        { center: [0, 0.194, 0.032], rx: 0.016, ry: 0.022 },
        { center: [0, 0.214, -0.034], rx: 0.022, ry: 0.030 },
        { center: [0, 0.180, -0.118], rx: 0.013, ry: 0.020 },
      ], 1);
      for (const sgn of [-1, 1]) {
        addWing([
          { center: [0.106 * sgn, 0.126, 0.004], rx: 0.012, ry: 0.018 },
          { center: [0.118 * sgn, 0.138, -0.068], rx: 0.014, ry: 0.022 },
          { center: [0.100 * sgn, 0.142, -0.116], rx: 0.007, ry: 0.013 },
        ], 2);
      }
      break;
    case 'aerotail':
      addWing([
        { center: [0, 0.186, 0.010], rx: 0.022, ry: 0.022 },
        { center: [0, 0.192, -0.062], rx: 0.026, ry: 0.030 },
        { center: [0, 0.162, -0.140], rx: 0.020, ry: 0.026 },
        { center: [0, 0.122, -0.196], rx: 0.008, ry: 0.015 },
      ], 1);
      break;
    case 'twinfin':
      addWing([
        { center: [0.100, 0.122, 0.012], rx: 0.012, ry: 0.020 },
        { center: [0.120, 0.148, -0.048], rx: 0.015, ry: 0.034 },
        { center: [0.112, 0.170, -0.104], rx: 0.007, ry: 0.020 },
      ], 1);
      addWing([
        { center: [-0.098, 0.114, 0.008], rx: 0.010, ry: 0.016 },
        { center: [-0.112, 0.124, -0.044], rx: 0.012, ry: 0.022 },
        { center: [-0.102, 0.132, -0.088], rx: 0.006, ry: 0.013 },
      ], 1);
      break;
  }

  const shell = out.finish(`helmet-shell-${style}`);

  // Flush wrap-around panoramic iridium visor
  const tint = new THREE.Color(VISOR_TINTS[driverId] ?? 0x62b4ff);
  const dark = new THREE.Color().setHex(0x16223c, THREE.NoColorSpace);
  const profileAtY = (y: number): LoftRing => {
    let a = rings[0];
    let b = rings[rings.length - 1];
    for (let i = 0; i < rings.length - 1; i++) {
      if (y >= rings[i].y && y <= rings[i + 1].y) {
        a = rings[i];
        b = rings[i + 1];
        break;
      }
    }
    if (y <= a.y) return a;
    if (y >= b.y) return b;
    const t = (y - a.y) / Math.max(1e-6, b.y - a.y);
    return {
      y,
      z: a.z + (b.z - a.z) * t,
      hw: a.hw + (b.hw - a.hw) * t,
      hd: a.hd + (b.hd - a.hd) * t,
      chinPush: (a.chinPush ?? 0) + ((b.chinPush ?? 0) - (a.chinPush ?? 0)) * t,
    };
  };
  const VISOR_Y0 = 0.014;
  const VISOR_Y1 = 0.118;
  const INFLATE = 1.022;
  const visorRings: LoftRing[] = [profileAtY(VISOR_Y0)];
  for (const ring of rings) {
    if (ring.y > VISOR_Y0 && ring.y < VISOR_Y1) visorRings.push({ ...ring });
  }
  visorRings.push(profileAtY(VISOR_Y1));
  const inflated: LoftRing[] = visorRings.map((ring) => ({
    y: ring.y,
    z: ring.z,
    hw: ring.hw * INFLATE,
    hd: ring.hd * INFLATE,
    chinPush: (ring.chinPush ?? 0) * INFLATE,
  }));
  const visorSides = Math.max(20, sides);
  const visorOut = new HelmetAssembler(color);
  visorOut.appendGeometry(
    arcBandLoft(inflated, visorSides, 1.88),
    new THREE.Matrix4(),
    (point) => {
      const t = THREE.MathUtils.clamp((point.y - VISOR_Y0) / (VISOR_Y1 - VISOR_Y0), 0, 1);
      return [0, t, 3, 0, 0.98];
    },
    dark.clone().lerp(tint, 0.65),
  );
  const visor = visorOut.finish(`helmet-visor-${style}`);

  const built = { shell, visor };
  geometryCache.set(key, built);
  return built;
}

export function buildHelmet(
  head: THREE.Bone,
  look: HelmetLook,
  color: number,
  detailed: boolean,
): Helmet {
  const style = helmetStyleFor(look.driverId);
  const { shell, visor } = buildHelmetGeometry(style, look.driverId, color, detailed);

  const object = new THREE.Group();
  object.name = `rider-helmet-${look.driverId}`;
  head.add(object);

  const shellMesh = new THREE.Mesh(shell, createRiderHelmetShellMaterial());
  shellMesh.name = 'rider-helmet-shell';
  shellMesh.userData.assetClass = 'rigid-helmet-shell';
  // Keep helmet ON LAYER_INK so PrePass depth/normal occludes boat wings behind helmet cleanly!
  shellMesh.frustumCulled = false;
  object.add(shellMesh);

  const visorMesh = new THREE.Mesh(visor, createRiderVisorMaterial());
  visorMesh.name = 'rider-helmet-visor';
  visorMesh.userData.assetClass = 'rigid-helmet-visor';
  visorMesh.frustumCulled = false;
  object.add(visorMesh);

  return { object, shell: shellMesh, visor: visorMesh, driverId: look.driverId, style, detailed };
}

export function disposeHelmet(helmet: Helmet): void {
  helmet.object.removeFromParent();
}

export function helmetDebugInfo(helmet: Helmet | null): {
  driverId: string;
  style: string;
  rigid: boolean;
  shellVertices: number;
  visorVertices: number;
  shellId: string;
  visible: boolean;
} {
  if (!helmet) {
    return { driverId: '', style: '', rigid: false, shellVertices: 0, visorVertices: 0, shellId: '', visible: false };
  }
  const skinned = (helmet.shell as unknown as { isSkinnedMesh?: boolean }).isSkinnedMesh === true;
  return {
    driverId: helmet.driverId,
    style: helmet.style,
    rigid: !skinned && helmet.shell.parent === helmet.object && helmet.object.parent?.type === 'Bone',
    shellVertices: helmet.shell.geometry.getAttribute('position').count,
    visorVertices: helmet.visor.geometry.getAttribute('position').count,
    shellId: helmet.shell.geometry.uuid,
    visible: helmet.shell.visible && helmet.object.visible,
  };
}

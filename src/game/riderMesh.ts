/**
 * riderMesh.ts — Continuous anatomical sculpted MotoGP/hydro-racing athlete mesh.
 */
import * as THREE from 'three';
import { PALETTE } from '../core/palette';
import { markInk } from '../contracts';
import { addOutline } from '../cel/outline';
import { createRiderSuitMaterial } from './riderMaterial';
import { buildHelmet, disposeHelmet, type Helmet } from './helmet';

export interface RiderLook {
  driverId: string;
  skin: number;
}

export interface RiderBones {
  hips: THREE.Bone;
  spine: THREE.Bone;
  chest: THREE.Bone;
  head: THREE.Bone;
  shoulderL: THREE.Bone;
  shoulderR: THREE.Bone;
  elbowL: THREE.Bone;
  elbowR: THREE.Bone;
  handL: THREE.Bone;
  handR: THREE.Bone;
  hipL: THREE.Bone;
  hipR: THREE.Bone;
  kneeL: THREE.Bone;
  kneeR: THREE.Bone;
  footL: THREE.Bone;
  footR: THREE.Bone;
}

export interface RiderSkin {
  mesh: THREE.SkinnedMesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  roles: Uint8Array;
  colorAttribute: THREE.BufferAttribute;
  helmet: Helmet | null;
  detailed: boolean;
}

interface BuildProfile {
  shoulderScale: number;
  chestDepth: number;
  waistScale: number;
  hipScale: number;
  armScale: number;
  legScale: number;
  humpScale: number;
}

const DRIVER_BUILDS: Record<string, BuildProfile> = {
  axle: { shoulderScale: 1.00, chestDepth: 1.00, waistScale: 0.98, hipScale: 1.00, armScale: 1.00, legScale: 1.00, humpScale: 0.94 },
  tide: { shoulderScale: 0.90, chestDepth: 0.94, waistScale: 0.87, hipScale: 0.97, armScale: 0.91, legScale: 0.95, humpScale: 0.88 },
  sol:  { shoulderScale: 0.92, chestDepth: 0.96, waistScale: 0.89, hipScale: 0.99, armScale: 0.93, legScale: 0.97, humpScale: 0.92 },
  reef: { shoulderScale: 1.08, chestDepth: 1.08, waistScale: 1.04, hipScale: 1.04, armScale: 1.08, legScale: 1.06, humpScale: 1.05 },
  kai:  { shoulderScale: 0.98, chestDepth: 0.98, waistScale: 0.94, hipScale: 0.97, armScale: 0.98, legScale: 0.99, humpScale: 0.96 },
  jinx: { shoulderScale: 0.95, chestDepth: 0.96, waistScale: 0.91, hipScale: 0.96, armScale: 0.95, legScale: 0.96, humpScale: 0.98 },
};

function buildProfileFor(driverId: string): BuildProfile {
  return DRIVER_BUILDS[driverId] ?? DRIVER_BUILDS.axle;
}

type BoneWeightPair = readonly [boneIdx: number, weight: number];

interface TubeSample {
  center: THREE.Vector3;
  tangent: THREE.Vector3;
  normal: THREE.Vector3;
  binormal: THREE.Vector3;
  rx: number;
  ry: number;
  offsetN?: number;
  offsetB?: number;
  shapeFn?: (theta: number, rN: number, rB: number) => readonly [number, number];
  liveryAt: (theta: number, v: number) => readonly [u: number, vCoord: number, zone: number, variant: number, ao: number];
  weights: readonly BoneWeightPair[];
}

class IndexedSkinBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];
  private readonly surfaces: number[] = [];
  private readonly liveries: number[] = [];
  private readonly skinIndices: number[] = [];
  private readonly skinWeights: number[] = [];
  private readonly indices: number[] = [];
  private readonly roles: number[] = [];
  private readonly boneIndex = new Map<THREE.Bone, number>();
  private readonly rootInverse = new THREE.Matrix4();
  private readonly boneInRoot = new Map<THREE.Bone, THREE.Matrix4>();
  private readonly teamColor: THREE.Color;

  constructor(
    root: THREE.Object3D,
    bones: readonly THREE.Bone[],
    baseHex: number,
  ) {
    root.updateMatrixWorld(true);
    this.rootInverse.copy(root.matrixWorld).invert();
    this.teamColor = new THREE.Color().setHex(baseHex, THREE.NoColorSpace)
      .lerp(new THREE.Color().setHex(PALETTE.sparkle, THREE.NoColorSpace), 0.12);
    bones.forEach((b, idx) => {
      this.boneIndex.set(b, idx);
      this.boneInRoot.set(b, new THREE.Matrix4().multiplyMatrices(this.rootInverse, b.matrixWorld));
    });
  }

  idx(bone: THREE.Bone): number {
    return this.boneIndex.get(bone) ?? 0;
  }

  bonePosInRoot(bone: THREE.Bone, local?: readonly [number, number, number]): THREE.Vector3 {
    const v = local ? new THREE.Vector3(local[0], local[1], local[2]) : new THREE.Vector3();
    return v.applyMatrix4(this.boneInRoot.get(bone)!);
  }

  private pushVertex(
    pos: THREE.Vector3,
    nrm: THREE.Vector3,
    liv: readonly [number, number, number, number, number],
    weights: readonly BoneWeightPair[],
  ): number {
    const vIdx = this.positions.length / 3;
    this.positions.push(pos.x, pos.y, pos.z);
    this.normals.push(nrm.x, nrm.y, nrm.z);
    this.colors.push(this.teamColor.r, this.teamColor.g, this.teamColor.b);
    this.roles.push(0);
    this.surfaces.push(0.32, 0.04, 0.65, liv[4]);
    this.liveries.push(liv[0], liv[1], liv[2], liv[3]);

    let total = 0;
    for (const pair of weights) total += pair[1];
    for (let slot = 0; slot < 4; slot++) {
      const pair = weights[slot];
      this.skinIndices.push(pair === undefined ? 0 : pair[0]);
      this.skinWeights.push(pair === undefined || total <= 1e-6 ? 0 : pair[1] / total);
    }
    return vIdx;
  }

  appendSweptTube(samples: readonly TubeSample[], sides: number, capStart = true, capEnd = true): void {
    const ringCount = samples.length;
    const baseVertex = this.positions.length / 3;
    const zeroN = new THREE.Vector3(0, 1, 0);

    for (let r = 0; r < ringCount; r++) {
      const s = samples[r];
      const vFrac = ringCount > 1 ? r / (ringCount - 1) : 0;
      const cx = s.offsetN ?? 0;
      const cy = s.offsetB ?? 0;
      for (let k = 0; k < sides; k++) {
        const theta = (k / sides) * Math.PI * 2;
        let rn = Math.cos(theta) * s.rx;
        let rb = Math.sin(theta) * s.ry;
        if (s.shapeFn) {
          const shaped = s.shapeFn(theta, rn, rb);
          rn = shaped[0];
          rb = shaped[1];
        }
        const p = s.center.clone()
          .addScaledVector(s.normal, cx + rn)
          .addScaledVector(s.binormal, cy + rb);
        this.pushVertex(p, zeroN, s.liveryAt(theta, vFrac), s.weights);
      }
    }

    const tris: number[] = [];
    for (let r = 0; r < ringCount - 1; r++) {
      for (let k = 0; k < sides; k++) {
        const nextK = (k + 1) % sides;
        const a = baseVertex + r * sides + k;
        const b = baseVertex + r * sides + nextK;
        const c = baseVertex + (r + 1) * sides + nextK;
        const d = baseVertex + (r + 1) * sides + k;
        tris.push(a, b, d, b, c, d);
      }
    }

    if (capStart) {
      const s0 = samples[0];
      const capCenterPos = s0.center.clone()
        .addScaledVector(s0.normal, s0.offsetN ?? 0)
        .addScaledVector(s0.binormal, s0.offsetB ?? 0)
        .addScaledVector(s0.tangent, -Math.min(s0.rx, s0.ry) * 0.24);
      const capIdx = this.pushVertex(capCenterPos, s0.tangent.clone().negate(), s0.liveryAt(0, 0), s0.weights);
      for (let k = 0; k < sides; k++) {
        const nextK = (k + 1) % sides;
        tris.push(capIdx, baseVertex + nextK, baseVertex + k);
      }
    }

    if (capEnd) {
      const sLast = samples[ringCount - 1];
      const capCenterPos = sLast.center.clone()
        .addScaledVector(sLast.normal, sLast.offsetN ?? 0)
        .addScaledVector(sLast.binormal, sLast.offsetB ?? 0)
        .addScaledVector(sLast.tangent, Math.min(sLast.rx, sLast.ry) * 0.24);
      const capIdx = this.pushVertex(capCenterPos, sLast.tangent.clone(), sLast.liveryAt(0, 1), sLast.weights);
      const lastBase = baseVertex + (ringCount - 1) * sides;
      for (let k = 0; k < sides; k++) {
        const nextK = (k + 1) % sides;
        tris.push(capIdx, lastBase + k, lastBase + nextK);
      }
    }

    const totalVerts = this.positions.length / 3;
    const acc = Array.from({ length: totalVerts - baseVertex }, () => new THREE.Vector3());
    const pa = new THREE.Vector3();
    const pb = new THREE.Vector3();
    const pc = new THREE.Vector3();
    const ab = new THREE.Vector3();
    const ac = new THREE.Vector3();
    const fn = new THREE.Vector3();

    for (let t = 0; t < tris.length; t += 3) {
      const i0 = tris[t];
      const i1 = tris[t + 1];
      const i2 = tris[t + 2];
      pa.set(this.positions[i0 * 3], this.positions[i0 * 3 + 1], this.positions[i0 * 3 + 2]);
      pb.set(this.positions[i1 * 3], this.positions[i1 * 3 + 1], this.positions[i1 * 3 + 2]);
      pc.set(this.positions[i2 * 3], this.positions[i2 * 3 + 1], this.positions[i2 * 3 + 2]);
      ab.subVectors(pb, pa);
      ac.subVectors(pc, pa);
      fn.crossVectors(ab, ac);
      acc[i0 - baseVertex].add(fn);
      acc[i1 - baseVertex].add(fn);
      acc[i2 - baseVertex].add(fn);
      this.indices.push(i0, i1, i2);
    }

    for (let v = baseVertex; v < totalVerts; v++) {
      const n = acc[v - baseVertex];
      if (n.lengthSq() > 1e-12) n.normalize();
      else n.set(0, 1, 0);
      this.normals[v * 3] = n.x;
      this.normals[v * 3 + 1] = n.y;
      this.normals[v * 3 + 2] = n.z;
    }
  }

  finish(): { geometry: THREE.BufferGeometry; roles: Uint8Array; colorAttribute: THREE.BufferAttribute } {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('aOutlineNormal', new THREE.Float32BufferAttribute(this.normals, 3));
    const colorAttribute = new THREE.Float32BufferAttribute(this.colors, 3);
    colorAttribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('color', colorAttribute);
    geometry.setAttribute('aSurface', new THREE.Float32BufferAttribute(this.surfaces, 4));
    geometry.setAttribute('aLivery', new THREE.Float32BufferAttribute(this.liveries, 4));
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.skinIndices, 4));
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(this.skinWeights, 4));
    geometry.setIndex(this.indices);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return { geometry, roles: Uint8Array.from(this.roles), colorAttribute };
  }
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function buildPolyFrames(points: readonly THREE.Vector3[], refSideHint: THREE.Vector3): {
  tangents: THREE.Vector3[];
  normals: THREE.Vector3[];
  binormals: THREE.Vector3[];
} {
  const n = points.length;
  const tangents: THREE.Vector3[] = [];
  for (let i = 0; i < n; i++) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(n - 1, i + 1)];
    const t = next.clone().sub(prev);
    if (t.lengthSq() < 1e-10) t.set(0, 1, 0);
    else t.normalize();
    tangents.push(t);
  }
  const normals: THREE.Vector3[] = [];
  const binormals: THREE.Vector3[] = [];
  let prevN = refSideHint.clone().addScaledVector(tangents[0], -refSideHint.dot(tangents[0]));
  if (prevN.lengthSq() < 1e-6) prevN.set(1, 0, 0);
  else prevN.normalize();
  normals.push(prevN);
  binormals.push(new THREE.Vector3().crossVectors(tangents[0], prevN).normalize());

  const q = new THREE.Quaternion();
  for (let i = 1; i < n; i++) {
    q.setFromUnitVectors(tangents[i - 1], tangents[i]);
    const nextN = normals[i - 1].clone().applyQuaternion(q);
    nextN.addScaledVector(tangents[i], -nextN.dot(tangents[i])).normalize();
    normals.push(nextN);
    binormals.push(new THREE.Vector3().crossVectors(tangents[i], nextN).normalize());
  }
  return { tangents, normals, binormals };
}

function buildBodyGeometry(
  root: THREE.Object3D,
  rig: RiderBones,
  bones: readonly THREE.Bone[],
  color: number,
  detailed: boolean,
  look: RiderLook,
): { geometry: THREE.BufferGeometry; roles: Uint8Array; colorAttribute: THREE.BufferAttribute } {
  const out = new IndexedSkinBuilder(root, bones, color);
  const b = buildProfileFor(look.driverId);

  const iHips = out.idx(rig.hips);
  const iSpine = out.idx(rig.spine);
  const iChest = out.idx(rig.chest);
  const iHead = out.idx(rig.head);

  const pHips = out.bonePosInRoot(rig.hips);
  const pSpine = out.bonePosInRoot(rig.spine);
  const pChest = out.bonePosInRoot(rig.chest);
  const pHead = out.bonePosInRoot(rig.head);
  const chestUp = pHead.clone().sub(pChest).normalize();

  // Solid, planted pelvis/torso spline bridging from saddle cleanly up into helmet collar
  const spineSpline = new THREE.CatmullRomCurve3([
    pHips.clone().add(new THREE.Vector3(0, -0.115, -0.005)),
    pHips.clone().add(new THREE.Vector3(0, 0.015, 0.012)),
    pSpine.clone().add(new THREE.Vector3(0, 0.04, 0.015)),
    pChest.clone().add(new THREE.Vector3(0, 0.01, 0.01)),
    pHead.clone().addScaledVector(chestUp, -0.036),
    pHead.clone().addScaledVector(chestUp, 0.022),
  ]);

  // 1. Solid Anatomical Torso + Integrated Speed Hump + Collar
  const torsoSteps = detailed ? 22 : 14;
  const torsoSides = detailed ? 24 : 16;
  const torsoPts = Array.from({ length: torsoSteps }, (_, i) => spineSpline.getPoint(i / (torsoSteps - 1)));
  const torsoFrames = buildPolyFrames(torsoPts, new THREE.Vector3(1, 0, 0));

  const torsoSamples: TubeSample[] = torsoPts.map((center, idx) => {
    const t = idx / (torsoSteps - 1);
    let hw = 0.16;
    let hd = 0.125;
    let dB = 0;

    if (t < 0.18) {
      const k = t / 0.18;
      hw = THREE.MathUtils.lerp(0.145, 0.186 * b.hipScale, smoothstep(0, 1, k));
      hd = THREE.MathUtils.lerp(0.112, 0.136 * b.hipScale, smoothstep(0, 1, k));
    } else if (t < 0.44) {
      const k = (t - 0.18) / 0.26;
      hw = THREE.MathUtils.lerp(0.186 * b.hipScale, 0.162 * b.waistScale, smoothstep(0, 1, k));
      hd = THREE.MathUtils.lerp(0.136 * b.hipScale, 0.126 * b.waistScale, smoothstep(0, 1, k));
    } else if (t < 0.72) {
      const k = (t - 0.44) / 0.28;
      hw = THREE.MathUtils.lerp(0.162 * b.waistScale, 0.214 * b.shoulderScale, smoothstep(0, 1, k));
      hd = THREE.MathUtils.lerp(0.126 * b.waistScale, 0.144 * b.chestDepth, smoothstep(0, 1, k));
      dB = -0.008 * smoothstep(0, 1, k);
    } else if (t < 0.87) {
      const k = (t - 0.72) / 0.15;
      hw = THREE.MathUtils.lerp(0.214 * b.shoulderScale, 0.104, smoothstep(0, 1, k));
      hd = THREE.MathUtils.lerp(0.144 * b.chestDepth, 0.098, smoothstep(0, 1, k));
      dB = THREE.MathUtils.lerp(-0.008, 0.0, k);
    } else {
      const k = (t - 0.87) / 0.13;
      hw = THREE.MathUtils.lerp(0.098, 0.084, k);
      hd = THREE.MathUtils.lerp(0.096, 0.084, k);
    }

    const wHead = smoothstep(0.84, 0.98, t);
    const wChest = smoothstep(0.38, 0.68, t) * (1 - wHead);
    const wSpine = smoothstep(0.14, 0.38, t) * (1 - smoothstep(0.44, 0.68, t));
    const wHips = Math.max(0, 1 - wSpine - wChest - wHead);

    const humpBell = Math.exp(-Math.pow((t - 0.72) / 0.15, 2)) * b.humpScale;
    const gluteBell = Math.exp(-Math.pow((t - 0.16) / 0.09, 2));

    return {
      center,
      tangent: torsoFrames.tangents[idx],
      normal: torsoFrames.normals[idx],
      binormal: torsoFrames.binormals[idx],
      rx: hw,
      ry: hd,
      offsetB: dB,
      shapeFn: (theta, rn, rb) => {
        const rear = Math.max(0, Math.sin(theta));
        const front = Math.max(0, -Math.sin(theta));
        const lat = Math.abs(Math.cos(theta));

        const groove = -0.012 * Math.pow(rear, 3.0) * smoothstep(0.20, 0.52, t) * (1 - smoothstep(0.52, 0.76, t));
        const humpOut = 0.044 * humpBell * Math.pow(rear, 2.0);
        const pecFull = -0.014 * smoothstep(0.48, 0.70, t) * (1 - smoothstep(0.74, 0.88, t)) * Math.pow(front, 1.8) * (0.45 + 0.55 * lat);
        const gluteSculpt = 0.012 * gluteBell * Math.pow(rear, 2.0) * (0.35 + 0.65 * lat);
        return [rn, rb + groove + humpOut + pecFull + gluteSculpt];
      },
      liveryAt: (theta, v) => {
        const rear = Math.sin(theta);
        const side = Math.cos(theta);
        const ao = 0.96 - 0.12 * Math.exp(-Math.pow((v - 0.36) / 0.12, 2)) - (v > 0.88 ? 0.16 : 0);
        return [side, v, 0, rear, THREE.MathUtils.clamp(ao, 0.72, 1.0)];
      },
      weights: [
        [iHips, wHips],
        [iSpine, wSpine],
        [iChest, wChest],
        [iHead, wHead],
      ].filter((w) => w[1] > 0.005) as unknown as BoneWeightPair[],
    };
  });
  out.appendSweptTube(torsoSamples, torsoSides, true, true);

  // 2. Seamless Continuous Arms: Integrated Deltoid Socket -> Bicep -> Elbow -> Forearm Taper -> Gauntlet -> Gripping Fist
  const limbSides = detailed ? 18 : 12;
  for (const [shoulder, elbow, hand, side] of [
    [rig.shoulderL, rig.elbowL, rig.handL, 1],
    [rig.shoulderR, rig.elbowR, rig.handR, -1],
  ] as const) {
    const iSh = out.idx(shoulder);
    const iEl = out.idx(elbow);
    const iHa = out.idx(hand);

    const sPos = out.bonePosInRoot(shoulder);
    const ePos = out.bonePosInRoot(elbow);
    const hPos = out.bonePosInRoot(hand);
    const lowerDir = hPos.clone().sub(ePos).normalize();
    const upperDir = ePos.clone().sub(sPos).normalize();
    const wristEnd = hPos.clone().addScaledVector(lowerDir, -0.024);

    // Smooth curved transition across elbow rather than sharp V-bend
    const armCurve = new THREE.CatmullRomCurve3([
      sPos.clone().add(new THREE.Vector3(-0.072 * side, -0.008, -0.004)),
      sPos.clone().add(new THREE.Vector3(-0.012 * side, 0.010, 0.004)),
      sPos.clone().lerp(ePos, 0.45),
      ePos.clone().addScaledVector(upperDir, -0.055).add(new THREE.Vector3(0.01 * side, -0.006, -0.010)),
      ePos.clone().add(new THREE.Vector3(0.012 * side, -0.008, -0.008)),
      ePos.clone().addScaledVector(lowerDir, 0.060),
      ePos.clone().lerp(wristEnd, 0.58),
      wristEnd,
      hPos.clone().add(new THREE.Vector3(0, 0.032, 0.015)),
      hPos.clone().add(new THREE.Vector3(0, 0.015, 0.045)),
      hPos.clone().add(new THREE.Vector3(0, -0.022, 0.022)),
    ]);

    const armSteps = detailed ? 24 : 16;
    const armPts = Array.from({ length: armSteps }, (_, i) => armCurve.getPoint(i / (armSteps - 1)));
    const armFrames = buildPolyFrames(armPts, new THREE.Vector3(1, 0, 0));

    const armSamples: TubeSample[] = armPts.map((center, idx) => {
      const t = idx / (armSteps - 1);
      let rx = 0.052 * b.armScale;
      let ry = 0.050 * b.armScale;

      if (t < 0.16) {
        // Integrated smooth deltoid dome curving cleanly into chest wall (ZERO separate mushroom balls!)
        const k = t / 0.16;
        rx = THREE.MathUtils.lerp(0.072, 0.064, k) * b.armScale;
        ry = THREE.MathUtils.lerp(0.074, 0.062, k) * b.armScale;
      } else if (t < 0.36) {
        // Bicep/tricep muscular curve -> compact elbow
        const k = (t - 0.16) / 0.20;
        const bicep = Math.sin(k * Math.PI) * 0.006;
        rx = THREE.MathUtils.lerp(0.064, 0.047, k) * b.armScale + bicep;
        ry = THREE.MathUtils.lerp(0.062, 0.048, k) * b.armScale + bicep;
      } else if (t < 0.62) {
        // Classic athletic forearm taper: pronounced extensor belly -> slim wrist
        const k = (t - 0.36) / 0.26;
        const forearmBelly = Math.sin(Math.pow(k, 0.65) * Math.PI) * 0.011;
        rx = THREE.MathUtils.lerp(0.047, 0.035, k) * b.armScale + forearmBelly;
        ry = THREE.MathUtils.lerp(0.048, 0.032, k) * b.armScale + forearmBelly * 0.85;
      } else if (t < 0.72) {
        // Flared gauntlet cuff
        const k = (t - 0.62) / 0.10;
        rx = THREE.MathUtils.lerp(0.041, 0.048, Math.sin(k * Math.PI * 0.8));
        ry = THREE.MathUtils.lerp(0.038, 0.042, Math.sin(k * Math.PI * 0.8));
      } else if (t < 0.84) {
        // Palm & molded carbon knuckle bridge
        const k = (t - 0.72) / 0.12;
        rx = THREE.MathUtils.lerp(0.046, 0.052, k);
        ry = THREE.MathUtils.lerp(0.026, 0.024, k);
      } else {
        // Curled fingers gripping bar
        const k = (t - 0.84) / 0.16;
        rx = THREE.MathUtils.lerp(0.050, 0.032, k);
        ry = THREE.MathUtils.lerp(0.022, 0.014, k);
      }

      const wHa = smoothstep(0.60, 0.74, t);
      const wEl = smoothstep(0.28, 0.42, t) * (1 - wHa);
      const wChest = Math.max(0, 0.55 * (1 - smoothstep(0.0, 0.15, t)));
      const wSh = Math.max(0, 1 - wChest - wEl - wHa);

      return {
        center,
        tangent: armFrames.tangents[idx],
        normal: armFrames.normals[idx],
        binormal: armFrames.binormals[idx],
        rx,
        ry,
        shapeFn: (theta, rn, rb) => {
          if (t >= 0.74 && t <= 0.87 && Math.sin(theta) > 0) {
            return [rn, rb + 0.005 * Math.pow(Math.sin(theta), 2)];
          }
          return [rn, rb];
        },
        liveryAt: (theta, v) => {
          const outerSign = Math.cos(theta) * side;
          const dorsal = Math.sin(theta);
          const ao = v < 0.10 ? 0.78 : v > 0.88 ? 0.76 : 0.94;
          return [outerSign, v, 1, dorsal, ao];
        },
        weights: [
          [iChest, wChest],
          [iSh, wSh],
          [iEl, wEl],
          [iHa, wHa],
        ].filter((w) => w[1] > 0.005) as unknown as BoneWeightPair[],
      };
    });
    out.appendSweptTube(armSamples, limbSides, true, true);

    // Sculpted opposed thumb
    const thumbPts = [
      hPos.clone().add(new THREE.Vector3(-0.036 * side, 0.020, 0.012)),
      hPos.clone().add(new THREE.Vector3(-0.048 * side, 0.007, 0.028)),
      hPos.clone().add(new THREE.Vector3(-0.042 * side, -0.012, 0.026)),
    ];
    const thumbFrames = buildPolyFrames(thumbPts, new THREE.Vector3(0, 1, 0));
    out.appendSweptTube(thumbPts.map((center, idx) => ({
      center,
      tangent: thumbFrames.tangents[idx],
      normal: thumbFrames.normals[idx],
      binormal: thumbFrames.binormals[idx],
      rx: idx === 1 ? 0.015 : 0.012,
      ry: idx === 1 ? 0.014 : 0.011,
      liveryAt: (_, v) => [1, 0.76 + v * 0.16, 1, 0, 0.88],
      weights: [[iHa, 1]],
    })), detailed ? 10 : 8, true, true);
  }

  // 3. Continuous Legs -> Knee Sliders -> Calves -> Sculpted Hydro-Racing Boots
  for (const [hip, knee, foot, side] of [
    [rig.hipL, rig.kneeL, rig.footL, 1],
    [rig.hipR, rig.kneeR, rig.footR, -1],
  ] as const) {
    const iHip = out.idx(hip);
    const iKnee = out.idx(knee);
    const iFoot = out.idx(foot);

    const hpPos = out.bonePosInRoot(hip);
    const knPos = out.bonePosInRoot(knee);
    const ftPos = out.bonePosInRoot(foot);

    const legCurve = new THREE.CatmullRomCurve3([
      hpPos.clone().add(new THREE.Vector3(-0.032 * side, 0.045, -0.025)),
      hpPos.clone().lerp(knPos, 0.45).add(new THREE.Vector3(0.006 * side, 0.01, -0.005)),
      knPos.clone().add(new THREE.Vector3(0.008 * side, 0, 0.012)),
      knPos.clone().lerp(ftPos, 0.40).add(new THREE.Vector3(0, 0, -0.018)),
      ftPos.clone().add(new THREE.Vector3(0, 0.024, -0.006)),
      ftPos.clone().add(new THREE.Vector3(0, -0.020, 0.028)),
      ftPos.clone().add(new THREE.Vector3(0, -0.026, 0.112)),
      ftPos.clone().add(new THREE.Vector3(0, -0.030, 0.192)),
    ]);

    const legSteps = detailed ? 22 : 14;
    const legPts = Array.from({ length: legSteps }, (_, i) => legCurve.getPoint(i / (legSteps - 1)));
    const legFrames = buildPolyFrames(legPts, new THREE.Vector3(1, 0, 0));

    const legSamples: TubeSample[] = legPts.map((center, idx) => {
      const t = idx / (legSteps - 1);
      let rx = 0.075 * b.legScale;
      let ry = 0.075 * b.legScale;

      if (t < 0.25) {
        const k = t / 0.25;
        rx = THREE.MathUtils.lerp(0.112, 0.090, k) * b.legScale;
        ry = THREE.MathUtils.lerp(0.110, 0.094, k) * b.legScale;
      } else if (t < 0.38) {
        const k = (t - 0.25) / 0.13;
        rx = THREE.MathUtils.lerp(0.090, 0.072, k) * b.legScale;
        ry = THREE.MathUtils.lerp(0.094, 0.074, k) * b.legScale;
      } else if (t < 0.63) {
        const k = (t - 0.38) / 0.25;
        const calf = Math.sin(Math.pow(k, 0.72) * Math.PI) * 0.016;
        rx = THREE.MathUtils.lerp(0.072, 0.050, k) * b.legScale + calf * 0.6;
        ry = THREE.MathUtils.lerp(0.074, 0.054, k) * b.legScale + calf;
      } else if (t < 0.76) {
        const k = (t - 0.63) / 0.13;
        rx = THREE.MathUtils.lerp(0.054, 0.062, k);
        ry = THREE.MathUtils.lerp(0.058, 0.070, k);
      } else {
        const k = (t - 0.76) / 0.24;
        rx = THREE.MathUtils.lerp(0.062, 0.044, Math.pow(k, 1.3));
        ry = THREE.MathUtils.lerp(0.060, 0.025, Math.pow(k, 0.9));
      }

      const wFoot = smoothstep(0.58, 0.72, t);
      const wKnee = smoothstep(0.28, 0.40, t) * (1 - wFoot);
      const wHips = Math.max(0, 0.40 * (1 - smoothstep(0.0, 0.16, t)));
      const wHip = Math.max(0, 1 - wHips - wKnee - wFoot);

      return {
        center,
        tangent: legFrames.tangents[idx],
        normal: legFrames.normals[idx],
        binormal: legFrames.binormals[idx],
        rx,
        ry,
        shapeFn: (theta, rn, rb) => {
          if (t >= 0.70) {
            const bClamp = rb < -ry * 0.55 ? -ry * 0.55 - (rb + ry * 0.55) * 0.25 : rb;
            return [rn, bClamp];
          }
          if (t >= 0.29 && t <= 0.39 && Math.cos(theta) * side > 0.3) {
            return [rn + 0.011 * side, rb];
          }
          return [rn, rb];
        },
        liveryAt: (theta, v) => {
          const outerSign = Math.cos(theta) * side;
          const ao = v < 0.08 ? 0.76 : 0.92;
          return [outerSign, v, 2, 0, ao];
        },
        weights: [
          [iHips, wHips],
          [iHip, wHip],
          [iKnee, wKnee],
          [iFoot, wFoot],
        ].filter((w) => w[1] > 0.005) as unknown as BoneWeightPair[],
      };
    });
    out.appendSweptTube(legSamples, limbSides, true, true);
  }

  return out.finish();
}

const bodyGeometryCache = new Map<string, {
  geometry: THREE.BufferGeometry;
  roles: Uint8Array;
  colorAttribute: THREE.BufferAttribute;
}>();

function getOrBuildBodyGeometry(
  root: THREE.Object3D,
  rig: RiderBones,
  bones: readonly THREE.Bone[],
  color: number,
  detailed: boolean,
  look: RiderLook,
) {
  const key = `${look.driverId}|${color.toString(16)}|${detailed ? 'hi' : 'lo'}`;
  const existing = bodyGeometryCache.get(key);
  if (existing) return existing;
  const built = buildBodyGeometry(root, rig, bones, color, detailed, look);
  bodyGeometryCache.set(key, built);
  return built;
}

export function disposeRiderSkin(skin: RiderSkin): void {
  skin.mesh.removeFromParent();
  skin.mesh.skeleton.dispose();
  if (skin.helmet) disposeHelmet(skin.helmet);
}

export function buildSkinnedRider(
  root: THREE.Object3D,
  rig: RiderBones,
  color: number,
  detailed: boolean,
  look: RiderLook,
): RiderSkin {
  const bones = [
    rig.hips, rig.spine, rig.chest, rig.head,
    rig.shoulderL, rig.shoulderR, rig.elbowL, rig.elbowR, rig.handL, rig.handR,
    rig.hipL, rig.hipR, rig.kneeL, rig.kneeR, rig.footL, rig.footR,
  ];
  const result = getOrBuildBodyGeometry(root, rig, bones, color, detailed, look);
  const material = createRiderSuitMaterial();
  const mesh = new THREE.SkinnedMesh(result.geometry, material);
  mesh.name = 'rider-skinned-shell';
  result.geometry.boundingSphere!.center.set(0, 0, 0);
  result.geometry.boundingSphere!.radius = Math.max(result.geometry.boundingSphere!.radius, 4);
  mesh.frustumCulled = true;
  mesh.userData.assetClass = 'batched-skinned-rider';
  mesh.userData.boneCount = bones.length;
  mesh.userData.paletteRoleCount = 8;
  // IMPORTANT: Stay ON LAYER_INK so PrePass depth/normal occludes boat hulls & flaps behind the rider!
  root.add(mesh);

  const skeleton = new THREE.Skeleton(bones);
  mesh.bind(skeleton);
  mesh.normalizeSkinWeights();
  const helmet = buildHelmet(rig.head, look, color, detailed);
  return {
    mesh,
    roles: result.roles,
    colorAttribute: result.colorAttribute,
    helmet,
    detailed,
  };
}

export function updateSkinnedRiderLook(skin: RiderSkin, color: number, look: RiderLook): void {
  const root = skin.mesh.parent;
  if (root) {
    const bones = skin.mesh.skeleton.bones;
    const key = `${look.driverId}|${color.toString(16)}|${skin.detailed ? 'hi' : 'lo'}`;
    let built = bodyGeometryCache.get(key);
    if (!built) {
      skin.mesh.skeleton.pose();
      root.updateMatrixWorld(true);
      built = buildBodyGeometry(root, {
        hips: bones[0], spine: bones[1], chest: bones[2], head: bones[3],
        shoulderL: bones[4], shoulderR: bones[5], elbowL: bones[6], elbowR: bones[7], handL: bones[8], handR: bones[9],
        hipL: bones[10], hipR: bones[11], kneeL: bones[12], kneeR: bones[13], footL: bones[14], footR: bones[15],
      }, bones, color, skin.detailed, look);
      bodyGeometryCache.set(key, built);
    }
    skin.mesh.geometry = built.geometry;
    skin.roles = built.roles;
    skin.colorAttribute = built.colorAttribute;
    for (const child of skin.mesh.children) {
      if ((child as THREE.SkinnedMesh).isSkinnedMesh && child.name === 'outline') {
        const outlineMesh = child as THREE.SkinnedMesh;
        if (!built.geometry.getAttribute('aOutlineNormal') && built.geometry.getAttribute('normal')) {
          built.geometry.setAttribute('aOutlineNormal', built.geometry.getAttribute('normal'));
        }
        outlineMesh.geometry = built.geometry;
      }
    }
  }

  if (skin.helmet && skin.helmet.driverId !== look.driverId) {
    const head = skin.helmet.object.parent as THREE.Bone;
    const next = buildHelmet(head, look, color, skin.helmet.detailed);
    disposeHelmet(skin.helmet);
    skin.helmet = next;
    if (next.detailed) {
      addOutline(next.object, { width: 0.42, color: 0x0e162e });
      markInk(next.object);
    }
  }
}

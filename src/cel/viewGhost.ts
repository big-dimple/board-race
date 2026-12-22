/**
 * viewGhost.ts - per-camera see-through for boats caught inside the chase boom.
 *
 * A split-screen camera hangs 16 m behind its seat, so a tailing boat can sit
 * between the lens and the hull it is filming. That boat thins to a dithered
 * body here while the prepass keeps its full ink drawing: still a readable
 * opponent, no longer a wall. Presentation only; nothing in the sim reads it.
 */
import * as THREE from 'three';

const SLOTS = 3;
/** xyz = boat centre, w = share of the body removed. Filled for one camera, cleared after it. */
const ghosts = Array.from({ length: SLOTS }, () => new THREE.Vector4());
const ghostUniform = { value: ghosts };

const GHOST_RADIUS = 3.7; // m, hull + wing + rider around the boat centre
const CUT_AT_LENS = 0.86; // share removed when the hull fills the view
const CUT_AFAR = 0.6; // a distant hull is small, so it keeps more colour to stay readable
const ATTACK = 16; // /s
const RELEASE = 5; // /s

const FRAGMENT = /* glsl */ `
uniform vec4 uViewGhost[${SLOTS}];
varying vec3 vGhostPos;
float ghostBayer2(vec2 p) { p = floor(mod(p, 2.0)); return mod(2.0 * p.x + 3.0 * p.y, 4.0) / 4.0; }
void cutViewGhost() {
  if (uViewGhost[0].w <= 0.0) return;
  float ghost = 0.0;
  for (int i = 0; i < ${SLOTS}; i++) {
    if (distance(vGhostPos, uViewGhost[i].xyz) < ${GHOST_RADIUS.toFixed(1)}) ghost = max(ghost, uViewGhost[i].w);
  }
  float cell = ghostBayer2(gl_FragCoord.xy * 0.5) * 0.25 + ghostBayer2(gl_FragCoord.xy);
  if (cell + 0.03125 > 1.0 - ghost) discard;
}
`;

/** Opt a boat or rider material into the cut. Programs stay shared per shader. */
export function withViewGhost<T extends THREE.Material>(material: T): T {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uViewGhost = ghostUniform;
    const world = shader.vertexShader.includes('vec4 worldPos')
      ? 'worldPos.xyz'
      : '(inverse(viewMatrix) * mvPosition).xyz';
    const end = shader.vertexShader.lastIndexOf('}');
    shader.vertexShader = `varying vec3 vGhostPos;\n${shader.vertexShader.slice(0, end)}  vGhostPos = ${world};\n}`;
    shader.fragmentShader = FRAGMENT + shader.fragmentShader.replace('void main() {', 'void main() {\n  cutViewGhost();');
  };
  return material;
}

export interface GhostCandidate {
  readonly id: number;
  readonly object: THREE.Object3D;
}

const ramp = (from: number, to: number, v: number): number => {
  const t = Math.max(0, Math.min(1, (v - from) / (to - from)));
  return t * t * (3 - 2 * t);
};
const forward = new THREE.Vector3();
const toFocus = new THREE.Vector3();
const toBoat = new THREE.Vector3();

/** One seat's ghost envelope; update once per presented step, apply before that seat renders. */
export class ViewGhosts {
  private readonly strength: number[] = [];

  update(dt: number, camera: THREE.Camera, focus: GhostCandidate, boats: readonly GhostCandidate[]): void {
    camera.getWorldDirection(forward);
    toFocus.copy(focus.object.position).sub(camera.position);
    const boom = toFocus.length();
    toFocus.divideScalar(Math.max(boom, 1e-3));
    for (const boat of boats) {
      let target = 0;
      // Helmet view has no boom to clear, so nothing thins there.
      if (boat.id !== focus.id && boat.object.visible && boom > 6) {
        toBoat.copy(boat.object.position).sub(camera.position);
        const distance = toBoat.length();
        const along = toBoat.dot(toFocus);
        const across = Math.sqrt(Math.max(0, distance * distance - along * along));
        const inView = ramp(0.3, 0.6, toBoat.dot(forward) / Math.max(distance, 1e-3));
        const atLens = Math.max(ramp(8, 5.2, distance) * inView, ramp(4, 3, distance));
        const onSightline = along > 0 && along < boom ? ramp(2.7, 1.5, across) : 0;
        // Anything close enough to touch the filmed boat stays solid.
        target = Math.max(atLens, onSightline)
          * ramp(5.5, 8, boat.object.position.distanceTo(focus.object.position))
          * (CUT_AT_LENS + (CUT_AFAR - CUT_AT_LENS) * ramp(6, 12, distance));
      }
      const current = this.strength[boat.id] ?? 0;
      const next = current + (target - current) * (1 - Math.exp(-(target > current ? ATTACK : RELEASE) * dt));
      this.strength[boat.id] = next < 0.01 ? 0 : next;
    }
  }

  apply(boats: readonly GhostCandidate[]): void {
    clearViewGhosts();
    let slot = 0;
    for (const boat of boats) {
      const strength = this.strength[boat.id] ?? 0;
      if (strength <= 0 || slot === SLOTS) continue;
      const p = boat.object.position;
      ghosts[slot++].set(p.x, p.y + 0.5, p.z, strength);
    }
  }

  reset(): void {
    this.strength.length = 0;
  }
}

export function clearViewGhosts(): void {
  for (const ghost of ghosts) ghost.set(0, 0, 0, 0);
}

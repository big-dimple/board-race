import * as THREE from 'three';

const vertexShader = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const fragmentShader = /* glsl */ `
precision highp float;
precision highp sampler2D;

uniform sampler2D uLeft;
uniform sampler2D uRight;
uniform vec3 uDivider;
uniform float uDividerPx;
uniform float uWidthPx;
uniform float uHeightPx;

in vec2 vUv;
out vec4 o;

void main() {
  float distPx = abs(vUv.x - 0.5) * max(1.0, uWidthPx);
  float halfWidthPx = max(1.0, uDividerPx);

  // Subtle glass bevel refraction near the optical bar
  float bevelMask = 1.0 - smoothstep(halfWidthPx * 0.8, halfWidthPx * 3.0, distPx);
  float refractSign = vUv.x < 0.5 ? -1.0 : 1.0;
  float localX = vUv.x < 0.5 ? vUv.x * 2.0 : (vUv.x - 0.5) * 2.0;
  float sampleX = clamp(localX + refractSign * bevelMask * 0.0022, 0.0005, 0.9995);

  vec3 color = vUv.x < 0.5
    ? texture(uLeft, vec2(sampleX, vUv.y)).rgb
    : texture(uRight, vec2(sampleX, vUv.y)).rgb;

  // Flanking drop shadow so bright water/sky never erases the seam
  float shadow = exp(-(distPx * distPx) / max(4.0, halfWidthPx * halfWidthPx * 4.5));
  color *= 1.0 - 0.42 * shadow;

  // Frosted optical glass bezel
  float glassBody = 1.0 - smoothstep(halfWidthPx * 0.65, halfWidthPx * 1.9, distPx);
  vec3 glassTint = vec3(0.06, 0.14, 0.24);
  color = mix(color, color * 0.65 + glassTint, glassBody * 0.55);

  // Specular edge bevels & luminous cyan optical core
  float sheen = 0.84 + 0.16 * sin(vUv.y * 3.14159265);
  float edgeHighlight = exp(-pow((distPx - halfWidthPx * 1.25) / 0.9, 2.0));
  float core = exp(-pow(distPx / max(0.75, halfWidthPx * 0.55), 2.0));

  color = mix(color, uDivider * sheen, clamp(core * 0.94, 0.0, 1.0));
  color += vec3(0.55, 0.94, 1.0) * edgeHighlight * 0.26 * sheen;

  o = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;

/** Final one-pass 50/50 compositor with anti-aliased optical glass divider. */
export class SplitScreenRenderer {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.RawShaderMaterial;
  private readonly drawingSize = new THREE.Vector2();

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    this.material = new THREE.RawShaderMaterial({
      name: 'TeamSplitComposite',
      glslVersion: THREE.GLSL3,
      uniforms: {
        uLeft: { value: null },
        uRight: { value: null },
        uDivider: { value: new THREE.Color(0x8ff6ff) },
        uDividerPx: { value: 2.2 },
        uWidthPx: { value: 1 },
        uHeightPx: { value: 1 },
      },
      vertexShader,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
    });
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
    );
    const tri = new THREE.Mesh(this.geometry, this.material);
    tri.frustumCulled = false;
    this.scene.matrixWorldAutoUpdate = false;
    this.scene.add(tri);
  }

  render(
    left: THREE.Texture,
    right: THREE.Texture,
    target: THREE.WebGLRenderTarget | null = null,
  ): void {
    const size = this.renderer.getDrawingBufferSize(this.drawingSize);
    const w = target ? target.width : size.x;
    const h = target ? target.height : size.y;
    this.material.uniforms.uLeft.value = left;
    this.material.uniforms.uRight.value = right;
    this.material.uniforms.uWidthPx.value = w;
    this.material.uniforms.uHeightPx.value = h;
    this.renderer.setRenderTarget(target);
    this.renderer.setViewport(0, 0, w, h);
    this.renderer.setScissorTest(false);
    this.renderer.clear(true, true, false);
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

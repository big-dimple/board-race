/**
 * cinemaTypography.ts — GLSL3 WebGL Instanced Glyph Atlas + 28-tap Vogel-disk bokeh blur
 * + SDF SelectBox accent rule.
 *
 * Self-contained, zero-per-frame-allocation title/beat/milestone renderer:
 *   - 0 draw calls when no cue is active or after fade completion
 *   - Respects `prefers-reduced-motion: reduce`
 *   - Responsive layout clamping across desktop (1440x900), mobile (844x390), and portrait (390x844)
 */
import * as THREE from 'three';

export type CinemaTypographyTone = 'gold' | 'cyan' | 'magenta';
export type CountdownBeatLabel = '3' | '2' | '1' | 'GO!';
export type CinemaCueKind = 'opening' | 'countdown' | 'milestone';

interface FontPreset {
  family: string;
  weight: number;
  style?: string;
  raw?: boolean;
}

export const FONT_PRESETS: Record<string, FontPreset> = {
  display: {
    family: 'Bahnschrift, "DIN Alternate", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif',
    weight: 800,
    raw: true,
  },
  displayBold: {
    family: '"PingFang SC", "Microsoft YaHei", "Bahnschrift", "DIN Alternate", "Noto Sans CJK SC", system-ui, sans-serif',
    weight: 900,
    raw: true,
  },
  text: {
    family: 'system-ui, "PingFang SC", "Microsoft YaHei", Arial, sans-serif',
    weight: 600,
    raw: true,
  },
  textMed: {
    family: 'system-ui, "PingFang SC", "Microsoft YaHei", Arial, sans-serif',
    weight: 700,
    raw: true,
  },
  textBold: {
    family: 'system-ui, "PingFang SC", "Microsoft YaHei", Arial, sans-serif',
    weight: 800,
    raw: true,
  },
  mono: {
    family: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
    weight: 700,
    raw: true,
  },
};

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const clamp = (v: number, min = 0, max = 1): number => (v < min ? min : v > max ? max : v);

const ease = {
  out2: (t: number): number => {
    const x = clamp01(t);
    return 1 - (1 - x) * (1 - x);
  },
  in3: (t: number): number => {
    const x = clamp01(t);
    return x * x * x;
  },
  out3: (t: number): number => 1 - Math.pow(1 - clamp01(t), 3),
  out4: (t: number): number => 1 - Math.pow(1 - clamp01(t), 4),
  outBack: (t: number, s = 1.4): number => {
    const x = clamp01(t) - 1;
    return 1 + (s + 1) * x * x * x + s * x * x;
  },
};

const hexToRgb = (hex: string, out: [number, number, number]): [number, number, number] => {
  const value = parseInt(hex.replace('#', ''), 16);
  out[0] = ((value >> 16) & 255) / 255;
  out[1] = ((value >> 8) & 255) / 255;
  out[2] = (value & 255) / 255;
  return out;
};

function formatFontSpec(font: string | FontPreset, size: number): string {
  const spec = typeof font === 'string' ? FONT_PRESETS[font] ?? FONT_PRESETS.text : font;
  return `${spec.style ?? 'normal'} ${spec.weight} ${size}px ${
    spec.raw ? spec.family : `"${spec.family}", Arial, sans-serif`
  }`;
}

export const GLYPH_VERT = /* glsl */ `precision highp float;
in vec2 position;
in vec4 iRect, iUv, iT, iF, iC;
in vec4 iX;
uniform mat4 projectionMatrix, modelViewMatrix;
uniform float uFlip;
out vec2 vUv;
out vec4 vC;
out vec4 vF;
out vec2 vP;
out vec4 vClip;
flat out vec4 vCell;
void main() {
  vec2 c = iRect.xy + iRect.zw * 0.5;
  vec2 q = position * iRect.zw * iX.xy * iT.z;
  q.x += -q.y * iF.w;
  float s = sin(iT.w), k = cos(iT.w);
  q = vec2(q.x * k - q.y * s, q.x * s + q.y * k);
  vec2 p = c + q + iT.xy;
  vP = p;
  vUv = iUv.xy + (position + 0.5) * iUv.zw;
  vCell = vec4(iUv.xy, iUv.xy + iUv.zw);
  vC = iC;
  vF = iF;
  vClip = vec4(iX.zw, 0.0, 0.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p.x, uFlip > 0.5 ? -p.y : p.y, 0.0, 1.0);
}`;

export const GLYPH_FRAG = /* glsl */ `precision highp float;
in vec2 vUv;
in vec4 vC, vF;
in vec2 vP;
in vec4 vClip;
flat in vec4 vCell;
out vec4 o;
uniform sampler2D tA;
uniform vec2 uPx;
uniform float uAlpha, uLinear, uGain, uPpu;
float sampleGlyph(vec2 u) {
  return any(lessThan(u, vCell.xy)) || any(greaterThan(u, vCell.zw)) ? 0.0 : texture(tA, u).a;
}
void main() {
  if (vF.z > 0.5 && (vP.y < vClip.x || vP.y > vClip.y)) discard;
  float a;
  float b = vF.y * uPpu;
  if (b < 0.4) {
    a = sampleGlyph(vUv);
  } else {
    a = 0.0;
    float w = 0.0;
    for (int i = 0; i < 28; i++) {
      float f = (float(i) + 0.5) / 28.0;
      float r = sqrt(f) * b;
      float t = float(i) * 2.399963;
      float g = exp(-2.2 * f);
      a += g * sampleGlyph(vUv + vec2(cos(t), sin(t)) * r * uPx);
      w += g;
    }
    a /= w;
  }
  a *= vF.x * uAlpha;
  vec3 c = vC.rgb;
  // Subtle top-lit aerospace metallic sheen across glyph body
  float cellY = clamp((vUv.y - vCell.y) / max(vCell.w - vCell.y, 0.0001), 0.0, 1.0);
  c *= mix(0.88, 1.15, cellY);
  if (uLinear > 0.5) c = mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
  c *= uGain;
  o = vec4(c * a, a * vC.a);
}`;

export const SELECT_BOX_VERT = /* glsl */ `precision highp float;
in vec3 position;
uniform mat4 projectionMatrix;
uniform vec4 uRect;
uniform float uRot, uPad;
out vec2 vP;
void main() {
  vec2 h = uRect.zw * 0.5 + uPad;
  vec2 q = position.xy * 2.0 * h;
  vP = q;
  float s = sin(uRot), k = cos(uRot);
  vec2 p = uRect.xy + uRect.zw * 0.5 + vec2(q.x * k - q.y * s, q.x * s + q.y * k);
  gl_Position = projectionMatrix * vec4(p, 0.0, 1.0);
}`;

export const SELECT_BOX_FRAG = /* glsl */ `precision highp float;
in vec2 vP;
out vec4 o;
uniform vec4 uRect;
uniform vec3 uC;
uniform float uA, uS, uLine, uKnob, uFill, uPx, uGlow, uDash, uT;
float sdBox(vec2 p, vec2 b) {
  vec2 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
}
void main() {
  vec2 h = uRect.zw * 0.5;
  float px = uPx;
  float d = abs(sdBox(vP, h));
  float line = smoothstep(uLine * 0.5 + px, uLine * 0.5 - px * 0.2, d);
  if (uDash > 0.0) {
    vec2 q = abs(vP) - h;
    float s = abs(q.x) < abs(q.y) ? vP.x : vP.y;
    line *= smoothstep(0.45, 0.55, abs(fract((s + uT * 30.0) / uDash) - 0.5) * 2.0);
  }
  vec4 c = vec4(uC, 1.0) * line;
  float fill = sdBox(vP, h) < 0.0 ? uFill : 0.0;
  c = max(c, vec4(uC * fill, fill));
  float best = 1e5;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      if (x == 0 && y == 0) continue;
      best = min(best, length(vP - vec2(float(x), float(y)) * h));
    }
  }
  float ky = -h.y - uS * 3.4;
  float kd = length(vP - vec2(0.0, ky));
  float stem = abs(vP.x) < uLine * 0.5 && vP.y < -h.y && vP.y > ky ? uKnob : 0.0;
  c = mix(c, vec4(uC, 1.0), stem * 0.9);
  best = min(best, mix(1e5, kd, step(0.5, uKnob)));
  float handleMask = step(0.05, uS);
  float disc = smoothstep(uS + px, uS - px * 0.2, best) * handleMask;
  float inner = smoothstep(uS - uLine * 1.1 + px, uS - uLine * 1.1 - px * 0.2, best) * handleMask;
  c = mix(c, vec4(uC, 1.0), disc);
  c = mix(c, vec4(1.0), inner);
  float g = uGlow * exp(-min(d, min(abs(sdBox(vP, h)), best)) * 0.08);
  c.rgb += uC * g;
  c.a = max(c.a, g * 0.55);
  o = c * uA;
}`;

interface GlyphEntry {
  ch: string;
  n: number;
  line: number;
  word: number;
  x: number;
  y: number;
  w: number;
  size: number;
  font: string;
  color: [number, number, number];
  top: number;
  bot: number;
  cx: number;
  cy: number;
  rect: [number, number, number, number];
  uv: [number, number, number, number];
}

interface LineMetrics {
  x: number;
  y: number;
  w: number;
  h: number;
  base: number;
}

interface GlyphAnimOut {
  dx: number;
  dy: number;
  rot: number;
  blur: number;
  clip: number;
  skew: number;
  scale: number;
  sx: number;
  sy: number;
  alpha: number;
  r: number;
  g: number;
  b: number;
}

type GlyphAnimFn = (glyph: GlyphEntry, out: GlyphAnimOut, block: InstancedTextBlock) => void;

interface TextBlockOptions {
  x: number;
  y: number;
  size: number;
  font: string;
  color: string;
  align: 'left' | 'center' | 'right';
  valign: 'top' | 'middle' | 'bottom' | 'base';
  leading: number;
  tracking: number;
  maxWidth: number;
  raster: number;
}

class InstancedTextBlock {
  readonly o: TextBlockOptions;
  readonly mat: THREE.RawShaderMaterial;
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.RawShaderMaterial>;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly tex: THREE.CanvasTexture;
  private readonly unitQuad: THREE.BufferGeometry;
  private readonly getPpu: () => number;
  private readonly outScratch: GlyphAnimOut = {
    dx: 0,
    dy: 0,
    rot: 0,
    blur: 0,
    clip: 0,
    skew: 0,
    scale: 1,
    sx: 1,
    sy: 1,
    alpha: 1,
    r: 1,
    g: 1,
    b: 1,
  };
  private readonly measureCanvas: HTMLCanvasElement;
  private readonly measureCtx: CanvasRenderingContext2D;

  text = '';
  alpha = 1;
  x = 0;
  y = 0;
  scale = 1;
  rotation = 0;
  width = 0;
  height = 0;
  n = 0;
  words = 0;
  box = { x: 0, y: 0, w: 0, h: 0 };
  glyphs: GlyphEntry[] = [];
  lines: LineMetrics[] = [];

  private buf: THREE.InstancedInterleavedBuffer | null = null;
  private max = 0;
  private ppuRaster = 0;
  private cellScratch: number[] = [];

  constructor(
    unitQuad: THREE.BufferGeometry,
    getPpu: () => number,
    opts: Partial<TextBlockOptions> = {},
  ) {
    this.unitQuad = unitQuad;
    this.getPpu = getPpu;
    this.o = {
      x: 0,
      y: 0,
      size: 48,
      font: 'display',
      color: '#ffffff',
      align: 'left',
      valign: 'top',
      leading: 1.12,
      tracking: 0,
      maxWidth: 0,
      raster: 1,
      ...opts,
    };
    this.x = this.o.x;
    this.y = this.o.y;

    this.measureCanvas = document.createElement('canvas');
    this.measureCtx = this.measureCanvas.getContext('2d')!;

    this.mat = new THREE.RawShaderMaterial({
      vertexShader: GLYPH_VERT,
      fragmentShader: GLYPH_FRAG,
      glslVersion: THREE.GLSL3,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      uniforms: {
        tA: { value: null },
        uPx: { value: new THREE.Vector2() },
        uAlpha: { value: 1 },
        uLinear: { value: 0 },
        uGain: { value: 1 },
        uFlip: { value: 0 },
        uPpu: { value: 1 },
      },
    });

    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d')!;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.NoColorSpace;
    this.tex.generateMipmaps = false;
    this.tex.minFilter = THREE.LinearFilter;
    this.tex.magFilter = THREE.LinearFilter;
    this.tex.premultiplyAlpha = false;
    this.tex.flipY = false;
    this.mat.uniforms.tA.value = this.tex;

    const geo = new THREE.InstancedBufferGeometry();
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.mesh.visible = false;
  }

  configure(text: string, opts: Partial<TextBlockOptions>): this {
    let needsLayout = text !== this.text;
    if (
      (opts.size !== undefined && Math.abs(opts.size - this.o.size) > 0.25) ||
      (opts.font !== undefined && opts.font !== this.o.font) ||
      (opts.align !== undefined && opts.align !== this.o.align) ||
      (opts.valign !== undefined && opts.valign !== this.o.valign) ||
      (opts.tracking !== undefined && Math.abs(opts.tracking - this.o.tracking) > 0.001) ||
      (opts.leading !== undefined && Math.abs(opts.leading - this.o.leading) > 0.001) ||
      (opts.maxWidth !== undefined && Math.abs(opts.maxWidth - this.o.maxWidth) > 0.5) ||
      (opts.color !== undefined && opts.color !== this.o.color)
    ) {
      needsLayout = true;
    }
    Object.assign(this.o, opts);
    if (opts.x !== undefined) this.x = opts.x;
    if (opts.y !== undefined) this.y = opts.y;
    if (needsLayout) {
      this.text = text;
      this.layout();
      this.ppuRaster = 0;
      this.rasterize();
    }
    return this;
  }

  refreshAtlasIfNeeded(): void {
    this.rasterize();
  }

  private layout(): void {
    const o = this.o;
    const mctx = this.measureCtx;
    const rawLines = this.text.split('\n');
    const baseRgb: [number, number, number] = [1, 1, 1];
    hexToRgb(o.color, baseRgb);

    const measureSpan = (chars: string[]): number[] => {
      mctx.font = formatFontSpec(o.font, o.size);
      const xs: number[] = new Array(chars.length);
      let span = '';
      for (let j = 0; j < chars.length; j++) {
        span += chars[j];
        const totalW = mctx.measureText(span).width;
        const charW = mctx.measureText(chars[j]).width;
        xs[j] = totalW - charW + j * o.tracking * o.size;
      }
      return xs;
    };

    const measureLineWidth = (chars: string[]): number => {
      if (chars.length === 0) return 0;
      mctx.font = formatFontSpec(o.font, o.size);
      const str = chars.join('');
      return mctx.measureText(str).width + Math.max(0, chars.length - 1) * o.tracking * o.size;
    };

    let lines: string[][] = rawLines.map((l) => Array.from(l));
    if (o.maxWidth > 0) {
      const wrapped: string[][] = [];
      for (const line of lines) {
        let current: string[] = [];
        let word: string[] = [];
        const flushWord = (): void => {
          if (word.length === 0) return;
          const candidate = current.concat(word);
          if (current.length > 0 && measureLineWidth(candidate) > o.maxWidth) {
            while (current.length > 0 && current[current.length - 1] === ' ') current.pop();
            wrapped.push(current);
            while (word.length > 0 && word[0] === ' ') word.shift();
            current = word;
          } else {
            current = candidate;
          }
          word = [];
        };
        for (const ch of line) {
          if (ch === ' ') {
            flushWord();
            word = [ch];
            flushWord();
          } else {
            word.push(ch);
          }
        }
        flushWord();
        wrapped.push(current);
      }
      lines = wrapped;
    }

    const lineHeight = o.size * o.leading;
    this.height = lines.length * lineHeight;
    this.width = 0;
    const lineWidths = lines.map((line) => {
      const w = measureLineWidth(line);
      this.width = Math.max(this.width, w);
      return w;
    });

    const yStart =
      o.valign === 'middle'
        ? -this.height / 2
        : o.valign === 'bottom'
          ? -this.height
          : o.valign === 'base'
            ? -lineHeight * 0.5 - o.size * 0.35
            : 0;

    this.glyphs = [];
    this.lines = [];
    let yCursor = 0;
    let wordIndex = 0;
    let glyphIndex = 0;

    mctx.font = formatFontSpec(o.font, o.size);

    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      const line = lines[lineIdx];
      const lw = lineWidths[lineIdx];
      const xStart = o.align === 'center' ? -lw / 2 : o.align === 'right' ? -lw : 0;
      const base = yStart + yCursor + lineHeight * 0.5 + o.size * 0.35;
      this.lines.push({ x: xStart, y: yStart + yCursor, w: lw, h: lineHeight, base });

      const xs = measureSpan(line);
      let inWord = false;
      for (let charIdx = 0; charIdx < line.length; charIdx++) {
        const ch = line[charIdx];
        if (ch === ' ') {
          inWord = false;
          continue;
        }
        if (!inWord) {
          wordIndex++;
          inWord = true;
        }
        const charW = mctx.measureText(ch).width;
        const gx = xStart + xs[charIdx];
        this.glyphs.push({
          ch,
          n: glyphIndex++,
          line: lineIdx,
          word: wordIndex - 1,
          x: gx,
          y: base,
          w: charW,
          size: o.size,
          font: o.font,
          color: [baseRgb[0], baseRgb[1], baseRgb[2]],
          top: yStart + yCursor,
          bot: yStart + yCursor + lineHeight,
          cx: gx + charW / 2,
          cy: yStart + yCursor + lineHeight / 2,
          rect: [0, 0, 0, 0],
          uv: [0, 0, 0, 0],
        });
      }
      yCursor += lineHeight;
    }

    this.n = glyphIndex;
    this.words = wordIndex;
    this.box.x = o.align === 'center' ? -this.width / 2 : o.align === 'right' ? -this.width : 0;
    this.box.y = yStart;
    this.box.w = this.width;
    this.box.h = this.height;

    if (glyphIndex > this.max || !this.buf) {
      this.max = Math.max(32, glyphIndex);
      const geo = new THREE.InstancedBufferGeometry();
      geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
      const idx = this.unitQuad.getIndex();
      if (idx) geo.setIndex(idx.clone());
      geo.setAttribute('position', this.unitQuad.getAttribute('position').clone());

      this.buf = new THREE.InstancedInterleavedBuffer(new Float32Array(this.max * 24), 24, 1);
      this.buf.setUsage(THREE.DynamicDrawUsage);
      const attrNames = ['iRect', 'iUv', 'iT', 'iF', 'iC', 'iX'] as const;
      for (let i = 0; i < attrNames.length; i++) {
        geo.setAttribute(attrNames[i], new THREE.InterleavedBufferAttribute(this.buf, 4, i * 4));
      }
      this.mesh.geometry.dispose();
      this.mesh.geometry = geo;
    }
    this.mesh.geometry.instanceCount = glyphIndex;
  }

  private rasterize(): void {
    const ppu = Math.min(this.getPpu() * this.o.raster, 6);
    if (Math.abs(ppu - this.ppuRaster) < 0.001) return;
    this.ppuRaster = ppu;
    if (this.glyphs.length === 0) return;

    const padOf = (g: GlyphEntry): number => g.size * 0.3 + 3;
    let totalArea = 0;
    for (let i = 0; i < this.glyphs.length; i++) {
      const g = this.glyphs[i];
      const pad = padOf(g);
      totalArea += (g.w + 2 * pad) * (g.size * 1.5 + 2 * pad) * ppu * ppu;
    }
    const atlasW = Math.min(8192, Math.max(64, Math.ceil(Math.sqrt(totalArea) * 1.15 + 64)));

    let cx = 1;
    let cy = 1;
    let rowH = 0;
    const neededLen = this.glyphs.length * 4;
    if (this.cellScratch.length < neededLen) this.cellScratch.length = neededLen;

    for (let i = 0; i < this.glyphs.length; i++) {
      const g = this.glyphs[i];
      const pad = padOf(g);
      const cellW = Math.max(1, Math.ceil((g.w + 2 * pad) * ppu));
      const cellH = Math.max(1, Math.ceil((g.size * 1.25 + 2 * pad) * ppu));
      if (cx + cellW + 1 > atlasW) {
        cx = 1;
        cy += rowH + 1;
        rowH = 0;
      }
      const base = i * 4;
      this.cellScratch[base] = cx;
      this.cellScratch[base + 1] = cy;
      this.cellScratch[base + 2] = cellW;
      this.cellScratch[base + 3] = cellH;
      cx += cellW + 1;
      rowH = Math.max(rowH, cellH);
    }

    const atlasH = Math.max(4, cy + rowH + 1);
    if (this.canvas.width !== atlasW || this.canvas.height !== atlasH) {
      this.canvas.width = atlasW;
      this.canvas.height = atlasH;
      this.tex.dispose();
    }

    const ctx = this.ctx;
    ctx.clearRect(0, 0, atlasW, atlasH);
    ctx.fillStyle = '#fff';
    ctx.textBaseline = 'alphabetic';

    for (let i = 0; i < this.glyphs.length; i++) {
      const g = this.glyphs[i];
      const base = i * 4;
      const x = this.cellScratch[base];
      const y = this.cellScratch[base + 1];
      const cw = this.cellScratch[base + 2];
      const ch = this.cellScratch[base + 3];
      const pad = padOf(g);
      ctx.font = formatFontSpec(g.font, g.size * ppu);
      ctx.fillText(g.ch, x + pad * ppu, y + (pad + g.size * 0.95) * ppu);
      g.rect[0] = g.x - pad;
      g.rect[1] = g.y - pad - g.size * 0.95;
      g.rect[2] = cw / ppu;
      g.rect[3] = ch / ppu;
      g.uv[0] = x / atlasW;
      g.uv[1] = y / atlasH;
      g.uv[2] = cw / atlasW;
      g.uv[3] = ch / atlasH;
    }

    this.tex.needsUpdate = true;
    (this.mat.uniforms.uPx.value as THREE.Vector2).set(1 / atlasW, 1 / atlasH);
    this.mat.uniforms.uPpu.value = ppu;
  }

  animate(fn?: GlyphAnimFn): this {
    if (!this.buf || this.glyphs.length === 0) {
      this.mesh.visible = false;
      return this;
    }
    this.rasterize();
    const arr = this.buf.array as Float32Array;
    const out = this.outScratch;

    for (let idx = 0; idx < this.glyphs.length; idx++) {
      const glyph = this.glyphs[idx];
      out.dx = 0;
      out.dy = 0;
      out.rot = 0;
      out.blur = 0;
      out.clip = 0;
      out.skew = 0;
      out.scale = 1;
      out.sx = 1;
      out.sy = 1;
      out.alpha = 1;
      out.r = glyph.color[0];
      out.g = glyph.color[1];
      out.b = glyph.color[2];
      if (fn) fn(glyph, out, this);

      const offset = idx * 24;
      arr[offset] = glyph.rect[0];
      arr[offset + 1] = glyph.rect[1];
      arr[offset + 2] = glyph.rect[2];
      arr[offset + 3] = glyph.rect[3];
      arr[offset + 4] = glyph.uv[0];
      arr[offset + 5] = glyph.uv[1];
      arr[offset + 6] = glyph.uv[2];
      arr[offset + 7] = glyph.uv[3];
      arr[offset + 8] = out.dx;
      arr[offset + 9] = out.dy;
      arr[offset + 10] = out.scale;
      arr[offset + 11] = out.rot;
      arr[offset + 12] = out.alpha;
      arr[offset + 13] = out.blur;
      arr[offset + 14] = out.clip;
      arr[offset + 15] = out.skew;
      arr[offset + 16] = out.r;
      arr[offset + 17] = out.g;
      arr[offset + 18] = out.b;
      arr[offset + 19] = 1;
      arr[offset + 20] = out.sx;
      arr[offset + 21] = out.sy;
      arr[offset + 22] = glyph.top;
      arr[offset + 23] = glyph.bot;
    }

    this.buf.needsUpdate = true;
    this.mat.uniforms.uAlpha.value = this.alpha;
    this.mesh.position.set(this.x, this.y, 0);
    this.mesh.scale.setScalar(this.scale);
    this.mesh.rotation.z = this.rotation;
    this.mesh.visible = this.alpha > 0.002 && this.n > 0;
    return this;
  }

  hide(): void {
    this.mesh.visible = false;
  }

  dispose(): void {
    this.tex.dispose();
    this.mat.dispose();
    this.mesh.geometry.dispose();
  }
}

export class SelectBox {
  readonly mat: THREE.RawShaderMaterial;
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.RawShaderMaterial>;
  private readonly base: { handle: number; line: number };
  private readonly rgbScratch: [number, number, number] = [1, 1, 1];

  constructor(
    opts: {
      color?: string;
      handle?: number;
      line?: number;
      knob?: boolean;
      glow?: number;
      fill?: number;
    } = {},
  ) {
    const {
      color = '#55e7ff',
      handle = 0,
      line = 2.0,
      knob = false,
      glow = 0.45,
      fill = 0.9,
    } = opts;
    hexToRgb(color, this.rgbScratch);
    this.mat = new THREE.RawShaderMaterial({
      vertexShader: SELECT_BOX_VERT,
      fragmentShader: SELECT_BOX_FRAG,
      glslVersion: THREE.GLSL3,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      uniforms: {
        uRect: { value: new THREE.Vector4() },
        uC: { value: new THREE.Vector3(this.rgbScratch[0], this.rgbScratch[1], this.rgbScratch[2]) },
        uA: { value: 0 },
        uS: { value: handle },
        uLine: { value: line },
        uKnob: { value: knob ? 1 : 0 },
        uFill: { value: fill },
        uPad: { value: 64 },
        uRot: { value: 0 },
        uPx: { value: 0.7 },
        uGlow: { value: glow },
        uDash: { value: 0 },
        uT: { value: 0 },
      },
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 20;
    this.mesh.visible = false;
    this.base = { handle, line };
    this.set(0, 0, 10, 2);
  }

  set(x: number, y: number, w: number, h: number, rot = 0): this {
    const u = this.mat.uniforms;
    (u.uRect.value as THREE.Vector4).set(x, y, w, h);
    u.uRot.value = rot;
    u.uPad.value = 32 + this.base.handle * 6;
    return this;
  }

  alpha(a: number): this {
    this.mat.uniforms.uA.value = a;
    this.mesh.visible = a > 0.002;
    return this;
  }

  color(hex: string): this {
    hexToRgb(hex, this.rgbScratch);
    (this.mat.uniforms.uC.value as THREE.Vector3).set(
      this.rgbScratch[0],
      this.rgbScratch[1],
      this.rgbScratch[2],
    );
    return this;
  }

  glow(g: number): this {
    this.mat.uniforms.uGlow.value = g;
    return this;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}

interface ActiveCue {
  kind: CinemaCueKind;
  title: string;
  subtitle: string;
  tone: CinemaTypographyTone;
  duration: number;
  elapsed: number;
}

const TONE_COLORS: Record<CinemaTypographyTone, { title: string; subtitle: string; accent: string }> = {
  gold: { title: '#f4feff', subtitle: '#ffcf4a', accent: '#ffcf4a' },
  cyan: { title: '#f4feff', subtitle: '#55e7ff', accent: '#55e7ff' },
  magenta: { title: '#f4feff', subtitle: '#ff8ab5', accent: '#ff3d7f' },
};

export class CinemaTypography {
  private readonly unitQuad: THREE.BufferGeometry;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.OrthographicCamera;
  private readonly titleBlock: InstancedTextBlock;
  private readonly subtitleBlock: InstancedTextBlock;
  private readonly accentRule: SelectBox;
  private readonly savedViewport = new THREE.Vector4();
  private readonly drawBufSize = new THREE.Vector2();

  private currentPpu = 1;
  private layoutW = 1440;
  private layoutH = 900;
  private layoutDirty = true;
  private disposed = false;
  private reducedMotion = false;
  private cue: ActiveCue | null = null;

  // Cached per-cue layout metrics (zero allocation during update/render)
  private ruleX = 0;
  private ruleY = 0;
  private ruleW = 0;
  private ruleAlign: 'left' | 'center' = 'left';
  private cueInProgress = 0;
  private cueOutProgress = 0;
  private cueCountProgress = 0;

  private readonly motionQuery: MediaQueryList | null;
  private readonly onMotionChange = (e: MediaQueryListEvent): void => {
    this.reducedMotion = e.matches;
  };

  private readonly animateTitleFn: GlyphAnimFn = (g, out, block) => {
    if (!this.cue) return;
    if (this.reducedMotion) {
      out.alpha = ease.out2(this.cueInProgress) * (1 - ease.in3(this.cueOutProgress));
      return;
    }
    if (this.cue.kind === 'opening') {
      const count = block.n;
      const stagger = 0.35;
      const delay = count > 1 ? (g.n / (count - 1)) * stagger : 0;
      const uIn = clamp((this.cueInProgress - delay) / (1 - stagger));
      const uOut = clamp((this.cueOutProgress - delay * 0.5) / (1 - stagger * 0.5));
      const eIn = ease.out4(uIn);
      const eOut = ease.in3(uOut);
      out.alpha = ease.out2(uIn) * (1 - eOut);
      out.blur = (1 - eIn + eOut * 1.15) * g.size * 0.28;
      out.dx = (1 - eIn) * g.size * 0.14;
      out.scale = 1 + (1 - eIn) * 0.06;
    } else if (this.cue.kind === 'countdown') {
      const eIn = ease.out4(this.cueCountProgress);
      const eOut = ease.in3(this.cueOutProgress);
      out.alpha = ease.out2(clamp01(this.cueCountProgress * 2.2)) * (1 - eOut);
      out.blur = (1 - eIn) * g.size * 0.26 + eOut * g.size * 0.18;
      out.scale = 1 + (1 - eIn) * 0.24 - eOut * 0.08;
    } else {
      const count = block.n;
      const stagger = 0.32;
      const delay = count > 1 ? (g.n / (count - 1)) * stagger : 0;
      const uIn = clamp((this.cueInProgress - delay) / (1 - stagger));
      const uOut = clamp((this.cueOutProgress - delay * 0.4) / (1 - stagger * 0.4));
      const eIn = ease.out4(uIn);
      const eOut = ease.in3(uOut);
      out.dy = (1 - eIn) * g.size * 0.95 - eOut * g.size * 0.65;
      out.clip = 1;
      out.blur = (1 - eIn) * g.size * 0.14 + eOut * g.size * 0.12;
      out.alpha = uIn > 0 ? 1 - eOut : 0;
    }
  };

  private readonly animateSubtitleFn: GlyphAnimFn = (g, out, block) => {
    if (!this.cue) return;
    if (this.reducedMotion) {
      out.alpha = ease.out2(this.cueInProgress) * (1 - ease.in3(this.cueOutProgress));
      return;
    }
    const subIn = clamp01((this.cueInProgress - 0.18) / 0.82);
    const count = block.n;
    const stagger = 0.28;
    const delay = count > 1 ? (g.n / (count - 1)) * stagger : 0;
    const uIn = clamp((subIn - delay) / (1 - stagger));
    const uOut = clamp((this.cueOutProgress - delay * 0.4) / (1 - stagger * 0.4));
    const eIn = ease.out4(uIn);
    const eOut = ease.in3(uOut);
    out.dy = (1 - eIn) * g.size * 1.1 - eOut * g.size * 0.8;
    out.clip = 1;
    out.blur = eOut * g.size * 0.15;
    out.alpha = uIn > 0 ? 1 - eOut : 0;
  };

  constructor() {
    this.motionQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    this.reducedMotion = Boolean(this.motionQuery?.matches);
    this.motionQuery?.addEventListener('change', this.onMotionChange);

    this.unitQuad = new THREE.BufferGeometry();
    this.unitQuad.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5]), 2),
    );
    this.unitQuad.setIndex([0, 1, 2, 0, 2, 3]);

    const getPpu = (): number => this.currentPpu;
    this.titleBlock = new InstancedTextBlock(this.unitQuad, getPpu, { font: 'displayBold' });
    this.subtitleBlock = new InstancedTextBlock(this.unitQuad, getPpu, { font: 'mono' });
    this.accentRule = new SelectBox({
      color: '#55e7ff',
      handle: 0,
      line: 2.0,
      knob: false,
      glow: 0.5,
      fill: 0.92,
    });

    this.scene = new THREE.Scene();
    this.scene.matrixWorldAutoUpdate = true;
    this.scene.add(this.titleBlock.mesh);
    this.scene.add(this.subtitleBlock.mesh);
    this.scene.add(this.accentRule.mesh);

    this.camera = new THREE.OrthographicCamera(0, 1440, 0, 900, -10, 10);
    this.camera.position.z = 5;
  }

  triggerOpeningTitle(title = 'WORLD HYDRO LEAGUE', subtitle = 'DEEP-DIVE LAUNCH'): void {
    if (this.disposed) return;
    this.cue = {
      kind: 'opening',
      title,
      subtitle,
      tone: 'cyan',
      duration: this.reducedMotion ? 1.8 : 3.2,
      elapsed: 0,
    };
    this.layoutDirty = true;
    this.applyCueLayout();
    this.applyCueFrame();
  }

  triggerCountdownBeat(label: CountdownBeatLabel): void {
    if (this.disposed) return;
    const isGo = label === 'GO!';
    this.cue = {
      kind: 'countdown',
      title: label,
      subtitle: '',
      tone: isGo ? 'gold' : 'cyan',
      duration: this.reducedMotion ? 0.65 : isGo ? 1.15 : 0.88,
      elapsed: 0,
    };
    this.layoutDirty = true;
    this.applyCueLayout();
    this.applyCueFrame();
  }

  triggerMilestone(
    title: string,
    subtitle = '',
    tone: CinemaTypographyTone = 'gold',
  ): void {
    if (this.disposed) return;
    this.cue = {
      kind: 'milestone',
      title,
      subtitle,
      tone,
      duration: this.reducedMotion ? 1.5 : 2.5,
      elapsed: 0,
    };
    this.layoutDirty = true;
    this.applyCueLayout();
    this.applyCueFrame();
  }

  clear(): void {
    this.cue = null;
    this.titleBlock.hide();
    this.subtitleBlock.hide();
    this.accentRule.alpha(0);
  }

  update(dt: number): void {
    if (this.disposed || !this.cue) return;
    this.cue.elapsed += Math.max(0, dt);
    if (this.cue.elapsed >= this.cue.duration) {
      this.clear();
      return;
    }
    this.applyCueFrame();
  }

  render(
    renderer: THREE.WebGLRenderer,
    dstOrNull: THREE.WebGLRenderTarget | null,
    width: number,
    height: number,
  ): void {
    if (this.disposed || !this.cue) return;
    if (width <= 0 || height <= 0) return;

    const dpr = Math.max(1, renderer.getPixelRatio());
    renderer.getDrawingBufferSize(this.drawBufSize);
    const isBufferDims =
      dstOrNull !== null ||
      (Math.abs(width - this.drawBufSize.x) <= 2 && dpr > 1);
    const logicalW = Math.max(1, isBufferDims ? width / dpr : width);
    const logicalH = Math.max(1, isBufferDims ? height / dpr : height);

    const nextPpu = clamp(dpr, 1, 3.5);
    if (
      Math.abs(logicalW - this.layoutW) > 1 ||
      Math.abs(logicalH - this.layoutH) > 1 ||
      Math.abs(nextPpu - this.currentPpu) > 0.01
    ) {
      this.layoutW = logicalW;
      this.layoutH = logicalH;
      this.currentPpu = nextPpu;
      this.camera.left = 0;
      this.camera.right = logicalW;
      this.camera.top = 0;
      this.camera.bottom = logicalH;
      this.camera.updateProjectionMatrix();
      this.layoutDirty = true;
    }

    if (this.layoutDirty) {
      this.applyCueLayout();
      this.applyCueFrame();
    }

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevTone = renderer.toneMapping;
    const prevScissorTest = renderer.getScissorTest();
    renderer.getViewport(this.savedViewport);

    try {
      renderer.autoClear = false;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.setScissorTest(false);
      if (dstOrNull) {
        renderer.setRenderTarget(dstOrNull);
        renderer.setViewport(0, 0, dstOrNull.width, dstOrNull.height);
      } else {
        renderer.setRenderTarget(null);
        renderer.setViewport(0, 0, logicalW, logicalH);
      }
      renderer.render(this.scene, this.camera);
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = prevAutoClear;
      renderer.toneMapping = prevTone;
      renderer.setViewport(this.savedViewport);
      renderer.setScissorTest(prevScissorTest);
    }
  }

  warmup(renderer: THREE.WebGLRenderer): void {
    if (this.disposed) return;
    const prevCue = this.cue;
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevTone = renderer.toneMapping;
    const prevScissorTest = renderer.getScissorTest();
    renderer.getViewport(this.savedViewport);

    try {
      this.titleBlock.configure('A', { size: 32, x: 0, y: 0, align: 'left', valign: 'top' });
      this.titleBlock.alpha = 0;
      this.titleBlock.animate();
      this.titleBlock.mesh.visible = true;
      this.subtitleBlock.configure('B', { size: 16, x: 0, y: 0, align: 'left', valign: 'top' });
      this.subtitleBlock.alpha = 0;
      this.subtitleBlock.animate();
      this.subtitleBlock.mesh.visible = true;
      this.accentRule.set(0, 0, 32, 2).alpha(0.01);

      renderer.autoClear = false;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.setScissorTest(false);
      renderer.compile(this.scene, this.camera);
    } finally {
      this.cue = prevCue;
      if (!prevCue) {
        this.titleBlock.hide();
        this.subtitleBlock.hide();
        this.accentRule.alpha(0);
      } else {
        this.layoutDirty = true;
        this.applyCueLayout();
        this.applyCueFrame();
      }
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = prevAutoClear;
      renderer.toneMapping = prevTone;
      renderer.setViewport(this.savedViewport);
      renderer.setScissorTest(prevScissorTest);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();
    this.motionQuery?.removeEventListener('change', this.onMotionChange);
    this.titleBlock.dispose();
    this.subtitleBlock.dispose();
    this.accentRule.dispose();
    this.unitQuad.dispose();
  }

  private applyCueLayout(): void {
    this.layoutDirty = false;
    if (!this.cue) return;

    const w = this.layoutW;
    const h = this.layoutH;
    const isPortrait = w < h;
    const isShort = h <= 460;
    const marginX = Math.max(20, Math.round(w * 0.055));
    const maxSafeW = Math.max(160, w - marginX * 2);
    const palette = TONE_COLORS[this.cue.tone];

    if (this.cue.kind === 'opening') {
      const titleSize = isPortrait
        ? clamp(w * 0.088, 22, 38)
        : isShort
          ? clamp(h * 0.11, 24, 42)
          : clamp(Math.min(w * 0.044, h * 0.07), 32, 62);
      const subSize = Math.max(12, Math.round(titleSize * 0.34));
      // Place in upper-left cinema title-safe band so opening echo cards and waterline remain clear
      const anchorX = marginX;
      const anchorY = isPortrait
        ? Math.max(66, Math.round(h * 0.11))
        : isShort
          ? Math.max(24, Math.round(h * 0.08))
          : Math.max(40, Math.round(h * 0.085));

      this.titleBlock.configure(this.cue.title, {
        x: anchorX,
        y: anchorY,
        size: titleSize,
        font: 'displayBold',
        color: palette.title,
        align: 'left',
        valign: 'top',
        leading: 1.04,
        tracking: 0.02,
        maxWidth: maxSafeW,
        raster: 1,
      });
      this.titleBlock.scale = this.titleBlock.width > maxSafeW ? maxSafeW / this.titleBlock.width : 1;

      const titleBottom = anchorY + this.titleBlock.height * this.titleBlock.scale;
      const ruleOffset = Math.max(6, Math.round(titleSize * 0.16));
      this.ruleX = anchorX;
      this.ruleY = titleBottom + ruleOffset;
      this.ruleW = Math.min(maxSafeW, Math.max(120, this.titleBlock.width * this.titleBlock.scale * 0.72));
      this.ruleAlign = 'left';

      if (this.cue.subtitle) {
        this.subtitleBlock.configure(this.cue.subtitle, {
          x: anchorX,
          y: this.ruleY + ruleOffset + 4,
          size: subSize,
          font: 'mono',
          color: palette.subtitle,
          align: 'left',
          valign: 'top',
          leading: 1.1,
          tracking: 0.14,
          maxWidth: maxSafeW,
          raster: 1,
        });
        this.subtitleBlock.scale =
          this.subtitleBlock.width > maxSafeW ? maxSafeW / this.subtitleBlock.width : 1;
      }
    } else if (this.cue.kind === 'countdown') {
      const isGo = this.cue.title === 'GO!';
      const titleSize = isPortrait
        ? clamp(w * (isGo ? 0.21 : 0.25), 54, 108)
        : isShort
          ? clamp(h * (isGo ? 0.22 : 0.27), 48, 102)
          : clamp(Math.min(w, h) * (isGo ? 0.115 : 0.14), 64, 120);
      const anchorX = w * 0.5;
      const anchorY = h * (isPortrait ? 0.185 : isShort ? 0.17 : 0.11);

      this.titleBlock.configure(this.cue.title, {
        x: anchorX,
        y: anchorY,
        size: titleSize,
        font: 'displayBold',
        color: isGo ? '#ffcf4a' : '#f4feff',
        align: 'center',
        valign: 'middle',
        leading: 1.0,
        tracking: isGo ? 0.04 : 0.01,
        maxWidth: 0,
        raster: 1,
      });
      this.titleBlock.scale = this.titleBlock.width > maxSafeW ? maxSafeW / this.titleBlock.width : 1;

      this.ruleW = Math.min(maxSafeW * 0.7, Math.max(88, this.titleBlock.width * this.titleBlock.scale * 1.15));
      this.ruleX = anchorX;
      this.ruleY = anchorY + (this.titleBlock.height * this.titleBlock.scale) * 0.44 + 8;
      this.ruleAlign = 'center';
      this.subtitleBlock.hide();
    } else {
      const titleSize = isPortrait
        ? clamp(w * 0.082, 20, 36)
        : isShort
          ? clamp(h * 0.105, 22, 38)
          : clamp(Math.min(w * 0.036, h * 0.056), 26, 48);
      const subSize = Math.max(12, Math.round(titleSize * 0.36));
      const anchorX = w * 0.5;
      const anchorY = Math.max(24, Math.round(h * (isPortrait ? 0.14 : isShort ? 0.08 : 0.068)));

      this.titleBlock.configure(this.cue.title, {
        x: anchorX,
        y: anchorY,
        size: titleSize,
        font: 'displayBold',
        color: palette.title,
        align: 'center',
        valign: 'top',
        leading: 1.06,
        tracking: 0.04,
        maxWidth: maxSafeW,
        raster: 1,
      });
      this.titleBlock.scale = this.titleBlock.width > maxSafeW ? maxSafeW / this.titleBlock.width : 1;

      const titleBottom = anchorY + this.titleBlock.height * this.titleBlock.scale;
      const ruleOffset = Math.max(5, Math.round(titleSize * 0.15));
      this.ruleW = Math.min(maxSafeW * 0.86, Math.max(100, this.titleBlock.width * this.titleBlock.scale * 0.85));
      this.ruleX = anchorX;
      this.ruleY = titleBottom + ruleOffset;
      this.ruleAlign = 'center';

      if (this.cue.subtitle) {
        this.subtitleBlock.configure(this.cue.subtitle, {
          x: anchorX,
          y: this.ruleY + ruleOffset + 4,
          size: subSize,
          font: 'mono',
          color: palette.subtitle,
          align: 'center',
          valign: 'top',
          leading: 1.1,
          tracking: 0.12,
          maxWidth: maxSafeW,
          raster: 1,
        });
        this.subtitleBlock.scale =
          this.subtitleBlock.width > maxSafeW ? maxSafeW / this.subtitleBlock.width : 1;
      }
    }

    this.accentRule.color(palette.accent);
    this.accentRule.glow(this.cue.kind === 'countdown' ? 0.65 : 0.45);
  }

  private applyCueFrame(): void {
    if (!this.cue) return;
    const t = this.cue.elapsed;
    const dur = this.cue.duration;

    if (this.cue.kind === 'countdown') {
      const inDur = this.reducedMotion ? 0.12 : 0.22;
      const outStart = dur - (this.reducedMotion ? 0.18 : 0.26);
      this.cueCountProgress = clamp01(t / inDur);
      this.cueInProgress = this.cueCountProgress;
      this.cueOutProgress = t > outStart ? clamp01((t - outStart) / (dur - outStart)) : 0;
    } else if (this.cue.kind === 'opening') {
      const inDur = this.reducedMotion ? 0.35 : 0.85;
      const outStart = dur - (this.reducedMotion ? 0.4 : 0.78);
      this.cueInProgress = clamp01(t / inDur);
      this.cueOutProgress = t > outStart ? clamp01((t - outStart) / (dur - outStart)) : 0;
    } else {
      const inDur = this.reducedMotion ? 0.3 : 0.62;
      const outStart = dur - (this.reducedMotion ? 0.35 : 0.62);
      this.cueInProgress = clamp01(t / inDur);
      this.cueOutProgress = t > outStart ? clamp01((t - outStart) / (dur - outStart)) : 0;
    }

    this.titleBlock.alpha = 1;
    this.titleBlock.animate(this.animateTitleFn);

    if (this.cue.subtitle) {
      this.subtitleBlock.alpha = 1;
      this.subtitleBlock.animate(this.animateSubtitleFn);
    } else {
      this.subtitleBlock.hide();
    }

    const ruleIn = this.reducedMotion
      ? ease.out2(this.cueInProgress)
      : ease.out3(clamp01((this.cueInProgress - 0.08) / 0.72));
    const ruleOut = 1 - ease.in3(this.cueOutProgress);
    const activeW = Math.max(2, this.ruleW * ruleIn);
    const rx = this.ruleAlign === 'center' ? this.ruleX - activeW * 0.5 : this.ruleX;
    this.accentRule.set(rx, this.ruleY, activeW, 2.2);
    this.accentRule.alpha(ruleIn * ruleOut * 0.92);
  }
}

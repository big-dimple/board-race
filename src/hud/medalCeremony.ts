import machoMedalUrl from '../assets/achievements/macho-medal.webp';

type MedalTier = 'ordinary' | 'excellent';

const TAU = Math.PI * 2;

interface MetallicRibbonSpark {
  angle: number;
  orbit: number;
  reach: number;
  length: number;
  thickness: number;
  speed: number;
  phase: number;
  cyan: boolean;
}

const MEDAL_SPARKS: readonly MetallicRibbonSpark[] = Array.from({ length: 28 }, (_, i) => ({
  angle: i * 2.399963 + (i % 3) * 0.09,
  orbit: 0.14 + (i % 6) * 0.045,
  reach: 0.18 + (i % 7) * 0.055,
  length: 0.028 + (i % 4) * 0.012,
  thickness: 0.85 + (i % 3) * 0.4,
  speed: 0.42 + (i % 5) * 0.07,
  phase: (i * 0.193) % 1,
  cyan: i % 5 === 0,
}));

/** One low-resolution canvas for the entire medal ceremony. */
export class MedalCeremonyCanvas {
  readonly canvas: HTMLCanvasElement;
  private readonly medalArt: HTMLImageElement | null = null;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private width = 0;
  private height = 0;
  private ratio = 1;

  constructor(parent: HTMLElement, withMedalArt = false) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'hud-medal-canvas';
    this.canvas.setAttribute('aria-hidden', 'true');
    parent.appendChild(this.canvas);
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Medal ceremony requires Canvas2D');
    this.ctx = ctx;

    if (withMedalArt) {
      this.medalArt = document.createElement('img');
      this.medalArt.className = 'hud-medal-art';
      this.medalArt.src = machoMedalUrl;
      this.medalArt.alt = '';
      this.medalArt.setAttribute('aria-hidden', 'true');
      parent.appendChild(this.medalArt);
    }
  }

  render(elapsed: number, duration: number, tier: MedalTier): void {
    this.resize();
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const [cx, cy] = this.focalCenter(w, h);
    const scale = Math.min(w, h);
    const isExcellent = tier === 'excellent';

    if (!this.reducedMotion) {
      this.drawOrbitalBackdrop(ctx, cx, cy, w, h, scale, elapsed, isExcellent);
      this.drawRibbonSparks(ctx, cx, cy, scale, elapsed, isExcellent);
    } else {
      this.drawReducedBackdrop(ctx, cx, cy, scale, isExcellent);
    }

    if (this.medalArt) {
      this.medalArt.dataset.tier = tier;
    }

    if (!this.reducedMotion && elapsed > duration - 0.8) {
      const fade = Math.max(0, (elapsed - (duration - 0.8)) / 0.8);
      ctx.fillStyle = `rgba(4,7,20,${fade * 0.24})`;
      ctx.fillRect(0, 0, w, h);
    }
  }

  clear(): void {
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    const ratio = Math.min(devicePixelRatio || 1, 1.25);
    if (width === this.width && height === this.height && ratio === this.ratio) return;
    this.width = width;
    this.height = height;
    this.ratio = ratio;
    this.canvas.width = Math.round(width * ratio);
    this.canvas.height = Math.round(height * ratio);
  }

  private focalCenter(w: number, h: number): [number, number] {
    if (this.medalArt) {
      const canvasRect = this.canvas.getBoundingClientRect();
      const artRect = this.medalArt.getBoundingClientRect();
      if (artRect.width > 8 && canvasRect.width > 8) {
        return [
          artRect.left - canvasRect.left + artRect.width * 0.5,
          artRect.top - canvasRect.top + artRect.height * 0.5,
        ];
      }
      return [w < 600 && h > w ? w * 0.5 : w * 0.28, h * 0.5];
    }
    return [w * 0.5, h * 0.42];
  }

  private drawOrbitalBackdrop(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    w: number,
    h: number,
    scale: number,
    t: number,
    isExcellent: boolean,
  ): void {
    const intro = Math.min(1, Math.max(0, t / 0.48));
    const easeIntro = 1 - Math.pow(1 - intro, 2.2);
    const radius = scale * (this.medalArt ? 0.25 : 0.28) * (0.84 + 0.16 * easeIntro);

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    // Soft radial lens glow
    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius * 2.1);
    glow.addColorStop(0, `rgba(255,248,214,${(isExcellent ? 0.36 : 0.26) * easeIntro})`);
    glow.addColorStop(0.32, `rgba(255,207,74,${(isExcellent ? 0.18 : 0.12) * easeIntro})`);
    glow.addColorStop(0.68, `rgba(85,231,255,${0.06 * easeIntro})`);
    glow.addColorStop(1, 'rgba(255,207,74,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);

    // Subtle horizontal anamorphic lens flare
    const flareW = Math.min(w * 0.48, radius * 2.5);
    const flareH = Math.max(1.5, scale * 0.0055);
    const flare = ctx.createLinearGradient(cx - flareW, cy, cx + flareW, cy);
    flare.addColorStop(0, 'rgba(255,207,74,0)');
    flare.addColorStop(0.35, `rgba(255,219,115,${0.20 * easeIntro})`);
    flare.addColorStop(0.5, `rgba(255,252,232,${(isExcellent ? 0.48 : 0.34) * easeIntro})`);
    flare.addColorStop(0.65, `rgba(85,231,255,${0.18 * easeIntro})`);
    flare.addColorStop(1, 'rgba(85,231,255,0)');
    ctx.fillStyle = flare;
    ctx.fillRect(cx - flareW, cy - flareH * 0.5, flareW * 2, flareH);

    // Primary brushed-gold orbital halo
    this.drawBrushedRing(ctx, cx, cy, radius * 1.12, radius * 0.44, -0.22 + t * 0.16, 0.72 * easeIntro, scale, false);
    this.drawBrushedRing(ctx, cx, cy, radius * 1.32, radius * 0.52, 0.28 - t * 0.12, 0.44 * easeIntro, scale, true);

    // Hairline calibration circle
    ctx.strokeStyle = `rgba(255,228,154,${0.22 * easeIntro})`;
    ctx.lineWidth = Math.max(1, scale * 0.0014);
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 1.02, 0, TAU);
    ctx.stroke();

    // Expanding initial slam ripple
    if (t < 0.75) {
      const ripple = 1 - t / 0.75;
      ctx.strokeStyle = `rgba(255,244,198,${ripple * 0.42})`;
      ctx.lineWidth = Math.max(1.2, scale * 0.003 * ripple);
      ctx.beginPath();
      ctx.arc(cx, cy, radius * (0.75 + (1 - ripple) * 1.35), 0, TAU);
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawBrushedRing(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    rot: number,
    alpha: number,
    scale: number,
    cyanHint: boolean,
  ): void {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rot);

    const grad = ctx.createLinearGradient(-rx, 0, rx, 0);
    if (cyanHint) {
      grad.addColorStop(0, `rgba(85,231,255,${alpha * 0.14})`);
      grad.addColorStop(0.5, `rgba(255,242,196,${alpha * 0.75})`);
      grad.addColorStop(1, `rgba(85,231,255,${alpha * 0.42})`);
    } else {
      grad.addColorStop(0, `rgba(255,207,74,${alpha * 0.16})`);
      grad.addColorStop(0.5, `rgba(255,248,214,${alpha})`);
      grad.addColorStop(1, `rgba(255,207,74,${alpha * 0.24})`);
    }

    ctx.strokeStyle = grad;
    ctx.lineWidth = Math.max(1.2, scale * 0.0022);
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, TAU);
    ctx.stroke();

    ctx.fillStyle = `rgba(255,253,240,${alpha * 0.88})`;
    ctx.beginPath();
    ctx.arc(rx, 0, Math.max(1.4, scale * 0.0028), 0, TAU);
    ctx.fill();

    ctx.restore();
  }

  private drawRibbonSparks(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    scale: number,
    t: number,
    isExcellent: boolean,
  ): void {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    const count = isExcellent ? MEDAL_SPARKS.length : 18;

    for (let i = 0; i < count; i++) {
      const sp = MEDAL_SPARKS[i];
      const cycle = (t * sp.speed + sp.phase) % 1;
      const alpha = Math.sin(cycle * Math.PI) * (isExcellent ? 0.68 : 0.5);
      if (alpha <= 0.02) continue;

      const angle = sp.angle + t * 0.08;
      const dist = scale * (sp.orbit + sp.reach * Math.pow(cycle, 0.75));
      const x = cx + Math.cos(angle) * dist;
      const y = cy + Math.sin(angle) * dist * 0.76;
      const len = scale * sp.length * (0.45 + 0.55 * Math.sin(cycle * Math.PI));

      const tx = Math.cos(angle);
      const ty = Math.sin(angle) * 0.76;
      const invLen = 1 / (Math.hypot(tx, ty) || 1);
      const ux = tx * invLen;
      const uy = ty * invLen;

      const x0 = x - ux * len * 0.65;
      const y0 = y - uy * len * 0.65;
      const x1 = x + ux * len * 0.35;
      const y1 = y + uy * len * 0.35;

      const g = ctx.createLinearGradient(x0, y0, x1, y1);
      if (sp.cyan) {
        g.addColorStop(0, 'rgba(85,231,255,0)');
        g.addColorStop(1, `rgba(170,245,255,${alpha})`);
      } else {
        g.addColorStop(0, 'rgba(255,207,74,0)');
        g.addColorStop(1, `rgba(255,236,162,${alpha})`);
      }
      ctx.strokeStyle = g;
      ctx.lineWidth = sp.thickness;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawReducedBackdrop(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    scale: number,
    isExcellent: boolean,
  ): void {
    const radius = scale * (this.medalArt ? 0.25 : 0.28);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius * 1.7);
    glow.addColorStop(0, `rgba(255,248,214,${isExcellent ? 0.28 : 0.2})`);
    glow.addColorStop(0.45, 'rgba(255,207,74,0.1)');
    glow.addColorStop(1, 'rgba(255,207,74,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 1.7, 0, TAU);
    ctx.fill();

    this.drawBrushedRing(ctx, cx, cy, radius * 1.12, radius * 0.44, -0.22, 0.62, scale, false);
    this.drawBrushedRing(ctx, cx, cy, radius * 1.3, radius * 0.5, 0.28, 0.36, scale, true);
    ctx.restore();
  }
}

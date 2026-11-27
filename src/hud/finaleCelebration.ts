import './finaleCelebration.css';

export type FinaleVisualPhase = 'idle' | 'impact' | 'crown' | 'hero' | 'settled';

export interface FinaleVisualState {
  phase: FinaleVisualPhase;
  progress: number;
  flash: number;
  crown: number;
  impact: number;
  actionsVisible: boolean;
}

interface RibbonSpark {
  angle: number;
  orbitRadius: number;
  radialReach: number;
  length: number;
  thickness: number;
  speed: number;
  phase: number;
  tone: 'gold' | 'champagne' | 'cyan';
}

const TAU = Math.PI * 2;

const RIBBON_SPARKS: readonly RibbonSpark[] = Array.from({ length: 34 }, (_, index) => ({
  angle: index * 2.399963 + (index % 3) * 0.08,
  orbitRadius: 0.11 + (index % 7) * 0.042,
  radialReach: 0.16 + (index % 8) * 0.056,
  length: 0.032 + (index % 4) * 0.014,
  thickness: 0.9 + (index % 3) * 0.45,
  speed: 0.36 + (index % 6) * 0.055,
  phase: (index * 0.1618) % 1,
  tone: index % 9 === 0 ? 'cyan' : index % 3 === 0 ? 'champagne' : 'gold',
}));

export class FinaleCelebrationCanvas {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly reducedMotion: boolean;
  private state: FinaleVisualState = {
    phase: 'idle', progress: 0, flash: 0, crown: 0, impact: 0, actionsVisible: false,
  };

  constructor(parent: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'finale-celebration-canvas';
    this.canvas.setAttribute('aria-hidden', 'true');
    parent.appendChild(this.canvas);
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Finale celebration canvas is unavailable');
    this.ctx = ctx;
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.resize();
    window.addEventListener('resize', () => this.resize(), { passive: true });
  }

  reset(): void {
    this.state = { phase: 'idle', progress: 0, flash: 0, crown: 0, impact: 0, actionsVisible: false };
    this.clear();
  }

  render(elapsed: number, actionsVisible: boolean): FinaleVisualState {
    const progress = Math.max(0, Math.min(1, elapsed / 2.4));
    const phase: FinaleVisualPhase = elapsed < 0.22 ? 'impact'
      : elapsed < 0.7 ? 'crown'
      : elapsed < 1.65 ? 'hero'
      : 'settled';
    const flash = this.reducedMotion ? (elapsed > 0 ? 0.16 : 0) : Math.max(0, 1 - Math.abs(elapsed - 0.1) / 0.16);
    const crown = this.reducedMotion ? 0.72 : Math.min(1, Math.max(0, (elapsed - 0.08) / 0.48));
    const impact = this.reducedMotion ? 0 : Math.max(0, 1 - elapsed / 0.52);
    this.state = { phase, progress, flash, crown, impact, actionsVisible };
    this.clear();
    if (elapsed <= 0) return this.state;

    const width = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const height = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    const scale = Math.min(width, height);
    const cx = width * 0.5;
    const cy = height * 0.42;
    const ctx = this.ctx;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    // 1. Soft slam impact flash & anamorphic radial lens flare
    if (flash > 0) {
      const flashGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, scale * 0.85);
      flashGrad.addColorStop(0, `rgba(255,250,224,${flash * 0.44})`);
      flashGrad.addColorStop(0.35, `rgba(255,214,112,${flash * 0.20})`);
      flashGrad.addColorStop(1, 'rgba(255,207,74,0)');
      ctx.fillStyle = flashGrad;
      ctx.fillRect(0, 0, width, height);
    }

    const baseRadius = scale * (0.14 + crown * 0.16);
    const haloAlpha = 0.24 + crown * 0.54;

    // Warm champagne-gold & subtle cyan atmospheric lens glow
    const coreGlow = ctx.createRadialGradient(cx, cy, 0, cx, cy, baseRadius * 1.9);
    coreGlow.addColorStop(0, `rgba(255,250,225,${haloAlpha * 0.58})`);
    coreGlow.addColorStop(0.28, `rgba(255,212,96,${haloAlpha * 0.24})`);
    coreGlow.addColorStop(0.62, `rgba(85,231,255,${haloAlpha * 0.07})`);
    coreGlow.addColorStop(1, 'rgba(255,207,74,0)');
    ctx.fillStyle = coreGlow;
    ctx.beginPath();
    ctx.arc(cx, cy, baseRadius * 1.9, 0, TAU);
    ctx.fill();

    // Subtle horizontal anamorphic lens streak synchronized with slam / hero settle
    const flareWidth = width * (0.28 + crown * 0.26 + impact * 0.22);
    const flareHeight = Math.max(2, scale * 0.008);
    const flareGrad = ctx.createLinearGradient(cx - flareWidth, cy, cx + flareWidth, cy);
    flareGrad.addColorStop(0, 'rgba(255,220,120,0)');
    flareGrad.addColorStop(0.35, `rgba(255,224,132,${haloAlpha * (0.22 + flash * 0.35)})`);
    flareGrad.addColorStop(0.5, `rgba(255,252,234,${haloAlpha * (0.48 + flash * 0.42)})`);
    flareGrad.addColorStop(0.65, `rgba(85,231,255,${haloAlpha * (0.18 + flash * 0.24)})`);
    flareGrad.addColorStop(1, 'rgba(85,231,255,0)');
    ctx.fillStyle = flareGrad;
    ctx.fillRect(cx - flareWidth, cy - flareHeight * 0.5, flareWidth * 2, flareHeight);

    // 2. Brushed-gold orbital halos (restrained concentric ellipses with tapered sweep)
    const rotA = this.reducedMotion ? -0.24 : -0.24 + elapsed * 0.14;
    const rotB = this.reducedMotion ? 0.31 : 0.31 - elapsed * 0.11;
    this.drawOrbitalHalo(ctx, cx, cy, baseRadius * 1.08, baseRadius * 0.42, rotA, haloAlpha * 0.85, scale, false);
    this.drawOrbitalHalo(ctx, cx, cy, baseRadius * 1.34, baseRadius * 0.54, rotB, haloAlpha * 0.52, scale, true);

    // Fine outer calibration hairline ring
    ctx.strokeStyle = `rgba(255,228,154,${haloAlpha * 0.26})`;
    ctx.lineWidth = Math.max(1, scale * 0.0014);
    ctx.beginPath();
    ctx.arc(cx, cy, baseRadius * 1.18, 0, TAU);
    ctx.stroke();

    // 3. Delicate metallic ribbon sparks (replacing scattered blobs)
    const sparkProgress = this.reducedMotion ? 0.42 : Math.min(1, elapsed / 1.25);
    const sparkDrift = this.reducedMotion ? 0 : elapsed * 0.12;
    for (const spark of RIBBON_SPARKS) {
      const cycle = this.reducedMotion
        ? 0.45
        : (sparkProgress * spark.speed + spark.phase + sparkDrift) % 1;
      const alpha = (this.reducedMotion ? 0.36 : Math.sin(cycle * Math.PI) * 0.72) * (0.45 + crown * 0.55);
      if (alpha <= 0.02) continue;

      const angle = spark.angle + (this.reducedMotion ? 0 : elapsed * 0.09);
      const dist = scale * (spark.orbitRadius + spark.radialReach * Math.pow(cycle, 0.72));
      const x = cx + Math.cos(angle) * dist;
      const y = cy + Math.sin(angle) * dist * 0.64;
      const len = scale * spark.length * (0.45 + 0.55 * Math.sin(cycle * Math.PI));

      const tx = Math.cos(angle);
      const ty = Math.sin(angle) * 0.64;
      const invLen = 1 / (Math.hypot(tx, ty) || 1);
      const ux = tx * invLen;
      const uy = ty * invLen;

      const x0 = x - ux * len * 0.65;
      const y0 = y - uy * len * 0.65;
      const x1 = x + ux * len * 0.35;
      const y1 = y + uy * len * 0.35;

      const strokeGrad = ctx.createLinearGradient(x0, y0, x1, y1);
      if (spark.tone === 'cyan') {
        strokeGrad.addColorStop(0, 'rgba(85,231,255,0)');
        strokeGrad.addColorStop(1, `rgba(176,246,255,${alpha})`);
      } else if (spark.tone === 'champagne') {
        strokeGrad.addColorStop(0, 'rgba(255,244,206,0)');
        strokeGrad.addColorStop(1, `rgba(255,251,232,${alpha})`);
      } else {
        strokeGrad.addColorStop(0, 'rgba(255,207,74,0)');
        strokeGrad.addColorStop(1, `rgba(255,221,118,${alpha})`);
      }

      ctx.strokeStyle = strokeGrad;
      ctx.lineCap = 'round';
      ctx.lineWidth = spark.thickness;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }

    // 4. Crisp slam shock ring wave (replaces crude thick border)
    if (impact > 0) {
      const shockR = scale * (0.12 + (1 - impact) * 0.52);
      ctx.strokeStyle = `rgba(255,242,190,${impact * 0.58})`;
      ctx.lineWidth = Math.max(1.2, scale * 0.0045 * impact);
      ctx.beginPath();
      ctx.arc(cx, cy, shockR, 0, TAU);
      ctx.stroke();
    }

    ctx.restore();
    return this.state;
  }

  private drawOrbitalHalo(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    rotation: number,
    alpha: number,
    scale: number,
    cyanAccent: boolean,
  ): void {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rotation);

    const grad = ctx.createLinearGradient(-rx, -ry * 0.5, rx, ry * 0.5);
    if (cyanAccent) {
      grad.addColorStop(0, `rgba(85,231,255,${alpha * 0.12})`);
      grad.addColorStop(0.45, `rgba(255,238,186,${alpha * 0.72})`);
      grad.addColorStop(1, `rgba(85,231,255,${alpha * 0.45})`);
    } else {
      grad.addColorStop(0, `rgba(255,207,74,${alpha * 0.18})`);
      grad.addColorStop(0.5, `rgba(255,248,214,${alpha})`);
      grad.addColorStop(1, `rgba(255,207,74,${alpha * 0.24})`);
    }

    ctx.strokeStyle = grad;
    ctx.lineWidth = Math.max(1.3, scale * 0.0024);
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, TAU);
    ctx.stroke();

    // Subtle specular glint node on orbital crest
    ctx.fillStyle = `rgba(255,253,240,${alpha * 0.9})`;
    ctx.beginPath();
    ctx.arc(rx, 0, Math.max(1.6, scale * 0.0032), 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  visualState(): FinaleVisualState {
    return this.state;
  }

  clear(): void {
    const width = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const height = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.ctx.clearRect(0, 0, width, height);
  }

  private resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const height = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
}

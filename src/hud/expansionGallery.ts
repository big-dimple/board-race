import desertUrl from '../assets/expansions/desert.webp';
import cityUrl from '../assets/expansions/city.webp';
import snowUrl from '../assets/expansions/snow.webp';
import swampUrl from '../assets/expansions/swamp.webp';
import jungleUrl from '../assets/expansions/jungle.webp';
import alienUrl from '../assets/expansions/alien.webp';
import microbiomeUrl from '../assets/expansions/microbiome-gut.webp';
import { trackGameEvent } from '../game/eventLog';
import './expansionGallery.css';

export interface ExpansionGalleryHooks {
  onOpen?: () => void;
  onClose?: () => void;
  onPageFlip?: (fromIndex: number, toIndex: number) => void;
}

type BiomeAtmosphere =
  | 'desert'
  | 'city'
  | 'snow'
  | 'swamp'
  | 'jungle'
  | 'alien'
  | 'microbiome';

interface ExpansionPage {
  name: string;
  tag: string;
  copy: string;
  image: string;
  biome: BiomeAtmosphere;
  accent: string;
  code: string;
}

interface AmbientParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  phase: number;
  hueIdx: number;
}

interface PendingFlip {
  fromSrc: string;
  fromTransform: string;
  direction: -1 | 1;
}

const PAGES: readonly ExpansionPage[] = [
  {
    name: '沙漠：圣甲虫',
    tag: '六足切沙 · 鞘翅滑翔',
    copy: '贴着盐谷侧滑蓄势，展开鞘翅跃过风蚀遗迹。',
    image: desertUrl,
    biome: 'desert',
    accent: '#ffcf4a',
    code: 'SECTOR 01 // ARID SALT DUNE',
  },
  {
    name: '城市：磁轨轮滑手',
    tag: '磨轨蹬墙 · 空中换线',
    copy: '沿高架磁轨加速，在楼群立面连续切换路线。',
    image: cityUrl,
    biome: 'city',
    accent: '#55e7ff',
    code: 'SECTOR 02 // MAGLEV SKYLINE',
  },
  {
    name: '雪地：北极狐',
    tag: '冰面甩尾 · 裂谷飞跃',
    copy: '用长尾调整重心，在极地冰原追逐下一道金门。',
    image: snowUrl,
    biome: 'snow',
    accent: '#aef4ff',
    code: 'SECTOR 03 // CRYO TUNDRA',
  },
  {
    name: '沼泽：树蛙',
    tag: '睡莲弹跳 · 舌索摆荡',
    copy: '借湿地叶面高速弹射，从盘根之间穿过黑水赛线。',
    image: swampUrl,
    biome: 'swamp',
    accent: '#39ff88',
    code: 'SECTOR 04 // BLACKWATER FEN',
  },
  {
    name: '丛林：长臂猿',
    tag: '藤蔓换手 · 冠层摆荡',
    copy: '用摆荡积累速度，在瀑布与巨树之间连续腾跃。',
    image: jungleUrl,
    biome: 'jungle',
    accent: '#9dff5b',
    code: 'SECTOR 05 // EMERALD CANOPY',
  },
  {
    name: '外星：浮空鳐形生命',
    tag: '折翼转向 · 低重力滑翔',
    copy: '驾驭重力流穿过浮岛，在异星天空俯冲再爬升。',
    image: alienUrl,
    biome: 'alien',
    accent: '#ff4fd8',
    code: 'SECTOR 06 // XENO GRAV-ARCH',
  },
  {
    name: '肠道：益生菌',
    tag: '黏液转向 · 鞭毛推进',
    copy: '沿蠕动营养流加速，在绒毛与菌群之间穿行。',
    image: microbiomeUrl,
    biome: 'microbiome',
    accent: '#42ffd2',
    code: 'SECTOR 07 // BIO LUMEN STREAM',
  },
];

const BIOME_PALETTES: Record<BiomeAtmosphere, readonly string[]> = {
  desert: ['#ffcf4a', '#ffb15e', '#ffe9a8'],
  city: ['#55e7ff', '#ff3d7f', '#a6f4ff'],
  snow: ['#f4feff', '#aef4ff', '#d6f7ff'],
  swamp: ['#39ff88', '#ffcf4a', '#9dff8a'],
  jungle: ['#b7ff7a', '#ffe680', '#55ff9e'],
  alien: ['#c47aff', '#55e7ff', '#ff6de2'],
  microbiome: ['#42ffd2', '#55e7ff', '#a8fff0'],
};

const PARTICLE_COUNT = 40;
const PAGE_PEEL_MS = 1050;

export class ExpansionGallery {
  private readonly root: HTMLDivElement;
  private readonly stage: HTMLDivElement;
  private readonly image: HTMLImageElement;
  private readonly outgoingImage: HTMLImageElement;
  private readonly seam: HTMLDivElement;
  private readonly particleCanvas: HTMLCanvasElement;
  private readonly particleCtx: CanvasRenderingContext2D | null;
  private readonly copyWrap: HTMLDivElement;
  private readonly kicker: HTMLDivElement;
  private readonly name: HTMLDivElement;
  private readonly tag: HTMLDivElement;
  private readonly copy: HTMLDivElement;
  private readonly count: HTMLDivElement;
  private readonly loader: HTMLDivElement;
  private readonly loaderTitle: HTMLElement;
  private readonly loaderDetail: HTMLElement;
  private readonly retryButton: HTMLButtonElement;
  private readonly previousButton: HTMLButtonElement;
  private readonly nextButton: HTMLButtonElement;
  private readonly returnButton: HTMLButtonElement;
  private readonly dots: HTMLButtonElement[] = [];
  private readonly particles: AmbientParticle[] = [];

  private index = 0;
  private open = false;
  private startX: number | null = null;
  private pointerId: number | null = null;
  private imageRequest = 0;
  private loading = false;
  private loadFailed = false;
  private loaderRevealTimer = 0;
  private pendingFlip: PendingFlip | null = null;
  private flipAnimations: Animation[] = [];

  private tiltTargetX = 0;
  private tiltTargetY = 0;
  private tiltX = 0;
  private tiltY = 0;
  private rafId: number | null = null;
  private lastTick = 0;
  private canvasW = 0;
  private canvasH = 0;
  private canvasDpr = 1;
  private reducedMotion = false;

  constructor(
    parent: HTMLElement,
    private readonly onSeen: (index: number) => void,
    private readonly onReturn: () => void,
    private readonly hooks?: ExpansionGalleryHooks,
  ) {
    this.reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const root = document.createElement('div');
    root.className = 'expansion-gallery';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', '资料片档案');
    root.innerHTML = `
      <div class="expansion-gallery-stage">
        <img class="expansion-gallery-image" alt="" draggable="false" decoding="async">
        <img class="expansion-gallery-outgoing" alt="" draggable="false" aria-hidden="true">
        <div class="expansion-gallery-seam" aria-hidden="true"></div>
        <canvas class="expansion-gallery-particles" aria-hidden="true"></canvas>
        <div class="expansion-gallery-shade"></div>
        <div class="expansion-gallery-copy" aria-live="polite" aria-atomic="true">
          <div class="expansion-gallery-meta-row">
            <div class="expansion-gallery-kicker">资料片档案 · 概念预告</div>
            <div class="expansion-gallery-count"></div>
          </div>
          <div class="expansion-gallery-tag"></div>
          <div class="expansion-gallery-name"></div>
          <div class="expansion-gallery-desc"></div>
        </div>
        <div class="expansion-gallery-loader" role="status" aria-live="polite" aria-atomic="true">
          <i aria-hidden="true"></i>
          <strong>正在载入资料片</strong>
          <span></span>
          <button type="button">重试</button>
        </div>
        <div class="expansion-gallery-dots" role="tablist" aria-label="待开发游戏"></div>
        <button class="expansion-gallery-arrow prev" type="button" aria-label="上一页">‹</button>
        <button class="expansion-gallery-arrow next" type="button" aria-label="下一页">›</button>
        <button class="expansion-gallery-return" type="button">返回结算</button>
      </div>`;
    parent.appendChild(root);
    this.root = root;
    this.stage = root.querySelector('.expansion-gallery-stage')!;
    this.image = root.querySelector('.expansion-gallery-image')!;
    this.outgoingImage = root.querySelector('.expansion-gallery-outgoing')!;
    this.seam = root.querySelector('.expansion-gallery-seam')!;
    this.particleCanvas = root.querySelector('.expansion-gallery-particles')!;
    this.particleCtx = this.particleCanvas.getContext('2d');
    this.copyWrap = root.querySelector('.expansion-gallery-copy')!;
    this.kicker = root.querySelector('.expansion-gallery-kicker')!;
    this.name = root.querySelector('.expansion-gallery-name')!;
    this.tag = root.querySelector('.expansion-gallery-tag')!;
    this.copy = root.querySelector('.expansion-gallery-desc')!;
    this.count = root.querySelector('.expansion-gallery-count')!;
    this.loader = root.querySelector('.expansion-gallery-loader')!;
    this.loaderTitle = this.loader.querySelector('strong')!;
    this.loaderDetail = this.loader.querySelector('span')!;
    this.retryButton = this.loader.querySelector('button')!;
    this.previousButton = root.querySelector('.prev')!;
    this.nextButton = root.querySelector('.next')!;
    this.returnButton = root.querySelector('.expansion-gallery-return')!;

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      this.particles.push({
        x: Math.random(),
        y: Math.random(),
        vx: 0,
        vy: 0,
        size: 1.5 + Math.random() * 2.5,
        alpha: 0.25 + Math.random() * 0.6,
        phase: Math.random() * Math.PI * 2,
        hueIdx: i % 3,
      });
    }

    const dots = root.querySelector('.expansion-gallery-dots')!;
    for (let i = 0; i < PAGES.length; i++) {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.textContent = PAGES[i].name;
      dot.setAttribute('role', 'tab');
      dot.setAttribute('aria-label', `查看${PAGES[i].name}`);
      dot.addEventListener('click', () => this.setIndex(i));
      dots.appendChild(dot);
      this.dots.push(dot);
    }
    this.previousButton.addEventListener('click', () => this.move(-1));
    this.nextButton.addEventListener('click', () => this.move(1));
    this.returnButton.addEventListener('click', () => this.hide());
    this.retryButton.addEventListener('click', () => this.loadImage());

    root.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || (event.target as Element).closest('button')) return;
      this.startX = event.clientX;
      this.pointerId = event.pointerId;
      root.setPointerCapture(event.pointerId);
      this.updateTiltTarget(event.clientX, event.clientY);
    });
    root.addEventListener('pointermove', (event) => {
      if (!this.open || this.reducedMotion) return;
      this.updateTiltTarget(event.clientX, event.clientY);
    });
    root.addEventListener('pointerleave', () => {
      this.tiltTargetX = 0;
      this.tiltTargetY = 0;
    });
    root.addEventListener('pointerup', (event) => {
      this.tiltTargetX = 0;
      this.tiltTargetY = 0;
      if (this.startX === null || event.pointerId !== this.pointerId) return;
      const delta = event.clientX - this.startX;
      this.clearSwipe();
      if (Math.abs(delta) >= 34) this.move(delta > 0 ? -1 : 1);
    });
    root.addEventListener('pointercancel', () => {
      this.tiltTargetX = 0;
      this.tiltTargetY = 0;
      this.clearSwipe();
    });

    window.addEventListener('keydown', (event) => {
      if (!this.open) return;
      if (event.code === 'ArrowLeft' || event.code === 'KeyA') this.move(-1);
      else if (event.code === 'ArrowRight' || event.code === 'KeyD') this.move(1);
      else if (event.code === 'Escape') this.hide();
    });
    this.preload();
  }

  preload(): void {
    if (typeof window === 'undefined') return;
    const loadAll = (): void => {
      for (const page of PAGES) {
        const img = new Image();
        img.decoding = 'async';
        img.src = page.image;
      }
    };
    if ('requestIdleCallback' in window) {
      (window as Window & { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => void }).requestIdleCallback(loadAll, { timeout: 4000 });
    } else {
      setTimeout(loadAll, 1500);
    }
  }

  show(index = 0): void {
    this.cancelFlipTransition();
    this.open = true;
    this.root.classList.add('on');
    this.tiltX = 0;
    this.tiltY = 0;
    this.tiltTargetX = 0;
    this.tiltTargetY = 0;
    this.setIndex(index, true);
    this.hooks?.onOpen?.();
    trackGameEvent('expansion_view_open', { page: index });
    this.startAtmosphereLoop();
    this.returnButton.focus({ preventScroll: true });
  }

  hide(): void {
    if (!this.open) return;
    this.cancelFlipTransition();
    this.stopAtmosphereLoop();
    this.clearSwipe();
    this.cancelImageLoad();
    this.tiltX = 0;
    this.tiltY = 0;
    this.tiltTargetX = 0;
    this.tiltTargetY = 0;
    this.image.style.transform = '';
    this.open = false;
    this.root.classList.remove('on');
    trackGameEvent('expansion_return_game', { page: this.index });
    this.hooks?.onClose?.();
    this.onReturn();
  }

  visible(): boolean {
    return this.open;
  }

  move(direction: number): void {
    if (this.loading || this.loadFailed) return;
    this.setIndex(this.index + direction);
  }

  private setIndex(index: number, isInitialOpen = false): void {
    const prevIndex = this.index;
    const nextIndex = Math.max(0, Math.min(PAGES.length - 1, index));
    const currentSrc = this.image.currentSrc || this.image.getAttribute('src') || '';
    const hadReadyPoster =
      !isInitialOpen &&
      nextIndex !== prevIndex &&
      this.image.classList.contains('ready') &&
      currentSrc.length > 0;

    this.cancelFlipTransition();
    this.pendingFlip = hadReadyPoster
      ? {
          fromSrc: currentSrc,
          fromTransform: this.image.style.transform || 'perspective(1200px) scale(1.045)',
          direction: nextIndex > prevIndex ? 1 : -1,
        }
      : null;

    this.index = nextIndex;
    const page = PAGES[nextIndex];
    this.root.style.setProperty('--biome-accent', page.accent);
    this.kicker.textContent = `CLASSIFIED DOSSIER · ${page.code}`;
    this.name.textContent = page.name;
    this.tag.textContent = page.tag;
    this.copy.textContent = page.copy;
    this.count.textContent = `ARCHIVE ${String(nextIndex + 1).padStart(2, '0')} / 07`;
    this.dots.forEach((dot, i) => {
      const current = i === nextIndex;
      dot.classList.toggle('on', current);
      dot.setAttribute('aria-selected', String(current));
      if (current) dot.setAttribute('aria-current', 'page');
      else dot.removeAttribute('aria-current');
    });
    this.seedBiomeParticles(page.biome);
    if (!isInitialOpen && nextIndex !== prevIndex) {
      this.hooks?.onPageFlip?.(prevIndex, nextIndex);
    }
    this.onSeen(nextIndex);
    trackGameEvent('expansion_page_view', { page: nextIndex, expansion: page.tag });
    this.loadImage();
  }

  private cancelFlipTransition(): void {
    this.pendingFlip = null;
    for (const anim of this.flipAnimations) anim.cancel();
    this.flipAnimations = [];
    this.stage.classList.remove('page-flipping');
    this.outgoingImage.classList.remove('active');
    this.outgoingImage.style.clipPath = '';
    this.outgoingImage.style.transform = '';
    this.outgoingImage.style.filter = '';
    this.outgoingImage.removeAttribute('src');
    this.seam.classList.remove('active');
    this.seam.style.left = '';
    this.seam.style.opacity = '';
    this.seam.style.transform = '';
    this.image.style.filter = '';
  }

  private playPagePeelTransition(flip: PendingFlip): void {
    const dir = flip.direction;
    this.outgoingImage.src = flip.fromSrc;
    this.outgoingImage.style.transform = flip.fromTransform;
    this.outgoingImage.classList.add('active');
    this.seam.classList.add('active');
    this.stage.classList.add('page-flipping');

    const startClip = dir > 0
      ? 'polygon(0% 0%, 120% 0%, 120% 100%, 0% 100%)'
      : 'polygon(-20% 0%, 100% 0%, 100% 100%, -20% 100%)';
    const endClip = dir > 0
      ? 'polygon(0% 0%, 0% 0%, -20% 100%, 0% 100%)'
      : 'polygon(120% 0%, 100% 0%, 100% 100%, 100% 100%)';
    const driftX = dir > 0 ? '-2.8%' : '2.8%';
    const easing = 'cubic-bezier(0.30, 0.04, 0.16, 1)';

    const outAnim = this.outgoingImage.animate([
      {
        clipPath: startClip,
        transform: flip.fromTransform,
        filter: 'brightness(1) saturate(1)',
      },
      {
        clipPath: endClip,
        transform: `perspective(1200px) translate3d(${driftX}, 0, 0) scale(1.072)`,
        filter: 'brightness(0.80) saturate(1.08)',
      },
    ], {
      duration: PAGE_PEEL_MS,
      easing,
      fill: 'forwards',
    });

    const seamStart = dir > 0 ? '112%' : '-12%';
    const seamEnd = dir > 0 ? '-12%' : '112%';
    const seamAngle = dir > 0 ? '-9deg' : '9deg';
    const seamAnim = this.seam.animate([
      { left: seamStart, opacity: 0, transform: `translateX(-50%) rotate(${seamAngle})` },
      { left: seamStart, opacity: 0.96, transform: `translateX(-50%) rotate(${seamAngle})`, offset: 0.12 },
      { left: seamEnd, opacity: 0.92, transform: `translateX(-50%) rotate(${seamAngle})`, offset: 0.88 },
      { left: seamEnd, opacity: 0, transform: `translateX(-50%) rotate(${seamAngle})` },
    ], {
      duration: PAGE_PEEL_MS,
      easing,
      fill: 'forwards',
    });

    const targetTransform = `perspective(1200px) rotateX(${this.tiltX.toFixed(2)}deg) rotateY(${this.tiltY.toFixed(2)}deg) scale(1.045)`;
    const inAnim = this.image.animate([
      {
        transform: 'perspective(1200px) scale(1.092)',
        filter: 'brightness(0.84) saturate(1.06)',
      },
      {
        transform: targetTransform,
        filter: 'brightness(1) saturate(1)',
      },
    ], {
      duration: PAGE_PEEL_MS,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    });

    const copyAnim = this.copyWrap.animate([
      { opacity: 0.18, transform: `translate3d(${dir * 16}px, 8px, 0)` },
      { opacity: 1, transform: 'translate3d(0, 0, 0)' },
    ], {
      duration: 640,
      delay: 180,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      fill: 'backwards',
    });

    this.flipAnimations = [outAnim, seamAnim, inAnim, copyAnim];
    outAnim.onfinish = () => {
      if (!this.flipAnimations.includes(outAnim)) return;
      this.cancelFlipTransition();
    };
  }

  private updateTiltTarget(clientX: number, clientY: number): void {
    const rect = this.stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = ((clientY - rect.top) / rect.height) * 2 - 1;
    const clampAxis = (v: number): number => (v < -1 ? -1 : v > 1 ? 1 : v);
    this.tiltTargetY = clampAxis(nx) * 4.5;
    this.tiltTargetX = -clampAxis(ny) * 3.2;
  }

  private seedBiomeParticles(biome: BiomeAtmosphere): void {
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      p.x = Math.random();
      p.y = Math.random();
      p.phase = Math.random() * Math.PI * 2;
      p.hueIdx = i % 3;
      if (biome === 'desert') {
        p.vx = 0.045 + Math.random() * 0.055;
        p.vy = -0.008 + Math.random() * 0.016;
        p.size = 1.2 + Math.random() * 2.2;
      } else if (biome === 'city') {
        p.vx = -0.09 - Math.random() * 0.06;
        p.vy = 0.42 + Math.random() * 0.36;
        p.size = 1.2 + Math.random() * 1.4;
      } else if (biome === 'snow') {
        p.vx = 0.015 + Math.random() * 0.03;
        p.vy = 0.045 + Math.random() * 0.065;
        p.size = 1.6 + Math.random() * 2.8;
      } else if (biome === 'swamp') {
        p.vx = -0.012 + Math.random() * 0.024;
        p.vy = -0.018 + Math.random() * 0.03;
        p.size = 1.8 + Math.random() * 2.6;
      } else if (biome === 'jungle') {
        p.vx = 0.012 + Math.random() * 0.022;
        p.vy = -0.022 - Math.random() * 0.025;
        p.size = 1.4 + Math.random() * 2.2;
      } else if (biome === 'alien') {
        p.vx = -0.015 + Math.random() * 0.03;
        p.vy = -0.026 - Math.random() * 0.022;
        p.size = 2.0 + Math.random() * 3.0;
      } else {
        p.vx = -0.01 + Math.random() * 0.02;
        p.vy = -0.045 - Math.random() * 0.045;
        p.size = 2.2 + Math.random() * 3.4;
      }
    }
  }

  private startAtmosphereLoop(): void {
    if (this.rafId !== null) return;
    if (this.reducedMotion) {
      this.renderParticlesFrame(0);
      return;
    }
    this.lastTick = performance.now();
    const tick = (now: number): void => {
      if (!this.open) {
        this.rafId = null;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTick) / 1000));
      this.lastTick = now;

      const damp = 1 - Math.exp(-9 * dt);
      this.tiltX += (this.tiltTargetX - this.tiltX) * damp;
      this.tiltY += (this.tiltTargetY - this.tiltY) * damp;
      this.image.style.transform = `perspective(1200px) rotateX(${this.tiltX.toFixed(2)}deg) rotateY(${this.tiltY.toFixed(2)}deg) scale(1.045)`;

      this.renderParticlesFrame(dt);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopAtmosphereLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private renderParticlesFrame(dt: number): void {
    const ctx = this.particleCtx;
    if (!ctx) return;
    const rect = this.stage.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (w !== this.canvasW || h !== this.canvasH || dpr !== this.canvasDpr) {
      this.canvasW = w;
      this.canvasH = h;
      this.canvasDpr = dpr;
      this.particleCanvas.width = Math.round(w * dpr);
      this.particleCanvas.height = Math.round(h * dpr);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const biome = PAGES[this.index].biome;
    const palette = BIOME_PALETTES[biome];

    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      p.phase += dt * (biome === 'swamp' || biome === 'alien' ? 2.4 : 1.5);
      p.x += (p.vx + Math.sin(p.phase) * 0.008) * dt;
      p.y += (p.vy + (biome === 'swamp' ? Math.cos(p.phase * 0.8) * 0.01 : 0)) * dt;
      if (p.x > 1.04) p.x = -0.04;
      else if (p.x < -0.04) p.x = 1.04;
      if (p.y > 1.04) p.y = -0.04;
      else if (p.y < -0.04) p.y = 1.04;

      const px = p.x * w;
      const py = p.y * h;
      const pulse = 0.55 + 0.45 * Math.sin(p.phase * 1.4);
      ctx.globalAlpha = p.alpha * pulse;
      ctx.fillStyle = palette[p.hueIdx];
      ctx.strokeStyle = palette[p.hueIdx];

      if (biome === 'city') {
        ctx.lineWidth = p.size * 0.85;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + p.vx * 26, py + p.vy * 26);
        ctx.stroke();
      } else if (biome === 'microbiome') {
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(px, py, p.size * 1.35, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = p.alpha * pulse * 0.28;
        ctx.fill();
      } else if (biome === 'snow') {
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(p.phase * 0.4);
        const r = p.size * 1.1;
        ctx.beginPath();
        ctx.moveTo(0, -r);
        ctx.lineTo(r, 0);
        ctx.lineTo(0, r);
        ctx.lineTo(-r, 0);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      } else {
        if (biome === 'alien' || biome === 'swamp') {
          ctx.globalAlpha = p.alpha * pulse * 0.22;
          ctx.beginPath();
          ctx.arc(px, py, p.size * 2.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = p.alpha * pulse;
        }
        ctx.beginPath();
        ctx.arc(px, py, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  private loadImage(): void {
    const request = ++this.imageRequest;
    const page = PAGES[this.index];
    const flip = this.pendingFlip;
    if (this.loaderRevealTimer) {
      window.clearTimeout(this.loaderRevealTimer);
      this.loaderRevealTimer = 0;
    }
    this.loading = true;
    this.loadFailed = false;
    this.root.classList.remove('load-error');
    this.root.setAttribute('aria-busy', 'true');
    this.loaderTitle.textContent = '正在载入资料片';
    this.loaderDetail.textContent = `${String(this.index + 1).padStart(2, '0')} / 07`;
    this.retryButton.hidden = true;
    if (flip) {
      this.outgoingImage.src = flip.fromSrc;
      this.outgoingImage.style.transform = flip.fromTransform;
      this.outgoingImage.classList.add('active');
      this.root.classList.remove('loading');
      this.loaderRevealTimer = window.setTimeout(() => {
        if (request === this.imageRequest && this.loading) this.root.classList.add('loading');
      }, 140);
    } else {
      this.root.classList.add('loading');
      this.image.classList.remove('ready');
    }
    this.updateNavigation();

    const complete = (): void => {
      if (request !== this.imageRequest || !this.loading) return;
      if (this.loaderRevealTimer) {
        window.clearTimeout(this.loaderRevealTimer);
        this.loaderRevealTimer = 0;
      }
      this.loading = false;
      this.root.classList.remove('loading');
      this.root.removeAttribute('aria-busy');
      this.image.classList.add('ready');
      this.updateNavigation();
      const activeFlip = this.pendingFlip;
      this.pendingFlip = null;
      if (activeFlip) {
        const harnessMode = typeof document !== 'undefined' && document.body.classList.contains('harness-mode');
        if (!this.reducedMotion && !harnessMode) {
          this.playPagePeelTransition(activeFlip);
        } else {
          this.cancelFlipTransition();
        }
      }
    };
    const fail = (): void => {
      if (request !== this.imageRequest || !this.loading) return;
      if (this.loaderRevealTimer) {
        window.clearTimeout(this.loaderRevealTimer);
        this.loaderRevealTimer = 0;
      }
      this.cancelFlipTransition();
      this.loading = false;
      this.loadFailed = true;
      this.root.classList.remove('loading');
      this.root.classList.add('load-error');
      this.root.removeAttribute('aria-busy');
      this.loaderTitle.textContent = '图片载入失败';
      this.loaderDetail.textContent = '检查网络后重试';
      this.retryButton.hidden = false;
      this.updateNavigation();
    };

    this.image.alt = `${page.name}资料片概念图`;
    this.image.fetchPriority = 'high';
    this.image.onload = null;
    this.image.onerror = null;
    this.image.removeAttribute('src');
    this.image.onload = complete;
    this.image.onerror = fail;
    this.image.src = page.image;
    if (this.image.complete && this.image.naturalWidth > 0) queueMicrotask(complete);
  }

  private cancelImageLoad(): void {
    if (this.loaderRevealTimer) {
      window.clearTimeout(this.loaderRevealTimer);
      this.loaderRevealTimer = 0;
    }
    this.pendingFlip = null;
    this.imageRequest++;
    this.loading = false;
    this.loadFailed = false;
    this.image.onload = null;
    this.image.onerror = null;
    this.image.removeAttribute('src');
    this.image.classList.remove('ready');
    this.root.classList.remove('loading', 'load-error');
    this.root.removeAttribute('aria-busy');
    this.retryButton.hidden = true;
    this.updateNavigation();
  }

  private updateNavigation(): void {
    const blocked = this.loading || this.loadFailed;
    this.previousButton.disabled = blocked || this.index === 0;
    this.nextButton.disabled = blocked || this.index === PAGES.length - 1;
    this.dots.forEach((dot) => {
      dot.disabled = blocked;
    });
  }

  private clearSwipe(): void {
    if (this.pointerId !== null && this.root.hasPointerCapture(this.pointerId)) {
      this.root.releasePointerCapture(this.pointerId);
    }
    this.startX = null;
    this.pointerId = null;
  }
}

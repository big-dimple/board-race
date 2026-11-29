import type { DriverProfile } from '../game/racers';
import { DRIVER_PROFILES, driverProfile } from '../game/racers';
import { KickstartGuide, type KickstartDevice } from './kickstartGuide';
import './driverSelect.css';

interface MistMote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  phase: number;
}

const MOTE_COUNT = 28;

const DRIVER_FIT_BADGES: Record<string, string> = {
  axle: '推荐新手 · 极高稳定容错',
  tide: '空战特化 · 精准空中减速',
  sol: '起步猎手 · 极速前程压制',
  reef: '弯道强攻 · 贴身爆发超车',
  kai: '基准冠军 · 零误差控线大师',
  jinx: '蓄能专家 · 高频连续起飞',
};

export class DriverSelect {
  readonly root: HTMLDivElement;
  readonly kickstartGuide: KickstartGuide;
  private readonly mobileBackdrop: HTMLImageElement;
  private readonly ambientCanvas: HTMLCanvasElement;
  private readonly ambientCtx: CanvasRenderingContext2D | null;
  private readonly portraitFrame: HTMLDivElement;
  private readonly portrait: HTMLImageElement;
  private readonly portraitIncoming: HTMLImageElement;
  private readonly identity: HTMLDivElement;
  private readonly name: HTMLDivElement;
  private readonly meta: HTMLDivElement;
  private readonly mood: HTMLDivElement;
  private readonly quote: HTMLQuoteElement;
  private readonly strength: HTMLDivElement;
  private readonly weakness: HTMLDivElement;
  private readonly specialty: HTMLDivElement;
  private readonly liveryChip: HTMLDivElement;
  private readonly fitBadge: HTMLDivElement;
  private readonly statBarRows: Array<{ fill: HTMLSpanElement; value: HTMLSpanElement }> = [];
  private readonly radar: HTMLCanvasElement;
  private readonly radarWrap: HTMLDivElement;
  private readonly radarResizeObserver: ResizeObserver;
  private readonly rosterIndex: HTMLDivElement;
  private readonly controllerStatus: HTMLDivElement;
  private readonly coachButton: HTMLButtonElement;
  private readonly coachPanel: HTMLElement;
  private readonly coachState: HTMLSpanElement;
  private readonly previousButton: HTMLButtonElement;
  private readonly nextButton: HTMLButtonElement;
  private readonly previousLabel: HTMLElement;
  private readonly nextLabel: HTMLElement;
  private readonly startButton: HTMLButtonElement;
  private readonly fullscreenButton: HTMLButtonElement;
  private readonly replayIntroButton: HTMLButtonElement;
  private readonly cards = new Map<string, HTMLButtonElement>();
  private readonly dots = new Map<string, HTMLButtonElement>();
  private readonly motes: MistMote[] = [];
  private selectedProfile: DriverProfile;
  private readonly parent: HTMLElement;
  private carouselPointerId: number | null = null;
  private carouselStartX = 0;
  private suppressCarouselClick = false;
  private controllerStatusText = '';
  private controllerStatusTitle = '';
  private readonly desktopStageMedia: MediaQueryList;
  private readonly reducedMotionMedia: MediaQueryList;
  private readonly portraitLoads = new Map<string, Promise<void>>();
  private portraitAnimation: Animation | null = null;
  private detailAnimations: Animation[] = [];
  private transitionToken = 0;
  private transitionTimer = 0;
  private radarFrame = 0;
  private radarDisplayValues: number[];
  private ambientFrame = 0;
  private ambientLastTick = 0;
  private ambientW = 0;
  private ambientH = 0;
  private ambientDpr = 1;
  private tiltTargetX = 0;
  private tiltTargetY = 0;
  private tiltX = 0;
  private tiltY = 0;
  private sheenTargetX = 50;
  private sheenTargetY = 30;
  private sheenX = 50;
  private sheenY = 30;

  constructor(
    parent: HTMLElement,
    initialId: string,
    private readonly onSelect: (profile: DriverProfile, index: number, direction: -1 | 1) => void,
    onStart: (gesture: boolean) => void,
    private readonly onFirstInteraction?: () => void,
    private readonly onCoachToggle: () => void = () => {},
    private readonly onFullscreenRequest: () => void = () => {},
    private readonly onPointerMove: (nx: number, ny: number) => void = () => {},
    private readonly onReplayIntro?: () => void,
  ) {
    this.selectedProfile = driverProfile(initialId);
    this.radarDisplayValues = handlingValues(this.selectedProfile);
    this.parent = parent;
    this.desktopStageMedia = window.matchMedia('(pointer: fine) and (min-width: 1366px) and (min-height: 768px)');
    this.reducedMotionMedia = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.root = element('div', 'driver-select', parent);
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-label', '选择成年竞速选手');
    // Selection clicks only warm audio. GO (or the explicit fullscreen
    // button) owns fullscreen requests; plain selector taps must not trigger
    // Chrome's native exit hint before the player asks for fullscreen.
    this.root.addEventListener('click', (event) => {
      const target = event.target;
      if (target instanceof Element && target.closest('.driver-select-go')) return;
      this.onFirstInteraction?.();
    }, { capture: true });

    this.mobileBackdrop = document.createElement('img');
    this.mobileBackdrop.className = 'driver-mobile-backdrop';
    this.mobileBackdrop.alt = '';
    this.mobileBackdrop.draggable = false;
    this.mobileBackdrop.setAttribute('aria-hidden', 'true');
    this.mobileBackdrop.decoding = 'async';
    this.root.appendChild(this.mobileBackdrop);

    this.ambientCanvas = document.createElement('canvas');
    this.ambientCanvas.className = 'driver-ocean-ambient';
    this.ambientCanvas.setAttribute('aria-hidden', 'true');
    this.root.appendChild(this.ambientCanvas);
    this.ambientCtx = this.ambientCanvas.getContext('2d');
    for (let i = 0; i < MOTE_COUNT; i++) {
      this.motes.push({
        x: Math.random(),
        y: Math.random(),
        vx: 0.012 + Math.random() * 0.022,
        vy: -0.024 - Math.random() * 0.032,
        size: 1.2 + Math.random() * 2.4,
        alpha: 0.16 + Math.random() * 0.34,
        phase: Math.random() * Math.PI * 2,
      });
    }

    this.replayIntroButton = element('button', 'driver-replay-intro-btn', this.root);
    this.replayIntroButton.type = 'button';
    this.replayIntroButton.setAttribute('aria-label', '重播开场序幕');
    this.replayIntroButton.innerHTML = '<span>▷</span><small>序幕</small><b>重播序幕</b>';
    this.replayIntroButton.hidden = !this.onReplayIntro;
    this.replayIntroButton.addEventListener('click', (event) => {
      event.stopPropagation();
      this.onReplayIntro?.();
    });

    const header = element('div', 'driver-select-header', this.root);
    element('div', 'driver-select-kicker', header, 'WORLD HYDRO LEAGUE // DRIVER CONTRACT');
    element('h1', 'driver-select-title', header, '别懵逼，选最强');
    element('div', 'driver-select-objective', header, '三飞拿勋章 · 第一才算优秀 · 七飞冲向终点站');

    const featured = element('section', 'driver-featured', this.root);
    featured.id = 'driver-featured';
    this.previousButton = element('button', 'driver-switch-control driver-switch-previous', featured);
    this.previousButton.type = 'button';
    this.previousButton.title = '上一位选手';
    this.previousButton.setAttribute('aria-controls', featured.id);
    element('span', 'driver-switch-icon', this.previousButton, '‹');
    this.previousLabel = element('small', 'driver-switch-label', this.previousButton);
    this.previousButton.addEventListener('click', () => this.move(-1));
    this.nextButton = element('button', 'driver-switch-control driver-switch-next', featured);
    this.nextButton.type = 'button';
    this.nextButton.title = '下一位选手';
    this.nextButton.setAttribute('aria-controls', featured.id);
    element('span', 'driver-switch-icon', this.nextButton, '›');
    this.nextLabel = element('small', 'driver-switch-label', this.nextButton);
    this.nextButton.addEventListener('click', () => this.move(1));
    this.rosterIndex = element('div', 'driver-roster-index', featured);
    this.rosterIndex.setAttribute('aria-live', 'polite');
    this.rosterIndex.setAttribute('aria-atomic', 'true');
    const portraitFrame = element('div', 'driver-portrait-frame', featured);
    this.portraitFrame = portraitFrame;
    this.portrait = document.createElement('img');
    this.portrait.className = 'driver-portrait driver-portrait-primary';
    this.portrait.alt = '';
    this.portrait.draggable = false;
    this.portrait.decoding = 'async';
    portraitFrame.appendChild(this.portrait);
    this.portraitIncoming = document.createElement('img');
    this.portraitIncoming.className = 'driver-portrait driver-portrait-incoming';
    this.portraitIncoming.alt = '';
    this.portraitIncoming.draggable = false;
    this.portraitIncoming.decoding = 'async';
    this.portraitIncoming.setAttribute('aria-hidden', 'true');
    portraitFrame.appendChild(this.portraitIncoming);
    const foil = element('div', 'driver-portrait-foil', portraitFrame);
    foil.setAttribute('aria-hidden', 'true');
    const caustic = element('div', 'driver-portrait-caustic', portraitFrame);
    caustic.setAttribute('aria-hidden', 'true');
    const brackets = element('div', 'driver-portrait-brackets', portraitFrame);
    brackets.setAttribute('aria-hidden', 'true');
    const sheen = element('div', 'driver-portrait-sheen', portraitFrame);
    sheen.setAttribute('aria-hidden', 'true');
    this.liveryChip = element('div', 'driver-livery-chip', portraitFrame);
    this.liveryChip.setAttribute('aria-hidden', 'true');
    this.liveryChip.innerHTML = '<i class="driver-livery-dot"></i><span>实机赛艇涂装同步</span>';
    this.mood = element('div', 'driver-mood', portraitFrame);

    this.identity = element('div', 'driver-identity', featured);
    this.specialty = element('div', 'driver-specialty', this.identity);
    this.name = element('div', 'driver-name', this.identity);
    this.meta = element('div', 'driver-meta', this.identity);
    this.quote = document.createElement('blockquote');
    this.quote.className = 'driver-quote';
    this.identity.appendChild(this.quote);
    this.strength = element('div', 'driver-pro driver-trait', this.identity);
    this.weakness = element('div', 'driver-con driver-trait', this.identity);

    this.radarWrap = element('div', 'driver-radar-wrap', featured);
    element('div', 'driver-radar-title', this.radarWrap, '选手能力对比');
    element('div', 'driver-radar-note', this.radarWrap, '影响本局手感 · 不是操作控件');
    this.fitBadge = element('div', 'driver-fit-badge', this.radarWrap);
    this.radar = document.createElement('canvas');
    this.radar.className = 'driver-radar';
    this.radar.width = 320;
    this.radar.height = 260;
    this.radarWrap.appendChild(this.radar);
    const statBars = element('div', 'driver-stat-bars', this.radarWrap);
    statBars.setAttribute('aria-hidden', 'true');
    for (const label of ['加速推进', '弯道转向', '漂移蓄能', '空中修正']) {
      const row = element('div', 'driver-stat-row', statBars);
      element('span', 'driver-stat-label', row, label);
      const track = element('span', 'driver-stat-track', row);
      const fill = element('span', 'driver-stat-fill', track);
      const value = element('span', 'driver-stat-val', row, '0%');
      this.statBarRows.push({ fill, value });
    }
    this.radarResizeObserver = new ResizeObserver(() => {
      if (this.root.classList.contains('on')) this.drawRadar(this.selectedProfile, this.radarDisplayValues);
    });
    // Observe the stable layout container. Watching the canvas itself creates
    // a feedback loop because drawRadar also changes its intrinsic dimensions.
    this.radarResizeObserver.observe(this.radarWrap);

    const carousel = element('div', 'driver-carousel', this.root);
    const rail = element('div', 'driver-rail', carousel);
    for (const profile of DRIVER_PROFILES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'driver-card';
      button.dataset.driver = profile.id;
      button.setAttribute('aria-label', `${profile.name}，${profile.specialty}`);
      const img = document.createElement('img');
      img.src = profile.portraitUrl;
      img.alt = '';
      img.draggable = false;
      img.decoding = 'async';
      img.style.objectPosition = profile.portraitPosition;
      const decode = typeof img.decode === 'function' ? img.decode().catch(() => undefined) : Promise.resolve();
      this.portraitLoads.set(profile.id, decode);
      button.appendChild(img);
      const copy = element('span', 'driver-card-copy', button);
      element('strong', '', copy, profile.name);
      element('small', '', copy, `${profile.callsign} · ${profile.mood}`);
      button.addEventListener('click', () => {
        if (!this.suppressCarouselClick) this.select(profile.id);
      });
      rail.appendChild(button);
      this.cards.set(profile.id, button);
    }
    const dots = element('div', 'driver-dots', carousel);
    for (const profile of DRIVER_PROFILES) {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'driver-dot';
      dot.dataset.driver = profile.id;
      dot.setAttribute('aria-label', `选择 ${profile.name}`);
      dot.addEventListener('click', () => this.select(profile.id));
      dots.appendChild(dot);
      this.dots.set(profile.id, dot);
    }
    carousel.addEventListener('pointerdown', (event) => {
      if (!event.isPrimary || event.pointerType === 'mouse' || this.carouselPointerId !== null) return;
      this.carouselPointerId = event.pointerId;
      this.carouselStartX = event.clientX;
      try { carousel.setPointerCapture?.(event.pointerId); } catch { /* synthetic/test pointers need no capture */ }
    });
    const finishSwipe = (event: PointerEvent) => {
      if (event.pointerId !== this.carouselPointerId) return;
      const delta = event.clientX - this.carouselStartX;
      this.carouselPointerId = null;
      if (Math.abs(delta) < 34) return;
      this.suppressCarouselClick = true;
      this.move(delta < 0 ? 1 : -1);
      window.setTimeout(() => { this.suppressCarouselClick = false; }, 0);
    };
    carousel.addEventListener('pointerup', finishSwipe);
    carousel.addEventListener('pointercancel', () => { this.carouselPointerId = null; });

    this.root.addEventListener('pointermove', (event) => {
      if (!this.root.classList.contains('on') || !this.desktopStageMedia.matches || this.reducedMotionMedia.matches || this.isHarnessMode()) return;
      if (event.pointerType && event.pointerType !== 'mouse' && event.pointerType !== 'pen') return;
      const rect = this.root.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = clamp(((event.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
      const ny = clamp(((event.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
      this.tiltTargetY = nx * 7.5;
      this.tiltTargetX = -ny * 6.0;
      this.sheenTargetX = clamp(50 + nx * 38, 8, 92);
      this.sheenTargetY = clamp(32 + ny * 34, 8, 92);
      this.onPointerMove(nx, ny);
    });
    this.root.addEventListener('pointerleave', () => {
      this.resetTiltTarget();
      this.onPointerMove(0, 0);
    });

    const footer = element('div', 'driver-select-footer', this.root);
    this.coachButton = element('button', 'driver-coach-button', footer);
    this.kickstartGuide = new KickstartGuide(document.body, (open) => {
      this.coachButton.setAttribute('aria-expanded', String(open));
    });
    this.coachButton.type = 'button';
    this.coachButton.title = '新手指南';
    this.coachButton.setAttribute('aria-label', '打开新手指南');
    this.coachButton.setAttribute('aria-expanded', 'false');
    this.coachButton.setAttribute('aria-controls', 'kickstart-guide');
    this.coachButton.textContent = '?';
    this.coachButton.addEventListener('click', () => {
      this.kickstartGuide.show();
    });
    this.startButton = element('button', 'driver-select-go', footer, 'GO · 签约出发');
    this.startButton.type = 'button';
    this.startButton.addEventListener('click', () => {
      if (!this.showKickstartIfNew(onStart)) onStart(true);
    });
    this.controllerStatus = element('div', 'driver-controller-status', footer);
    this.controllerStatus.setAttribute('role', 'status');
    this.controllerStatus.setAttribute('aria-live', 'polite');
    this.coachPanel = element('section', 'driver-coach-panel', this.root);
    this.coachPanel.setAttribute('aria-label', '驾驶标注与进阶规则');
    const coachHead = element('div', 'driver-coach-head', this.coachPanel);
    element('strong', '', coachHead, '驾驶标注');
    this.coachState = element('span', '', coachHead) as unknown as HTMLSpanElement;
    element('div', 'driver-coach-row', this.coachPanel, '下一局会在真实控件旁逐项标注；完成动作自动进入下一项，随时可跳过。');
    const advanced = document.createElement('details');
    advanced.className = 'driver-coach-advanced';
    const advancedSummary = document.createElement('summary');
    advancedSummary.textContent = '进阶规则';
    advanced.appendChild(advancedSummary);
    element('div', 'driver-coach-row', advanced, '黄线后松开才存入菱形；继续漂只延长水面 BOOST，基础飞行时间固定。');
    element('div', 'driver-coach-row', advanced, '左条随动作变化，右条是本次飞行剩余；本飞最多用 2 格：起飞 1 + 续航 1。');
    element('div', 'driver-coach-row', advanced, '选手雷达会真实改变加速、转向、蓄力和空控，幅度最高 ±6%。');
    this.coachPanel.appendChild(advanced);
    const coachToggle = element('button', 'driver-coach-toggle', this.coachPanel, '开启逐步标注');
    coachToggle.type = 'button';
    coachToggle.addEventListener('click', () => {
      this.onCoachToggle();
      this.coachPanel.classList.remove('on');
      this.coachButton.setAttribute('aria-expanded', 'false');
    });
    // Bottom-right floating entry, owned by the overlay rather than the footer
    // row: on phones it must read as a first-run invitation, not a footer chip.
    this.fullscreenButton = element('button', 'driver-select-fullscreen', this.root);
    this.fullscreenButton.type = 'button';
    this.fullscreenButton.setAttribute('aria-label', '进入浏览器全屏，隐藏地址栏获得完整横屏体验');
    this.fullscreenButton.hidden = true;
    const fullscreenIcon = element('span', 'driver-select-fullscreen-icon', this.fullscreenButton, '⛶');
    fullscreenIcon.setAttribute('aria-hidden', 'true');
    const fullscreenText = element('span', 'driver-select-fullscreen-text', this.fullscreenButton);
    element('b', '', fullscreenText, '全屏体验');
    element('small', '', fullscreenText, '隐藏地址栏更沉浸');
    this.fullscreenButton.addEventListener('click', () => this.onFullscreenRequest());
    // Non-interactive proof that a GO click queued the start; the READY chrome
    // hides for the opening showcase, so this pill carries the wait feedback.
    element('div', 'driver-launch-status', this.root, '即将出发…');
    window.addEventListener('resize', () => {
      if (!this.root.classList.contains('on')) return;
      this.drawRadar(this.selectedProfile, this.radarDisplayValues);
    });
    this.render();
  }

  private isHarnessMode(): boolean {
    return typeof document !== 'undefined' && document.body.classList.contains('harness-mode');
  }

  private resetTiltTarget(): void {
    this.tiltTargetX = 0;
    this.tiltTargetY = 0;
    this.sheenTargetX = 50;
    this.sheenTargetY = 30;
  }

  private startAmbientLoop(): void {
    if (this.ambientFrame || this.reducedMotionMedia.matches || this.isHarnessMode()) return;
    this.ambientLastTick = performance.now();
    const tick = (now: number): void => {
      if (!this.root.classList.contains('on')) {
        this.ambientFrame = 0;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - this.ambientLastTick) / 1000));
      this.ambientLastTick = now;

      const damp = 1 - Math.exp(-8.5 * dt);
      this.tiltX += (this.tiltTargetX - this.tiltX) * damp;
      this.tiltY += (this.tiltTargetY - this.tiltY) * damp;
      this.sheenX += (this.sheenTargetX - this.sheenX) * damp;
      this.sheenY += (this.sheenTargetY - this.sheenY) * damp;
      if (this.desktopStageMedia.matches) {
        const idleX = Math.cos(now * 0.00058) * 1.1;
        const idleY = Math.sin(now * 0.00075) * 1.45;
        this.portraitFrame.style.setProperty('--tilt-x', `${(this.tiltX + idleX).toFixed(2)}deg`);
        this.portraitFrame.style.setProperty('--tilt-y', `${(this.tiltY + idleY).toFixed(2)}deg`);
        this.portraitFrame.style.setProperty('--sheen-x', `${this.sheenX.toFixed(1)}%`);
        this.portraitFrame.style.setProperty('--sheen-y', `${this.sheenY.toFixed(1)}%`);
        this.portraitFrame.style.setProperty('--foil-pos', `${(42 + this.sheenX * 0.35 + idleY * 4).toFixed(1)}%`);
      }

      this.drawAmbientMotes(dt);
      this.ambientFrame = requestAnimationFrame(tick);
    };
    this.ambientFrame = requestAnimationFrame(tick);
  }

  private stopAmbientLoop(): void {
    if (this.ambientFrame) {
      cancelAnimationFrame(this.ambientFrame);
      this.ambientFrame = 0;
    }
    this.resetTiltTarget();
    this.tiltX = 0;
    this.tiltY = 0;
    this.sheenX = 50;
    this.sheenY = 30;
    this.portraitFrame.style.removeProperty('--tilt-x');
    this.portraitFrame.style.removeProperty('--tilt-y');
    this.portraitFrame.style.removeProperty('--sheen-x');
    this.portraitFrame.style.removeProperty('--sheen-y');
    this.portraitFrame.style.removeProperty('--foil-pos');
    this.onPointerMove(0, 0);
    if (this.ambientCtx && this.ambientW > 0 && this.ambientH > 0) {
      this.ambientCtx.setTransform(1, 0, 0, 1, 0, 0);
      this.ambientCtx.clearRect(0, 0, this.ambientCanvas.width, this.ambientCanvas.height);
    }
  }

  private drawAmbientMotes(dt: number): void {
    const ctx = this.ambientCtx;
    if (!ctx) return;
    const rect = this.root.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (w !== this.ambientW || h !== this.ambientH || dpr !== this.ambientDpr) {
      this.ambientW = w;
      this.ambientH = h;
      this.ambientDpr = dpr;
      this.ambientCanvas.width = Math.round(w * dpr);
      this.ambientCanvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const accent = hex(this.selectedProfile.color);
    const beamDrift = Math.sin(performance.now() * 0.00035) * 0.04;
    ctx.save();
    for (let b = 0; b < 2; b++) {
      const bx = w * (0.28 + b * 0.44 + beamDrift * (b === 0 ? 1 : -1));
      const beam = ctx.createLinearGradient(bx - 120, 0, bx + 160, h);
      beam.addColorStop(0, `${accent}14`);
      beam.addColorStop(0.45, 'rgba(130, 232, 255, 0.045)');
      beam.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = beam;
      ctx.beginPath();
      ctx.moveTo(bx - 130, 0);
      ctx.lineTo(bx + 35, 0);
      ctx.lineTo(bx + 210, h);
      ctx.lineTo(bx + 10, h);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    for (let i = 0; i < this.motes.length; i++) {
      const m = this.motes[i];
      m.phase += dt * 1.4;
      m.x += (m.vx + Math.sin(m.phase) * 0.006) * dt;
      m.y += m.vy * dt;
      if (m.x > 1.04) m.x = -0.04;
      if (m.y < -0.04) m.y = 1.04;
      const px = m.x * w;
      const py = m.y * h;
      const glow = 0.5 + 0.5 * Math.sin(m.phase * 1.3);
      ctx.globalAlpha = m.alpha * glow * 0.9;
      ctx.fillStyle = i % 3 === 0 ? accent : '#d9f8ff';
      ctx.beginPath();
      ctx.arc(px, py, m.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  setCoachStatus(status: string): void {
    const enabled = status === 'active';
    this.root.dataset.coachStatus = status;
    this.coachButton.classList.toggle('active', enabled);
    this.coachState.textContent = enabled ? '逐步标注已开启' : status === 'expert' ? '已通过三飞认证' : status === 'complete' ? '核心驾驶已掌握' : '逐步标注已关闭';
    const toggle = this.coachPanel.querySelector<HTMLButtonElement>('.driver-coach-toggle');
    if (toggle) toggle.textContent = enabled ? '关闭逐步标注' : '开启逐步标注';
  }

  showKickstartIfNew(onConfirm: (gesture: boolean) => void): boolean {
    const isHarness = window.location.search.includes('harness=1') ||
      Boolean((window as unknown as { __harness?: unknown }).__harness);
    if (isHarness || this.kickstartGuide.hasSeen()) return false;
    this.kickstartGuide.show(onConfirm);
    return true;
  }

  updateControllerStatus(status: Record<string, number | string | boolean>, device: KickstartDevice,
    controls: { steer: string; drift: string; flight: string }): void {
    const connected = status.connected === true;
    this.kickstartGuide.updateDevice(device, controls);
    this.controllerStatus.classList.toggle('on', connected);
    this.controllerStatus.classList.toggle('calibrating', Boolean(status.calibrationStep));
    if (!connected) {
      if (this.controllerStatusText) {
        this.controllerStatus.textContent = '';
        this.controllerStatusText = '';
        this.controllerStatusTitle = '';
      }
      return;
    }
    const count = Number(status.connectedCount) || 1;
    const fullLabel = String(status.id || '游戏手柄').replace(/\s*\([^)]*\)\s*$/, '');
    const label = fullLabel.slice(0, 18);
    const mode = status.mappingSource === 'custom' ? '已校准' : status.mappingSource === 'standard' ? '标准' : '待校准';
    const rumble = status.rumble ? ' · 震动' : '';
    const prompt = String(status.calibrationPrompt || '');
    const text = prompt || `PAD ${Number(status.index) + 1}/${count} · ${label} · ${mode}${rumble}`;
    const title = prompt || `手柄 ${Number(status.index) + 1}/${count} · ${fullLabel} · ${mode}${rumble}`;
    if (text !== this.controllerStatusText) {
      this.controllerStatus.textContent = text;
      this.controllerStatusText = text;
    }
    if (title !== this.controllerStatusTitle) {
      this.controllerStatus.title = title;
      this.controllerStatusTitle = title;
    }
  }

  get selectedId(): string {
    return this.selectedProfile.id;
  }

  focusStart(): void {
    this.startButton.focus({ preventScroll: true });
  }

  setFullscreenAvailable(available: boolean): void {
    this.fullscreenButton.hidden = !available;
  }

  setLaunchPending(pending: boolean): void {
    this.root.classList.toggle('launch-pending', pending);
    this.root.setAttribute('aria-busy', String(pending));
    this.startButton.disabled = pending;
    this.startButton.textContent = pending ? '准备出发…' : 'GO · 签约出发';
    this.previousButton.disabled = pending;
    this.nextButton.disabled = pending;
    this.coachButton.disabled = pending;
    this.fullscreenButton.disabled = pending;
    this.replayIntroButton.disabled = pending;
    for (const button of this.cards.values()) button.disabled = pending;
    for (const button of this.dots.values()) button.disabled = pending;
  }

  show(): void {
    this.clearTransition(true);
    this.parent.classList.add('driver-select-active');
    this.root.classList.add('on');
    this.radarDisplayValues = handlingValues(this.selectedProfile);
    this.drawRadar(this.selectedProfile);
    this.startAmbientLoop();
    requestAnimationFrame(() => {
      if (this.root.classList.contains('on')) this.drawRadar(this.selectedProfile);
    });
  }

  hide(): void {
    this.stopAmbientLoop();
    this.clearTransition(true);
    this.parent.classList.remove('driver-select-active');
    this.root.classList.remove('on');
  }

  select(id: string, notify = true, direction?: -1 | 1): void {
    const next = driverProfile(id);
    if (next.id === this.selectedProfile.id) return;
    const previous = this.selectedProfile;
    const previousIndex = DRIVER_PROFILES.findIndex((profile) => profile.id === this.selectedProfile.id);
    const nextIndex = DRIVER_PROFILES.findIndex((profile) => profile.id === next.id);
    const forward = (nextIndex - previousIndex + DRIVER_PROFILES.length) % DRIVER_PROFILES.length;
    const switchDirection = direction ?? (forward > 0 && forward <= DRIVER_PROFILES.length / 2 ? 1 : -1);
    this.clearTransition(true);
    this.selectedProfile = next;
    const desktopTransition = notify && this.desktopStageMedia.matches;
    this.render(!desktopTransition, !desktopTransition);
    if (notify) {
      this.root.dataset.switchDirection = String(switchDirection);
      if (desktopTransition) {
        this.animateDesktopSelection(previous, next, switchDirection);
      } else {
        this.startSimpleTransition();
      }
      this.onSelect(next, nextIndex, switchDirection);
    }
  }

  move(delta: number): void {
    const index = DRIVER_PROFILES.findIndex((profile) => profile.id === this.selectedProfile.id);
    const next = (index + delta + DRIVER_PROFILES.length) % DRIVER_PROFILES.length;
    this.select(DRIVER_PROFILES[next].id, true, delta < 0 ? -1 : 1);
  }

  private clearTransition(commitSelected: boolean): void {
    this.transitionToken++;
    this.portraitAnimation?.cancel();
    this.portraitAnimation = null;
    for (const animation of this.detailAnimations) animation.cancel();
    this.detailAnimations = [];
    cancelAnimationFrame(this.radarFrame);
    this.radarFrame = 0;
    if (this.transitionTimer) window.clearTimeout(this.transitionTimer);
    this.transitionTimer = 0;
    if (commitSelected) this.applyPortrait(this.portrait, this.selectedProfile);
    this.portraitIncoming.style.opacity = '0';
    this.portraitIncoming.style.clipPath = '';
    this.portraitIncoming.style.transform = '';
    this.portraitIncoming.style.filter = '';
    this.portraitIncoming.removeAttribute('data-driver');
    this.root.classList.remove('switching');
    delete this.root.dataset.transitionMode;
  }

  private startSimpleTransition(): void {
    const token = ++this.transitionToken;
    this.root.dataset.transitionMode = 'simple';
    this.root.classList.add('switching');
    this.transitionTimer = window.setTimeout(() => {
      if (token !== this.transitionToken) return;
      this.root.classList.remove('switching');
      delete this.root.dataset.transitionMode;
      this.transitionTimer = 0;
    }, 460);
  }

  private animateDesktopSelection(previous: DriverProfile, next: DriverProfile, direction: -1 | 1): void {
    const token = ++this.transitionToken;
    this.root.dataset.transitionMode = 'desktop';
    // Leave scheduling headroom so the public 260 ms convergence contract is
    // still true while the browser is decoding images or presenting WebGL.
    this.transitionTimer = window.setTimeout(() => this.finishDesktopSelection(token, next), 220);
    if (this.reducedMotionMedia.matches) {
      this.finishDesktopSelection(token, next);
      return;
    }
    const ready = this.portraitLoads.get(next.id) ?? Promise.resolve();
    void ready.then(() => {
      if (token !== this.transitionToken || this.selectedProfile.id !== next.id || !this.root.classList.contains('on')) return;
      this.applyPortrait(this.portrait, previous);
      this.applyPortrait(this.portraitIncoming, next);
      this.portraitIncoming.dataset.driver = next.id;
      this.portraitIncoming.style.opacity = '1';
      this.root.classList.add('switching');
      const fromClip = direction > 0
        ? 'polygon(0 0, 0 0, -14% 100%, 0 100%)'
        : 'polygon(114% 0, 100% 0, 100% 100%, 100% 100%)';
      const toClip = 'polygon(0 0, 114% 0, 100% 100%, -14% 100%)';
      const fromX = direction > 0 ? '10px' : '-10px';
      const portraitAnimation = this.portraitIncoming.animate([
        { clipPath: fromClip, transform: `translateX(${fromX}) scale(1.06)`, filter: 'saturate(1.18) brightness(1.12)' },
        { clipPath: toClip, transform: 'translateX(0) scale(1)', filter: 'saturate(1.08) contrast(1.06) brightness(1)' },
      ], {
        duration: 200,
        easing: 'cubic-bezier(.22,.72,.2,1)',
        fill: 'forwards',
      });
      this.portraitAnimation = portraitAnimation;
      const detailFrom = direction > 0 ? 5 : -5;
      this.detailAnimations = [this.identity, this.radarWrap].map((el, index) => el.animate([
        { opacity: 0.56, transform: `translateX(${detailFrom}px)` },
        { opacity: 1, transform: 'translateX(0)' },
      ], {
        duration: index === 0 ? 140 : 180,
        easing: 'ease-out',
      }));
      this.animateRadar(previous, next);
      portraitAnimation.onfinish = () => this.finishDesktopSelection(token, next);
    });
  }

  private finishDesktopSelection(token: number, profile: DriverProfile): void {
    if (token !== this.transitionToken || this.selectedProfile.id !== profile.id) return;
    if (this.transitionTimer) window.clearTimeout(this.transitionTimer);
    this.transitionTimer = 0;
    this.portraitAnimation?.cancel();
    this.portraitAnimation = null;
    for (const animation of this.detailAnimations) animation.cancel();
    this.detailAnimations = [];
    cancelAnimationFrame(this.radarFrame);
    this.radarFrame = 0;
    this.applyPortrait(this.portrait, profile);
    this.portraitIncoming.style.opacity = '0';
    this.portraitIncoming.style.clipPath = '';
    this.portraitIncoming.style.transform = '';
    this.portraitIncoming.style.filter = '';
    this.portraitIncoming.removeAttribute('data-driver');
    this.radarDisplayValues = handlingValues(profile);
    this.drawRadar(profile);
    this.root.classList.remove('switching');
    delete this.root.dataset.transitionMode;
  }

  private animateRadar(previous: DriverProfile, next: DriverProfile): void {
    cancelAnimationFrame(this.radarFrame);
    const from = this.radarDisplayValues.length === 4 ? [...this.radarDisplayValues] : handlingValues(previous);
    const to = handlingValues(next);
    const started = performance.now();
    const frame = (now: number): void => {
      const t = Math.min(1, (now - started) / 180);
      const eased = 1 - (1 - t) * (1 - t);
      this.radarDisplayValues = to.map((value, index) => from[index] + (value - from[index]) * eased);
      this.drawRadar(next, this.radarDisplayValues);
      if (t < 1) this.radarFrame = requestAnimationFrame(frame);
      else this.radarFrame = 0;
    };
    this.radarFrame = requestAnimationFrame(frame);
  }

  private applyPortrait(image: HTMLImageElement, profile: DriverProfile): void {
    image.src = profile.portraitUrl;
    image.style.objectPosition = profile.portraitPosition;
    if (image === this.portrait) image.alt = `${profile.name}，${profile.age} 岁成年选手`;
  }

  private render(updatePortrait = true, updateRadar = true): void {
    const profile = this.selectedProfile;
    this.root.dataset.selectedDriver = profile.id;
    this.root.style.setProperty('--driver-color', hex(profile.color));
    this.mobileBackdrop.src = profile.portraitUrl;
    if (updatePortrait) this.applyPortrait(this.portrait, profile);
    this.name.textContent = profile.name;
    this.meta.textContent = `${profile.callsign} // ${profile.age} 岁 // ${profile.pronouns}`;
    this.mood.textContent = `${profile.moodIcon} ${profile.mood}`;
    this.specialty.textContent = profile.specialty;
    this.quote.textContent = `“${profile.quote}”`;
    this.strength.textContent = `优势  ${profile.strength}`;
    this.weakness.textContent = `短板  ${profile.weakness}`;
    this.fitBadge.textContent = DRIVER_FIT_BADGES[profile.id] ?? `${profile.specialty} · 实机竞技配置`;
    const vals = handlingValues(profile);
    for (let i = 0; i < this.statBarRows.length; i++) {
      const pct = clamp(Math.round(((vals[i] - 0.94) / 0.12) * 100), 14, 100);
      const delta = Math.round((vals[i] - 1) * 100);
      this.statBarRows[i].fill.style.width = `${pct}%`;
      this.statBarRows[i].value.textContent = delta > 0 ? `+${delta}%` : `${delta}%`;
      this.statBarRows[i].value.dataset.sign = delta > 0 ? 'pos' : delta < 0 ? 'neg' : 'zero';
    }
    this.radar.setAttribute('aria-label', `${profile.name} 实际性能；${handlingSummary(profile)}`);
    const index = DRIVER_PROFILES.findIndex((item) => item.id === profile.id);
    this.rosterIndex.textContent = `选手 ${String(index + 1).padStart(2, '0')} / ${String(DRIVER_PROFILES.length).padStart(2, '0')}`;
    const previousId = DRIVER_PROFILES[(index - 1 + DRIVER_PROFILES.length) % DRIVER_PROFILES.length].id;
    const nextId = DRIVER_PROFILES[(index + 1) % DRIVER_PROFILES.length].id;
    const previousProfile = driverProfile(previousId);
    const nextProfile = driverProfile(nextId);
    this.previousLabel.textContent = previousProfile.name;
    this.nextLabel.textContent = nextProfile.name;
    this.previousButton.setAttribute('aria-label', `上一位选手，${previousProfile.name}`);
    this.nextButton.setAttribute('aria-label', `下一位选手，${nextProfile.name}`);
    for (const [id, card] of this.cards) {
      const selected = id === profile.id;
      card.classList.toggle('selected', selected);
      card.setAttribute('aria-pressed', String(selected));
      card.classList.toggle('carousel-prev', id === previousId);
      card.classList.toggle('carousel-next', id === nextId);
      card.classList.toggle('carousel-visible', id === profile.id || id === previousId || id === nextId);
    }
    for (const [id, dot] of this.dots) {
      const selected = id === profile.id;
      dot.classList.toggle('selected', selected);
      dot.setAttribute('aria-pressed', String(selected));
    }
    if (updateRadar) {
      this.radarDisplayValues = handlingValues(profile);
      this.drawRadar(profile);
    }
  }

  private drawRadar(profile: DriverProfile, displayedValues = handlingValues(profile)): void {
    const ctx = this.radar.getContext('2d');
    if (!ctx) return;
    const cssWidth = Math.max(1, Math.round(this.radar.clientWidth || 320));
    const cssHeight = Math.max(1, Math.round(this.radar.clientHeight || 260));
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const pixelWidth = Math.max(1, Math.round(cssWidth * dpr));
    const pixelHeight = Math.max(1, Math.round(cssHeight * dpr));
    if (this.radar.width !== pixelWidth || this.radar.height !== pixelHeight) {
      this.radar.width = pixelWidth;
      this.radar.height = pixelHeight;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = cssWidth;
    const h = cssHeight;
    const labels = ['加速', '转向', '漂移', '空控'];
    const values = displayedValues;
    if (this.desktopStageMedia.matches) {
      drawDesktopRadar(ctx, this.radar, profile, labels, values, w, h);
      return;
    }
    if (window.innerHeight > window.innerWidth && window.innerWidth <= 900) {
      ctx.clearRect(0, 0, w, h);
      const rowHeight = Math.min(48, h / labels.length);
      const top = Math.max(0, (h - rowHeight * labels.length) / 2);
      const inset = 5;
      const accent = hex(profile.color);
      labels.forEach((label, i) => {
        const y = top + i * rowHeight;
        ctx.font = '800 11px "Bahnschrift", system-ui';
        ctx.textBaseline = 'top';
        ctx.textAlign = 'left';
        ctx.fillStyle = '#f4feff';
        ctx.fillText(label, inset, y + 3);
        ctx.textAlign = 'right';
        ctx.fillStyle = accent;
        ctx.fillText(formatHandling(values[i]), w - inset, y + 3);
        ctx.fillStyle = 'rgba(244,254,255,.14)';
        ctx.fillRect(inset, y + 21, w - inset * 2, 5);
        const amount = Math.max(.15, Math.min(1, .58 + (values[i] - .94) / .12 * .42));
        const barW = (w - inset * 2) * amount;
        const grad = ctx.createLinearGradient(inset, 0, inset + barW, 0);
        grad.addColorStop(0, `${accent}88`);
        grad.addColorStop(1, accent);
        ctx.fillStyle = grad;
        ctx.fillRect(inset, y + 21, barW, 5);
      });
      this.radar.dataset.layout = JSON.stringify({ mode: 'portrait-rows', width: w, height: h });
      return;
    }
    this.radar.dataset.layout = JSON.stringify({ mode: 'compact' });
    const cx = w * 0.5;
    const cy = h * 0.5 + 7;
    const radius = Math.min(w, h) * 0.35;
    const accent = hex(profile.color);
    ctx.clearRect(0, 0, w, h);
    ctx.lineJoin = 'round';
    for (let ring = 1; ring <= 4; ring++) {
      polygon(ctx, cx, cy, radius * ring / 4, labels.length);
      ctx.strokeStyle = ring === 4 ? 'rgba(244,254,255,.58)' : 'rgba(244,254,255,.22)';
      ctx.lineWidth = ring === 4 ? 2 : 1;
      ctx.stroke();
    }
    for (let i = 0; i < labels.length; i++) {
      const a = -Math.PI / 2 + i * Math.PI * 2 / labels.length;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
      ctx.strokeStyle = 'rgba(244,254,255,.24)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#f4feff';
      ctx.font = '800 15px "Bahnschrift", system-ui';
      const horizontal = Math.cos(a);
      const vertical = Math.sin(a);
      ctx.textAlign = horizontal > 0.25 ? 'right' : horizontal < -0.25 ? 'left' : 'center';
      ctx.textBaseline = vertical > 0.5 ? 'bottom' : vertical < -0.5 ? 'top' : 'middle';
      const labelX = horizontal > 0.25 ? w - 8 : horizontal < -0.25 ? 8 : cx;
      const labelY = vertical > 0.5 ? h - 6 : vertical < -0.5 ? 6 : cy;
      ctx.fillText(
        `${labels[i]} ${formatHandling(values[i])}`,
        labelX,
        labelY,
      );
    }
    const pts = drawRadarPolygon(ctx, cx, cy, radius, values, accent, 4.5);
    drawRadarVertices(ctx, pts, accent);
  }
}

function drawDesktopRadar(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  profile: DriverProfile,
  labels: string[],
  values: number[],
  w: number,
  h: number,
): void {
  const cx = w * 0.5;
  const cy = h * 0.5;
  const axisFontSize = clamp(Math.round(w * 0.04), 11, 16);
  const valueFontSize = axisFontSize + 3;
  const lineGap = clamp(Math.round(w * 0.012), 3, 5);
  const labelGap = clamp(Math.round(w * 0.03), 8, 14);
  const edgeInset = clamp(Math.round(w * 0.025), 6, 12);
  const valueLabels = values.map(formatHandling);

  const labelWidths = labels.map((label, index) => {
    ctx.font = `700 ${axisFontSize}px "Bahnschrift", "DIN Alternate", system-ui`;
    const axisWidth = ctx.measureText(label).width;
    ctx.font = `900 ${valueFontSize}px "Bahnschrift", "DIN Alternate", system-ui`;
    const valueWidth = ctx.measureText(valueLabels[index]).width;
    return Math.ceil(Math.max(axisWidth, valueWidth));
  });
  const sideLabelWidth = Math.max(labelWidths[1], labelWidths[3]);
  const labelBlockHeight = axisFontSize + lineGap + valueFontSize;
  const horizontalRadius = cx - edgeInset - sideLabelWidth - labelGap;
  const verticalRadius = cy - edgeInset - labelBlockHeight - labelGap;
  const radius = Math.max(36, Math.min(Math.min(w, h) * 0.35, horizontalRadius, verticalRadius));
  const polygonBounds = {
    left: cx - radius,
    right: cx + radius,
    top: cy - radius,
    bottom: cy + radius,
  };

  ctx.clearRect(0, 0, w, h);
  ctx.lineJoin = 'round';
  const accent = hex(profile.color);

  const bgGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, radius);
  bgGrad.addColorStop(0, `${accent}18`);
  bgGrad.addColorStop(1, 'rgba(6, 18, 44, 0.08)');
  polygon(ctx, cx, cy, radius, labels.length);
  ctx.fillStyle = bgGrad;
  ctx.fill();

  // Outer telemetry azimuth ring ticks
  ctx.save();
  ctx.strokeStyle = `${accent}38`;
  ctx.lineWidth = 1;
  for (let tick = 0; tick < 24; tick++) {
    const a = (tick / 24) * Math.PI * 2;
    const r0 = radius + 4;
    const r1 = tick % 6 === 0 ? radius + 9 : radius + 6;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    ctx.stroke();
  }
  ctx.restore();

  for (let ring = 1; ring <= 4; ring++) {
    polygon(ctx, cx, cy, radius * ring / 4, labels.length);
    ctx.strokeStyle = ring === 4 ? 'rgba(244,254,255,.52)' : 'rgba(244,254,255,.18)';
    ctx.lineWidth = ring === 4 ? 1.8 : 1;
    ctx.stroke();
  }
  for (let i = 0; i < labels.length; i++) {
    const a = -Math.PI / 2 + i * Math.PI * 2 / labels.length;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
    ctx.strokeStyle = 'rgba(244,254,255,.22)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Neutral 0% dashed reference diamond
  ctx.save();
  ctx.setLineDash([4, 4]);
  const baseRadius = radius * 0.79;
  polygon(ctx, cx, cy, baseRadius, labels.length);
  ctx.strokeStyle = 'rgba(244, 254, 255, 0.34)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  const pts = drawRadarPolygon(ctx, cx, cy, radius, values, accent, 3.5);
  drawRadarVertices(ctx, pts, accent);

  const labelBounds = labels.map((label, index) => {
    const width = labelWidths[index];
    let x = cx;
    let top = cy - labelBlockHeight * 0.5;
    let textAlign: CanvasTextAlign = 'center';
    if (index === 0) top = polygonBounds.top - labelGap - labelBlockHeight;
    if (index === 1) {
      x = polygonBounds.right + labelGap;
      textAlign = 'left';
    }
    if (index === 2) top = polygonBounds.bottom + labelGap;
    if (index === 3) {
      x = polygonBounds.left - labelGap;
      textAlign = 'right';
    }
    const left = textAlign === 'left' ? x : textAlign === 'right' ? x - width : x - width * 0.5;
    ctx.textAlign = textAlign;
    ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(220,244,255,.76)';
    ctx.font = `700 ${axisFontSize}px "Bahnschrift", "DIN Alternate", system-ui`;
    ctx.fillText(label, x, top);
    const deltaNum = values[index] - 1;
    ctx.fillStyle = deltaNum > 0.004 ? '#55f5ff' : deltaNum < -0.004 ? '#ffb84d' : '#f4feff';
    ctx.font = `900 ${valueFontSize}px "Bahnschrift", "DIN Alternate", system-ui`;
    ctx.fillText(valueLabels[index], x, top + axisFontSize + lineGap);
    return { label, left, right: left + width, top, bottom: top + labelBlockHeight };
  });

  canvas.dataset.layout = JSON.stringify({
    mode: 'desktop',
    width: w,
    height: h,
    radius,
    labelGap,
    polygon: polygonBounds,
    labels: labelBounds,
  });
}

function drawRadarPolygon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  values: number[],
  accent: string,
  strokeWidth: number,
): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  ctx.beginPath();
  values.forEach((value, i) => {
    const a = -Math.PI / 2 + i * Math.PI * 2 / values.length;
    const n = 0.58 + (value - 0.94) / 0.12 * 0.42;
    const x = cx + Math.cos(a) * radius * Math.max(0.58, Math.min(1, n));
    const y = cy + Math.sin(a) * radius * Math.max(0.58, Math.min(1, n));
    pts.push([x, y]);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.closePath();
  const polyGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, radius);
  polyGrad.addColorStop(0, `${accent}44`);
  polyGrad.addColorStop(0.75, `${accent}8C`);
  polyGrad.addColorStop(1, `${accent}BF`);
  ctx.fillStyle = polyGrad;
  ctx.strokeStyle = accent;
  ctx.lineWidth = strokeWidth;
  ctx.shadowColor = accent;
  ctx.shadowBlur = 16;
  ctx.fill();
  ctx.stroke();
  ctx.shadowBlur = 0;
  return pts;
}

function drawRadarVertices(ctx: CanvasRenderingContext2D, pts: Array<[number, number]>, accent: string): void {
  for (const [x, y] of pts) {
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = `${accent}55`;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, 2.3, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  }
}

function formatHandling(value: number): string {
  const percent = Math.round((value - 1) * 100);
  return percent > 0 ? `+${percent}%` : `${percent}%`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function handlingValues(profile: DriverProfile): number[] {
  return [
    profile.handling.acceleration,
    profile.handling.steering,
    profile.handling.driftCharge,
    profile.handling.airControl,
  ];
}

function handlingSummary(profile: DriverProfile): string {
  const h = profile.handling;
  return `加速 ${formatHandling(h.acceleration)}，转向 ${formatHandling(h.steering)}，` +
    `漂移 ${formatHandling(h.driftCharge)}，空控 ${formatHandling(h.airControl)}；这些数值直接影响本局物理，单项最高正负 6%`;
}

function polygon(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number, sides: number): void {
  ctx.beginPath();
  for (let i = 0; i < sides; i++) {
    const a = -Math.PI / 2 + i * Math.PI * 2 / sides;
    const x = cx + Math.cos(a) * radius;
    const y = cy + Math.sin(a) * radius;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  parent: HTMLElement,
  text = '',
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  parent.appendChild(node);
  return node;
}

function hex(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`;
}

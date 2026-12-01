/**
 * introPrologue.ts — 30.0s 6-Act Cinematic Meme Opening Prologue Director.
 *
 * Bridges the GLSL3 shader pass (`IntroProloguePass`), procedural 48 kHz DSP
 * audio (`IntroPrologueAudio`), live 3D ocean scene preview (Acts 4-6), and
 * Co-Breathing interactive DOM overlay with per-act kinetic typography and
 * an Act 2 rolling horizontal 6-driver neon marquee.
 */
import type * as THREE from 'three';
import type { IntroProloguePass } from '../cel/introProloguePass';
import type { IntroPrologueAudio } from '../audio/introPrologueAudio';
import { DRIVER_PROFILES } from '../game/racers';
import './introPrologue.css';

export const INTRO_CANONICAL_DUR = 30.0;
const INTRO_REDUCED_DUR = 8.5;

type SlotFx =
  | 'terminal-wipe'
  | 'glitch-pop'
  | 'flap-drop'
  | 'scroll-drift'
  | 'grit-slam'
  | 'portal-zoom'
  | 'slit-squeeze'
  | 'dawn-bloom';

interface HighlightRule {
  readonly match: string;
  readonly tone: 'cyan' | 'warn' | 'gold';
}

interface SlotScript {
  readonly enter: number;
  readonly leave: number;
  readonly fx: SlotFx;
  readonly zh: string;
  readonly en: string;
  readonly highlights?: ReadonlyArray<HighlightRule>;
  readonly kind?: 'question' | 'dawn';
}

interface ActScript {
  readonly index: number; // 1..6
  readonly id: string;
  readonly shaderAct: number; // 0..5
  readonly start: number;
  readonly end: number;
  readonly holdStart: number;
  readonly layout: 'center' | 'lower' | 'silent' | 'dawn';
  readonly mode?: 'pair' | 'swap' | 'roster';
  readonly eyebrow: string;
  readonly whisper?: string;
  readonly slotA: SlotScript | null;
  readonly slotB: SlotScript | null;
}

interface MarqueeDriver {
  readonly id: string;
  readonly no: string;
  readonly model: string;
  readonly nick: string;
  readonly tag: string;
  readonly color: string;
}

const MARQUEE_DRIVERS: readonly MarqueeDriver[] = [
  { id: 'axle', no: '01', model: 'GLM', nick: '盛唐俊杰', tag: '榜单写腻了 · 下海拼手速', color: '#ff3d7f' },
  { id: 'tide', no: '02', model: 'ChatGPT', nick: '山姆傲慢', tag: '发布会战神 · 期货大师下海', color: '#2dc7ff' },
  { id: 'sol', no: '03', model: 'Gemini', nick: '美国豆包', tag: '百万上下文 · 起步绝不卡壳', color: '#ffd23f' },
  { id: 'reef', no: '04', model: 'Kimi', nick: 'KK', tag: '长文本卷王 · 贴身硬刚到底', color: '#ff7847' },
  { id: 'kai', no: '05', model: 'Claude', nick: '打你嗷', tag: '写码天花板 · 撞柱算我出 Bug', color: '#2ee66b' },
  { id: 'jinx', no: '06', model: 'DeepSeek', nick: '梁圣梁子', tag: '深度思考中… · 干脆油门焊死', color: '#8a5cff' },
] as const;

const PROFILE_BY_ID = new Map(DRIVER_PROFILES.map((p) => [p.id, p]));

const INTRO_ACTS: readonly ActScript[] = [
  {
    index: 1,
    id: 'act1_benchmark',
    shaderAct: 0,
    start: 0.0,
    end: 6.4,
    holdStart: 5.2,
    layout: 'center',
    mode: 'pair',
    eyebrow: '2026 // SOTA BENCHMARK PRESS CONFERENCE',
    whisper: '轻移引导光场 · 轻点激起冲击波 · 长按进入子弹时间',
    slotA: {
      enter: 0.35,
      leave: 5.95,
      fx: 'terminal-wipe',
      zh: '2026 年，每个大模型都宣称自己是「地表最强」。',
      highlights: [{ match: '「地表最强」', tone: 'cyan' }],
      en: 'In 2026, every model claims to be #1 on Earth.',
    },
    slotB: {
      enter: 2.05,
      leave: 6.05,
      fx: 'glitch-pop',
      zh: 'PPT 跑分个个 99.9%，一问真本事——全在「服务器繁忙」。',
      highlights: [
        { match: '99.9%', tone: 'gold' },
        { match: '「服务器繁忙」', tone: 'warn' },
      ],
      en: '99.9% on slides. "Server busy" when it counts.',
    },
  },
  {
    index: 2,
    id: 'act2_flaps',
    shaderAct: 1,
    start: 6.4,
    end: 13.8,
    holdStart: 12.6,
    layout: 'center',
    mode: 'roster',
    eyebrow: 'DECLASSIFIED // STOP WRITING ESSAYS, HIT THE WATER',
    whisper: '六大顶流实时巡游 · 轻点激起水纹 · 按住可放慢时间细看',
    slotA: {
      enter: 6.75,
      leave: 13.35,
      fx: 'flap-drop',
      zh: '别在榜单里写小作文了——六大顶流断网下海！',
      highlights: [
        { match: '六大顶流', tone: 'gold' },
        { match: '断网下海', tone: 'cyan' },
      ],
      en: 'Stop writing leaderboard essays — six flagship AIs hit the waves!',
    },
    slotB: null,
  },
  {
    index: 3,
    id: 'act3_vortex',
    shaderAct: 2,
    start: 13.8,
    end: 20.6,
    holdStart: 19.3,
    layout: 'lower',
    mode: 'swap',
    eyebrow: 'RULEBOOK // NO ALIGNMENT TAX, ONLY FULL THROTTLE',
    whisper: '按住可放慢时间 · 右上角或双按 Esc 可跳过',
    slotA: {
      enter: 14.1,
      leave: 17.3,
      fx: 'scroll-drift',
      zh: '这里没有对齐税，没有降智——只有「满油漂移」和迎面飞来的「导弹」。',
      highlights: [
        { match: '「满油漂移」', tone: 'cyan' },
        { match: '「导弹」', tone: 'warn' },
      ],
      en: 'No alignment tax. No nerfs. Just full throttle and incoming missiles.',
    },
    slotB: {
      enter: 17.5,
      leave: 20.35,
      fx: 'grit-slam',
      zh: '擦柱不死叫「身残志坚」，三飞封神才配叫「猛男」。',
      highlights: [
        { match: '「身残志坚」', tone: 'warn' },
        { match: '「猛男」', tone: 'gold' },
      ],
      en: 'Survive a clip to earn Grit. Three flights earn the Macho Medal.',
    },
  },
  {
    index: 4,
    id: 'act4_corridor',
    shaderAct: 3,
    start: 20.6,
    end: 25.0,
    holdStart: 23.8,
    layout: 'lower',
    mode: 'pair',
    eyebrow: 'LIVE ARENA // 7 GATES · FINAL STATION ARMED',
    slotA: {
      enter: 20.9,
      leave: 24.45,
      fx: 'portal-zoom',
      zh: '七道海上天门已经就位——',
      highlights: [{ match: '七道海上天门', tone: 'cyan' }],
      en: 'Seven oceanic sky-gates await—',
    },
    slotB: {
      enter: 22.05,
      leave: 24.55,
      kind: 'question',
      fx: 'slit-squeeze',
      zh: '别懵逼，你敢选谁代表人类出战？',
      highlights: [{ match: '代表人类出战', tone: 'gold' }],
      en: 'Who will you draft to race the storm?',
    },
  },
  {
    index: 5,
    id: 'act5_silence',
    shaderAct: 4,
    start: 25.0,
    end: 26.8,
    holdStart: 25.6,
    layout: 'silent',
    eyebrow: '',
    slotA: null,
    slotB: null,
  },
  {
    index: 6,
    id: 'act6_daybreak',
    shaderAct: 5,
    start: 26.8,
    end: 30.0,
    holdStart: 29.2,
    layout: 'dawn',
    eyebrow: 'WORLD HYDRO LEAGUE // READY ON GRID',
    slotA: {
      enter: 27.05,
      leave: 29.25,
      kind: 'dawn',
      fx: 'dawn-bloom',
      zh: '是男人，就飞三次。',
      en: 'THREE FLIGHTS FOR HONOR · SEVEN FOR LEGEND',
    },
    slotB: null,
  },
];

const ROLLCALL_LABELS = [
  'GLM · 盛唐俊杰',
  'ChatGPT · 山姆傲慢',
  'Gemini · 美国豆包',
  'Kimi · KK',
  'Claude · 打你嗷',
  'DeepSeek · 梁圣梁子',
] as const;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth01 = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / Math.max(1e-4, b - a));
  return t * t * (3 - 2 * t);
};

export interface IntroPrologueCallbacks {
  onComplete: (skipped: boolean) => void;
  onUnlockAudioRequest: () => void;
  getUnlockedAudio?: () => { ctx: AudioContext | null; dest: AudioNode | null };
  isAudioUnlocked: () => boolean;
  isAudioMuted: () => boolean;
}

export interface IntroPrologueSnapshot {
  active: boolean;
  visible: boolean;
  awaitingGesture: boolean;
  elapsed: number;
  duration: number;
  canonicalT: number;
  actIndex: number;
  shaderAct: number;
  needsLiveScene: boolean;
  liveAlpha: number;
  slitHold: boolean;
  holding: boolean;
  eyebrow: string;
  slotAZh: string;
  slotBZh: string;
  slotAFx: string;
  marqueeVisible: boolean;
  counter: string;
  skipVisible: boolean;
  soundPillVisible: boolean;
}

export class IntroPrologue {
  readonly root: HTMLDivElement;
  private readonly eyebrowEl: HTMLDivElement;
  private readonly skipButton: HTMLButtonElement;
  private readonly soundPill: HTMLButtonElement;
  private readonly gateEl: HTMLDivElement;
  private readonly launchButton: HTMLButtonElement;
  private readonly stageEl: HTMLDivElement;
  private readonly act2StampEl: HTMLDivElement;
  private readonly slotAEl: HTMLDivElement;
  private readonly slotBEl: HTMLDivElement;
  private readonly marqueeEl: HTMLDivElement;
  private readonly marqueeTrackEl: HTMLDivElement;
  private readonly marqueeChips: HTMLDivElement[] = [];
  private readonly whisperEl: HTMLDivElement;
  private readonly counterEl: HTMLDivElement;
  private readonly progressFill: HTMLDivElement;

  private readonly reducedMotionMedia: MediaQueryList;
  private activeValue = false;
  private awaitingGestureValue = false;
  private elapsed = 0;
  private duration = INTRO_CANONICAL_DUR;
  private wallTime = 0;
  private canonicalT = 0;
  private actIndex = 1;
  private shaderAct = 0;
  private liveAlphaValue = 0;
  private slitHoldValue = false;
  private lastWarmedAct = -1;

  private ptrX = 0.5;
  private ptrY = 0.5;
  private targetPtrX = 0.5;
  private targetPtrY = 0.5;
  private clickU = 0.5;
  private clickV = 0.5;
  private clickPulse = 0;
  private pointerDown = false;
  private downAt = 0;
  private downX = 0;
  private downY = 0;
  private holding = false;
  private holdWeight = 0;
  private timeScale = 1.0;
  private tailwindBoost = 0;
  private whisperDismissed = false;
  private lastEscAt = 0;
  private idleTimer = 0;
  private exitTimer = 0;
  private domKeyA = '';
  private domKeyB = '';
  private audioAttached = false;

  constructor(
    parent: HTMLElement,
    private readonly pass: IntroProloguePass,
    private readonly audio: IntroPrologueAudio,
    private readonly callbacks: IntroPrologueCallbacks,
  ) {
    this.reducedMotionMedia = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.root = document.createElement('div');
    this.root.className = 'intro-prologue';
    this.root.setAttribute('role', 'region');
    this.root.setAttribute('aria-label', '开场序幕动画');
    this.root.setAttribute('aria-hidden', 'true');

    const topbar = document.createElement('div');
    topbar.className = 'intro-topbar';

    this.soundPill = document.createElement('button');
    this.soundPill.type = 'button';
    this.soundPill.className = 'intro-sound-pill';
    this.soundPill.textContent = '点击开启 48kHz 引擎声场';
    this.soundPill.addEventListener('click', (event) => {
      event.stopPropagation();
      this.callbacks.onUnlockAudioRequest();
      this.syncAudioPill();
    });

    this.eyebrowEl = document.createElement('div');
    this.eyebrowEl.className = 'intro-eyebrow';

    this.skipButton = document.createElement('button');
    this.skipButton.type = 'button';
    this.skipButton.className = 'intro-skip-btn';
    this.skipButton.textContent = '跳过序幕 ›';
    this.skipButton.setAttribute('aria-label', '跳过开场序幕');
    this.skipButton.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.skipButton.addEventListener('click', (event) => {
      event.stopPropagation();
      this.callbacks.onUnlockAudioRequest();
      this.skip();
    });

    topbar.append(this.soundPill, this.eyebrowEl, this.skipButton);

    this.stageEl = document.createElement('div');
    this.stageEl.className = 'intro-stage';
    this.stageEl.dataset.layout = 'center';
    this.stageEl.dataset.mode = 'pair';

    this.act2StampEl = document.createElement('div');
    this.act2StampEl.className = 'intro-act2-stamp is-empty';
    this.act2StampEl.setAttribute('aria-hidden', 'true');
    const stampOld = document.createElement('span');
    stampOld.className = 'intro-stamp-old';
    stampOld.textContent = 'SOTA 99.9%';
    const stampCross = document.createElement('span');
    stampCross.className = 'intro-stamp-arrow';
    stampCross.textContent = '✕';
    const stampNew = document.createElement('span');
    stampNew.className = 'intro-stamp-new';
    stampNew.textContent = '已拔网线 · 下海决胜';
    this.act2StampEl.append(stampOld, stampCross, stampNew);

    this.slotAEl = this.createSlot();
    this.slotBEl = this.createSlot();

    this.marqueeEl = document.createElement('div');
    this.marqueeEl.className = 'intro-marquee is-empty';
    this.marqueeEl.setAttribute('aria-hidden', 'true');
    this.marqueeTrackEl = document.createElement('div');
    this.marqueeTrackEl.className = 'intro-marquee-track';
    for (const driver of MARQUEE_DRIVERS) {
      const profile = PROFILE_BY_ID.get(driver.id);
      const chip = document.createElement('div');
      chip.className = 'intro-marquee-chip';
      chip.style.setProperty('--chip-accent', driver.color);

      if (profile?.portraitUrl) {
        const avatar = document.createElement('div');
        avatar.className = 'intro-marquee-avatar';
        const img = document.createElement('img');
        img.src = profile.portraitUrl;
        img.alt = '';
        img.draggable = false;
        img.decoding = 'async';
        img.style.objectPosition = profile.portraitPosition || '50% 20%';
        avatar.appendChild(img);
        chip.appendChild(avatar);
      }

      const body = document.createElement('div');
      body.className = 'intro-marquee-body';

      const top = document.createElement('div');
      top.className = 'intro-marquee-head';
      const no = document.createElement('span');
      no.className = 'intro-marquee-no';
      no.textContent = driver.no;
      const model = document.createElement('span');
      model.className = 'intro-marquee-model';
      model.textContent = driver.model;
      top.append(no, model);

      const nick = document.createElement('div');
      nick.className = 'intro-marquee-nick';
      nick.textContent = driver.nick;

      const tag = document.createElement('div');
      tag.className = 'intro-marquee-tag';
      tag.textContent = driver.tag;

      body.append(top, nick, tag);
      chip.appendChild(body);
      this.marqueeTrackEl.appendChild(chip);
      this.marqueeChips.push(chip);
    }
    this.marqueeEl.appendChild(this.marqueeTrackEl);

    this.stageEl.append(this.act2StampEl, this.slotAEl, this.slotBEl, this.marqueeEl);

    const bottombar = document.createElement('div');
    bottombar.className = 'intro-bottombar';
    this.whisperEl = document.createElement('div');
    this.whisperEl.className = 'intro-whisper';
    this.counterEl = document.createElement('div');
    this.counterEl.className = 'intro-counter';
    bottombar.append(this.whisperEl, this.counterEl);

    const progressTrack = document.createElement('div');
    progressTrack.className = 'intro-progress-track';
    this.progressFill = document.createElement('div');
    this.progressFill.className = 'intro-progress-fill';
    progressTrack.appendChild(this.progressFill);

    this.gateEl = document.createElement('div');
    this.gateEl.className = 'intro-gate';

    const gateKicker = document.createElement('div');
    gateKicker.className = 'intro-gate-kicker';
    gateKicker.textContent = 'WORLD HYDRO LEAGUE // 2026 PROLOGUE';

    const gateTitle = document.createElement('h1');
    gateTitle.className = 'intro-gate-title';
    gateTitle.textContent = '跑分已死，下海决胜';

    const gateSub = document.createElement('p');
    gateSub.className = 'intro-gate-sub';
    gateSub.textContent = '六大顶流断网下海 · 30s 48kHz 声画序幕';

    this.launchButton = document.createElement('button');
    this.launchButton.type = 'button';
    this.launchButton.className = 'intro-launch-btn';
    this.launchButton.setAttribute('aria-label', '开启有声开场序幕');
    const playIcon = document.createElement('span');
    playIcon.className = 'intro-launch-icon';
    playIcon.textContent = '▶';
    const playLabel = document.createElement('span');
    playLabel.className = 'intro-launch-label';
    playLabel.textContent = '开启有声序幕';
    const playBadge = document.createElement('span');
    playBadge.className = 'intro-launch-badge';
    playBadge.textContent = '48kHz 声场';
    this.launchButton.append(playIcon, playLabel, playBadge);
    this.launchButton.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.launchButton.addEventListener('click', (event) => {
      event.stopPropagation();
      this.launchFromGesture();
    });

    const gateHint = document.createElement('div');
    gateHint.className = 'intro-gate-hint';
    gateHint.textContent = '点击屏幕或按 Enter / Space 启幕 · 开启声音体验更佳';

    this.gateEl.append(gateKicker, gateTitle, gateSub, this.launchButton, gateHint);

    this.root.append(topbar, this.stageEl, this.gateEl, bottombar, progressTrack);
    parent.appendChild(this.root);

    this.bindInteractions();
  }

  get active(): boolean {
    return this.activeValue;
  }

  get needsLiveScene(): boolean {
    return this.activeValue && this.pass.needsLiveScene;
  }

  start(
    durationOverride?: number,
    audioCtx?: AudioContext | null,
    audioDest?: AudioNode | null,
    renderer?: THREE.WebGLRenderer,
    requireGesture = false,
  ): void {
    this.clearExitState();
    this.duration = Math.max(
      1.2,
      durationOverride ?? (this.reducedMotionMedia.matches ? INTRO_REDUCED_DUR : INTRO_CANONICAL_DUR),
    );
    this.activeValue = true;
    this.awaitingGestureValue = Boolean(requireGesture);
    this.elapsed = 0;
    this.wallTime = 0;
    this.canonicalT = 0;
    this.actIndex = 1;
    this.shaderAct = 0;
    this.liveAlphaValue = 0;
    this.slitHoldValue = false;
    this.lastWarmedAct = 0;
    this.ptrX = 0.5;
    this.ptrY = 0.5;
    this.targetPtrX = 0.5;
    this.targetPtrY = 0.5;
    this.clickPulse = 0;
    this.pointerDown = false;
    this.holding = false;
    this.holdWeight = 0;
    this.timeScale = 1.0;
    this.tailwindBoost = 0;
    this.whisperDismissed = false;
    this.lastEscAt = 0;
    this.domKeyA = '';
    this.domKeyB = '';

    this.root.setAttribute('aria-hidden', 'false');
    this.root.classList.add('is-visible');
    this.root.classList.toggle('is-gated', this.awaitingGestureValue);
    this.root.classList.remove('is-holding', 'is-finishing');
    this.resetIdleCursor();

    if (renderer) {
      this.pass.warmAct(renderer, 0);
      this.pass.warmAct(renderer, 1);
    }

    if (this.awaitingGestureValue) {
      this.audioAttached = false;
      this.audio.stop(0.06);
    } else {
      this.audioAttached = this.audio.start(audioCtx ?? null, audioDest ?? null, this.duration);
    }
    this.evaluateFrame(0, false);
  }

  launchFromGesture(): boolean {
    if (!this.activeValue || !this.awaitingGestureValue) return false;
    this.callbacks.onUnlockAudioRequest();
    this.awaitingGestureValue = false;
    this.elapsed = 0;
    this.pointerDown = false;
    this.holding = false;
    this.root.classList.remove('is-gated', 'is-holding');
    this.gateEl.classList.remove('is-on');

    if (!this.audioAttached && this.callbacks.getUnlockedAudio) {
      const { ctx, dest } = this.callbacks.getUnlockedAudio();
      if (ctx && dest && ctx.state === 'running') {
        this.audioAttached = this.audio.start(ctx, dest, this.duration);
      }
    }
    if (this.audioAttached) {
      this.audio.playInteractPing(0.5, 0.5, 1);
    }
    this.evaluateFrame(0, false);
    return true;
  }

  attachUnlockedAudio(ctx: AudioContext | null, dest: AudioNode | null): void {
    if (!this.activeValue) return;
    if (this.audio.attachUnlocked(ctx, dest, this.canonicalT)) {
      this.audioAttached = true;
    }
    this.syncAudioPill();
  }

  seek(sec: number, lowSpec = false): number {
    if (!this.activeValue) return 0;
    this.awaitingGestureValue = false;
    this.root.classList.remove('is-gated');
    this.gateEl.classList.remove('is-on');
    const clamped = Math.max(0, Math.min(this.duration - 0.02, sec));
    this.elapsed = clamped;
    this.pointerDown = false;
    this.holding = false;
    this.holdWeight = 0;
    this.timeScale = 1.0;
    this.tailwindBoost = 0;
    this.root.classList.remove('is-holding');
    this.evaluateFrame(clamped, lowSpec);
    return clamped;
  }

  update(dt: number, renderer: THREE.WebGLRenderer, lowSpec = false): void {
    if (!this.activeValue) return;
    const safeDt = Math.max(0, Math.min(0.05, dt));
    this.wallTime += safeDt;

    if (this.awaitingGestureValue) {
      const ptrLerp = 1 - Math.exp(-safeDt * 5.0);
      this.ptrX += (this.targetPtrX - this.ptrX) * ptrLerp;
      this.ptrY += (this.targetPtrY - this.ptrY) * ptrLerp;
      this.evaluateFrame(0, lowSpec, renderer);
      return;
    }

    if (this.pointerDown && !this.holding && this.actIndex <= 4 && performance.now() - this.downAt >= 180) {
      this.holding = true;
      this.whisperDismissed = true;
      this.root.classList.add('is-holding');
    }
    if (this.actIndex >= 5 && this.holding) {
      this.holding = false;
      this.root.classList.remove('is-holding');
    }

    this.tailwindBoost *= Math.exp(-safeDt / 0.45);
    if (this.tailwindBoost < 0.004) this.tailwindBoost = 0;
    const holdTarget = this.holding && this.actIndex <= 4 ? 1 : 0;
    this.holdWeight += (holdTarget - this.holdWeight) * (1 - Math.exp(-safeDt * (holdTarget ? 11.0 : 2.6)));
    const targetScale =
      this.actIndex >= 5 ? 1.0 : 1.0 - 0.65 * this.holdWeight + (1.0 - this.holdWeight) * this.tailwindBoost;
    this.timeScale += (targetScale - this.timeScale) * (1 - Math.exp(-safeDt * (holdTarget ? 12.0 : 5.5)));

    let stepScale = this.timeScale;
    if (this.slitHoldValue && this.duration < 20) {
      stepScale = this.duration / INTRO_CANONICAL_DUR;
    }
    this.elapsed += safeDt * stepScale;

    const ptrAtten = this.actIndex >= 5 ? 0.15 : 1.0;
    const aimX = 0.5 + (this.targetPtrX - 0.5) * ptrAtten;
    const aimY = 0.5 + (this.targetPtrY - 0.5) * ptrAtten;
    const ptrLerp = 1 - Math.exp(-safeDt * 6.0);
    this.ptrX += (aimX - this.ptrX) * ptrLerp;
    this.ptrY += (aimY - this.ptrY) * ptrLerp;
    this.clickPulse = Math.max(0, this.clickPulse - safeDt * 1.45);

    if (!this.audioAttached && this.callbacks.isAudioUnlocked() && this.callbacks.getUnlockedAudio) {
      const { ctx, dest } = this.callbacks.getUnlockedAudio();
      if (this.audio.attachUnlocked(ctx, dest, this.canonicalT)) {
        this.audioAttached = true;
      }
    }
    this.evaluateFrame(this.elapsed, lowSpec, renderer);

    this.audio.update(safeDt, {
      canonicalT: this.canonicalT,
      u: clamp01(this.elapsed / Math.max(0.2, this.duration)),
      actIndex: this.actIndex,
      ptrX: this.ptrX,
      ptrY: this.ptrY,
      holdActive: this.holding,
      timeScale: this.timeScale,
      silentSlit: this.slitHoldValue,
    });

    if (this.elapsed >= this.duration) {
      this.finish(false);
    }
  }

  skip(): void {
    if (!this.activeValue) return;
    this.finish(true);
  }

  stopSilent(): void {
    if (!this.activeValue && !this.root.classList.contains('is-exiting')) return;
    this.activeValue = false;
    this.awaitingGestureValue = false;
    this.clearIdleCursor();
    this.clearExitState();
    this.gateEl.classList.remove('is-on');
    this.root.classList.remove('is-visible', 'is-holding', 'is-finishing', 'is-gated');
    this.root.setAttribute('aria-hidden', 'true');
    this.audio.stop(0.15);
    this.pass.setState({
      active: false,
      act: 0,
      actP: 0,
      nextBlend: 0,
      enterBlend: 0,
      time: 0,
      canonicalT: 0,
      hold: 0,
      slitHold: 0,
      liveAlpha: 0,
      toneMix: 0,
      ptrX: 0.5,
      ptrY: 0.5,
      clickU: 0.5,
      clickV: 0.5,
      clickPulse: 0,
      lowSpec: false,
      exposure: 1,
      halation: 0,
      ca: 0,
      grain: 0,
      beat: [0, 0, 0, 0],
      beatMeta: [0, 0, 0, 0],
    });
  }

  snapshot(): IntroPrologueSnapshot {
    const slotAZh = this.slotAEl.classList.contains('is-shown')
      ? (this.slotAEl.querySelector('.intro-zh')?.textContent ?? '')
      : '';
    const slotBZh = this.slotBEl.classList.contains('is-shown')
      ? (this.slotBEl.querySelector('.intro-zh')?.textContent ?? '')
      : '';
    const marqueeVisible =
      this.marqueeEl.classList.contains('is-shown') && !this.marqueeEl.classList.contains('is-empty');
    return {
      active: this.activeValue,
      visible: this.root.classList.contains('is-visible'),
      awaitingGesture: this.awaitingGestureValue,
      elapsed: this.elapsed,
      duration: this.duration,
      canonicalT: this.canonicalT,
      actIndex: this.actIndex,
      shaderAct: this.shaderAct,
      needsLiveScene: this.pass.needsLiveScene,
      liveAlpha: this.liveAlphaValue,
      slitHold: this.slitHoldValue,
      holding: this.holding,
      eyebrow: this.eyebrowEl.classList.contains('is-on') ? (this.eyebrowEl.textContent ?? '') : '',
      slotAZh,
      slotBZh,
      slotAFx: this.slotAEl.dataset.fx ?? '',
      marqueeVisible,
      counter: this.counterEl.classList.contains('is-on') ? (this.counterEl.textContent ?? '') : '',
      skipVisible: this.skipButton.classList.contains('is-on'),
      soundPillVisible: this.soundPill.classList.contains('is-on'),
    };
  }

  private finish(skipped: boolean): void {
    if (!this.activeValue) return;
    this.activeValue = false;
    this.awaitingGestureValue = false;
    this.pointerDown = false;
    this.holding = false;
    this.clearIdleCursor();
    this.clearExitState();
    this.gateEl.classList.remove('is-on');
    this.root.classList.remove('is-visible', 'is-holding', 'is-gated');
    this.root.classList.add('is-exiting');
    this.root.setAttribute('aria-hidden', 'true');
    this.exitTimer = window.setTimeout(() => {
      this.root.classList.remove('is-exiting', 'is-finishing');
      this.exitTimer = 0;
    }, 460);

    if (skipped) this.audio.stop(0.22);
    else this.audio.handoff(1.35);

    this.pass.setState({
      active: false,
      act: 0,
      actP: 0,
      nextBlend: 0,
      enterBlend: 0,
      time: this.wallTime,
      canonicalT: this.canonicalT,
      hold: 0,
      slitHold: 0,
      liveAlpha: 0,
      toneMix: 0,
      ptrX: 0.5,
      ptrY: 0.5,
      clickU: 0.5,
      clickV: 0.5,
      clickPulse: 0,
      lowSpec: false,
      exposure: 1,
      halation: 0,
      ca: 0,
      grain: 0,
      beat: [0, 0, 0, 0],
      beatMeta: [0, 0, 0, 0],
    });
    this.callbacks.onComplete(skipped);
  }

  private evaluateFrame(elapsedSec: number, lowSpec: boolean, renderer?: THREE.WebGLRenderer): void {
    if (this.awaitingGestureValue) {
      this.canonicalT = 0;
      this.actIndex = 1;
      this.shaderAct = 0;
      this.liveAlphaValue = 0;
      this.slitHoldValue = false;
      const reduced = this.reducedMotionMedia.matches;
      this.pass.setState({
        active: true,
        act: 0,
        actP: 0.08,
        nextBlend: 0,
        enterBlend: 0,
        time: this.wallTime,
        canonicalT: 0,
        hold: 0.25,
        slitHold: 0,
        liveAlpha: 0,
        toneMix: 0,
        ptrX: this.ptrX,
        ptrY: 1 - this.ptrY,
        clickU: 0.5,
        clickV: 0.5,
        clickPulse: 0,
        lowSpec: lowSpec || reduced,
        exposure: 0.96,
        halation: 0.14,
        ca: reduced ? 0 : 0.002,
        grain: 0.012,
        beat: [0.15, 1, 0, 0],
        beatMeta: [0, 0, 0.7, 0.12],
      });
      this.stageEl.dataset.layout = 'center';
      this.stageEl.dataset.mode = 'pair';
      this.stageEl.classList.remove('is-silent');
      this.root.classList.remove('is-finishing');
      this.gateEl.classList.add('is-on');
      this.eyebrowEl.classList.remove('is-on');
      this.act2StampEl.classList.add('is-empty');
      this.act2StampEl.classList.remove('is-shown', 'is-leaving');
      this.marqueeEl.classList.add('is-empty');
      this.marqueeEl.classList.remove('is-shown', 'is-leaving');
      this.renderSlot(this.slotAEl, null, 0, 'a');
      this.renderSlot(this.slotBEl, null, 0, 'b');
      this.counterEl.classList.remove('is-on', 'is-tick');
      this.whisperEl.classList.remove('is-on');
      this.soundPill.classList.remove('is-on');
      this.skipButton.classList.add('is-on');
      this.progressFill.style.width = '0.00%';
      return;
    }

    this.gateEl.classList.remove('is-on');
    const u = clamp01(elapsedSec / Math.max(0.2, this.duration));
    const t = u * INTRO_CANONICAL_DUR;
    const act = this.findAct(t);

    this.canonicalT = t;
    this.actIndex = act.index;
    this.shaderAct = act.shaderAct;

    let actP = 0;
    let nextBlend = 0;
    let enterBlend = 0;
    let baseHold = 0;
    let slitHold = 0;
    let liveAlpha = 0;
    let toneMix = 0;
    let exposure = 1.02;
    let halation = 0.14;
    let ca = 0.002;
    let grain = 0.014;

    if (t < 6.4) {
      actP = t / 6.4;
      enterBlend = 1 - smooth01(0.0, 0.48, t);
      nextBlend = smooth01(5.8, 6.4, t);
      baseHold = smooth01(5.2, 5.75, t) * (1 - smooth01(6.05, 6.4, t));
      liveAlpha = 0;
      toneMix = 0;
      exposure = 1.04;
      halation = 0.14;
      ca = 0.002;
      grain = 0.014;
    } else if (t < 13.8) {
      actP = (t - 6.4) / 7.4;
      enterBlend = 1 - smooth01(6.4, 7.0, t);
      nextBlend = smooth01(13.15, 13.8, t);
      baseHold = smooth01(12.6, 13.15, t) * (1 - smooth01(13.45, 13.8, t));
      liveAlpha = 0;
      toneMix = 0;
      exposure = 1.02;
      halation = 0.24;
      ca = 0.003;
      grain = 0.018;
    } else if (t < 20.6) {
      actP = (t - 13.8) / 6.8;
      enterBlend = 1 - smooth01(13.8, 14.4, t);
      nextBlend = smooth01(19.95, 20.6, t);
      baseHold = smooth01(19.3, 19.85, t) * (1 - smooth01(20.25, 20.6, t));
      liveAlpha = 0;
      toneMix = 0;
      exposure = 1.06;
      halation = 0.48;
      ca = 0.004;
      grain = 0.022;
    } else if (t < 25.0) {
      actP = (t - 20.6) / 4.4;
      enterBlend = 1 - smooth01(20.6, 21.25, t);
      nextBlend = smooth01(24.35, 25.0, t);
      baseHold = smooth01(23.8, 24.25, t) * (1 - smooth01(24.65, 25.0, t));
      liveAlpha = 0.18 + 0.82 * smooth01(20.6, 24.2, t);
      toneMix = 0.55 * smooth01(20.8, 24.8, t);
      exposure = 1.04;
      halation = 0.36;
      ca = 0.002;
      grain = 0.016;
    } else if (t < 26.8) {
      actP = (t - 25.0) / 1.8;
      enterBlend = 0;
      nextBlend = 0;
      slitHold = smooth01(25.52, 25.65, t) * (1 - smooth01(26.58, 26.78, t));
      baseHold = slitHold;
      liveAlpha = 1.0;
      toneMix = 0.55 + 0.25 * smooth01(25.0, 26.8, t);
      exposure = 1.02;
      halation = 0.44;
      ca = 0.001;
      grain = 0.012;
    } else {
      actP = (t - 26.8) / 3.2;
      enterBlend = 0;
      nextBlend = 0;
      slitHold = 0;
      baseHold = 0;
      liveAlpha = 1.0;
      toneMix = 0.8 + 0.2 * smooth01(26.8, 29.05, t);
      exposure = 1.04 + 0.06 * Math.sin(actP * Math.PI);
      halation = 0.36 * (1 - actP);
      ca = 0.003 * (1 - actP);
      grain = 0.012 * (1 - actP);
    }

    this.liveAlphaValue = liveAlpha;
    this.slitHoldValue = act.index === 5 && t >= 25.6 && t < 26.62;

    if (renderer && act.shaderAct !== this.lastWarmedAct) {
      this.lastWarmedAct = act.shaderAct;
      this.pass.warmAct(renderer, act.shaderAct);
      if (act.shaderAct < 5) this.pass.warmAct(renderer, act.shaderAct + 1);
    }

    const beat = this.audio.getBeatState(t);
    const reduced = this.reducedMotionMedia.matches;
    this.pass.setState({
      active: true,
      act: act.shaderAct,
      actP: clamp01(actP),
      nextBlend,
      enterBlend,
      time: this.wallTime,
      canonicalT: t,
      hold: Math.min(1, Math.max(baseHold, this.holdWeight * 0.72)),
      slitHold,
      liveAlpha,
      toneMix,
      ptrX: this.ptrX,
      ptrY: 1 - this.ptrY, // WebGL vUv.y goes bottom->top
      clickU: this.clickU,
      clickV: 1 - this.clickV,
      clickPulse: reduced ? 0 : this.clickPulse,
      lowSpec: lowSpec || reduced,
      exposure,
      halation,
      ca: reduced ? 0 : ca,
      grain,
      beat: [beat.tickPulse, beat.tickStep, beat.flapPulse, beat.dropPulse],
      beatMeta: [beat.tickPhase, beat.pan, beat.accent, beat.energy],
    });

    const isSilent = act.layout === 'silent';
    this.stageEl.dataset.layout = act.layout;
    this.stageEl.dataset.mode = act.mode ?? 'pair';
    this.stageEl.classList.toggle('is-silent', isSilent);
    this.root.classList.toggle('is-finishing', t >= 29.22);

    const showEye =
      !isSilent &&
      Boolean(act.eyebrow) &&
      (act.index === 6 ? t >= 27.0 && t < 29.2 : t >= act.start + 0.2 && t < act.end - 0.35);
    if (act.eyebrow && this.eyebrowEl.textContent !== act.eyebrow) {
      this.eyebrowEl.textContent = act.eyebrow;
    }
    this.eyebrowEl.classList.toggle('is-on', showEye);

    this.renderSlot(this.slotAEl, act.slotA, t, 'a');
    this.renderSlot(this.slotBEl, act.slotB, t, 'b');

    let focusedDriverIdx = 0;
    if (act.index === 2) {
      const rawU = clamp01((t - 7.35) / 5.9);
      const shapedU = 0.88 * rawU + 0.12 * smooth01(0, 1, rawU);
      const floatIdx = shapedU * (MARQUEE_DRIVERS.length - 1);
      focusedDriverIdx = Math.min(ROLLCALL_LABELS.length - 1, Math.max(0, Math.round(floatIdx)));

      this.act2StampEl.classList.remove('is-empty');
      const showStamp = t >= 6.85 && t < 13.35;
      this.act2StampEl.classList.toggle('is-shown', showStamp);
      this.act2StampEl.classList.toggle('is-leaving', t >= 13.35);

      this.marqueeEl.classList.remove('is-empty');
      const showMarquee = t >= 7.25 && t < 13.45;
      this.marqueeEl.classList.toggle('is-shown', showMarquee);
      this.marqueeEl.classList.toggle('is-leaving', t >= 13.45);
      this.marqueeTrackEl.style.setProperty('--marquee-idx', floatIdx.toFixed(4));
      for (let i = 0; i < this.marqueeChips.length; i++) {
        this.marqueeChips[i].classList.toggle('is-focus', Math.abs(i - floatIdx) < 0.62);
      }
    } else {
      this.act2StampEl.classList.add('is-empty');
      this.act2StampEl.classList.remove('is-shown', 'is-leaving');
      this.marqueeEl.classList.add('is-empty');
      this.marqueeEl.classList.remove('is-shown', 'is-leaving');
    }

    let counterTxt = '';
    let counterOn = !isSilent;
    if (act.index === 1) {
      const frames = Math.max(1, beat.tickStep || Math.floor(t / 0.3) + 1);
      counterTxt = `SOTA · 99.9% · 第 ${frames} 场`;
      counterOn = t >= 0.35 && t < 6.1;
    } else if (act.index === 2) {
      counterTxt = ROLLCALL_LABELS[focusedDriverIdx];
      counterOn = t >= 6.7 && t < 13.5;
    } else if (act.index === 3) {
      counterTxt = '3 飞拿勋章 · 7 飞冲终点';
      counterOn = t >= 14.0 && t < 20.35;
    } else if (act.index === 4) {
      counterTxt = 'GATE 01 → 07 · LIVE OCEAN';
      counterOn = t >= 20.85 && t < 24.75;
    } else if (act.index === 6) {
      counterTxt = '6 BOATS ON GRID';
      counterOn = t >= 27.05 && t < 29.2;
    }
    if (counterTxt && this.counterEl.textContent !== counterTxt) {
      this.counterEl.textContent = counterTxt;
    }
    this.counterEl.classList.toggle('is-on', counterOn);
    this.counterEl.classList.toggle('is-tick', act.index === 1 && counterOn && beat.tickPulse > 0.35);

    const escHint = this.lastEscAt > 0 && performance.now() - this.lastEscAt < 1800;
    const whisperTxt = escHint
      ? '再按一次 Esc 跳过序幕'
      : act.whisper ?? '';
    const showWhisper =
      !isSilent &&
      Boolean(whisperTxt) &&
      (escHint || (!this.whisperDismissed && act.index <= 3 && t >= act.start + 0.9 && t < act.end - 0.55));
    if (whisperTxt && this.whisperEl.textContent !== whisperTxt) {
      this.whisperEl.textContent = whisperTxt;
    }
    this.whisperEl.classList.toggle('is-on', showWhisper);

    this.skipButton.classList.toggle('is-on', t < 29.3);
    this.progressFill.style.width = `${(u * 100).toFixed(2)}%`;
    this.syncAudioPill();
  }

  private syncAudioPill(): void {
    const showPill =
      this.activeValue &&
      !this.callbacks.isAudioUnlocked() &&
      !this.callbacks.isAudioMuted() &&
      this.canonicalT >= 0.35 &&
      this.canonicalT < 25.2;
    this.soundPill.classList.toggle('is-on', showPill);
  }

  private renderSlot(slotEl: HTMLDivElement, cfg: SlotScript | null, t: number, which: 'a' | 'b'): void {
    if (!cfg) {
      slotEl.classList.add('is-empty');
      slotEl.classList.remove('is-shown', 'is-leaving', 'is-question', 'is-dawn');
      slotEl.removeAttribute('data-fx');
      if (which === 'a') this.domKeyA = '';
      else this.domKeyB = '';
      return;
    }
    const key = `${cfg.fx}|${cfg.zh}|${cfg.en}|${cfg.kind ?? ''}`;
    const prevKey = which === 'a' ? this.domKeyA : this.domKeyB;
    if (prevKey !== key) {
      if (which === 'a') this.domKeyA = key;
      else this.domKeyB = key;
      slotEl.dataset.fx = cfg.fx;
      const zhEl = slotEl.querySelector('.intro-zh');
      const enEl = slotEl.querySelector('.intro-en');
      if (zhEl) this.renderHighlightedZh(zhEl, cfg.zh, cfg.highlights);
      if (enEl) enEl.textContent = cfg.en;
    }
    slotEl.classList.remove('is-empty');
    slotEl.classList.toggle('is-question', cfg.kind === 'question');
    slotEl.classList.toggle('is-dawn', cfg.kind === 'dawn');
    const visible = t >= cfg.enter && t < cfg.leave;
    const leaving = t >= cfg.leave;
    slotEl.classList.toggle('is-shown', visible);
    slotEl.classList.toggle('is-leaving', leaving);
  }

  private renderHighlightedZh(
    target: Element,
    text: string,
    highlights?: ReadonlyArray<HighlightRule>,
  ): void {
    target.textContent = '';
    if (!highlights || highlights.length === 0) {
      target.textContent = text;
      return;
    }
    let cursor = 0;
    while (cursor < text.length) {
      let bestIdx = -1;
      let bestRule: HighlightRule | null = null;
      for (const rule of highlights) {
        if (!rule.match) continue;
        const idx = text.indexOf(rule.match, cursor);
        if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
          bestIdx = idx;
          bestRule = rule;
        }
      }
      if (bestIdx === -1 || !bestRule) {
        target.appendChild(document.createTextNode(text.slice(cursor)));
        break;
      }
      if (bestIdx > cursor) {
        target.appendChild(document.createTextNode(text.slice(cursor, bestIdx)));
      }
      const span = document.createElement('span');
      span.className = `intro-hl intro-hl-${bestRule.tone}`;
      span.textContent = bestRule.match;
      target.appendChild(span);
      cursor = bestIdx + bestRule.match.length;
    }
  }

  private findAct(t: number): ActScript {
    for (let i = 0; i < INTRO_ACTS.length; i++) {
      if (t < INTRO_ACTS[i].end || i === INTRO_ACTS.length - 1) return INTRO_ACTS[i];
    }
    return INTRO_ACTS[0];
  }

  private createSlot(): HTMLDivElement {
    const slot = document.createElement('div');
    slot.className = 'intro-slot is-empty';
    const zh = document.createElement('p');
    zh.className = 'intro-zh';
    const en = document.createElement('p');
    en.className = 'intro-en';
    slot.append(zh, en);
    return slot;
  }

  private bindInteractions(): void {
    const updatePointerTarget = (clientX: number, clientY: number) => {
      const w = Math.max(1, window.innerWidth);
      const h = Math.max(1, window.innerHeight);
      this.targetPtrX = clamp01(clientX / w);
      this.targetPtrY = clamp01(clientY / h);
    };

    this.root.addEventListener('pointermove', (event) => {
      if (!this.activeValue) return;
      this.resetIdleCursor();
      updatePointerTarget(event.clientX, event.clientY);
    });

    this.root.addEventListener('pointerdown', (event) => {
      if (!this.activeValue) return;
      this.resetIdleCursor();
      if (
        event.target instanceof Element &&
        (event.target.closest('.intro-skip-btn') ||
          event.target.closest('.intro-sound-pill') ||
          event.target.closest('.intro-launch-btn'))
      ) {
        return;
      }
      if (this.awaitingGestureValue) {
        this.launchFromGesture();
        return;
      }
      this.callbacks.onUnlockAudioRequest();
      this.syncAudioPill();
      this.pointerDown = true;
      this.downAt = performance.now();
      this.downX = event.clientX;
      this.downY = event.clientY;
      updatePointerTarget(event.clientX, event.clientY);
    });

    const releasePointer = (clientX: number, clientY: number, triggeredTap: boolean) => {
      if (!this.pointerDown) return;
      const elapsedDown = performance.now() - this.downAt;
      const dist = Math.hypot(clientX - this.downX, clientY - this.downY);
      const wasHolding = this.holding;
      this.pointerDown = false;
      this.holding = false;
      this.root.classList.remove('is-holding');
      if (triggeredTap && !wasHolding && elapsedDown < 230 && dist < 24 && this.actIndex <= 5) {
        const w = Math.max(1, window.innerWidth);
        const h = Math.max(1, window.innerHeight);
        this.clickU = clamp01(clientX / w);
        this.clickV = clamp01(clientY / h);
        this.clickPulse = 1.0;
        this.tailwindBoost = Math.min(0.65, this.tailwindBoost + 0.35);
        this.audio.playInteractPing(this.clickU, this.clickV, this.actIndex);
      }
    };

    this.root.addEventListener('pointerup', (event) => {
      if (!this.activeValue) return;
      releasePointer(event.clientX, event.clientY, true);
    });
    this.root.addEventListener('pointercancel', (event) => {
      releasePointer(event.clientX, event.clientY, false);
    });

    window.addEventListener('keydown', (event) => {
      if (!this.activeValue) return;
      if (this.awaitingGestureValue && (event.code === 'Enter' || event.code === 'Space')) {
        event.preventDefault();
        this.launchFromGesture();
        return;
      }
      this.callbacks.onUnlockAudioRequest();
      if (event.code === 'Escape') {
        event.preventDefault();
        const now = performance.now();
        if (now - this.lastEscAt < 1800) {
          this.skip();
        } else {
          this.lastEscAt = now;
        }
      }
    });
  }

  private clearExitState(): void {
    if (this.exitTimer) {
      clearTimeout(this.exitTimer);
      this.exitTimer = 0;
    }
    this.root.classList.remove('is-exiting');
  }

  private resetIdleCursor(): void {
    if (!this.activeValue) return;
    document.body.classList.remove('intro-idle');
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = window.setTimeout(() => {
      if (this.activeValue) document.body.classList.add('intro-idle');
    }, 2200);
  }

  private clearIdleCursor(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = 0;
    }
    document.body.classList.remove('intro-idle');
  }
}

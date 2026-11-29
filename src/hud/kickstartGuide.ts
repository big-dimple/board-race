import './kickstartGuide.css';

export type KickstartDevice = 'keyboard' | 'gamepad' | 'mobile';
type ControlLabels = { steer: string; drift: string; flight: string };

const STORAGE_KEY = 'board_race_kickstart_seen_v1';

export class KickstartGuide {
  readonly root: HTMLDivElement;
  private readonly startButton: HTMLButtonElement;
  private readonly skipButton: HTMLButtonElement;
  private readonly cards: HTMLOListElement;
  private readonly scrollHint: HTMLDivElement;
  private readonly steerKey: HTMLDivElement;
  private readonly driftKey: HTMLDivElement;
  private readonly flightKey: HTMLDivElement;
  private onConfirmCb: ((gesture: boolean) => void) | null = null;
  private returnFocus: HTMLElement | null = null;
  private currentDevice: KickstartDevice = 'keyboard';

  constructor(parent: HTMLElement = document.body, private readonly onVisibilityChange: (open: boolean) => void = () => {}) {
    this.root = document.createElement('div');
    this.root.className = 'kickstart-guide';
    this.root.id = 'kickstart-guide';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-labelledby', 'kickstart-guide-title');

    this.root.innerHTML = `
      <div class="kickstart-guide-inner">
        <div class="kickstart-guide-top">
          <div class="kickstart-guide-heading">
            <div class="kickstart-guide-kicker">PRE-FLIGHT BRIEFING // 新手三步实操</div>
            <h2 id="kickstart-guide-title" class="kickstart-guide-title">三步上手</h2>
          </div>
          <button type="button" class="kickstart-guide-skip" aria-label="跳过指南并开始比赛">跳过</button>
        </div>

        <ol class="kickstart-guide-cards" tabindex="0" aria-label="驾驶步骤，可滚动查看">
          <li class="kickstart-card kickstart-card-1">
            <span class="kickstart-step-num" aria-hidden="true">1</span>
            <div class="kickstart-card-body">
              <div class="kickstart-card-head">
                <h3 class="kickstart-card-title">转向</h3>
                <div class="kickstart-key-badge kickstart-key-steer">A / D 或 ← / →</div>
              </div>
              <p class="kickstart-card-copy">船会自动前进，只需控制方向。</p>
              <div class="kickstart-visual kickstart-visual-1" aria-hidden="true">
                <svg viewBox="0 0 180 48" width="180" height="48">
                  <path d="M16 38 Q90 8 164 38" fill="none" stroke="rgba(57,220,229,0.28)" stroke-width="2" stroke-dasharray="4 4"/>
                  <path class="kv-steer-wake" d="M36 33 Q90 14 144 33" fill="none" stroke="#39dce5" stroke-width="2.5" stroke-linecap="round"/>
                  <polygon class="kv-boat" points="90,13 98,27 90,24 82,27" fill="#f4feff" stroke="#39dce5" stroke-width="1.5"/>
                </svg>
              </div>
            </div>
          </li>
          <li class="kickstart-card kickstart-card-2">
            <span class="kickstart-step-num" aria-hidden="true">2</span>
            <div class="kickstart-card-body">
              <div class="kickstart-card-head">
                <h3 class="kickstart-card-title">漂移蓄能</h3>
                <div class="kickstart-key-badge kickstart-key-drift">按住 SHIFT</div>
              </div>
              <p class="kickstart-card-copy">入弯时按住漂移，船边蓄力条到黄线后松开，存入 1 格飞行能量。</p>
              <div class="kickstart-visual kickstart-visual-2" aria-hidden="true">
                <svg viewBox="0 0 180 48" width="180" height="48">
                  <rect x="18" y="19" width="112" height="10" rx="5" fill="rgba(255,255,255,0.12)"/>
                  <rect class="kv-charge-fill" x="19" y="20" width="92" height="8" rx="4" fill="#ffd250"/>
                  <line x1="76" y1="12" x2="76" y2="36" stroke="#ffcf4a" stroke-width="2.5"/>
                  <polygon class="kv-diamond" points="154,13 165,24 154,35 143,24" fill="none" stroke="#55e7ff" stroke-width="2.2"/>
                </svg>
              </div>
            </div>
          </li>
          <li class="kickstart-card kickstart-card-3">
            <span class="kickstart-step-num" aria-hidden="true">3</span>
            <div class="kickstart-card-body">
              <div class="kickstart-card-head">
                <h3 class="kickstart-card-title">起飞过门</h3>
                <div class="kickstart-key-badge kickstart-key-flight">按 SPACE</div>
              </div>
              <p class="kickstart-card-copy">看到白雾就提前起飞，沿航道穿过门，之后会自动降落。</p>
              <div class="kickstart-visual kickstart-visual-3" aria-hidden="true">
                <svg viewBox="0 0 180 48" width="180" height="48">
                  <path d="M12 40 Q74 8 158 34" fill="none" stroke="rgba(92,232,164,0.35)" stroke-width="2" stroke-dasharray="4 3"/>
                  <line x1="122" y1="9" x2="122" y2="36" stroke="#55e7ff" stroke-width="3" stroke-linecap="round"/>
                  <line x1="138" y1="12" x2="138" y2="38" stroke="#5ce8a4" stroke-width="3" stroke-linecap="round"/>
                  <circle class="kv-fly-dot" cx="24" cy="36" r="4.5" fill="#5ce8a4"/>
                </svg>
              </div>
            </div>
          </li>
        </ol>
        <div class="kickstart-guide-scroll-hint" aria-hidden="true" hidden>↓ 继续向下查看</div>

        <div class="kickstart-guide-footer">
          <button type="button" class="kickstart-guide-start">开始比赛</button>
        </div>
      </div>
    `;

    this.startButton = this.root.querySelector('.kickstart-guide-start') as HTMLButtonElement;
    this.skipButton = this.root.querySelector('.kickstart-guide-skip') as HTMLButtonElement;
    this.cards = this.root.querySelector('.kickstart-guide-cards') as HTMLOListElement;
    this.scrollHint = this.root.querySelector('.kickstart-guide-scroll-hint') as HTMLDivElement;
    this.steerKey = this.root.querySelector('.kickstart-key-steer') as HTMLDivElement;
    this.driftKey = this.root.querySelector('.kickstart-key-drift') as HTMLDivElement;
    this.flightKey = this.root.querySelector('.kickstart-key-flight') as HTMLDivElement;

    this.startButton.addEventListener('click', () => this.confirm(true));
    this.skipButton.addEventListener('click', () => this.confirm(true));
    this.cards.addEventListener('scroll', () => this.updateScrollHint(), { passive: true });
    new ResizeObserver(() => this.updateScrollHint()).observe(this.cards);
    window.addEventListener('keydown', (e) => {
      if (!this.isOpen()) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.confirm(true);
      } else if (e.key === 'Tab') {
        // Keep keyboard focus in the modal, including its scrollable content.
        const items: HTMLElement[] = [this.skipButton, this.cards, this.startButton].filter((item) => !item.hidden);
        const current = items.indexOf(document.activeElement as HTMLElement);
        const next = e.shiftKey ? (current <= 0 ? items.length - 1 : current - 1) : (current + 1) % items.length;
        e.preventDefault();
        items[next].focus({ preventScroll: true });
      } else if (e.key === 'Enter' || e.key === ' ') {
        // A held key must not activate the newly focused button a second time.
        // Fresh presses still use native button activation or Space scrolling.
        if (e.key === 'Enter' && e.repeat) e.preventDefault();
        e.stopPropagation();
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        this.scroll(e.key === 'ArrowDown' ? 1 : -1);
      }
    }, true);

    parent.appendChild(this.root);
  }

  isOpen(): boolean {
    return this.root.classList.contains('on');
  }

  hasSeen(): boolean {
    try {
      return localStorage.getItem(STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  markSeen(): void {
    try {
      localStorage.setItem(STORAGE_KEY, '1');
    } catch {
      // ignore
    }
  }

  updateDevice(device: KickstartDevice, controls?: ControlLabels): void {
    const changed = this.currentDevice !== device;
    this.currentDevice = device;
    if (changed) this.updateScrollHint();
    if (device === 'gamepad') {
      this.steerKey.textContent = controls?.steer ?? '左摇杆 / D-PAD';
      this.driftKey.textContent = `按住 ${controls?.drift ?? 'X / LB / RB'}`;
      this.flightKey.textContent = `按 ${controls?.flight ?? 'A'}`;
    } else if (device === 'mobile') {
      this.steerKey.textContent = controls?.steer && controls.steer !== '左侧方向区' ? controls.steer : '左手按方向键';
      this.driftKey.textContent = '右手按住「漂」';
      this.flightKey.textContent = '右手点「飞」';
    } else {
      this.steerKey.textContent = 'A / D 或 ← / →';
      this.driftKey.textContent = '按住 SHIFT';
      this.flightKey.textContent = '按 SPACE';
    }
  }

  show(onConfirm?: (gesture: boolean) => void): void {
    if (this.isOpen()) return;
    this.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.onConfirmCb = onConfirm ?? null;
    this.skipButton.hidden = !onConfirm;
    this.startButton.textContent = onConfirm ? '开始比赛' : '关闭';
    this.cards.scrollTop = 0;
    this.root.classList.add('on');
    this.onVisibilityChange(true);
    this.startButton.focus({ preventScroll: true });
    requestAnimationFrame(() => this.updateScrollHint());
  }

  hide(): void {
    this.root.classList.remove('on');
    this.onVisibilityChange(false);
    this.returnFocus?.focus({ preventScroll: true });
    this.returnFocus = null;
  }

  confirm(gesture = false): void {
    this.markSeen();
    this.hide();
    const cb = this.onConfirmCb;
    this.onConfirmCb = null;
    if (cb) cb(gesture);
  }

  private updateScrollHint(): void {
    this.scrollHint.hidden = !this.isOpen() || this.cards.scrollHeight - this.cards.clientHeight - this.cards.scrollTop <= 1;
    this.scrollHint.textContent = this.currentDevice === 'gamepad' ? '方向键左右查看更多' : '↓ 继续向下查看';
  }

  scroll(direction: -1 | 1): void {
    this.cards.scrollBy({ top: direction * this.cards.clientHeight * .75 });
  }
}

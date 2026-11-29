import type { BoatState } from '../contracts';

export type PcControlPrimerStep =
  | 'off'
  | 'drift'
  | 'charging'
  | 'release'
  | 'banked'
  | 'waiting-launch'
  | 'launch'
  | 'success'
  | 'dismissed';

export interface PcControlPrimerPresentation {
  step: Exclude<PcControlPrimerStep, 'off' | 'dismissed'>;
  key: string;
  kicker: string;
  title: string;
  detail: string;
  tone: 'drift' | 'flight' | 'success' | 'warning';
  /** Live BANK progress. Presentation only; the simulation remains authoritative. */
  progress: number;
  ready: boolean;
  pressed?: boolean;
  stepNumber?: 1 | 2 | 3;
}

export interface PcControlPrimerFrame {
  state: BoatState;
  racing: boolean;
  launchCueActive: boolean;
  keyboardActive: boolean;
  presentationBlocked: boolean;
  drifting?: boolean;
  flightPressed?: boolean;
  routeApproaching?: boolean;
}

const BANK_CONFIRM_S = 1.65;
const LAUNCH_CONFIRM_S = 2.2;

/**
 * Presentation-only keyboard primer. Progress comes exclusively from
 * accepted simulation state changes; it never writes controls or gameplay.
 */
export class PcControlPrimer {
  private current: PcControlPrimerStep = 'off';
  private timer = 0;
  private previousCharges = 0;
  private previousPhase: BoatState['flightPhase'] = 'surface';
  private sawBankReady = false;
  private pendingSoundStep: 1 | 2 | null = null;

  arm(eligible: boolean, state: BoatState): void {
    this.previousCharges = state.flightCharges;
    this.previousPhase = state.flightPhase;
    this.sawBankReady = state.driftReleaseReady;
    this.timer = 0;
    this.pendingSoundStep = null;
    this.current = eligible ? 'drift' : 'off';
  }

  stop(): void {
    this.current = 'off';
    this.timer = 0;
    this.pendingSoundStep = null;
  }

  dismiss(): void {
    if (!this.active) return;
    this.current = 'dismissed';
    this.timer = 0;
    this.pendingSoundStep = null;
  }

  consumeCompletedStep(): 1 | 2 | null {
    const out = this.pendingSoundStep;
    this.pendingSoundStep = null;
    return out;
  }

  update(dt: number, frame: PcControlPrimerFrame): PcControlPrimerPresentation | null {
    const state = frame.state;
    if (!this.active) return null;

    if (frame.racing && state.driftReleaseReady) this.sawBankReady = true;
    const banked = frame.racing && state.flightCharges > this.previousCharges && this.sawBankReady;
    const launched = frame.racing && this.previousPhase === 'surface' && state.flightPhase === 'spool';

    if (launched) {
      this.current = 'success';
      this.timer = LAUNCH_CONFIRM_S;
      this.pendingSoundStep = 2;
    } else if (banked && this.current !== 'success') {
      this.current = 'banked';
      this.timer = BANK_CONFIRM_S;
      this.sawBankReady = false;
      this.pendingSoundStep = 1;
    }

    this.previousCharges = state.flightCharges;
    this.previousPhase = state.flightPhase;

    const presentationDt = frame.presentationBlocked ? 0 : Math.max(0, dt);
    if (this.current === 'banked') {
      this.timer = Math.max(0, this.timer - presentationDt);
      if (this.timer <= 0) {
        this.current = state.flightCharges > 0 ? 'waiting-launch' : 'drift';
      }
    } else if (this.current === 'success') {
      this.timer = Math.max(0, this.timer - presentationDt);
      if (this.timer <= 0) {
        this.stop();
        return null;
      }
    }

    if (this.current === 'waiting-launch' || this.current === 'launch') {
      if (state.flightPhase === 'surface' && state.flightCharges > 0 && frame.launchCueActive) {
        this.current = 'launch';
      } else if (state.flightPhase === 'surface' && state.flightCharges > 0) {
        this.current = 'waiting-launch';
      }
    }

    if (!frame.keyboardActive || frame.presentationBlocked) return null;

    if (this.current === 'banked') return {
      step: 'banked', key: '✓ +1', kicker: '第一步达成 · 飞行库存 +1',
      title: '已存入 1 格飞行', detail: '干得漂亮 · 保持线路等待前方白雾升空口', tone: 'success',
      progress: 1, ready: true, stepNumber: 2,
    };
    if (this.current === 'waiting-launch') return {
      step: 'waiting-launch', key: 'SPACE',
      kicker: frame.routeApproaching ? '白雾就在前方 · 准备起飞' : '第二步 · 持有 1 格飞行库存',
      title: frame.routeApproaching ? '即将入口 · 准备按 SPACE' : '保持方向 · 准备起飞',
      detail: '驶入前方白雾航道时按 SPACE 升空', tone: 'flight',
      progress: 1, ready: Boolean(frame.routeApproaching), stepNumber: 2,
    };
    if (this.current === 'launch') return {
      step: 'launch', key: 'SPACE', kicker: '白雾入口已展开',
      title: '现在按 SPACE 起飞！', detail: '消耗 1 格 ◇ · 顺着白雾穿过门环', tone: 'flight',
      progress: 1, ready: true, pressed: Boolean(frame.flightPressed), stepNumber: 2,
    };
    if (this.current === 'success') return {
      step: 'success', key: '✓', kicker: '第三步 · 穿门自动降落',
      title: '起飞成功 · 沿雾桥穿门', detail: '左右微调方向穿过门环后自动落水加速', tone: 'success',
      progress: 1, ready: true, stepNumber: 3,
    };
    if (state.driftReleaseReady) {
      this.current = 'release';
      return {
        step: 'release', key: 'SHIFT', kicker: '已到黄线 · 最关键一步',
        title: '现在松开 SHIFT！', detail: '松手瞬间才会存入 1 格飞行库存 ◇', tone: 'drift',
        progress: state.driftBankProgress, ready: true, pressed: Boolean(frame.drifting), stepNumber: 1,
      };
    }
    if (state.drifting) {
      this.current = 'charging';
      return {
        step: 'charging', key: 'SHIFT', kicker: '第一步 · 蓄力进行中',
        title: '继续按住 · 蓄过黄线', detail: '黄色刻度亮起就松手 · 就能存下第 1 格', tone: 'drift',
        progress: state.driftBankProgress, ready: false, pressed: true, stepNumber: 1,
      };
    }
    this.current = 'drift';
    return {
      step: 'drift', key: 'SHIFT', kicker: '第一步 · 先存飞行',
      title: '按住 SHIFT 开始漂移', detail: '漂到黄线刻度后松开 · 存入飞行库存 ◇', tone: 'drift',
      progress: state.driftBankProgress, ready: false, pressed: false, stepNumber: 1,
    };
  }

  get active(): boolean {
    return this.current !== 'off' && this.current !== 'dismissed';
  }

  get step(): PcControlPrimerStep {
    return this.current;
  }
}

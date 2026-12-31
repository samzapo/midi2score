import type { ListenStep, PitchDetectionResult } from '../audio/pitchDetector';
import { midiToShortName } from '../music/theory';
import { icons } from './icons';

export interface ListenHudState {
  active: boolean;
  step: ListenStep | null;
  stepIndex: number;
  totalSteps: number;
  detected: PitchDetectionResult | null;
  rms: number;
  gateRms: number;
  matchedFlash: boolean;
  holdProgress: number; // 0..1 while sustaining a matching pitch before advancing
  centsError: number | null;
  isComplete: boolean;
}

/**
 * Compact, unobtrusive floating pill showing live microphone pitch feedback,
 * target note(s), input level gate bar, and quick Skip / Stop controls.
 */
export class ListenHud {
  readonly el: HTMLElement;
  private targetEl: HTMLElement;
  private heardEl: HTMLElement;
  private meterFill: HTMLElement;
  private gateMarker: HTMLElement;
  private progressEl: HTMLElement;
  private matchDot: HTMLElement;
  private centsBar: HTMLElement;
  private centsNeedle: HTMLElement;

  constructor(callbacks: { onSkip: () => void; onStop: () => void }) {
    this.el = document.createElement('div');
    this.el.className = 'listen-hud hidden';
    this.el.setAttribute('aria-live', 'polite');

    this.el.innerHTML = `
      <span class="listen-dot" title="Microphone active"></span>
      <div class="listen-target-wrap">
        <span class="listen-lbl">Play</span>
        <strong class="listen-target">—</strong>
      </div>
      <div class="listen-divider" aria-hidden="true"></div>
      <div class="listen-heard-wrap">
        <span class="listen-lbl">Heard</span>
        <span class="listen-heard">—</span>
      </div>
      <div class="listen-meter" title="Input level and noise gate">
        <div class="listen-meter-fill"></div>
        <div class="listen-gate-mark"></div>
      </div>
      <div class="listen-cents" title="Tuning offset">
        <div class="listen-cents-center"></div>
        <div class="listen-cents-needle"></div>
      </div>
      <span class="listen-progress">0/0</span>
      <button class="btn btn-sm listen-btn" id="btn-listen-skip" type="button" title="Skip this note">Skip</button>
      <button class="btn btn-icon btn-sm listen-btn" id="btn-listen-stop" type="button" title="Stop listening (W)">${icons.close}</button>
    `;

    this.matchDot = this.el.querySelector('.listen-dot')!;
    this.targetEl = this.el.querySelector('.listen-target')!;
    this.heardEl = this.el.querySelector('.listen-heard')!;
    this.meterFill = this.el.querySelector('.listen-meter-fill')!;
    this.gateMarker = this.el.querySelector('.listen-gate-mark')!;
    this.centsBar = this.el.querySelector('.listen-cents')!;
    this.centsNeedle = this.el.querySelector('.listen-cents-needle')!;
    this.progressEl = this.el.querySelector('.listen-progress')!;

    this.el.querySelector('#btn-listen-skip')?.addEventListener('click', () => callbacks.onSkip());
    this.el.querySelector('#btn-listen-stop')?.addEventListener('click', () => callbacks.onStop());
  }

  update(state: ListenHudState) {
    if (!state.active) {
      this.el.classList.add('hidden');
      this.el.classList.remove('is-matched', 'is-holding');
      return;
    }

    this.el.classList.remove('hidden');
    this.el.classList.toggle('is-matched', state.matchedFlash);
    this.el.classList.toggle('is-holding', state.holdProgress > 0.05 && !state.matchedFlash);

    if (state.isComplete) {
      this.targetEl.textContent = 'Done';
      this.heardEl.textContent = 'Great!';
      this.progressEl.textContent = `${state.totalSteps}/${state.totalSteps}`;
      this.centsBar.classList.add('is-idle');
      return;
    }

    const labels = state.step?.targetLabels ?? [];
    if (labels.length === 0) {
      this.targetEl.textContent = '—';
    } else if (labels.length <= 3) {
      this.targetEl.textContent = labels.join(' / ');
    } else {
      this.targetEl.textContent = `${labels.slice(0, 3).join(' / ')} +${labels.length - 3}`;
    }

    if (state.detected) {
      const name = midiToShortName(state.detected.midiNearest).replace('#', '♯');
      const err = state.centsError ?? state.detected.cents;
      const sign = err >= 0 ? '+' : '';
      this.heardEl.textContent = `${name} ${sign}${Math.round(err)}¢`;
      this.centsBar.classList.remove('is-idle');
      const pct = 50 + Math.max(-50, Math.min(50, err)) * 0.9;
      this.centsNeedle.style.left = `${pct.toFixed(1)}%`;
    } else {
      this.heardEl.textContent = '—';
      this.centsBar.classList.add('is-idle');
      this.centsNeedle.style.left = '50%';
    }

    // Visual meter scaled generously so quiet webcam mics still register clearly
    const meterPct = Math.min(100, (state.rms / 0.12) * 100);
    const gatePct = Math.min(96, (state.gateRms / 0.12) * 100);
    this.meterFill.style.width = `${meterPct.toFixed(1)}%`;
    this.gateMarker.style.left = `${gatePct.toFixed(1)}%`;
    this.matchDot.classList.toggle('is-loud', state.rms >= state.gateRms);

    this.progressEl.textContent = `${Math.min(state.totalSteps, state.stepIndex + 1)}/${state.totalSteps}`;
  }
}

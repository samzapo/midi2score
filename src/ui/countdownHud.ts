import type { CountdownUnit } from '../music/types';
import type { ActiveCountdownState } from '../render/highlightEngine';

const RING_RADIUS = 22;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export class CountdownHud {
  readonly el: HTMLElement;
  private ringFg: SVGCircleElement;
  private ringText: SVGTextElement;
  private titleEl: HTMLElement;
  private subEl: HTMLElement;
  private valueEl: HTMLElement;
  private barFg: HTMLElement;
  readonly countInEl: HTMLElement;

  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'countdown-hud hidden';
    this.el.setAttribute('aria-live', 'polite');

    this.el.innerHTML = `
      <div class="cd-ring-wrap">
        <svg class="cd-ring" viewBox="0 0 56 56" width="56" height="56">
          <circle class="cd-ring-bg" cx="28" cy="28" r="${RING_RADIUS}" stroke-width="5" fill="none" />
          <circle class="cd-ring-fg" cx="28" cy="28" r="${RING_RADIUS}" stroke-width="5" fill="none"
            stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(2)}" stroke-dashoffset="0" stroke-linecap="round"
            transform="rotate(-90 28 28)" />
          <text class="cd-ring-text" x="28" y="29" text-anchor="middle" dominant-baseline="central">4</text>
        </svg>
      </div>
      <div class="cd-body">
        <div class="cd-top">
          <span class="cd-title"></span>
          <span class="cd-value"></span>
        </div>
        <div class="cd-sub"></div>
        <div class="cd-bar-bg"><div class="cd-bar-fg"></div></div>
      </div>
    `;

    this.ringFg = this.el.querySelector('.cd-ring-fg')!;
    this.ringText = this.el.querySelector('.cd-ring-text')!;
    this.titleEl = this.el.querySelector('.cd-title')!;
    this.subEl = this.el.querySelector('.cd-sub')!;
    this.valueEl = this.el.querySelector('.cd-value')!;
    this.barFg = this.el.querySelector('.cd-bar-fg')!;

    this.countInEl = document.createElement('div');
    this.countInEl.className = 'count-in-overlay hidden';
  }

  update(state: ActiveCountdownState | null, unit: CountdownUnit) {
    if (!state) {
      this.el.classList.add('hidden');
      this.el.classList.remove('kind-rest', 'kind-hold', 'is-urgent');
      return;
    }

    this.el.classList.remove('hidden', 'kind-rest', 'kind-hold', 'is-urgent');
    this.el.classList.add(state.kind === 'rest' ? 'kind-rest' : 'kind-hold');
    if (state.urgent) this.el.classList.add('is-urgent');

    const offset = RING_CIRCUMFERENCE * (1 - state.progressRemaining);
    this.ringFg.style.strokeDashoffset = offset.toFixed(2);
    this.ringText.textContent =
      state.pulseBeat !== undefined
        ? String(state.pulseBeat)
        : String(Math.ceil(state.remainingBeats));

    this.titleEl.textContent = state.title;
    this.subEl.textContent = state.subtitle;

    const beatsStr = `${state.remainingBeats.toFixed(1)} beats`;
    const secStr = `${state.remainingSec.toFixed(1)}s`;
    this.valueEl.textContent =
      unit === 'seconds' ? secStr : unit === 'both' ? `${beatsStr} · ${secStr}` : beatsStr;

    this.barFg.style.width = `${(state.progressRemaining * 100).toFixed(1)}%`;
  }

  updateCountIn(beatRemaining: number | null) {
    if (beatRemaining === null) {
      this.countInEl.classList.add('hidden');
      return;
    }
    this.countInEl.classList.remove('hidden');
    this.countInEl.innerHTML = `<div class="count-in-badge"><span class="count-in-label">COUNT IN</span><span class="count-in-num">${beatRemaining}</span></div>`;
  }
}

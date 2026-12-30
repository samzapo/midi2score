import type { CountdownUnit } from '../music/types';
import type { ActiveCountdownState } from '../render/highlightEngine';

/**
 * Displays long rest and long held-note countdowns as sleek, full-width thin
 * progress bars pinned to the very top and very bottom edges of the viewport
 * so they never obstruct the score or transport controls.
 */
export class CountdownHud {
  readonly el: HTMLElement;
  private topBar: HTMLElement;
  private topFill: HTMLElement;
  private bottomBar: HTMLElement;
  private bottomFill: HTMLElement;
  readonly countInEl: HTMLElement;

  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'countdown-edges hidden';
    this.el.setAttribute('aria-live', 'polite');

    this.el.innerHTML = `
      <div class="cd-edge cd-edge-top" role="progressbar" aria-valuemin="0" aria-valuemax="100">
        <div class="cd-edge-fill"></div>
      </div>
      <div class="cd-edge cd-edge-bottom" role="progressbar" aria-valuemin="0" aria-valuemax="100">
        <div class="cd-edge-fill"></div>
      </div>
    `;

    this.topBar = this.el.querySelector('.cd-edge-top')!;
    this.topFill = this.topBar.querySelector('.cd-edge-fill')!;
    this.bottomBar = this.el.querySelector('.cd-edge-bottom')!;
    this.bottomFill = this.bottomBar.querySelector('.cd-edge-fill')!;

    this.countInEl = document.createElement('div');
    this.countInEl.className = 'count-in-overlay hidden';
  }

  update(state: ActiveCountdownState | null, _unit: CountdownUnit) {
    if (!state) {
      this.el.classList.add('hidden');
      this.el.classList.remove('kind-rest', 'kind-hold', 'is-urgent');
      return;
    }

    const pct = Math.max(0, Math.min(100, state.progressRemaining * 100));
    const widthStr = `${pct.toFixed(2)}%`;

    this.el.classList.remove('hidden', 'kind-rest', 'kind-hold', 'is-urgent');
    this.el.classList.add(state.kind === 'rest' ? 'kind-rest' : 'kind-hold');
    if (state.urgent) this.el.classList.add('is-urgent');

    this.topFill.style.width = widthStr;
    this.bottomFill.style.width = widthStr;

    const ariaNow = String(Math.round(pct));
    this.topBar.setAttribute('aria-valuenow', ariaNow);
    this.bottomBar.setAttribute('aria-valuenow', ariaNow);
    this.topBar.setAttribute('aria-label', `${state.title}: ${state.remainingBeats.toFixed(1)} beats remaining`);
    this.bottomBar.setAttribute('aria-label', `${state.title}: ${state.remainingBeats.toFixed(1)} beats remaining`);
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

import type { BuiltScore, HeldNoteSpan, RestSpan, ScoreOptions } from '../music/types';
import type { MeasureGeometry, RenderedSystemGeometry, SliceGeometry } from './vexRenderer';
import { computeTwoPageSpreadIndices, type PageLayout } from './paginator';

export interface ActiveCountdownState {
  kind: 'rest' | 'hold';
  title: string;
  subtitle: string;
  remainingBeats: number;
  remainingSec: number;
  totalBeats: number;
  totalSec: number;
  /** 0..1 fraction remaining (1 at start -> 0 right at end/entry) */
  progressRemaining: number;
  /** Urgent when <= 1 beat remaining */
  urgent: boolean;
  /** Optional beat-of-final-bar pulse (e.g. 4, 3, 2, 1) */
  pulseBeat?: number;
}

export interface PlaybackVisualFrame {
  activeMeasureIndex: number;
  activeSystemIndex: number;
  activePageIndex: number;
  countdown: ActiveCountdownState | null;
}

export interface ScrollSystemAnchor {
  startSec: number;
  endSec: number;
  centerY: number;
}

function smootherstep(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * x * (x * (x * 6 - 15) + 10);
}

/**
 * Computes a continuous, C¹-smooth vertical scroll target across all lines:
 * - Holds the active line calmly near center through most of the line (gentle 8% creep)
 * - Smoothly accelerates across the line break using quintic smootherstep to recenter on the next line
 * - Zero discontinuities between lines
 */
export function computeContinuousScrollCenterY(
  systems: ScrollSystemAnchor[],
  timeSec: number,
  holdDrift = 0.08
): number {
  const n = systems.length;
  if (n === 0) return 0;
  if (n === 1) return systems[0]!.centerY;
  if (timeSec <= systems[0]!.startSec) return systems[0]!.centerY;
  if (timeSec >= systems[n - 1]!.endSec) return systems[n - 1]!.centerY;

  let y = systems[0]!.centerY;
  const clampedDrift = Math.max(0, Math.min(0.4, holdDrift));

  for (let k = 0; k < n - 1; k++) {
    const cur = systems[k]!;
    const next = systems[k + 1]!;
    const deltaY = next.centerY - cur.centerY;
    const curDur = Math.max(0.2, cur.endSec - cur.startSec);
    const nextDur = Math.max(0.2, next.endSec - next.startSec);

    // Subtle linear creep across the line so the score always feels gently alive
    const driftFrac = Math.max(0, Math.min(1, (timeSec - cur.startSec) / curDur));

    // Smooth recenter window centered around the line break:
    // keeps even the final measure comfortably near center, then glides cleanly into the next line.
    const pre = Math.min(1.4, curDur * 0.16);
    const post = Math.min(0.95, nextDur * 0.14);
    const transStart = cur.endSec - pre;
    const transEnd = cur.endSec + post;
    const transFrac = smootherstep((timeSec - transStart) / Math.max(0.1, transEnd - transStart));

    y += deltaY * (clampedDrift * driftFrac + (1 - clampedDrift) * transFrac);
  }

  return y;
}

export class HighlightEngine {
  private systems: RenderedSystemGeometry[] = [];
  private pages: PageLayout[] = [];
  private score: BuiltScore | null = null;
  private options: ScoreOptions;
  private activeMeasure: MeasureGeometry | null = null;
  private activeSlices = new Set<SliceGeometry>();
  private listenMatchedSliceIds = new Set<string>();
  private listenTargetSliceIds: Set<string> | null = null;
  private lastSpreadKey = '';
  private scrollTrack: HTMLElement | null = null;
  private viewportEl: HTMLElement | null = null;
  private currentScrollY = 0;
  private onSpreadChange?: (spread: [number, number | null]) => void;

  constructor(options: ScoreOptions, onSpreadChange?: (spread: [number, number | null]) => void) {
    this.options = options;
    this.onSpreadChange = onSpreadChange;
  }

  setOptions(options: ScoreOptions) {
    this.options = options;
  }

  /**
   * Highlights Wait/Listen-mode target slice(s) in amber and completed slices in green.
   * Pass null for targetIds to return to normal playback highlighting.
   */
  setListenState(targetIds: Set<string> | null, matchedIds: Set<string>) {
    this.listenTargetSliceIds = targetIds;
    this.listenMatchedSliceIds = matchedIds;
  }

  bind(
    score: BuiltScore,
    systems: RenderedSystemGeometry[],
    pages: PageLayout[],
    viewportEl: HTMLElement | null,
    scrollTrack: HTMLElement | null
  ) {
    this.clearHighlights();
    this.score = score;
    this.systems = systems;
    this.pages = pages;
    this.viewportEl = viewportEl;
    this.scrollTrack = scrollTrack;
    this.lastSpreadKey = '';
    this.currentScrollY = 0;
    if (this.scrollTrack) {
      this.scrollTrack.style.transform = 'translate3d(0, 0px, 0)';
    }
  }

  clearHighlights() {
    if (this.activeMeasure) {
      this.activeMeasure.highlightRect.setAttribute('opacity', '0');
      this.activeMeasure = null;
    }
    for (const s of this.systems) {
      s.playheadLine.setAttribute('opacity', '0');
    }
    for (const sl of this.activeSlices) {
      this.setSliceActive(sl, false);
    }
    this.activeSlices.clear();
  }

  private setSliceActive(sl: SliceGeometry, active: boolean) {
    if (sl.el) {
      sl.el.classList.toggle('is-active', active);
    }
    const isMatched = !active && this.listenMatchedSliceIds.has(sl.sliceId);
    if (sl.el) {
      sl.el.classList.toggle('is-matched', isMatched);
    }
    if (sl.alphaCircles.length > 0) {
      const isDark = this.options.theme === 'dark';
      const accent = isDark ? '#f5a623' : '#e06d00';
      const matchedFill = isDark ? '#10b981' : '#059669';
      const darkInk = '#111318';
      const lightInk = '#ffffff';
      for (const c of sl.alphaCircles) {
        if (active) {
          c.setAttribute('fill', accent);
          c.setAttribute('stroke', isDark ? '#ffe08a' : '#8a3d00');
          c.setAttribute('stroke-width', '2.5');
        } else if (isMatched) {
          c.setAttribute('fill', matchedFill);
          c.setAttribute('stroke', isDark ? '#6ee7b7' : '#065f46');
          c.setAttribute('stroke-width', '1.8');
        } else {
          c.setAttribute('fill', c.dataset.defaultFill ?? '#111');
          c.setAttribute('stroke', c.dataset.defaultStroke ?? '#111');
          c.setAttribute('stroke-width', c.dataset.isHollow === '1' ? '2.1' : '1.0');
        }
      }
      for (const t of sl.alphaTexts) {
        if (active) {
          t.setAttribute('fill', isDark ? darkInk : lightInk);
        } else if (isMatched) {
          t.setAttribute('fill', lightInk);
        } else {
          t.setAttribute('fill', t.dataset.defaultFill ?? '#fff');
        }
      }
    }
  }

  private findActiveMeasure(timeSec: number): { sys: RenderedSystemGeometry; meas: MeasureGeometry } | null {
    for (let si = 0; si < this.systems.length; si++) {
      const sys = this.systems[si]!;
      const isLastSys = si === this.systems.length - 1;
      if (timeSec >= sys.startSec - 0.001 && (timeSec < sys.endSec - 0.001 || isLastSys)) {
        for (let mi = 0; mi < sys.measures.length; mi++) {
          const meas = sys.measures[mi]!;
          const isLastMeas = mi === sys.measures.length - 1;
          if (timeSec >= meas.startSec - 0.001 && (timeSec < meas.endSec - 0.001 || isLastMeas)) {
            return { sys, meas };
          }
        }
        if (sys.measures.length > 0) {
          return { sys, meas: sys.measures[sys.measures.length - 1]! };
        }
      }
    }
    if (this.systems.length > 0 && this.systems[0]!.measures.length > 0) {
      return {
        sys: timeSec < 0 ? this.systems[0]! : this.systems[this.systems.length - 1]!,
        meas:
          timeSec < 0
            ? this.systems[0]!.measures[0]!
            : this.systems[this.systems.length - 1]!.measures[this.systems[this.systems.length - 1]!.measures.length - 1]!,
      };
    }
    return null;
  }

  private computeCountdown(timeSec: number, tempoScale: number): ActiveCountdownState | null {
    if (!this.score) return null;
    const scale = Math.max(0.25, tempoScale);

    // Priority 1: Long rest countdown
    const rest: RestSpan | undefined = this.score.restSpans.find(
      (r) => timeSec >= r.startSec - 0.01 && timeSec < r.endSec - 0.02
    );
    if (rest) {
      const totalSec = Math.max(0.1, rest.endSec - rest.startSec);
      const fracRem = Math.max(0, Math.min(1, (rest.endSec - timeSec) / totalSec));
      const remBeats = rest.durationBeats * fracRem;
      const remSec = ((rest.endSec - timeSec) / scale);
      const barsLeft = rest.endMeasureIndex - rest.startMeasureIndex + 1;
      const nextStaffLabel = rest.nextNoteStaff === 'treble' ? 'Treble' : 'Bass';
      const urgent = remBeats <= 2.05;
      const pulseBeat = remBeats <= 4.01 ? Math.max(1, Math.ceil(remBeats - 0.01)) : undefined;
      return {
        kind: 'rest',
        title: `REST · ${rest.nextNoteLabel} next`,
        subtitle: `${nextStaffLabel} clef · ${barsLeft} ${barsLeft === 1 ? 'bar' : 'bars'} rest`,
        remainingBeats: remBeats,
        remainingSec: remSec,
        totalBeats: rest.durationBeats,
        totalSec: totalSec / scale,
        progressRemaining: fracRem,
        urgent,
        pulseBeat,
      };
    }

    // Priority 2: Long held note countdown
    const hold: HeldNoteSpan | undefined = this.score.heldNoteSpans.find(
      (h) => timeSec >= h.startSec - 0.01 && timeSec < h.endSec - 0.02
    );
    if (hold) {
      const totalSec = Math.max(0.1, hold.endSec - hold.startSec);
      const fracRem = Math.max(0, Math.min(1, (hold.endSec - timeSec) / totalSec));
      const remBeats = hold.durationBeats * fracRem;
      const remSec = (hold.endSec - timeSec) / scale;
      const urgent = remBeats <= 1.05;
      const pulseBeat = Math.max(1, Math.ceil(remBeats - 0.01));
      return {
        kind: 'hold',
        title: `HOLD ${hold.label}`,
        subtitle: `Keep sustaining (${hold.staff === 'treble' ? 'Treble' : 'Bass'})`,
        remainingBeats: remBeats,
        remainingSec: remSec,
        totalBeats: hold.durationBeats,
        totalSec: totalSec / scale,
        progressRemaining: fracRem,
        urgent,
        pulseBeat,
      };
    }

    return null;
  }

  update(timeSec: number, isPlaying: boolean, snapScroll = false): PlaybackVisualFrame {
    const found = this.findActiveMeasure(timeSec);
    if (!found) {
      return { activeMeasureIndex: 0, activeSystemIndex: 0, activePageIndex: 0, countdown: null };
    }

    const { sys, meas } = found;

    // Update active measure wash
    if (this.activeMeasure && this.activeMeasure !== meas) {
      this.activeMeasure.highlightRect.setAttribute('opacity', '0');
    }
    meas.highlightRect.setAttribute('opacity', '1');
    this.activeMeasure = meas;

    // Compute smooth playhead position across the active measure
    // Interpolate linearly between slice X anchors when available so cursor aligns right over each notehead!
    const measureSlices = sys.slices
      .filter((s) => s.measureIndex === meas.measureIndex && !s.isRest)
      .sort((a, b) => a.startSec - b.startSec);

    let playheadX = meas.noteStartX;
    if (measureSlices.length > 0) {
      const anchors: Array<{ t: number; x: number }> = [
        { t: meas.startSec, x: meas.noteStartX },
      ];
      for (const sl of measureSlices) {
        const last = anchors[anchors.length - 1]!;
        if (sl.startSec > last.t + 0.005) {
          anchors.push({ t: sl.startSec, x: Math.max(last.x, sl.centerX) });
        }
      }
      anchors.push({ t: meas.endSec, x: Math.max(anchors[anchors.length - 1]!.x, meas.noteEndX) });

      let seg = 0;
      while (seg < anchors.length - 2 && timeSec >= anchors[seg + 1]!.t) seg++;
      const a = anchors[seg]!;
      const b = anchors[seg + 1]!;
      const frac = Math.max(0, Math.min(1, (timeSec - a.t) / Math.max(0.001, b.t - a.t)));
      playheadX = a.x + (b.x - a.x) * frac;
    } else {
      const frac = Math.max(0, Math.min(1, (timeSec - meas.startSec) / Math.max(0.001, meas.endSec - meas.startSec)));
      playheadX = meas.noteStartX + (meas.noteEndX - meas.noteStartX) * frac;
    }

    for (const s of this.systems) {
      if (s === sys) {
        s.playheadLine.setAttribute('x1', playheadX.toFixed(1));
        s.playheadLine.setAttribute('x2', playheadX.toFixed(1));
        s.playheadLine.setAttribute('opacity', '0.9');
      } else {
        s.playheadLine.setAttribute('opacity', '0');
      }
    }

    // Highlight active note slices & softly mark played/matched ones
    const nextActive = new Set<SliceGeometry>();
    for (const sl of sys.slices) {
      const isListenTarget =
        this.listenTargetSliceIds !== null && this.listenTargetSliceIds.has(sl.sliceId);
      const isPlaybackActive =
        this.listenTargetSliceIds === null &&
        !sl.isRest &&
        timeSec >= sl.startSec - 0.015 &&
        timeSec < sl.endSec - 0.01;
      if (isListenTarget || isPlaybackActive) {
        nextActive.add(sl);
      }
      if (sl.el) {
        const isMatched = !sl.isRest && this.listenMatchedSliceIds.has(sl.sliceId);
        const wasMatched = sl.el.classList.contains('is-matched');
        const played =
          !sl.isRest &&
          !isMatched &&
          this.listenTargetSliceIds === null &&
          timeSec >= sl.endSec + 0.01;
        sl.el.classList.toggle('is-played', played);
        if (!isListenTarget && !isPlaybackActive && isMatched !== wasMatched) {
          this.setSliceActive(sl, false);
        }
      }
    }
    for (const old of this.activeSlices) {
      if (!nextActive.has(old)) this.setSliceActive(old, false);
    }
    for (const cur of nextActive) {
      if (!this.activeSlices.has(cur)) this.setSliceActive(cur, true);
    }
    this.activeSlices = nextActive;

    // Continuous smooth vertical scroll: holds current line near center, then smoothly glides across the line break
    if (this.options.viewMode === 'scroll' && this.viewportEl && this.scrollTrack) {
      const viewH = this.viewportEl.clientHeight;
      const anchorY = viewH * this.options.scrollAnchorRatio;
      const targetCenter =
        snapScroll || !isPlaying
          ? sys.container.offsetTop + sys.height * 0.5
          : computeContinuousScrollCenterY(
              this.systems.map((s) => ({
                startSec: s.startSec,
                endSec: s.endSec,
                centerY: s.container.offsetTop + s.height * 0.5,
              })),
              timeSec
            );

      const maxScroll = Math.max(0, this.scrollTrack.scrollHeight - viewH + 140);
      const desiredY = Math.max(-10, Math.min(maxScroll, targetCenter - anchorY));

      if (snapScroll || !isPlaying) {
        this.currentScrollY = desiredY;
      } else {
        // Gentle lerp smooths start/resume transitions while preserving continuous curve lockstep
        const diff = desiredY - this.currentScrollY;
        this.currentScrollY = Math.abs(diff) > 220 ? desiredY : this.currentScrollY + diff * 0.18;
      }
      this.scrollTrack.style.transform = `translate3d(0, ${(-this.currentScrollY).toFixed(2)}px, 0)`;
    }

    // Two-page spread tracking
    let activePageIndex = 0;
    if (this.pages.length > 0) {
      const foundPage = this.pages.find(
        (p) => meas.measureIndex >= p.startMeasureIndex && meas.measureIndex <= p.endMeasureIndex
      );
      activePageIndex = foundPage?.pageIndex ?? 0;
      if (this.options.viewMode === 'twopage') {
        const spread = computeTwoPageSpreadIndices(activePageIndex, this.pages.length, this.options.pageTurnMode);
        const key = `${spread[0]}-${spread[1] ?? 'none'}`;
        if (key !== this.lastSpreadKey) {
          this.lastSpreadKey = key;
          this.onSpreadChange?.(spread);
        }
      }
    }

    const countdown = this.computeCountdown(timeSec, this.options.tempoScale);
    return {
      activeMeasureIndex: meas.measureIndex,
      activeSystemIndex: sys.systemIndex,
      activePageIndex,
      countdown,
    };
  }
}

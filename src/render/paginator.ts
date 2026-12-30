import type { BuiltScore, PageTurnMode, ScoreMeasure } from '../music/types';

export interface MeasureGroup {
  systemIndex: number;
  measures: ScoreMeasure[];
  startMeasureIndex: number;
  endMeasureIndex: number;
  startSec: number;
  endSec: number;
}

export interface PageLayout {
  pageIndex: number;
  systems: MeasureGroup[];
  startMeasureIndex: number;
  endMeasureIndex: number;
  startSec: number;
  endSec: number;
}

function estimateMeasureWeight(m: ScoreMeasure): number {
  const maxNotes = Math.max(
    m.trebleSlices.filter((s) => !s.isRest).length,
    ...m.trebleExtraVoices.map((v) => v.filter((s) => !s.isRest).length),
    m.bassSlices.filter((s) => !s.isRest).length,
    ...m.bassExtraVoices.map((v) => v.filter((s) => !s.isRest).length),
    1
  );
  const fastCount = [
    ...m.trebleSlices,
    ...m.bassSlices,
    ...m.trebleExtraVoices.flat(),
    ...m.bassExtraVoices.flat(),
  ].filter((s) => !s.isRest && (s.vexDuration === '32' || s.vexDuration === '16')).length;
  // Longer/denser/faster measures get proportionally more horizontal width
  const base = m.isFullRest ? 0.85 : 1.0 + Math.min(2.6, maxNotes * 0.16 + fastCount * 0.08);
  const headerExtra = (m.showTimeSig ? 0.25 : 0) + (m.showKeySig ? 0.25 : 0);
  return base + headerExtra;
}

export function groupMeasuresIntoSystems(
  score: BuiltScore,
  targetWidth: number,
  measuresPerLine: number
): MeasureGroup[] {
  const measures = score.measures;
  if (measures.length === 0) return [];

  const groups: MeasureGroup[] = [];

  if (measuresPerLine > 0) {
    for (let i = 0; i < measures.length; i += measuresPerLine) {
      const slice = measures.slice(i, i + measuresPerLine);
      groups.push({
        systemIndex: groups.length,
        measures: slice,
        startMeasureIndex: slice[0]!.index,
        endMeasureIndex: slice[slice.length - 1]!.index,
        startSec: slice[0]!.startSec,
        endSec: slice[slice.length - 1]!.endSec,
      });
    }
    return groups;
  }

  // Adaptive packing based on available system width & note density
  const usable = Math.max(320, targetWidth - 115);
  const minBarWidth = 148; // keeps AlphaNotes + accidentals spacious and legible
  let cur: ScoreMeasure[] = [];
  let curWeight = 0;

  for (let i = 0; i < measures.length; i++) {
    const m = measures[i]!;
    const w = estimateMeasureWeight(m);
    const hardCap = Math.max(2, Math.min(8, Math.floor(usable / minBarWidth)));
    const projectedBars = cur.length + 1;
    const projectedUnits = curWeight + w;
    const maxUnits = Math.max(2.6, usable / 118);

    // Prefer breaking at section markers if current system already holds >= 2 bars
    const isNewSection = Boolean(m.markerText) && cur.length >= 2 && cur.length <= hardCap;

    if (cur.length > 0 && (projectedBars > hardCap || projectedUnits > maxUnits || isNewSection)) {
      groups.push({
        systemIndex: groups.length,
        measures: cur,
        startMeasureIndex: cur[0]!.index,
        endMeasureIndex: cur[cur.length - 1]!.index,
        startSec: cur[0]!.startSec,
        endSec: cur[cur.length - 1]!.endSec,
      });
      cur = [m];
      curWeight = w;
    } else {
      cur.push(m);
      curWeight = projectedUnits;
    }
  }

  if (cur.length > 0) {
    groups.push({
      systemIndex: groups.length,
      measures: cur,
      startMeasureIndex: cur[0]!.index,
      endMeasureIndex: cur[cur.length - 1]!.index,
      startSec: cur[0]!.startSec,
      endSec: cur[cur.length - 1]!.endSec,
    });
  }

  return groups;
}

export function groupSystemsIntoPages(
  systems: MeasureGroup[],
  systemsPerPage: number,
  firstPageSystems?: number
): PageLayout[] {
  const safePerPage = Math.max(1, Math.floor(systemsPerPage));
  const safeFirst = firstPageSystems !== undefined ? Math.max(1, Math.floor(firstPageSystems)) : safePerPage;
  const pages: PageLayout[] = [];
  let i = 0;
  while (i < systems.length) {
    const cap = pages.length === 0 ? safeFirst : safePerPage;
    const slice = systems.slice(i, i + cap);
    pages.push({
      pageIndex: pages.length,
      systems: slice,
      startMeasureIndex: slice[0]!.startMeasureIndex,
      endMeasureIndex: slice[slice.length - 1]!.endMeasureIndex,
      startSec: slice[0]!.startSec,
      endSec: slice[slice.length - 1]!.endSec,
    });
    i += cap;
  }
  return pages;
}

export function computeTwoPageSpreadIndices(
  activePageIndex: number,
  totalPages: number,
  mode: PageTurnMode
): [number, number | null] {
  if (totalPages <= 1) return [0, null];
  if (mode === 'book') {
    const left = Math.floor(activePageIndex / 2) * 2;
    return [left, left + 1 < totalPages ? left + 1 : null];
  }
  // Half-page turn: keep active page visible alongside the NEXT page ahead of time
  if (activePageIndex === 0) return [0, 1];
  if (activePageIndex >= totalPages - 1) return [totalPages - 2, totalPages - 1];
  return activePageIndex % 2 === 0
    ? [activePageIndex, activePageIndex + 1]
    : [activePageIndex, activePageIndex + 1 < totalPages ? activePageIndex + 1 : activePageIndex - 1];
}

export function computeMeasureWidths(measures: ScoreMeasure[], usableWidth: number, isFirstMeasureHasHeaders: number[]): number[] {
  const weights = measures.map((m, idx) => estimateMeasureWeight(m) + (isFirstMeasureHasHeaders[idx] ?? 0) * 0.008);
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const raw = weights.map((w) => (w / sum) * usableWidth);
  return raw;
}

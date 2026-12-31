import {
  Accidental,
  BarlineType,
  Beam,
  Dot,
  Formatter,
  Fraction,
  Renderer,
  Stave,
  StaveConnector,
  StaveNote,
  StaveTie,
  Voice,
  VoiceMode,
} from 'vexflow/bravura';
import type {
  BuiltScore,
  OttavaSpan,
  ScoreMeasure,
  ScoreNoteSlice,
  ScoreOptions,
  ThemeMode,
} from '../music/types';
import { formatNoteLetterText, notePitchColor } from '../music/theory';
import type { MeasureGroup } from './paginator';

export interface MeasureGeometry {
  measureIndex: number;
  number: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Playable note area x start / end (after clefs/key/time sigs) */
  noteStartX: number;
  noteEndX: number;
  startSec: number;
  endSec: number;
  highlightRect: SVGRectElement;
}

export interface SliceGeometry {
  sliceId: string;
  measureIndex: number;
  staff: 'treble' | 'bass';
  startSec: number;
  endSec: number;
  centerX: number;
  centerY: number;
  isRest: boolean;
  el: SVGGElement | null;
  alphaCircles: SVGCircleElement[];
  alphaTexts: SVGTextElement[];
  sustainRect?: SVGRectElement;
}

export interface RenderedSystemGeometry {
  systemIndex: number;
  startMeasureIndex: number;
  endMeasureIndex: number;
  startSec: number;
  endSec: number;
  container: HTMLElement;
  svg: SVGSVGElement;
  width: number;
  height: number;
  measures: MeasureGeometry[];
  slices: SliceGeometry[];
  playheadLine: SVGLineElement;
}

interface ThemePalette {
  paper: string;
  ink: string;
  muted: string;
  ottava: string;
  accent: string;
  measureWash: string;
  sustainFill: string;
  restBadgeBg: string;
  restBadgeText: string;
  markerText: string;
}

export function getThemePalette(theme: ThemeMode): ThemePalette {
  if (theme === 'dark') {
    return {
      paper: '#141821',
      ink: '#e7ebf3',
      muted: '#94a3b8',
      ottava: '#7dd3fc',
      accent: '#f5a623',
      measureWash: 'rgba(245, 166, 35, 0.14)',
      sustainFill: 'rgba(56, 189, 248, 0.22)',
      restBadgeBg: 'rgba(45, 212, 191, 0.18)',
      restBadgeText: '#5eead4',
      markerText: '#fbbf24',
    };
  }
  if (theme === 'white') {
    return {
      paper: '#ffffff',
      ink: '#111318',
      muted: '#5b6472',
      ottava: '#0f4c81',
      accent: '#d97706',
      measureWash: 'rgba(245, 158, 11, 0.13)',
      sustainFill: 'rgba(37, 99, 235, 0.16)',
      restBadgeBg: 'rgba(13, 148, 136, 0.12)',
      restBadgeText: '#0f766e',
      markerText: '#1e3a5f',
    };
  }
  return {
    paper: '#fbf8f1',
    ink: '#17191e',
    muted: '#5f5b52',
    ottava: '#1d4e89',
    accent: '#d97706',
    measureWash: 'rgba(217, 119, 6, 0.13)',
    sustainFill: 'rgba(29, 78, 137, 0.15)',
    restBadgeBg: 'rgba(13, 148, 136, 0.12)',
    restBadgeText: '#0f766e',
    markerText: '#2c3e50',
  };
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function estimateKeySigWidth(fifths: number): number {
  return Math.abs(fifths) * 11 + (fifths !== 0 ? 8 : 0);
}

function estimateMeasureMinExtra(m: ScoreMeasure, isFirstInSystem: boolean): number {
  let extra = 14;
  if (isFirstInSystem) {
    extra += 42 + estimateKeySigWidth(m.keySigFifths);
  } else if (m.showKeySig) {
    extra += estimateKeySigWidth(m.keySigFifths) + 10;
  }
  if (m.showTimeSig) extra += 26;
  return extra;
}

function makeVexNote(
  sl: ScoreNoteSlice,
  clef: 'treble' | 'bass',
  forcedStemDir?: 1 | -1
): StaveNote {
  if (sl.isRest) {
    const restKey = clef === 'treble' ? (forcedStemDir === -1 ? 'f/4' : 'b/4') : (forcedStemDir === -1 ? 'a/2' : 'd/3');
    const sn = new StaveNote({
      clef,
      keys: [restKey],
      duration: `${sl.vexDuration}r`,
      alignCenter: sl.vexDuration === 'w',
    });
    for (let d = 0; d < sl.dots; d++) {
      Dot.buildAndAttach([sn], { all: true });
    }
    return sn;
  }

  const keys = sl.pitches.map((p) => p.vexKey);
  const sn = new StaveNote({
    clef,
    keys: keys.length > 0 ? keys : [clef === 'treble' ? 'c/4' : 'c/3'],
    duration: sl.vexDuration,
    autoStem: forcedStemDir === undefined,
    stemDirection: forcedStemDir,
  });

  sl.pitches.forEach((p, idx) => {
    if (p.displayAccidental) {
      sn.addModifier(new Accidental(p.displayAccidental), idx);
    }
  });
  for (let d = 0; d < sl.dots; d++) {
    Dot.buildAndAttach([sn], { all: true });
  }
  return sn;
}

function beamGroupsForMeter(ts: { numerator: number; denominator: number }): Fraction[] {
  if (ts.denominator === 8 && ts.numerator % 3 === 0) {
    return [new Fraction(3, 8)];
  }
  if (ts.numerator === 4 && ts.denominator === 4) {
    return [new Fraction(2, 8)];
  }
  if (ts.numerator === 3 && ts.denominator === 4) {
    return [new Fraction(2, 8)];
  }
  return [new Fraction(1, 4)];
}

function buildVoiceForSlices(
  slices: ScoreNoteSlice[],
  clef: 'treble' | 'bass',
  measure: ScoreMeasure,
  forcedStemDir?: 1 | -1
): { voice: Voice; vexNotes: StaveNote[]; beams: Beam[] } {
  const safeSlices =
    slices.length > 0
      ? slices
      : [
          {
            id: `empty-${clef[0]}-${measure.index}`,
            sourceNoteIds: [],
            staff: clef,
            offsetBeats: 0,
            durationBeats: measure.lengthBeats,
            vexDuration: 'w',
            dots: 0,
            isRest: true,
            soundingMidis: [],
            writtenMidis: [],
            pitches: [],
            ottavaShift: 0,
            tieFromPrev: false,
            tieToNext: false,
            startSec: measure.startSec,
            endSec: measure.endSec,
            startTick: measure.startTick,
            endTick: measure.endTick,
            fullNoteStartSec: measure.startSec,
            fullNoteEndSec: measure.endSec,
            fullNoteStartBeats: measure.startBeatGlobal,
            fullNoteDurationBeats: measure.lengthBeats,
            isTieOrigin: false,
            isPercussion: false,
          } satisfies ScoreNoteSlice,
        ];

  const vexNotes = safeSlices.map((sl) => makeVexNote(sl, clef, forcedStemDir));
  const voice = new Voice({
    numBeats: Math.max(1, measure.timeSig.numerator),
    beatValue: Math.max(1, measure.timeSig.denominator),
  });
  voice.setMode(VoiceMode.SOFT);
  voice.addTickables(vexNotes);

  // Only beam consecutive non-rest eighth/16th notes cleanly
  let beams: Beam[] = [];
  try {
    beams = Beam.generateBeams(vexNotes, {
      groups: beamGroupsForMeter(measure.timeSig),
      beamRests: false,
      maintainStemDirections: forcedStemDir !== undefined,
      stemDirection: forcedStemDir,
    });
  } catch {
    beams = [];
  }

  return { voice, vexNotes, beams };
}

export interface RenderSystemParams {
  score: BuiltScore;
  group: MeasureGroup;
  width: number;
  height?: number;
  options: ScoreOptions;
  onMeasureClick?: (measureIndex: number) => void;
}

export function renderGrandStaffSystem(params: RenderSystemParams): RenderedSystemGeometry {
  const { score, group, width, options, onMeasureClick } = params;
  const palette = getThemePalette(options.theme);
  const safeWidth = Math.max(360, Math.round(width));
  const sysHeight = Math.max(204, Math.round(params.height ?? 228));

  // Remember: in VexFlow, Stave y is ABOVE the top staff line by ~40px (space_above_staff_ln = 4).
  // Use actual stave.getYForLine(0/4) for all overlays, washes, playheads, and ottava brackets!
  const topStaveBoxY = Math.round(Math.max(4, (sysHeight - 216) * 0.35 + 8));
  const staffBoxStep = Math.round(Math.max(82, Math.min(98, sysHeight - topStaveBoxY - 118)));
  const bassStaveBoxY = topStaveBoxY + staffBoxStep;

  const container = document.createElement('div');
  container.className = 'score-system';
  container.dataset.systemIndex = String(group.systemIndex);
  container.style.width = `${safeWidth}px`;
  container.style.maxWidth = '100%';
  container.style.height = `${sysHeight}px`;

  const renderer = new Renderer(container, Renderer.Backends.SVG);
  renderer.resize(safeWidth, sysHeight);
  const ctx = renderer.getContext();
  ctx.setFillStyle(palette.ink);
  ctx.setStrokeStyle(palette.ink);

  const svg = container.querySelector('svg')!;
  svg.setAttribute('viewBox', `0 0 ${safeWidth} ${sysHeight}`);
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  svg.style.color = palette.ink;
  svg.style.fill = palette.ink;
  svg.style.stroke = palette.ink;
  svg.classList.add('score-system-svg');

  // Background wash & overlay layers inserted cleanly behind/above notation
  const bgLayer = svgEl('g', { class: 'layer-bg' });
  const overlayLayer = svgEl('g', { class: 'layer-overlay' });
  const hitLayer = svgEl('g', { class: 'layer-hit' });
  svg.insertBefore(bgLayer, svg.firstChild);

  const marginLeft = 22;
  const marginRight = 14;
  const usableWidth = Math.max(260, safeWidth - marginLeft - marginRight);

  // Measure widths weighted by header space + note density
  const headerExtras = group.measures.map((m, i) => estimateMeasureMinExtra(m, i === 0));
  const contentWeights = group.measures.map((m) => {
    const tNotes = m.trebleSlices.filter((s) => !s.isRest);
    const bNotes = m.bassSlices.filter((s) => !s.isRest);
    const n = Math.max(
      tNotes.length,
      ...m.trebleExtraVoices.map((v) => v.filter((s) => !s.isRest).length),
      bNotes.length,
      ...m.bassExtraVoices.map((v) => v.filter((s) => !s.isRest).length),
      1
    );
    const fastCount =
      [...tNotes, ...bNotes, ...m.trebleExtraVoices.flat(), ...m.bassExtraVoices.flat()].filter(
        (s) => !s.isRest && (s.vexDuration === '32' || s.vexDuration === '16')
      ).length;
    return m.isFullRest ? 1.0 : 1.15 + Math.min(3.8, n * 0.24 + fastCount * 0.14);
  });
  const totalHeaders = headerExtras.reduce((a, b) => a + b, 0);
  const flexSpace = Math.max(group.measures.length * 60, usableWidth - totalHeaders);
  const weightSum = contentWeights.reduce((a, b) => a + b, 0) || 1;
  const mWidths = group.measures.map((_, i) => headerExtras[i]! + (contentWeights[i]! / weightSum) * flexSpace);

  const renderedMeasures: MeasureGeometry[] = [];
  const sliceMap = new Map<string, { slice: ScoreNoteSlice; vexNote: StaveNote; measureIndex: number; staff: 'treble' | 'bass'; noteStartX: number; isSecondaryVoice: boolean }>();
  const staffStaves: Array<{ treble: Stave; bass: Stave; measure: ScoreMeasure; x: number; w: number }> = [];
  const tiesToDraw: Array<{ first: StaveNote; last: StaveNote; firstIdx: number[]; lastIdx: number[] }> = [];

  const prevTiedBySourceKey = new Map<string, { slice: ScoreNoteSlice; vexNote: StaveNote }>();

  let curX = marginLeft;
  let actualTrebleTopY = topStaveBoxY + 40;
  let actualTrebleBotY = topStaveBoxY + 80;
  let actualBassTopY = bassStaveBoxY + 40;
  let actualBassBotY = bassStaveBoxY + 80;
  const isVeryLastMeasureOfScore = (m: ScoreMeasure) => m.index === score.measures.length - 1;

  for (let i = 0; i < group.measures.length; i++) {
    const m = group.measures[i]!;
    const mw = mWidths[i]!;
    const isFirst = i === 0;
    const isLastInSys = i === group.measures.length - 1;

    const trebleStave = new Stave(curX, topStaveBoxY, mw);
    const bassStave = new Stave(curX, bassStaveBoxY, mw);
    if (i === 0) {
      actualTrebleTopY = trebleStave.getYForLine(0);
      actualTrebleBotY = trebleStave.getYForLine(4);
      actualBassTopY = bassStave.getYForLine(0);
      actualBassBotY = bassStave.getYForLine(4);
    }

    trebleStave.setBegBarType(BarlineType.SINGLE);
    bassStave.setBegBarType(BarlineType.SINGLE);
    const endType = isVeryLastMeasureOfScore(m) ? BarlineType.END : BarlineType.SINGLE;
    trebleStave.setEndBarType(endType);
    bassStave.setEndBarType(endType);

    if (isFirst) {
      trebleStave.addClef('treble');
      bassStave.addClef('bass');
      if (!score.channel.isPercussion) {
        trebleStave.addKeySignature(m.keySigVex);
        bassStave.addKeySignature(m.keySigVex);
      }
    } else if (m.showKeySig && !score.channel.isPercussion) {
      trebleStave.addKeySignature(m.keySigVex);
      bassStave.addKeySignature(m.keySigVex);
    }

    if (m.showTimeSig) {
      const tsStr = `${m.timeSig.numerator}/${m.timeSig.denominator}`;
      trebleStave.addTimeSignature(tsStr);
      bassStave.addTimeSignature(tsStr);
    }

    trebleStave.setStyle({ strokeStyle: palette.ink, fillStyle: palette.ink });
    bassStave.setStyle({ strokeStyle: palette.ink, fillStyle: palette.ink });
    trebleStave.setContext(ctx).draw();
    bassStave.setContext(ctx).draw();

    if (isFirst) {
      const brace = new StaveConnector(trebleStave, bassStave);
      brace.setType(StaveConnector.type.BRACE);
      brace.setContext(ctx).draw();

      const leftLine = new StaveConnector(trebleStave, bassStave);
      leftLine.setType(StaveConnector.type.SINGLE_LEFT);
      leftLine.setContext(ctx).draw();
    }

    const rightLine = new StaveConnector(trebleStave, bassStave);
    rightLine.setType(isVeryLastMeasureOfScore(m) ? StaveConnector.type.BOLD_DOUBLE_RIGHT : StaveConnector.type.SINGLE_RIGHT);
    rightLine.setContext(ctx).draw();
    void isLastInSys;

    // Build all voices (supports simultaneous sustained notes + fast runs on the same staff!)
    const trebleSliceLists = [m.trebleSlices, ...m.trebleExtraVoices];
    const bassSliceLists = [m.bassSlices, ...m.bassExtraVoices];
    const trebleMulti = trebleSliceLists.length > 1;
    const bassMulti = bassSliceLists.length > 1;

    const tBuiltList = trebleSliceLists.map((list, vi) =>
      buildVoiceForSlices(list, 'treble', m, trebleMulti ? (vi === 0 ? 1 : -1) : undefined)
    );
    const bBuiltList = bassSliceLists.map((list, vi) =>
      buildVoiceForSlices(list, 'bass', m, bassMulti ? (vi === 0 ? 1 : -1) : undefined)
    );

    const noteStartX = Math.max(trebleStave.getNoteStartX(), bassStave.getNoteStartX());
    trebleStave.setNoteStartX(noteStartX);
    bassStave.setNoteStartX(noteStartX);
    const formatWidth = Math.max(40, curX + mw - noteStartX - 14);

    const tVoices = tBuiltList.map((b) => b.voice);
    const bVoices = bBuiltList.map((b) => b.voice);
    try {
      new Formatter()
        .joinVoices(tVoices)
        .joinVoices(bVoices)
        .format([...tVoices, ...bVoices], formatWidth, { alignRests: true });
    } catch {
      try {
        new Formatter().joinVoices(tVoices).format(tVoices, formatWidth);
        new Formatter().joinVoices(bVoices).format(bVoices, formatWidth);
      } catch {
        // Fallback already has positions
      }
    }

    for (const tb of tBuiltList) {
      tb.voice.draw(ctx, trebleStave);
      tb.beams.forEach((b) => b.setContext(ctx).draw());
    }
    for (const bb of bBuiltList) {
      bb.voice.draw(ctx, bassStave);
      bb.beams.forEach((b) => b.setContext(ctx).draw());
    }

    // Register slice references and build ties across all voices matching by sourceNoteIds
    const registerStaff = (
      staff: 'treble' | 'bass',
      slices: ScoreNoteSlice[],
      vexNotes: StaveNote[],
      isSecondaryVoice: boolean
    ) => {
      for (let si = 0; si < slices.length && si < vexNotes.length; si++) {
        const sl = slices[si]!;
        const vn = vexNotes[si]!;
        sliceMap.set(sl.id, { slice: sl, vexNote: vn, measureIndex: m.index, staff, noteStartX, isSecondaryVoice });

        const tieKey = `${staff}:${sl.sourceNoteIds.join(',')}`;
        if (!sl.isRest && sl.tieFromPrev && sl.sourceNoteIds.length > 0) {
          const prev = prevTiedBySourceKey.get(tieKey);
          if (prev && prev.slice.tieToNext) {
            const count = Math.min(prev.slice.pitches.length, sl.pitches.length);
            const idxs = Array.from({ length: count }, (_, k) => k);
            if (idxs.length > 0) {
              tiesToDraw.push({ first: prev.vexNote, last: vn, firstIdx: idxs, lastIdx: idxs });
            }
          }
        }
        if (!sl.isRest && sl.tieToNext && sl.sourceNoteIds.length > 0) {
          prevTiedBySourceKey.set(tieKey, { slice: sl, vexNote: vn });
        } else if (!sl.isRest && sl.sourceNoteIds.length > 0) {
          prevTiedBySourceKey.delete(tieKey);
        }
      }
    };

    trebleSliceLists.forEach((list, vi) => registerStaff('treble', list, tBuiltList[vi]!.vexNotes, vi > 0));
    bassSliceLists.forEach((list, vi) => registerStaff('bass', list, bBuiltList[vi]!.vexNotes, vi > 0));

    // Measure wash highlight rect spanning full grand staff (treble top -> bass bottom!)
    const washTop = actualTrebleTopY - 8;
    const washHeight = actualBassBotY - actualTrebleTopY + 16;
    const highlightRect = svgEl('rect', {
      x: curX + 1,
      y: washTop,
      width: Math.max(0, mw - 2),
      height: washHeight,
      rx: 4,
      fill: palette.measureWash,
      stroke: 'none',
      opacity: '0',
      class: 'measure-highlight-wash',
    });
    bgLayer.appendChild(highlightRect);

    // Clickable hit target
    const hitRect = svgEl('rect', {
      x: curX,
      y: 0,
      width: mw,
      height: sysHeight,
      fill: 'transparent',
      stroke: 'none',
      class: 'measure-hit-target',
      'data-measure-index': String(m.index),
    });
    if (onMeasureClick) {
      hitRect.addEventListener('click', () => onMeasureClick(m.index));
    }
    hitLayer.appendChild(hitRect);

    renderedMeasures.push({
      measureIndex: m.index,
      number: m.number,
      x: curX,
      y: washTop,
      width: mw,
      height: washHeight,
      noteStartX,
      noteEndX: curX + mw - 10,
      startSec: m.startSec,
      endSec: m.endSec,
      highlightRect,
    });

    staffStaves.push({ treble: trebleStave, bass: bassStave, measure: m, x: curX, w: mw });
    curX += mw;
  }

  // Draw ties inside this system
  for (const t of tiesToDraw) {
    try {
      const tie = new StaveTie({
        firstNote: t.first,
        lastNote: t.last,
        firstIndexes: t.firstIdx,
        lastIndexes: t.lastIdx,
      });
      tie.setContext(ctx).draw();
    } catch {
      // Skip malformed tie safely
    }
  }

  // Apply AlphaNotes (letter inside notehead) & gather exact slice geometries!
  const renderedSlices: SliceGeometry[] = [];
  for (const entry of sliceMap.values()) {
    const { slice, vexNote, measureIndex, staff } = entry;
    const vexId = vexNote.getAttribute('id');
    // Look up off-DOM SVG group directly inside our SVG element (VexFlow's getSVGElement uses document.getElementById!)
    const svgNode =
      ((vexNote.getSVGElement?.() as SVGGElement | undefined) ??
        (vexId ? svg.querySelector<SVGGElement>(`#vf-${CSS.escape(vexId)}, [id$="${CSS.escape(vexId)}"]`) : null)) ??
      null;

    let centerX = entry.noteStartX + 16;
    let centerY = staff === 'treble' ? (actualTrebleTopY + actualTrebleBotY) / 2 : (actualBassTopY + actualBassBotY) / 2;
    let ys: number[] = [];
    try {
      const bx = vexNote.getNoteHeadBeginX();
      const ex = vexNote.getNoteHeadEndX();
      centerX = (bx + ex) / 2;
      ys = vexNote.getYs();
      if (ys.length > 0) {
        centerY = ys.reduce((a, b) => a + b, 0) / ys.length;
      }
    } catch {
      // Keep fallback
    }

    const alphaCircles: SVGCircleElement[] = [];
    const alphaTexts: SVGTextElement[] = [];

    if (svgNode) {
      svgNode.dataset.sliceId = slice.id;
      svgNode.dataset.measureIndex = String(measureIndex);
      svgNode.classList.add('score-slice');
      if (slice.isRest) {
        svgNode.classList.add('is-rest');
        if (entry.isSecondaryVoice) {
          svgNode.setAttribute('opacity', '0.35');
        }
      }
    }

    if (!slice.isRest && options.noteLetters !== 'off') {
      const isHollow = slice.vexDuration === 'h' || slice.vexDuration === 'w';
      if (svgNode) {
        const headNodes = Array.from(svgNode.querySelectorAll('.vf-notehead, path.vf-notehead'));
        headNodes.forEach((el) => {
          el.setAttribute('opacity', '0');
        });
        // Nudge accidental symbols left and augmentation dots right so enlarged circular noteheads never overlap them
        svgNode.querySelectorAll('.vf-accidental, g.vf-accidental').forEach((mod) => {
          const prevTf = mod.getAttribute('transform') ?? '';
          mod.setAttribute('transform', `translate(-3.8, 0) ${prevTf}`.trim());
        });
        svgNode.querySelectorAll('.vf-dot, path[data-name="dot"], circle.vf-dot').forEach((dot) => {
          const prevTf = dot.getAttribute('transform') ?? '';
          dot.setAttribute('transform', `translate(4.2, 0) ${prevTf}`.trim());
        });
      }

      const mountTarget = svgNode ?? overlayLayer;

      // Draw enlarged circular AlphaNote badges at each exact notehead (x, y)
      const count = Math.min(slice.pitches.length, ys.length);
      for (let pi = 0; pi < count; pi++) {
        const p = slice.pitches[pi]!;
        const hy = ys[pi]!;
        // Slight horizontal offset for seconds in chords so circles don't collide
        let hx = centerX;
        if (pi > 0) {
          const prevP = slice.pitches[pi - 1]!;
          if (Math.abs(p.diatonicStep - prevP.diatonicStep) === 1) {
            hx += pi % 2 === 1 ? 12.2 : 0;
          }
        }

        const label = formatNoteLetterText(p, options.noteLetters);
        const isFast = slice.vexDuration === '32';
        const radius = isFast ? (label.length >= 3 ? 7.0 : 6.4) : (label.length >= 3 ? 8.2 : 7.3);
        const baseColor = options.colorCodedNotes ? notePitchColor(p.letter) : palette.ink;
        const fill = isHollow ? palette.paper : baseColor;
        const stroke = baseColor;
        const textFill = isHollow ? baseColor : palette.paper;
        const fontSize = isFast
          ? (label.length >= 3 ? 5.8 : label.length === 2 ? 6.8 : 8.2)
          : (label.length >= 3 ? 6.8 : label.length === 2 ? 8.0 : 9.4);

        const circle = svgEl('circle', {
          cx: hx.toFixed(1),
          cy: hy.toFixed(1),
          r: radius.toFixed(1),
          fill,
          stroke,
          'stroke-width': isHollow ? '2.1' : '1.0',
          class: 'alpha-note-circle',
          'data-default-fill': fill,
          'data-default-stroke': stroke,
          'data-is-hollow': isHollow ? '1' : '0',
        });

        const text = svgEl('text', {
          x: hx.toFixed(1),
          y: (hy + 0.5).toFixed(1),
          fill: textFill,
          stroke: 'none',
          'text-anchor': 'middle',
          'dominant-baseline': 'central',
          'font-family': 'system-ui, -apple-system, "Segoe UI", sans-serif',
          'font-size': fontSize.toFixed(1),
          'font-weight': '800',
          class: 'alpha-note-text',
          'data-default-fill': textFill,
        });
        text.textContent = label;

        mountTarget.appendChild(circle);
        mountTarget.appendChild(text);
        alphaCircles.push(circle);
        alphaTexts.push(text);
      }
    }

    // Add subtle sustain bar behind long held notes (>= holdCountdownMinBeats)
    let sustainRect: SVGRectElement | undefined;
    if (!slice.isRest && slice.fullNoteDurationBeats >= options.holdCountdownMinBeats - 0.01) {
      const mGeom = renderedMeasures.find((rm) => rm.measureIndex === measureIndex);
      if (mGeom) {
        const mObj = group.measures.find((gm) => gm.index === measureIndex)!;
        const fracDur = slice.durationBeats / Math.max(1, mObj.lengthBeats);
        const estEnd = Math.min(mGeom.noteEndX, centerX + fracDur * (mGeom.noteEndX - mGeom.noteStartX));
        const w = Math.max(24, estEnd - centerX);
        sustainRect = svgEl('rect', {
          x: centerX.toFixed(1),
          y: (centerY - 7).toFixed(1),
          width: w.toFixed(1),
          height: '14',
          rx: '7',
          fill: palette.sustainFill,
          stroke: 'none',
          class: 'sustain-bar',
        });
        bgLayer.appendChild(sustainRect);
      }
    }

    renderedSlices.push({
      sliceId: slice.id,
      measureIndex,
      staff,
      startSec: slice.startSec,
      endSec: slice.endSec,
      centerX,
      centerY,
      isRest: slice.isRest,
      el: svgNode,
      alphaCircles,
      alphaTexts,
      sustainRect,
    });
  }

  // Draw metadata annotations: measure numbers, tempo, markers, multi-bar rests, lyrics
  for (let i = 0; i < staffStaves.length; i++) {
    const item = staffStaves[i]!;
    const m = item.measure;
    const geom = renderedMeasures[i]!;

    if (options.showMeasureNumbers && (i === 0 || m.number % 4 === 1 || m.markerText)) {
      const numText = svgEl('text', {
        x: (item.x + (i === 0 ? 10 : 4)).toFixed(1),
        y: (actualTrebleTopY - 16).toFixed(1),
        fill: palette.muted,
        stroke: 'none',
        'font-family': 'system-ui, sans-serif',
        'font-size': '10',
        'font-weight': '600',
      });
      numText.textContent = String(m.number);
      overlayLayer.appendChild(numText);
    }

    if (m.showTempo) {
      const tText = svgEl('text', {
        x: (item.x + (i === 0 ? 44 : 18)).toFixed(1),
        y: (actualTrebleTopY - 26).toFixed(1),
        fill: palette.ink,
        stroke: 'none',
        'font-family': 'Georgia, "Times New Roman", serif',
        'font-size': '11.5',
        'font-weight': '700',
      });
      tText.textContent = `♩ = ${m.bpm}`;
      overlayLayer.appendChild(tText);
    }

    if (options.showMarkers && m.markerText) {
      const mkX = m.showTempo ? item.x + (i === 0 ? 104 : 74) : item.x + (i === 0 ? 44 : 12);
      const mkText = svgEl('text', {
        x: mkX.toFixed(1),
        y: (actualTrebleTopY - 26).toFixed(1),
        fill: palette.markerText,
        stroke: 'none',
        'font-family': 'Georgia, serif',
        'font-style': 'italic',
        'font-size': '12',
        'font-weight': '700',
      });
      mkText.textContent = m.markerText;
      overlayLayer.appendChild(mkText);
    }

    if (m.isFullRest && m.restGroupTotal && m.restGroupTotal >= 2 && m.restGroupPos) {
      const cx = (geom.noteStartX + geom.noteEndX) / 2;
      const midY = (actualTrebleBotY + actualBassTopY) / 2;
      const pill = svgEl('rect', {
        x: (cx - 28).toFixed(1),
        y: (midY - 9).toFixed(1),
        width: '56',
        height: '18',
        rx: '9',
        fill: palette.restBadgeBg,
        stroke: 'none',
      });
      const label = svgEl('text', {
        x: cx.toFixed(1),
        y: (midY + 0.5).toFixed(1),
        fill: palette.restBadgeText,
        stroke: 'none',
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        'font-family': 'system-ui, sans-serif',
        'font-size': '9.5',
        'font-weight': '700',
      });
      label.textContent = `Rest ${m.restGroupPos}/${m.restGroupTotal}`;
      overlayLayer.appendChild(pill);
      overlayLayer.appendChild(label);
    }

    if (options.showLyrics && m.lyrics.length > 0) {
      for (const ly of m.lyrics) {
        const lx =
          geom.noteStartX +
          (ly.offsetBeats / Math.max(1, m.lengthBeats)) * Math.max(10, geom.noteEndX - geom.noteStartX);
        const lyEl = svgEl('text', {
          x: lx.toFixed(1),
          y: (actualBassBotY + 26).toFixed(1),
          fill: palette.ink,
          stroke: 'none',
          'font-family': 'Georgia, serif',
          'font-size': '11.5',
        });
        lyEl.textContent = ly.text;
        overlayLayer.appendChild(lyEl);
      }
    }
  }

  // Draw crisp publication-grade ottava brackets (8va / 15ma / 8vb / 15mb)
  if (options.ottavaMode !== 'off') {
    drawOttavaBracketsOnSystem({
      spans: score.ottavaSpans,
      group,
      measures: renderedMeasures,
      slices: renderedSlices,
      trebleY: actualTrebleTopY,
      bassBottomY: actualBassBotY,
      color: palette.ottava,
      overlayLayer,
    });
  }

  // Playhead cursor line (behind noteheads so letters inside active notes stay sharp)
  const playheadLine = svgEl('line', {
    x1: '0',
    x2: '0',
    y1: String(actualTrebleTopY - 10),
    y2: String(actualBassBotY + 10),
    stroke: palette.accent,
    'stroke-width': '2.4',
    'stroke-linecap': 'round',
    opacity: '0',
    class: 'score-playhead',
  });
  bgLayer.appendChild(playheadLine);

  svg.appendChild(overlayLayer);
  svg.appendChild(hitLayer);

  return {
    systemIndex: group.systemIndex,
    startMeasureIndex: group.startMeasureIndex,
    endMeasureIndex: group.endMeasureIndex,
    startSec: group.startSec,
    endSec: group.endSec,
    container,
    svg,
    width: safeWidth,
    height: sysHeight,
    measures: renderedMeasures,
    slices: renderedSlices,
    playheadLine,
  };
}

function drawOttavaBracketsOnSystem(args: {
  spans: OttavaSpan[];
  group: MeasureGroup;
  measures: MeasureGeometry[];
  slices: SliceGeometry[];
  trebleY: number;
  bassBottomY: number;
  color: string;
  overlayLayer: SVGGElement;
}) {
  const { spans, group, measures, slices, trebleY, bassBottomY, color, overlayLayer } = args;
  const sysStart = group.startMeasureIndex;
  const sysEnd = group.endMeasureIndex;

  for (const span of spans) {
    if (span.endMeasureIndex < sysStart || span.startMeasureIndex > sysEnd) continue;

    const continuedFromPrev = span.startMeasureIndex < sysStart;
    const continuesToNext = span.endMeasureIndex > sysEnd;
    const isUp = span.writtenShift < 0;

    // Locate x bounds across slices inside this system belonging to this span
    const startGeom = slices.find((s) => s.sliceId === span.startSliceId);
    const endGeom = slices.find((s) => s.sliceId === span.endSliceId);
    const firstBar = measures[0]!;
    const lastBar = measures[measures.length - 1]!;

    const x1 = continuedFromPrev
      ? firstBar.noteStartX - 6
      : (startGeom ? startGeom.centerX - 10 : measures.find((m) => m.measureIndex === span.startMeasureIndex)?.noteStartX ?? firstBar.noteStartX);
    let x2 = continuesToNext
      ? lastBar.noteEndX + 4
      : (endGeom ? endGeom.centerX + 12 : measures.find((m) => m.measureIndex === span.endMeasureIndex)?.noteEndX ?? lastBar.noteEndX);
    if (!continuesToNext && x2 < x1 + 54) {
      x2 = Math.min(lastBar.noteEndX, x1 + 54);
    }

    if (x2 <= x1 + 6) continue;

    // Find extreme Y among slices in this span on this system so bracket clears noteheads cleanly
    let bracketY = isUp ? trebleY - 16 : bassBottomY + 20;
    for (const s of slices) {
      if (s.staff !== span.staff || s.isRest) continue;
      if (s.centerX >= x1 - 4 && s.centerX <= x2 + 4) {
        if (isUp) bracketY = Math.min(bracketY, s.centerY - 24);
        else bracketY = Math.max(bracketY, s.centerY + 24);
      }
    }
    bracketY = isUp ? Math.max(12, bracketY) : bracketY;

    const labelStr = continuedFromPrev ? `(${span.label})` : span.label;
    const labelEl = svgEl('text', {
      x: x1.toFixed(1),
      y: (bracketY + (isUp ? 0.5 : 1.5)).toFixed(1),
      fill: color,
      stroke: 'none',
      'font-family': 'Georgia, "Times New Roman", serif',
      'font-style': 'italic',
      'font-size': '11.5',
      'font-weight': '700',
      'dominant-baseline': 'central',
    });
    labelEl.textContent = labelStr;
    overlayLayer.appendChild(labelEl);

    const textW = continuedFromPrev ? 34 : 24;
    const lineStartX = Math.min(x2, x1 + textW);
    if (x2 > lineStartX + 4) {
      const dashLine = svgEl('line', {
        x1: lineStartX.toFixed(1),
        y1: bracketY.toFixed(1),
        x2: x2.toFixed(1),
        y2: bracketY.toFixed(1),
        stroke: color,
        'stroke-width': '1.3',
        'stroke-dasharray': '4 3',
      });
      overlayLayer.appendChild(dashLine);
    }

    if (!continuesToNext) {
      const hookDir = isUp ? 7 : -7;
      const hook = svgEl('line', {
        x1: x2.toFixed(1),
        y1: bracketY.toFixed(1),
        x2: x2.toFixed(1),
        y2: (bracketY + hookDir).toFixed(1),
        stroke: color,
        'stroke-width': '1.3',
      });
      overlayLayer.appendChild(hook);
    }
  }
}

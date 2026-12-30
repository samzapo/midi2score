import type {
  EnharmonicPreference,
  KeySigEvent,
  MidiChannelInfo,
  ParsedMidi,
  QuantizeGrid,
  RawMidiNote,
  ScoreMeasure,
  ScoreNoteSlice,
  TimeSigEvent,
  VoiceFilterMode,
} from './types';
import {
  detectKeyFromChannel,
  fifthsToVexKey,
  spellMidiPitch,
  transposeKeyFifths,
} from './theory';

export interface QuantizedNoteSpan {
  sourceNoteIds: number[];
  staff: 'treble' | 'bass';
  soundingMidis: number[];
  writtenMidis: number[];
  startBeat: number;
  endBeat: number;
  startSec: number;
  endSec: number;
  startTick: number;
  endTick: number;
  isPercussion: boolean;
}

export function parseTimeSigString(str: string): { numerator: number; denominator: number } | null {
  const m = str.trim().match(/^(\d+)\s*\/\s*(\d+)$/);
  if (!m) return null;
  const num = Number(m[1]);
  const den = Number(m[2]);
  if (num < 1 || num > 16 || ![1, 2, 4, 8, 16].includes(den)) return null;
  return { numerator: num, denominator: den };
}

function activeAtTick<T extends { tick: number }>(list: T[], tick: number): T | undefined {
  let result: T | undefined;
  for (const item of list) {
    if (item.tick <= tick) result = item;
    else break;
  }
  return result;
}

export function buildMeasureSkeleton(
  midi: ParsedMidi,
  channel: MidiChannelInfo,
  opts: {
    timeSigOverride: string;
    keySigOverride: string;
    transposeSemitones: number;
    enharmonicPref: EnharmonicPreference;
    writtenTranspose: number;
  }
): { measures: ScoreMeasure[]; baseKeyFifths: number; baseKeyMinor: boolean } {
  const overrideTs = opts.timeSigOverride !== 'auto' ? parseTimeSigString(opts.timeSigOverride) : null;
  const timeSigs: TimeSigEvent[] = overrideTs
    ? [{ tick: 0, ...overrideTs }]
    : midi.timeSigs.length > 0
      ? midi.timeSigs
      : [{ tick: 0, numerator: 4, denominator: 4 }];

  const detected = detectKeyFromChannel(channel, midi.keySigs);
  let baseKeyFifths = detected.fifths;
  let baseKeyMinor = detected.minor;

  if (opts.keySigOverride !== 'auto') {
    const match = opts.keySigOverride;
    // Map override string
    const table: Record<string, [number, boolean]> = {
      Cb: [-7, false], Gb: [-6, false], Db: [-5, false], Ab: [-4, false],
      Eb: [-3, false], Bb: [-2, false], F: [-1, false], C: [0, false],
      G: [1, false], D: [2, false], A: [3, false], E: [4, false],
      B: [5, false], 'F#': [6, false], 'C#': [7, false],
      Am: [0, true], Em: [1, true], Bm: [2, true], 'F#m': [3, true],
      'C#m': [4, true], 'G#m': [5, true], Dm: [-1, true], Gm: [-2, true],
      Cm: [-3, true], Fm: [-4, true], Bbm: [-5, true], Ebm: [-6, true],
    };
    const found = table[match];
    if (found) {
      baseKeyFifths = found[0];
      baseKeyMinor = found[1];
    }
  } else if (!channel.isPercussion) {
    baseKeyFifths = transposeKeyFifths(baseKeyFifths, opts.writtenTranspose, opts.enharmonicPref);
  }

  const keySigsSource: KeySigEvent[] =
    opts.keySigOverride !== 'auto' || midi.keySigs.length === 0
      ? [{ tick: 0, sf: baseKeyFifths, minor: baseKeyMinor }]
      : midi.keySigs.map((k) => ({
          tick: k.tick,
          sf: channel.isPercussion ? 0 : transposeKeyFifths(k.sf, opts.writtenTranspose, opts.enharmonicPref),
          minor: channel.isPercussion ? false : k.minor,
        }));

  // Total song end tick: cover all notes in entire MIDI (so karaoke accompaniment rests stay aligned!)
  const maxEndTick = Math.max(
    midi.durationTicks,
    channel.notes.reduce((m, n) => Math.max(m, n.endTick), 0),
    midi.ppq * 4
  );

  const measures: ScoreMeasure[] = [];
  let tick = 0;
  let globalBeat = 0;
  let index = 0;
  let prevTsKey = '';
  let prevKeyVex = '';
  let prevBpm = -1;

  while (tick < maxEndTick - 2 && index < 2000) {
    const tsEv = activeAtTick(timeSigs, tick) ?? { numerator: 4, denominator: 4 };
    const ts = { numerator: tsEv.numerator, denominator: tsEv.denominator };
    const lengthBeats = ts.numerator * (4 / ts.denominator);
    let measureTicks = Math.max(1, Math.round(lengthBeats * midi.ppq));

    // If a mid-song meter change occurs inside this bar, clamp cleanly at that tick
    if (!overrideTs) {
      const nextTs = timeSigs.find((t) => t.tick > tick + 10 && t.tick < tick + measureTicks - 10);
      if (nextTs) {
        measureTicks = nextTs.tick - tick;
      }
    }

    const endTick = tick + measureTicks;
    const actualBeats = measureTicks / midi.ppq;
    const ksEv = activeAtTick(keySigsSource, tick) ?? { sf: baseKeyFifths, minor: baseKeyMinor };
    const keySigFifths = channel.isPercussion ? 0 : ksEv.sf;
    const keySigMinor = channel.isPercussion ? false : ksEv.minor;
    const keySigVex = fifthsToVexKey(keySigFifths, keySigMinor);
    const tempoEv = activeAtTick(midi.tempos, tick) ?? { bpm: 120 };
    const bpm = Math.round(tempoEv.bpm);

    const tsKey = `${ts.numerator}/${ts.denominator}`;
    const showTimeSig = index === 0 || tsKey !== prevTsKey;
    const showKeySig = !channel.isPercussion && (index === 0 || keySigVex !== prevKeyVex);
    const showTempo = index === 0 || Math.abs(bpm - prevBpm) >= 2;

    const marker = midi.markers.find((m) => m.tick >= tick - 4 && m.tick < endTick - 4);
    const barLyrics = midi.lyrics
      .filter((l) => l.tick >= tick - 4 && l.tick < endTick - 4)
      .map((l) => ({ offsetBeats: Math.max(0, (l.tick - tick) / midi.ppq), text: l.text }));

    measures.push({
      index,
      number: index + 1,
      startTick: tick,
      endTick,
      startSec: midi.tickToSeconds(tick),
      endSec: midi.tickToSeconds(endTick),
      startBeatGlobal: globalBeat,
      lengthBeats: actualBeats,
      timeSig: ts,
      showTimeSig,
      keySigVex,
      keySigFifths,
      keySigMinor,
      showKeySig,
      bpm,
      showTempo,
      markerText: marker?.text,
      lyrics: barLyrics,
      trebleSlices: [],
      bassSlices: [],
      isFullRest: true,
    });

    prevTsKey = tsKey;
    prevKeyVex = keySigVex;
    prevBpm = bpm;
    tick = endTick;
    globalBeat += actualBeats;
    index++;
  }

  return { measures, baseKeyFifths, baseKeyMinor };
}

export function chooseQuantizeStepBeats(
  notes: RawMidiNote[],
  ppq: number,
  grid: QuantizeGrid
): number {
  if (grid === '4') return 1.0;
  if (grid === '8') return 0.5;
  if (grid === '16') return 0.25;

  // Auto: inspect onset deviations from eighth-note grid
  let sixteenthHits = 0;
  for (const n of notes) {
    const beats = n.startTick / ppq;
    const distEighth = Math.abs(beats * 2 - Math.round(beats * 2));
    const distSixteenth = Math.abs(beats * 4 - Math.round(beats * 4));
    if (distEighth > 0.14 && distSixteenth < 0.12) sixteenthHits++;
  }
  const ratio = notes.length > 0 ? sixteenthHits / notes.length : 0;
  return ratio >= 0.06 ? 0.25 : 0.5;
}

export function applyVoiceFilter(notes: RawMidiNote[], mode: VoiceFilterMode, ppq: number): RawMidiNote[] {
  if (mode === 'full' || notes.length <= 1) return notes;
  const windowTicks = Math.max(12, Math.round(ppq * 0.125)); // 32nd-note window
  const sorted = [...notes].sort((a, b) => a.startTick - b.startTick || b.pitch - a.pitch);
  const kept: RawMidiNote[] = [];

  let i = 0;
  while (i < sorted.length) {
    const start = sorted[i]!.startTick;
    const group: RawMidiNote[] = [];
    while (i < sorted.length && sorted[i]!.startTick - start <= windowTicks) {
      group.push(sorted[i]!);
      i++;
    }
    const chosen =
      mode === 'melody'
        ? group.reduce((a, b) => (b.pitch > a.pitch ? b : a))
        : group.reduce((a, b) => (b.pitch < a.pitch ? b : a));
    kept.push(chosen);
  }

  // Also trim overlapping previous monophonic note so line stays strictly non-overlapping
  for (let k = 0; k < kept.length - 1; k++) {
    const cur = kept[k]!;
    const next = kept[k + 1]!;
    if (cur.endTick > next.startTick) {
      kept[k] = { ...cur, endTick: Math.max(cur.startTick + 1, next.startTick) };
    }
  }
  return kept;
}

const VALID_DURATION_UNITS: Array<{ beats: number; vexDuration: string; dots: number }> = [
  { beats: 4.0, vexDuration: 'w', dots: 0 },
  { beats: 3.0, vexDuration: 'h', dots: 1 },
  { beats: 2.0, vexDuration: 'h', dots: 0 },
  { beats: 1.5, vexDuration: 'q', dots: 1 },
  { beats: 1.0, vexDuration: 'q', dots: 0 },
  { beats: 0.75, vexDuration: '8', dots: 1 },
  { beats: 0.5, vexDuration: '8', dots: 0 },
  { beats: 0.25, vexDuration: '16', dots: 0 },
];

export interface DurationToken {
  beats: number;
  vexDuration: string;
  dots: number;
}

/**
 * Decomposes a duration (in quarter-note beats) starting at `offsetBeats`
 * inside a measure of `lengthBeats` into clean VexFlow tokens respecting beat boundaries.
 */
export function decomposeDuration(
  offsetBeats: number,
  durationBeats: number,
  timeSig: { numerator: number; denominator: number },
  isRest: boolean
): DurationToken[] {
  const EPS = 0.001;
  const tokens: DurationToken[] = [];
  let pos = offsetBeats;
  let rem = durationBeats;

  // For compound meter (6/8, 9/8, 12/8), group by 1.5 beats; for 4/4, break across beat 2 for readability
  const isCompound = timeSig.denominator === 8 && timeSig.numerator % 3 === 0;
  const halfBarBeat = timeSig.numerator === 4 && timeSig.denominator === 4 ? 2.0 : null;

  let guard = 0;
  while (rem > 0.12 && guard++ < 32) {
    // Determine max span allowed before hitting an awkward middle-of-bar split
    let maxSpan = rem;
    if (halfBarBeat !== null && pos < halfBarBeat - EPS && pos + rem > halfBarBeat + EPS) {
      // Allow whole note from beat 0, or half note from beat 0/2, or dotted half from beat 0
      const allowAcross =
        !isRest &&
        ((Math.abs(pos) < EPS && (Math.abs(rem - 4) < 0.05 || Math.abs(rem - 3) < 0.05)) ||
          (Math.abs(pos - 1) < EPS && Math.abs(rem - 2) < 0.05 && false));
      if (!allowAcross) {
        maxSpan = halfBarBeat - pos;
      }
    }

    // For rests in compound meter, prefer dotted quarter rests per dotted-quarter pulse
    if (isRest && isCompound) {
      const nextGroup = Math.ceil((pos + EPS) / 1.5) * 1.5;
      if (nextGroup > pos + EPS && nextGroup - pos < maxSpan - EPS) {
        maxSpan = nextGroup - pos;
      }
    }

    let picked: DurationToken | null = null;
    for (const u of VALID_DURATION_UNITS) {
      // Avoid dotted rests in simple meters unless duration matches neatly on a beat
      if (isRest && u.dots > 0 && !isCompound && Math.abs(u.beats - 1.5) > EPS) continue;
      if (u.beats <= maxSpan + EPS) {
        // Avoid dotted note/rest straddling halfway in 4/4 unless specifically allowed
        if (u.dots > 0 && halfBarBeat !== null && pos < halfBarBeat - EPS && pos + u.beats > halfBarBeat + EPS && Math.abs(u.beats - 3) > EPS) {
          continue;
        }
        picked = { beats: u.beats, vexDuration: u.vexDuration, dots: u.dots };
        break;
      }
    }
    if (!picked) {
      picked = { beats: Math.min(0.25, rem), vexDuration: '16', dots: 0 };
    }
    tokens.push(picked);
    pos += picked.beats;
    rem -= picked.beats;
  }

  return tokens;
}

export function buildMeasureSlices(
  measures: ScoreMeasure[],
  noteSpans: QuantizedNoteSpan[],
  staff: 'treble' | 'bass',
  ppq: number,
  midi: ParsedMidi,
  enharmonicPref: EnharmonicPreference,
  legatoSnap: number,
  isPercussion: boolean
): ScoreNoteSlice[][] {
  const byMeasure: QuantizedNoteSpan[][] = measures.map(() => []);
  const staffSpans = noteSpans
    .filter((s) => s.staff === staff)
    .sort((a, b) => a.startBeat - b.startBeat || (a.writtenMidis[0] ?? 0) - (b.writtenMidis[0] ?? 0));

  // Merge strictly simultaneous notes sharing exact quantized onset into single chord slices
  // (keeping separate durations if vastly different by clamping chord duration to median/longest non-overlapping)
  const grouped: QuantizedNoteSpan[] = [];
  for (const sp of staffSpans) {
    const prev = grouped[grouped.length - 1];
    if (prev && Math.abs(prev.startBeat - sp.startBeat) < 0.001) {
      // Combine into chord
      prev.sourceNoteIds.push(...sp.sourceNoteIds);
      for (let i = 0; i < sp.writtenMidis.length; i++) {
        const w = sp.writtenMidis[i]!;
        if (!prev.writtenMidis.includes(w)) {
          prev.writtenMidis.push(w);
          prev.soundingMidis.push(sp.soundingMidis[i]!);
        }
      }
      prev.endBeat = Math.max(prev.endBeat, sp.endBeat);
      prev.endSec = Math.max(prev.endSec, sp.endSec);
      prev.endTick = Math.max(prev.endTick, sp.endTick);
    } else {
      grouped.push({
        ...sp,
        sourceNoteIds: [...sp.sourceNoteIds],
        soundingMidis: [...sp.soundingMidis],
        writtenMidis: [...sp.writtenMidis],
      });
    }
  }

  // Sort chord notes low -> high for clean VexFlow engraving
  for (const g of grouped) {
    const pairs = g.writtenMidis.map((w, i) => ({ w, s: g.soundingMidis[i] ?? w }));
    pairs.sort((a, b) => a.w - b.w);
    g.writtenMidis = pairs.map((p) => p.w);
    g.soundingMidis = pairs.map((p) => p.s);
  }

  // Trim overlaps for single-voice readability per staff, and optionally snap tiny staccato gaps
  const gapThreshold = Math.max(0, legatoSnap) * 0.65; // up to 0.65 beats
  for (let i = 0; i < grouped.length - 1; i++) {
    const cur = grouped[i]!;
    const next = grouped[i + 1]!;
    const gap = next.startBeat - cur.endBeat;
    if (gap < 0) {
      cur.endBeat = next.startBeat;
      cur.endTick = Math.min(cur.endTick, next.startTick);
      cur.endSec = Math.min(cur.endSec, next.startSec);
    } else if (gap > 0 && gap <= gapThreshold && cur.endBeat < next.startBeat) {
      cur.endBeat = next.startBeat;
      cur.endTick = next.startTick;
      cur.endSec = next.startSec;
    }
  }

  // Assign spans into measures (splitting across barlines!)
  for (const g of grouped) {
    if (g.endBeat - g.startBeat < 0.12) {
      g.endBeat = g.startBeat + 0.25;
    }
    for (let mi = 0; mi < measures.length; mi++) {
      const m = measures[mi]!;
      const mStart = m.startBeatGlobal;
      const mEnd = m.startBeatGlobal + m.lengthBeats;
      if (g.endBeat <= mStart + 0.001) break;
      if (g.startBeat >= mEnd - 0.001) continue;
      byMeasure[mi]!.push(g);
    }
  }

  let sliceSeq = 1;
  return measures.map((m, mi) => {
    const mStart = m.startBeatGlobal;
    const mEnd = m.startBeatGlobal + m.lengthBeats;
    const mLen = m.lengthBeats;
    const items = byMeasure[mi]!;
    const slices: ScoreNoteSlice[] = [];

    const pushRest = (offset: number, dur: number) => {
      if (dur < 0.12) return;
      // Full-measure rest shortcut
      if (Math.abs(offset) < 0.001 && Math.abs(dur - mLen) < 0.001) {
        const startTick = m.startTick;
        const endTick = m.endTick;
        slices.push({
          id: `${staff[0]}-${mi}-${sliceSeq++}`,
          sourceNoteIds: [],
          staff,
          offsetBeats: 0,
          durationBeats: mLen,
          vexDuration: 'w',
          dots: 0,
          isRest: true,
          soundingMidis: [],
          writtenMidis: [],
          pitches: [],
          ottavaShift: 0,
          tieFromPrev: false,
          tieToNext: false,
          startSec: midi.tickToSeconds(startTick),
          endSec: midi.tickToSeconds(endTick),
          startTick,
          endTick,
          fullNoteStartSec: midi.tickToSeconds(startTick),
          fullNoteEndSec: midi.tickToSeconds(endTick),
          fullNoteStartBeats: mStart,
          fullNoteDurationBeats: mLen,
          isTieOrigin: false,
          isPercussion,
        });
        return;
      }

      const tokens = decomposeDuration(offset, dur, m.timeSig, true);
      let cursor = offset;
      for (const tok of tokens) {
        const sTick = m.startTick + Math.round(cursor * ppq);
        const eTick = m.startTick + Math.round((cursor + tok.beats) * ppq);
        slices.push({
          id: `${staff[0]}-${mi}-${sliceSeq++}`,
          sourceNoteIds: [],
          staff,
          offsetBeats: cursor,
          durationBeats: tok.beats,
          vexDuration: tok.vexDuration,
          dots: tok.dots,
          isRest: true,
          soundingMidis: [],
          writtenMidis: [],
          pitches: [],
          ottavaShift: 0,
          tieFromPrev: false,
          tieToNext: false,
          startSec: midi.tickToSeconds(sTick),
          endSec: midi.tickToSeconds(eTick),
          startTick: sTick,
          endTick: eTick,
          fullNoteStartSec: midi.tickToSeconds(sTick),
          fullNoteEndSec: midi.tickToSeconds(eTick),
          fullNoteStartBeats: mStart + cursor,
          fullNoteDurationBeats: tok.beats,
          isTieOrigin: false,
          isPercussion,
        });
        cursor += tok.beats;
      }
    };

    let cursor = 0;
    for (const g of items) {
      const segStartGlobal = Math.max(mStart, g.startBeat);
      const segEndGlobal = Math.min(mEnd, g.endBeat);
      const segOffset = segStartGlobal - mStart;
      const segDur = segEndGlobal - segStartGlobal;
      if (segDur < 0.05) continue;

      if (segOffset > cursor + 0.12) {
        pushRest(cursor, segOffset - cursor);
        cursor = segOffset;
      } else if (segOffset < cursor - 0.01) {
        continue;
      }

      const tokens = decomposeDuration(cursor, segDur, m.timeSig, false);
      const continuedFromPrevBar = g.startBeat < mStart - 0.001;
      const continuesToNextBar = g.endBeat > mEnd + 0.001;

      tokens.forEach((tok, ti) => {
        const sTick = m.startTick + Math.round(cursor * ppq);
        const eTick = m.startTick + Math.round((cursor + tok.beats) * ppq);
        const sSec = midi.tickToSeconds(sTick);
        const eSec = midi.tickToSeconds(eTick);
        const tieFromPrev = ti > 0 || continuedFromPrevBar;
        const tieToNext = ti < tokens.length - 1 || continuesToNextBar;

        const spelled = g.writtenMidis.map((wm) => {
          const sp = spellMidiPitch(wm, m.keySigFifths, enharmonicPref);
          return {
            midi: wm,
            letter: sp.letter,
            accidental: sp.accidental,
            displayAccidental: '' as const,
            octave: sp.octave,
            vexKey: sp.vexKey,
            diatonicStep: sp.diatonicStep,
          };
        });

        slices.push({
          id: `${staff[0]}-${mi}-${sliceSeq++}`,
          sourceNoteIds: [...g.sourceNoteIds],
          staff,
          offsetBeats: cursor,
          durationBeats: tok.beats,
          vexDuration: tok.vexDuration,
          dots: tok.dots,
          isRest: false,
          soundingMidis: [...g.soundingMidis],
          writtenMidis: [...g.writtenMidis],
          pitches: spelled,
          ottavaShift: 0,
          tieFromPrev,
          tieToNext,
          startSec: sSec,
          endSec: eSec,
          startTick: sTick,
          endTick: eTick,
          fullNoteStartSec: g.startSec,
          fullNoteEndSec: g.endSec,
          fullNoteStartBeats: g.startBeat,
          fullNoteDurationBeats: g.endBeat - g.startBeat,
          isTieOrigin: !tieFromPrev,
          isPercussion,
        });
        cursor += tok.beats;
      });
    }

    if (mLen - cursor > 0.12) {
      pushRest(cursor, mLen - cursor);
    }

    return slices;
  });
}

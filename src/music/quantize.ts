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
import { peelSustainedSkyline } from './voiceSplit';

export interface QuantizedNoteSpan {
  sourceNoteIds: number[];
  staff: 'treble' | 'bass';
  soundingMidis: number[];
  writtenMidis: number[];
  /** Exact unquantized start beat from MIDI — prevents merging sequential runs into fake chords */
  rawStartBeat: number;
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
    // Ignore tiny Human Playback rubato dips (e.g. 192 -> 185 -> 192); show real tempo shifts.
    const showTempo = index === 0 || Math.abs(bpm - prevBpm) >= 12;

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
      trebleExtraVoices: [],
      bassExtraVoices: [],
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
  if (grid === '32') return 0.125;
  return chooseStepFromNoteSet(notes, ppq);
}

/**
 * Picks the cleanest grid for a specific slice of notes (e.g. a single measure)
 * using sequential inter-onset intervals so rare 16th/32nd runs aren't crushed to 8ths
 * by a mostly-eighth-note song, while keeping clean bars free of spurious fine rests.
 */
export function chooseMeasureQuantizeStepBeats(
  notes: RawMidiNote[],
  mStartTick: number,
  mEndTick: number,
  ppq: number,
  grid: QuantizeGrid
): number {
  if (grid === '4') return 1.0;
  if (grid === '8') return 0.5;
  if (grid === '16') return 0.25;
  if (grid === '32') return 0.125;
  const inBar = notes.filter((n) => n.startTick >= mStartTick - ppq * 0.08 && n.startTick < mEndTick - ppq * 0.02);
  return chooseStepFromNoteSet(inBar, ppq);
}

function chooseStepFromNoteSet(notes: RawMidiNote[], ppq: number): number {
  if (notes.length < 2) return 0.5;
  const starts = notes.map((n) => n.startTick / ppq).sort((a, b) => a - b);

  // Deduplicate simultaneous/rolled onsets (<= 0.065 beats apart)
  const uniqueOnsets: number[] = [];
  for (const b of starts) {
    if (uniqueOnsets.length === 0 || b - uniqueOnsets[uniqueOnsets.length - 1]! > 0.065) {
      uniqueOnsets.push(b);
    }
  }

  let has32 = false;
  let has16 = false;
  for (let i = 1; i < uniqueOnsets.length; i++) {
    const dt = uniqueOnsets[i]! - uniqueOnsets[i - 1]!;
    if (dt > 0.065 && dt <= 0.19) {
      has32 = true;
      break;
    }
    if (dt > 0.19 && dt <= 0.34) {
      has16 = true;
    }
  }
  if (has32) return 0.125;
  if (has16) return 0.25;

  // Also check off-eighth onset residuals (e.g. a lone sixteenth syncopation or triplet)
  for (const b of uniqueOnsets) {
    const distEighth = Math.abs(b * 2 - Math.round(b * 2));
    if (distEighth > 0.22) {
      return 0.25;
    }
  }
  return 0.5;
}

export function applyVoiceFilter(notes: RawMidiNote[], mode: VoiceFilterMode, ppq: number): RawMidiNote[] {
  if (mode === 'full' || notes.length <= 1) return notes;
  // Use sustained-aware skyline so long held melody/bass notes are NOT cut off by shorter overlapping runs
  const { kept } = peelSustainedSkyline(notes, ppq, mode === 'melody');
  const trimmed = [...kept].sort((a, b) => a.startTick - b.startTick || b.pitch - a.pitch);

  for (let k = 0; k < trimmed.length - 1; k++) {
    const cur = trimmed[k]!;
    const next = trimmed[k + 1]!;
    if (cur.endTick > next.startTick) {
      trimmed[k] = { ...cur, endTick: Math.max(cur.startTick + 1, next.startTick) };
    }
  }
  return trimmed;
}

const VALID_DURATION_UNITS: Array<{ beats: number; vexDuration: string; dots: number }> = [
  { beats: 4.0, vexDuration: 'w', dots: 0 },
  { beats: 3.0, vexDuration: 'h', dots: 1 },
  { beats: 2.0, vexDuration: 'h', dots: 0 },
  { beats: 1.5, vexDuration: 'q', dots: 1 },
  { beats: 1.0, vexDuration: 'q', dots: 0 },
  { beats: 0.75, vexDuration: '8', dots: 1 },
  { beats: 0.5, vexDuration: '8', dots: 0 },
  { beats: 0.375, vexDuration: '16', dots: 1 },
  { beats: 0.25, vexDuration: '16', dots: 0 },
  { beats: 0.125, vexDuration: '32', dots: 0 },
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
  while (rem > 0.06 && guard++ < 48) {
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
      picked = { beats: Math.min(0.125, rem), vexDuration: '32', dots: 0 };
    }
    tokens.push(picked);
    pos += picked.beats;
    rem -= picked.beats;
  }

  return tokens;
}

export interface MeasureVoicePack {
  primary: ScoreNoteSlice[];
  extras: ScoreNoteSlice[][];
}

const MAX_VOICES_PER_STAFF = 3;

function buildVoiceMeasureSlices(
  measures: ScoreMeasure[],
  voiceSpans: QuantizedNoteSpan[],
  staff: 'treble' | 'bass',
  ppq: number,
  midi: ParsedMidi,
  enharmonicPref: EnharmonicPreference,
  legatoSnap: number,
  isPercussion: boolean,
  voiceIdx: number,
  seqRef: { value: number }
): ScoreNoteSlice[][] {
  const spans = [...voiceSpans].sort(
    (a, b) => a.startBeat - b.startBeat || (a.writtenMidis[0] ?? 0) - (b.writtenMidis[0] ?? 0)
  );

  // Within a single non-overlapping voice, gently fill tiny staccato gaps
  const gapThreshold = Math.max(0, legatoSnap) * 0.65;
  for (let i = 0; i < spans.length - 1; i++) {
    const cur = spans[i]!;
    const next = spans[i + 1]!;
    const gap = next.startBeat - cur.endBeat;
    if (gap < 0) {
      cur.endBeat = next.startBeat;
      cur.endTick = Math.min(cur.endTick, next.startTick);
      cur.endSec = Math.min(cur.endSec, next.startSec);
    } else if (gap > 0 && gap <= gapThreshold && cur.endBeat < next.startBeat) {
      cur.endBeat = next.startBeat;
      cur.endTick = next.startTick;
      cur.endSec = next.endSec;
    }
  }

  const byMeasure: QuantizedNoteSpan[][] = measures.map(() => []);
  for (const g of spans) {
    if (g.endBeat - g.startBeat < 0.08) {
      g.endBeat = g.startBeat + 0.125;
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

  return measures.map((m, mi) => {
    const mStart = m.startBeatGlobal;
    const mEnd = m.startBeatGlobal + m.lengthBeats;
    const mLen = m.lengthBeats;
    const items = byMeasure[mi]!;
    if (voiceIdx > 0 && items.length === 0) return [];

    const slices: ScoreNoteSlice[] = [];
    const idPrefix = `${staff[0]}v${voiceIdx}-${mi}`;

    const pushRest = (offset: number, dur: number) => {
      if (dur < 0.08) return;
      if (Math.abs(offset) < 0.001 && Math.abs(dur - mLen) < 0.001) {
        const startTick = m.startTick;
        const endTick = m.endTick;
        slices.push({
          id: `${idPrefix}-${seqRef.value++}`,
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
          id: `${idPrefix}-${seqRef.value++}`,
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

      if (segOffset > cursor + 0.08) {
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
          id: `${idPrefix}-${seqRef.value++}`,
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

    if (mLen - cursor > 0.08) {
      pushRest(cursor, mLen - cursor);
    }

    return slices;
  });
}

/**
 * Separates a staff's notes into up to MAX_VOICES_PER_STAFF non-overlapping voices
 * so long sustained notes overlapping faster arpeggios/runs preserve their full durations
 * instead of getting truncated to sixteenth notes.
 */
export function buildMeasureVoices(
  measures: ScoreMeasure[],
  noteSpans: QuantizedNoteSpan[],
  staff: 'treble' | 'bass',
  ppq: number,
  midi: ParsedMidi,
  enharmonicPref: EnharmonicPreference,
  legatoSnap: number,
  isPercussion: boolean
): MeasureVoicePack[] {
  const staffSpans = noteSpans
    .filter((s) => s.staff === staff)
    .sort(
      (a, b) =>
        a.startBeat - b.startBeat ||
        b.endBeat - b.startBeat - (a.endBeat - a.startBeat) ||
        (b.writtenMidis[0] ?? 0) - (a.writtenMidis[0] ?? 0)
    );

  // Merge strictly simultaneous notes sharing BOTH quantized onset, RAW onset (<= 0.065 beats),
  // AND similar duration (<= 0.25 beat diff). Fast sequential runs never collapse into fake chords!
  const grouped: QuantizedNoteSpan[] = [];
  for (const sp of staffSpans) {
    const match = grouped.find(
      (g) =>
        Math.abs(g.startBeat - sp.startBeat) < 0.001 &&
        Math.abs(g.rawStartBeat - sp.rawStartBeat) <= 0.065 &&
        Math.abs(g.endBeat - sp.endBeat) <= 0.251
    );
    if (match) {
      match.sourceNoteIds.push(...sp.sourceNoteIds);
      for (let i = 0; i < sp.writtenMidis.length; i++) {
        const w = sp.writtenMidis[i]!;
        if (!match.writtenMidis.includes(w)) {
          match.writtenMidis.push(w);
          match.soundingMidis.push(sp.soundingMidis[i]!);
        }
      }
      match.endBeat = Math.max(match.endBeat, sp.endBeat);
      match.endSec = Math.max(match.endSec, sp.endSec);
      match.endTick = Math.max(match.endTick, sp.endTick);
    } else {
      grouped.push({
        ...sp,
        sourceNoteIds: [...sp.sourceNoteIds],
        soundingMidis: [...sp.soundingMidis],
        writtenMidis: [...sp.writtenMidis],
      });
    }
  }

  for (const g of grouped) {
    const pairs = g.writtenMidis.map((w, i) => ({ w, s: g.soundingMidis[i] ?? w }));
    pairs.sort((a, b) => a.w - b.w);
    g.writtenMidis = pairs.map((p) => p.w);
    g.soundingMidis = pairs.map((p) => p.s);
  }

  // Greedy voice packing: longer/higher notes processed first claim Voice 0 (sustained upper line).
  const voiceBuckets: QuantizedNoteSpan[][] = [];
  const voiceEndBeats: number[] = [];

  for (const g of grouped) {
    let chosen = -1;
    for (let v = 0; v < voiceBuckets.length; v++) {
      if (voiceEndBeats[v]! <= g.startBeat + 0.001) {
        chosen = v;
        break;
      }
    }
    if (chosen === -1) {
      if (voiceBuckets.length < MAX_VOICES_PER_STAFF) {
        chosen = voiceBuckets.length;
        voiceBuckets.push([]);
        voiceEndBeats.push(0);
      } else {
        let earliest = 0;
        for (let v = 1; v < voiceBuckets.length; v++) {
          if (voiceEndBeats[v]! < voiceEndBeats[earliest]!) earliest = v;
        }
        chosen = earliest;
      }
    }
    voiceBuckets[chosen]!.push(g);
    voiceEndBeats[chosen] = Math.max(voiceEndBeats[chosen]!, g.endBeat);
  }

  if (voiceBuckets.length === 0) voiceBuckets.push([]);

  const seqRef = { value: 1 };
  const allByMeasure = voiceBuckets.map((bucket, vi) =>
    buildVoiceMeasureSlices(
      measures,
      bucket,
      staff,
      ppq,
      midi,
      enharmonicPref,
      voiceBuckets.length === 1 ? legatoSnap : 0,
      isPercussion,
      vi,
      seqRef
    )
  );

  return measures.map((_, mi) => {
    const nonEmpty = allByMeasure
      .map((arr) => arr[mi]!)
      .filter((slices) => slices.some((s) => !s.isRest));
    if (nonEmpty.length === 0) {
      return { primary: allByMeasure[0]![mi]!, extras: [] };
    }
    // Sort active voices in this measure top-to-bottom by average pitch (higher voice stem-up)
    nonEmpty.sort((a, b) => {
      const avg = (list: ScoreNoteSlice[]) => {
        const ps = list.flatMap((s) => s.writtenMidis);
        return ps.length > 0 ? ps.reduce((x, y) => x + y, 0) / ps.length : 0;
      };
      return avg(b) - avg(a);
    });
    return {
      primary: nonEmpty[0]!,
      extras: nonEmpty.slice(1),
    };
  });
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
  return buildMeasureVoices(
    measures,
    noteSpans,
    staff,
    ppq,
    midi,
    enharmonicPref,
    legatoSnap,
    isPercussion
  ).map((pack) => pack.primary);
}

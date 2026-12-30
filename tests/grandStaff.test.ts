import { describe, expect, it } from 'vitest';
import { parseMidiBuffer } from '../src/midi/parser';
import { createSampleMidiBytes } from '../src/midi/sampleMidi';
import { buildGrandStaffScore, computeMiddleCNormalizationOctaves } from '../src/music/grandStaff';
import { DEFAULT_SCORE_OPTIONS, type RawMidiNote } from '../src/music/types';

function makeNotes(pitches: number[]): RawMidiNote[] {
  return pitches.map((p, i) => ({
    id: i + 1,
    port: 0,
    channel: 0,
    pitch: p,
    velocity: 90,
    startTick: i * 480,
    endTick: (i + 1) * 480,
    startSec: i * 0.5,
    endSec: (i + 1) * 0.5,
    program: 0,
    trackIndex: 0,
  }));
}

describe('grandStaff normalization & ottava engine', () => {
  it('normalizes high piccolo and deep bass melodies toward Middle C (60)', () => {
    expect(computeMiddleCNormalizationOctaves(makeNotes([84, 86, 88, 84]), 0, false)).toBe(-2);
    expect(computeMiddleCNormalizationOctaves(makeNotes([36, 38, 40, 36]), 0, false)).toBe(2);
    expect(computeMiddleCNormalizationOctaves(makeNotes([58, 60, 62, 64]), 0, false)).toBe(0);
    // Percussion never octave-shifts
    expect(computeMiddleCNormalizationOctaves(makeNotes([36, 36, 38]), 0, true)).toBe(0);
  });

  it('produces ottava alta (8va), ottava bassa (8vb), rest countdowns, and hold countdowns on Twilight Harbor', () => {
    const midi = parseMidiBuffer(createSampleMidiBytes(), 'Twilight_Harbor.mid');
    const leadCh = midi.channels[0]!;
    const score = buildGrandStaffScore(midi, leadCh, { ...DEFAULT_SCORE_OPTIONS, selectedChannelKey: leadCh.key });

    expect(score.measures.length).toBeGreaterThanOrEqual(20);
    expect(score.ottavaSpans.some((o) => o.label === '8va')).toBe(true);
    expect(score.ottavaSpans.some((o) => o.label === '8vb')).toBe(true);
    // Lead starts with a 2-bar (8-beat) rest and has another 2-bar rest at mm. 11-12
    expect(score.restSpans.length).toBeGreaterThanOrEqual(2);
    // Lead has 4-beat & 3-beat sustained notes
    expect(score.heldNoteSpans.length).toBeGreaterThanOrEqual(2);
    // Multi-bar rest markers populated
    expect(score.measures[0]!.isFullRest).toBe(true);
    expect(score.measures[0]!.restGroupTotal).toBe(2);
  });

  it('respects time signature override and ottava off', () => {
    const midi = parseMidiBuffer(createSampleMidiBytes(), 'Twilight_Harbor.mid');
    const leadCh = midi.channels[0]!;
    const score = buildGrandStaffScore(midi, leadCh, {
      ...DEFAULT_SCORE_OPTIONS,
      selectedChannelKey: leadCh.key,
      timeSigOverride: '3/4',
      ottavaMode: 'off',
    });
    expect(score.measures.every((m) => m.timeSig.numerator === 3 && m.timeSig.denominator === 4)).toBe(true);
    expect(score.ottavaSpans.length).toBe(0);
  });

  it('preserves long held high notes in a separate voice instead of truncating them to overlapping 16ths', () => {
    const ppq = 480;
    const heldNote: RawMidiNote = {
      id: 1, port: 0, channel: 0, pitch: 79, velocity: 90,
      startTick: 0, endTick: 8 * ppq, startSec: 0, endSec: 4.0,
      program: 0, trackIndex: 0,
    };
    const fastRun: RawMidiNote[] = Array.from({ length: 16 }, (_, i) => ({
      id: i + 2, port: 0, channel: 0, pitch: 62 + (i % 6), velocity: 72,
      startTick: (i + 1) * (ppq / 4), endTick: (i + 2) * (ppq / 4),
      startSec: ((i + 1) * 0.125), endSec: ((i + 2) * 0.125),
      program: 0, trackIndex: 0,
    }));
    const all = [heldNote, ...fastRun];
    const midi = {
      title: 'Overlap Test', fileName: 'overlap.mid', format: 1, ppq,
      durationTicks: 8 * ppq, durationSec: 4.0,
      tempos: [{ tick: 0, microsecondsPerQuarter: 500000, bpm: 120, startSec: 0 }],
      timeSigs: [{ tick: 0, numerator: 4, denominator: 4 }],
      keySigs: [{ tick: 0, sf: 0, minor: false }],
      markers: [], lyrics: [],
      channels: [{
        key: '0:0', port: 0, channel: 0, isPercussion: false, name: 'Ch 1: Piano',
        trackNames: ['Piano'], program: 0, instrumentName: 'Acoustic Grand Piano',
        noteCount: all.length, minPitch: 62, maxPitch: 79, initialVolume: 100, initialPan: 64,
        notes: all, programChanges: [],
      }],
      hasMultiplePorts: false,
      tickToSeconds: (t: number) => (t / ppq) * 0.5,
      secondsToTick: (s: number) => s * 2 * ppq,
    };
    const score = buildGrandStaffScore(midi, midi.channels[0]!, {
      ...DEFAULT_SCORE_OPTIONS,
      selectedChannelKey: '0:0',
      normalizeToMiddleC: false,
      ottavaMode: 'off',
    });

    const m0Upper = score.measures[0]!.trebleSlices.filter((s) => !s.isRest);
    expect(m0Upper[0]!.vexDuration).toBe('w');
    expect(m0Upper[0]!.fullNoteDurationBeats).toBeCloseTo(8, 2);
    expect(m0Upper[0]!.tieToNext).toBe(true);
    expect(score.measures[0]!.trebleExtraVoices.length).toBeGreaterThanOrEqual(1);
    expect(score.measures[0]!.trebleExtraVoices[0]!.filter((s) => !s.isRest).length).toBeGreaterThanOrEqual(8);

    const m1Upper = score.measures[1]!.trebleSlices.filter((s) => !s.isRest);
    expect(m1Upper[0]!.vexDuration).toBe('w');
    expect(m1Upper[0]!.tieFromPrev).toBe(true);

    expect(score.heldNoteSpans.some((h) => h.durationBeats >= 7.9)).toBe(true);
  });
});

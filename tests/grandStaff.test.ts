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
});

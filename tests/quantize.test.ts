import { describe, expect, it } from 'vitest';
import { applyVoiceFilter, decomposeDuration } from '../src/music/quantize';
import type { RawMidiNote } from '../src/music/types';

describe('quantize helpers', () => {
  it('decomposes durations cleanly across the middle of a 4/4 measure', () => {
    // Starting on beat 1 (offset 1), a 2-beat note splits cleanly as q + q across beat 2!
    const toks = decomposeDuration(1, 2, { numerator: 4, denominator: 4 }, false);
    expect(toks.map((t) => t.beats)).toEqual([1, 1]);
    expect(toks.map((t) => t.vexDuration)).toEqual(['q', 'q']);

    // Starting on beat 0, a 4-beat whole note stays whole
    const whole = decomposeDuration(0, 4, { numerator: 4, denominator: 4 }, false);
    expect(whole).toEqual([{ beats: 4, vexDuration: 'w', dots: 0 }]);

    // Starting on beat 0, a 2.5-beat note splits as h + 8
    const split = decomposeDuration(0, 2.5, { numerator: 4, denominator: 4 }, false);
    expect(split.map((t) => t.beats)).toEqual([2, 0.5]);
  });

  it('groups compound meter (6/8) rests on dotted-quarter boundaries', () => {
    const toks = decomposeDuration(0, 3, { numerator: 6, denominator: 8 }, true);
    expect(toks.every((t) => t.beats === 1.5 && t.vexDuration === 'q' && t.dots === 1)).toBe(true);
  });

  it('filters polyphonic chords to top melody or lowest bass line', () => {
    const chord: RawMidiNote[] = [
      { id: 1, port: 0, channel: 0, pitch: 48, velocity: 80, startTick: 0, endTick: 480, startSec: 0, endSec: 0.5, program: 0, trackIndex: 0 },
      { id: 2, port: 0, channel: 0, pitch: 60, velocity: 80, startTick: 10, endTick: 480, startSec: 0.01, endSec: 0.5, program: 0, trackIndex: 0 },
      { id: 3, port: 0, channel: 0, pitch: 72, velocity: 95, startTick: 5, endTick: 480, startSec: 0.005, endSec: 0.5, program: 0, trackIndex: 0 },
    ];
    expect(applyVoiceFilter(chord, 'melody', 480).map((n) => n.pitch)).toEqual([72]);
    expect(applyVoiceFilter(chord, 'bass', 480).map((n) => n.pitch)).toEqual([48]);
    expect(applyVoiceFilter(chord, 'full', 480).length).toBe(3);
  });
});

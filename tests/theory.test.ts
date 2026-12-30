import { describe, expect, it } from 'vitest';
import {
  MeasureAccidentalTracker,
  detectKeyFromChannel,
  formatNoteLetterText,
  spellMidiPitch,
  transposeKeyFifths,
} from '../src/music/theory';
import type { MidiChannelInfo } from '../src/music/types';

describe('music theory helpers', () => {
  it('transposes key signatures cleanly around the circle of fifths', () => {
    expect(transposeKeyFifths(0, 2)).toBe(2); // C -> D (2#)
    expect(transposeKeyFifths(0, -3)).toBe(3); // C -> A (3#)
    expect(transposeKeyFifths(0, 9)).toBe(3); // C -> A (3#)
    expect(transposeKeyFifths(0, -1)).toBe(5); // C - 1 st = B major (5#)
    expect(transposeKeyFifths(0, 1, 'flat')).toBe(-5); // C + 1 = Db (5b)
    expect(transposeKeyFifths(0, 1, 'sharp')).toBe(7); // C + 1 = C# (7#)
    expect(transposeKeyFifths(3, -3, 'sharp')).toBe(6); // A - 3 st = F# (6#)
    expect(transposeKeyFifths(3, -3, 'flat')).toBe(-6); // A - 3 st = Gb (6b)
  });

  it('spells pitches respecting active key signature and enharmonic pref', () => {
    // In G major (1#), MIDI 66 is F#4
    expect(spellMidiPitch(66, 1)).toMatchObject({ letter: 'F', accidental: '#', octave: 4, vexKey: 'f#/4' });
    // In F major (1b), MIDI 70 is Bb4
    expect(spellMidiPitch(70, -1)).toMatchObject({ letter: 'B', accidental: 'b', octave: 4, vexKey: 'bb/4' });
    // Chromatic Bb/A# in C major respects pref
    expect(spellMidiPitch(70, 0, 'flat').letter).toBe('B');
    expect(spellMidiPitch(70, 0, 'sharp').letter).toBe('A');
  });

  it('tracks measure-local accidentals including natural cancellations', () => {
    const tracker = new MeasureAccidentalTracker(1); // G major (F#)
    expect(tracker.resolve('F', '#', 4)).toBe(''); // in key sig
    expect(tracker.resolve('F', '', 4)).toBe('n'); // cancel F# -> F natural
    expect(tracker.resolve('F', '', 4)).toBe(''); // already natural in bar
    expect(tracker.resolve('F', '#', 4)).toBe('#'); // restore F#
  });

  it('detects C major / A minor or D major via Krumhansl-Schmuckler when MIDI lacks key meta', () => {
    const pitches = [62, 66, 69, 74, 62, 66, 69, 71, 64, 67, 69, 73, 62];
    const ch: MidiChannelInfo = {
      key: '0:0', port: 0, channel: 0, isPercussion: false, name: 'Test',
      trackNames: [], program: 0, instrumentName: 'Piano',
      noteCount: pitches.length, minPitch: 62, maxPitch: 74,
      initialVolume: 100, initialPan: 64, programChanges: [],
      notes: pitches.map((p, i) => ({
        id: i + 1, port: 0, channel: 0, pitch: p, velocity: 90,
        startTick: i * 480, endTick: (i + 1) * 480, startSec: i * 0.5, endSec: (i + 1) * 0.5,
        program: 0, trackIndex: 0,
      })),
    };
    const det = detectKeyFromChannel(ch, []);
    expect(det.fifths).toBe(2); // D major (2 sharps)
    expect(det.minor).toBe(false);
  });

  it('formats note letter styles accurately', () => {
    const pitch = { midi: 66, letter: 'F' as const, accidental: '#' as const, displayAccidental: '#' as const, octave: 4, vexKey: 'f#/4', diatonicStep: 31 };
    expect(formatNoteLetterText(pitch, 'off')).toBe('');
    expect(formatNoteLetterText(pitch, 'letter')).toBe('F');
    expect(formatNoteLetterText(pitch, 'letterAcc')).toBe('♯F');
    expect(formatNoteLetterText(pitch, 'letterOct')).toBe('F♯4');
    expect(formatNoteLetterText(pitch, 'solfege')).toBe('Fa♯');
  });
});

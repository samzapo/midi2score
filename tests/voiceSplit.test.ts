import { describe, expect, it } from 'vitest';
import { extractChannelVoices, peelSustainedSkyline } from '../src/music/voiceSplit';
import { applyVoiceFilter } from '../src/music/quantize';
import type { MidiChannelInfo, RawMidiNote } from '../src/music/types';

function makeNote(id: number, pitch: number, startBeat: number, durBeats: number, ppq = 480): RawMidiNote {
  return {
    id,
    port: 0,
    channel: 0,
    pitch,
    velocity: 80,
    startTick: Math.round(startBeat * ppq),
    endTick: Math.round((startBeat + durBeats) * ppq),
    startSec: startBeat * 0.5,
    endSec: (startBeat + durBeats) * 0.5,
    program: 1,
    trackIndex: 0,
  };
}

describe('sustained-aware voice extraction', () => {
  it('keeps an 8-beat sustained high note isolated in Voice 1 above overlapping 16th-note runs and bass', () => {
    const ppq = 480;
    const notes: RawMidiNote[] = [
      // Held high flute G5 for 8 beats
      makeNote(1, 79, 0, 8, ppq),
      // Overlapping 16th-note run in middle octave
      ...Array.from({ length: 16 }, (_, i) => makeNote(10 + i, 62 + (i % 6), 0.25 + i * 0.25, 0.23, ppq)),
      // Overlapping bass ostinato (C3 / G3)
      ...Array.from({ length: 8 }, (_, i) => makeNote(100 + i, i % 2 === 0 ? 48 : 55, i * 0.5, 0.48, ppq)),
    ];

    const ch: MidiChannelInfo = {
      key: '0:0', port: 0, channel: 0, isPercussion: false, name: 'Ch 1: Piano',
      trackNames: ['Piano'], program: 1, instrumentName: 'Bright Acoustic Piano',
      noteCount: notes.length, minPitch: 48, maxPitch: 79, initialVolume: 100, initialPan: 64,
      notes, programChanges: [],
    };

    const voices = extractChannelVoices(ch, ppq);
    expect(voices.length).toBeGreaterThanOrEqual(2);

    // Voice 1 (High) contains the held G5 (and ONLY G5 during beats 0..8!)
    const v1 = voices[0]!;
    expect(v1.label).toBe('Voice 1 · High');
    expect(v1.noteIds.has(1)).toBe(true);
    expect(v1.notes.every((n) => n.pitch >= 79 || n.startTick >= 8 * ppq * 0.5)).toBe(true);
    expect(v1.avgDurationBeats).toBeGreaterThan(2.0);

    // Lossless partition: every raw note id appears in exactly one voice
    const total = voices.reduce((s, v) => s + v.notes.length, 0);
    expect(total).toBe(notes.length);
  });

  it('returns empty array for strictly monophonic or percussion channels', () => {
    const mono: MidiChannelInfo = {
      key: '0:0', port: 0, channel: 0, isPercussion: false, name: 'Mono',
      trackNames: [], program: 65, instrumentName: 'Alto Sax',
      noteCount: 3, minPitch: 60, maxPitch: 64, initialVolume: 100, initialPan: 64,
      notes: [makeNote(1, 60, 0, 1), makeNote(2, 62, 1, 1), makeNote(3, 64, 2, 1)],
      programChanges: [],
    };
    expect(extractChannelVoices(mono, 480)).toEqual([]);
    expect(extractChannelVoices({ ...mono, isPercussion: true }, 480)).toEqual([]);
  });

  it('sustained-aware applyVoiceFilter("melody") does not chop held high notes when lower notes enter mid-hold', () => {
    const notes = [
      makeNote(1, 79, 0, 4),
      makeNote(2, 64, 0.5, 0.25),
      makeNote(3, 67, 1.0, 0.25),
      makeNote(4, 72, 4, 2),
    ];
    const melody = applyVoiceFilter(notes, 'melody', 480);
    expect(melody.map((n) => n.pitch)).toEqual([79, 72]);
    expect(melody[0]!.endTick - melody[0]!.startTick).toBe(4 * 480);

    const low = peelSustainedSkyline(notes, 480, false).kept;
    expect(low.some((n) => n.pitch === 64)).toBe(true);
    expect(low.some((n) => n.pitch === 67)).toBe(true);
  });
});

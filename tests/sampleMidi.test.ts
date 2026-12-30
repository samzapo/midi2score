import { describe, expect, it } from 'vitest';
import { parseMidiBuffer } from '../src/midi/parser';
import { createSampleMidiBytes } from '../src/midi/sampleMidi';
import { exportMidiBytes } from '../src/midi/writer';

describe('sample MIDI & exporter round-trip', () => {
  it('builds a valid 4-channel sample MIDI with meter and key changes', () => {
    const bytes = createSampleMidiBytes();
    const midi = parseMidiBuffer(bytes, 'Twilight_Harbor.mid');
    expect(midi.channels.length).toBe(4);
    expect(midi.timeSigs.map((t) => `${t.numerator}/${t.denominator}`)).toEqual(['4/4', '3/4', '4/4']);
    expect(midi.markers.length).toBeGreaterThanOrEqual(5);
    expect(midi.channels.some((c) => c.isPercussion)).toBe(true);
  });

  it('round-trips exported transposed MIDI while leaving drums untouched', () => {
    const orig = parseMidiBuffer(createSampleMidiBytes(), 'Twilight_Harbor.mid');
    const exported = exportMidiBytes(orig, { transposeSemitones: 2, tempoScale: 0.5 });
    const reParsed = parseMidiBuffer(exported, 'exported.mid');

    expect(reParsed.channels.length).toBe(orig.channels.length);
    // Melodic Ch 0 shifted up 2 semitones
    expect(reParsed.channels[0]!.notes[0]!.pitch).toBe(orig.channels[0]!.notes[0]!.pitch + 2);
    // Percussion Ch 9 unchanged
    const origDrum = orig.channels.find((c) => c.isPercussion)!;
    const newDrum = reParsed.channels.find((c) => c.isPercussion)!;
    expect(newDrum.notes[0]!.pitch).toBe(origDrum.notes[0]!.pitch);
    // Tempo halved
    expect(reParsed.tempos[0]!.bpm).toBeCloseTo(orig.tempos[0]!.bpm * 0.5, 0);
  });
});

import { describe, expect, it } from 'vitest';
import { parseMidiBuffer } from '../src/midi/parser';

function buildSmf(format: number, ppq: number, tracks: number[][]): Uint8Array {
  const u16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
  const u32 = (n: number) => [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
  const chunks = tracks.map((t) => [0x4d, 0x54, 0x72, 0x6b, ...u32(t.length), ...t]);
  const header = [0x4d, 0x54, 0x68, 0x64, ...u32(6), ...u16(format), ...u16(tracks.length), ...u16(ppq)];
  const all = [...header, ...chunks.flat()];
  return new Uint8Array(all);
}

describe('parseMidiBuffer', () => {
  it('throws on invalid header', () => {
    expect(() => parseMidiBuffer(new Uint8Array([1, 2, 3, 4]))).toThrow(/MThd/);
  });

  it('splits Format 0 multi-channel data into separate channel scores', () => {
    const track = [
      // Ch 0 program 65 (Alto Sax), Ch 1 program 33 (Fingered Bass), Ch 9 drum
      0x00, 0xc0, 65,
      0x00, 0xc1, 33,
      // Note on Ch 0 C5 (72), running status on second note E5 (76)
      0x00, 0x90, 72, 100,
      0x00, 76, 95,
      // Ch 1 note on C3 (48)
      0x00, 0x91, 48, 90,
      // Ch 9 kick (36)
      0x00, 0x99, 36, 110,
      // End all at delta 480 (1 beat)
      0x83, 0x60, 0x80, 72, 0,
      0x00, 0x90, 76, 0, // vel=0 acts as note off!
      0x00, 0x81, 48, 0,
      0x00, 0x89, 36, 0,
      0x00, 0xff, 0x2f, 0x00,
    ];
    const midi = parseMidiBuffer(buildSmf(0, 480, [track]), 'format0.mid');
    expect(midi.format).toBe(0);
    expect(midi.channels.length).toBe(3);
    expect(midi.channels[0]!.channel).toBe(0);
    expect(midi.channels[0]!.instrumentName).toBe('Alto Sax');
    expect(midi.channels[0]!.noteCount).toBe(2);
    expect(midi.channels[1]!.channel).toBe(1);
    expect(midi.channels[1]!.instrumentName).toBe('Electric Bass (finger)');
    expect(midi.channels[2]!.isPercussion).toBe(true);
  });

  it('parses all 16 MIDI channels cleanly', () => {
    const body: number[] = [];
    for (let ch = 0; ch < 16; ch++) {
      body.push(0x00, 0x90 | ch, 48 + ch, 80);
    }
    for (let ch = 0; ch < 16; ch++) {
      body.push(ch === 0 ? 0x83 : 0x00);
      if (ch === 0) body.push(0x60);
      body.push(0x80 | ch, 48 + ch, 0);
    }
    body.push(0x00, 0xff, 0x2f, 0x00);
    const midi = parseMidiBuffer(buildSmf(0, 480, [body]), 'all16.mid');
    expect(midi.channels.length).toBe(16);
    expect(midi.channels.filter((c) => c.isPercussion).length).toBe(1);
  });

  it('computes accurate timing across tempo changes, meter changes, and key signatures', () => {
    const metaTrack = [
      // tick 0: 120 BPM (500000 us/q), 4/4, G major (1 sharp)
      0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20,
      0x00, 0xff, 0x58, 0x04, 4, 2, 24, 8,
      0x00, 0xff, 0x59, 0x02, 1, 0,
      // tick 480*4 = 1920 (0x8f 0x00): 60 BPM (1000000 us/q), 3/4
      0x8f, 0x00, 0xff, 0x51, 0x03, 0x0f, 0x42, 0x40,
      0x00, 0xff, 0x58, 0x04, 3, 2, 24, 8,
      0x00, 0xff, 0x2f, 0x00,
    ];
    const noteTrack = [
      0x00, 0xff, 0x03, 0x04, 0x4c, 0x65, 0x61, 0x64, // "Lead"
      0x00, 0x90, 67, 100,
      0x8f, 0x00, 0x80, 67, 0, // 4 beats at 120 BPM = 2.0s
      0x00, 0x90, 69, 100,
      0x8f, 0x00, 0x80, 69, 0, // 4 beats at 60 BPM = 4.0s
      0x00, 0xff, 0x2f, 0x00,
    ];
    const midi = parseMidiBuffer(buildSmf(1, 480, [metaTrack, noteTrack]), 'tempos.mid');
    expect(midi.tempos.length).toBe(2);
    expect(midi.timeSigs.length).toBe(2);
    expect(midi.timeSigs[1]).toEqual({ tick: 1920, numerator: 3, denominator: 4 });
    expect(midi.keySigs[0]).toEqual({ tick: 0, sf: 1, minor: false });
    const n0 = midi.channels[0]!.notes[0]!;
    const n1 = midi.channels[0]!.notes[1]!;
    expect(n0.startSec).toBeCloseTo(0, 3);
    expect(n0.endSec).toBeCloseTo(2.0, 3);
    expect(n1.startSec).toBeCloseTo(2.0, 3);
    expect(n1.endSec).toBeCloseTo(6.0, 3);
  });

  it('closes unclosed dangling notes cleanly at end of track', () => {
    const track = [
      0x00, 0x90, 60, 100,
      0x87, 0x40, 0xff, 0x2f, 0x00, // 960 ticks later, EOT without note-off
    ];
    const midi = parseMidiBuffer(buildSmf(0, 480, [track]), 'dangling.mid');
    expect(midi.channels[0]!.notes.length).toBe(1);
    expect(midi.channels[0]!.notes[0]!.endTick).toBe(960);
  });
});

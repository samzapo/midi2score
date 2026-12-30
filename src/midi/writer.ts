import type { ParsedMidi } from '../music/types';

function vlq(n: number): number[] {
  const safe = Math.max(0, Math.round(n));
  const out = [safe & 0x7f];
  let rem = safe >> 7;
  while (rem > 0) {
    out.unshift((rem & 0x7f) | 0x80);
    rem >>= 7;
  }
  return out;
}

function u16(n: number): number[] {
  return [(n >> 8) & 0xff, n & 0xff];
}

function u24(n: number): number[] {
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function u32(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function ascii(s: string): number[] {
  return Array.from(s, (c) => c.charCodeAt(0) & 0x7f);
}

interface MidiEvent {
  tick: number;
  prio: number;
  bytes: number[];
}

function encodeTrack(events: MidiEvent[]): number[] {
  const sorted = [...events].sort((a, b) => a.tick - b.tick || a.prio - b.prio);
  const body: number[] = [];
  let prev = 0;
  for (const ev of sorted) {
    body.push(...vlq(ev.tick - prev), ...ev.bytes);
    prev = ev.tick;
  }
  body.push(0x00, 0xff, 0x2f, 0x00);
  return [...ascii('MTrk'), ...u32(body.length), ...body];
}

export interface ExportMidiOptions {
  /** Semitone shift applied to non-percussion notes */
  transposeSemitones: number;
  /** Optional tempo multiplier (1.0 = original) */
  tempoScale: number;
  /** Optional channel keys to include (defaults to all) */
  includeChannelKeys?: Set<string>;
}

export function exportMidiBytes(midi: ParsedMidi, opts: ExportMidiOptions): Uint8Array {
  const metaEvents: MidiEvent[] = [];

  for (const t of midi.tempos) {
    const scaledUs = Math.max(10000, Math.min(0xffffff, Math.round(t.microsecondsPerQuarter / Math.max(0.25, opts.tempoScale))));
    metaEvents.push({ tick: t.tick, prio: 0, bytes: [0xff, 0x51, 0x03, ...u24(scaledUs)] });
  }
  for (const ts of midi.timeSigs) {
    const dd = Math.round(Math.log2(Math.max(1, ts.denominator)));
    metaEvents.push({ tick: ts.tick, prio: 1, bytes: [0xff, 0x58, 0x04, ts.numerator & 0xff, dd & 0xff, 24, 8] });
  }
  for (const ks of midi.keySigs) {
    const sfByte = ks.sf < 0 ? 256 + ks.sf : ks.sf;
    metaEvents.push({ tick: ks.tick, prio: 1, bytes: [0xff, 0x59, 0x02, sfByte & 0xff, ks.minor ? 1 : 0] });
  }
  for (const m of midi.markers) {
    const bytes = Array.from(new TextEncoder().encode(m.text));
    metaEvents.push({ tick: m.tick, prio: 2, bytes: [0xff, 0x06, ...vlq(bytes.length), ...bytes] });
  }

  const tracks: number[][] = [encodeTrack(metaEvents)];

  for (const ch of midi.channels) {
    if (opts.includeChannelKeys && !opts.includeChannelKeys.has(ch.key)) continue;
    const evs: MidiEvent[] = [];
    const nameBytes = Array.from(new TextEncoder().encode(ch.trackNames[0] ?? ch.instrumentName));
    evs.push({ tick: 0, prio: 0, bytes: [0xff, 0x03, ...vlq(nameBytes.length), ...nameBytes] });
    evs.push({ tick: 0, prio: 1, bytes: [0xc0 | ch.channel, ch.program & 0x7f] });
    evs.push({ tick: 0, prio: 1, bytes: [0xb0 | ch.channel, 7, ch.initialVolume & 0x7f] });
    evs.push({ tick: 0, prio: 1, bytes: [0xb0 | ch.channel, 10, ch.initialPan & 0x7f] });

    for (const n of ch.notes) {
      const pitch = ch.isPercussion
        ? n.pitch
        : Math.max(0, Math.min(127, n.pitch + opts.transposeSemitones));
      evs.push({ tick: n.startTick, prio: 5, bytes: [0x90 | ch.channel, pitch, n.velocity & 0x7f] });
      evs.push({ tick: n.endTick, prio: 4, bytes: [0x80 | ch.channel, pitch, 0] });
    }
    tracks.push(encodeTrack(evs));
  }

  const header = [...ascii('MThd'), ...u32(6), ...u16(1), ...u16(tracks.length), ...u16(midi.ppq)];
  const total = header.length + tracks.reduce((s, t) => s + t.length, 0);
  const out = new Uint8Array(total);
  let p = 0;
  for (const chunk of [header, ...tracks]) {
    out.set(chunk, p);
    p += chunk.length;
  }
  return out;
}

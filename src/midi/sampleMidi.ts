/**
 * Generates an original 4-channel Standard MIDI File ("Twilight Harbor") in memory
 * showcasing grand-staff range, ottava alta (8va) and ottava bassa (8vb) passages,
 * a 2-measure lead rest for countdown practice, a 4-beat sustained climax note,
 * multi-channel karaoke accompaniment (Melody, Electric Piano, Bass, Drums),
 * and a 4/4 -> 3/4 -> 4/4 meter change with key signature shift.
 */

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

interface Ev {
  tick: number;
  prio: number;
  bytes: number[];
}

function buildTrack(events: Ev[]): number[] {
  events.sort((a, b) => a.tick - b.tick || a.prio - b.prio);
  const body: number[] = [];
  let prev = 0;
  for (const e of events) {
    body.push(...vlq(e.tick - prev), ...e.bytes);
    prev = e.tick;
  }
  body.push(0x00, 0xff, 0x2f, 0x00);
  return [...ascii('MTrk'), ...u32(body.length), ...body];
}

function addNote(evs: Ev[], ch: number, pitch: number, startBeat: number, durBeats: number, vel: number, ppq: number) {
  const st = Math.round(startBeat * ppq);
  const en = Math.round((startBeat + durBeats) * ppq) - 10;
  evs.push({ tick: st, prio: 5, bytes: [0x90 | ch, pitch, vel] });
  evs.push({ tick: Math.max(st + 20, en), prio: 4, bytes: [0x80 | ch, pitch, 0] });
}

function metaText(tick: number, type: number, text: string): Ev {
  const b = Array.from(new TextEncoder().encode(text));
  return { tick, prio: 1, bytes: [0xff, type, ...vlq(b.length), ...b] };
}

export function createSampleMidiBytes(): Uint8Array {
  const ppq = 480;

  // Section layout in quarter-note beats:
  // mm. 1-2:  Intro (4/4, C maj, 112 BPM)       -> beats 0..8   (Lead rests 2 full bars -> countdown!)
  // mm. 3-6:  Theme A (4/4, C maj)               -> beats 8..24
  // mm. 7-10: High Soar 8va (4/4, C maj)         -> beats 24..40 (reaches C6-E6-G6)
  // mm. 11-12: Rest Interlude (4/4, C maj)       -> beats 40..48 (2 bars rest -> countdown!)
  // mm. 13-16: Harbor Waltz (3/4, A minor, 100)  -> beats 48..60 (3 beats/bar, drops low into bass)
  // mm. 17-20: Deep Echo 8vb (3/4, A minor)      -> beats 60..72 (drops to C2-G2)
  // mm. 21-24: Finale (4/4, C maj, 116 BPM)      -> beats 72..88 (held 4-beat notes + soaring close)

  const meta: Ev[] = [
    metaText(0, 0x03, 'Twilight Harbor'),
    { tick: 0, prio: 0, bytes: [0xff, 0x51, 0x03, ...u24(Math.round(60_000_000 / 112))] },
    { tick: 0, prio: 1, bytes: [0xff, 0x58, 0x04, 4, 2, 24, 8] }, // 4/4
    { tick: 0, prio: 1, bytes: [0xff, 0x59, 0x02, 0, 0] }, // C major
    metaText(0, 0x06, 'Intro'),
    metaText(8 * ppq, 0x06, 'Theme A'),
    metaText(24 * ppq, 0x06, 'High Soar'),
    metaText(40 * ppq, 0x06, 'Interlude'),
    { tick: 48 * ppq, prio: 0, bytes: [0xff, 0x51, 0x03, ...u24(Math.round(60_000_000 / 100))] },
    { tick: 48 * ppq, prio: 1, bytes: [0xff, 0x58, 0x04, 3, 2, 24, 8] }, // 3/4
    { tick: 48 * ppq, prio: 1, bytes: [0xff, 0x59, 0x02, 0, 1] }, // A minor
    metaText(48 * ppq, 0x06, 'Harbor Waltz'),
    metaText(60 * ppq, 0x06, 'Deep Echo'),
    { tick: 72 * ppq, prio: 0, bytes: [0xff, 0x51, 0x03, ...u24(Math.round(60_000_000 / 116))] },
    { tick: 72 * ppq, prio: 1, bytes: [0xff, 0x58, 0x04, 4, 2, 24, 8] }, // 4/4
    { tick: 72 * ppq, prio: 1, bytes: [0xff, 0x59, 0x02, 0, 0] }, // C major
    metaText(72 * ppq, 0x06, 'Finale'),
  ];

  // Channel 0: Lead Alto Sax Melody
  const lead: Ev[] = [
    metaText(0, 0x03, 'Alto Sax Lead'),
    { tick: 0, prio: 1, bytes: [0xc0, 65] }, // GM Alto Sax
    { tick: 0, prio: 1, bytes: [0xb0, 7, 108] },
  ];
  const melody: Array<[number, number, number, number]> = [
    // mm. 3-6 (beats 8..24): Theme A around middle C / treble
    [64, 8, 1, 96], [67, 9, 0.5, 92], [69, 9.5, 0.5, 94], [72, 10, 1.5, 104], [71, 11.5, 0.5, 92],
    [69, 12, 1, 96], [67, 13, 1, 90], [64, 14, 2, 92],
    [62, 16, 1, 94], [64, 17, 0.5, 90], [65, 17.5, 0.5, 92], [69, 18, 1, 100], [67, 19, 1, 96],
    [65, 20, 0.5, 92], [64, 20.5, 0.5, 90], [62, 21, 1, 88], [67, 22, 2, 102],
    // mm. 7-10 (beats 24..40): High Soar (triggers 8va!)
    [72, 24, 0.5, 100], [76, 24.5, 0.5, 104], [79, 25, 1, 108], [84, 26, 1, 114], [83, 27, 0.5, 108], [81, 27.5, 0.5, 106],
    [79, 28, 1, 104], [84, 29, 0.5, 110], [86, 29.5, 0.5, 114], [88, 30, 2, 118],
    [86, 32, 0.5, 112], [84, 32.5, 0.5, 110], [81, 33, 1, 106], [83, 34, 1, 106], [84, 35, 1, 108],
    [79, 36, 4, 112], // 4-beat sustained note -> Hold countdown!
    // mm. 11-12 (beats 40..48): 2-bar rest!
    // mm. 13-16 (beats 48..60): Harbor Waltz (3/4, A minor)
    [64, 48, 1, 90], [60, 49, 1, 86], [57, 50, 1, 84],
    [55, 51, 1.5, 86], [57, 52.5, 0.5, 84], [59, 53, 1, 88],
    [60, 54, 1, 92], [59, 55, 0.5, 88], [57, 55.5, 0.5, 86], [52, 56, 1, 84],
    [50, 57, 3, 86],
    // mm. 17-20 (beats 60..72): Deep Echo (triggers 8vb!)
    [45, 60, 1, 88], [40, 61, 1, 86], [36, 62, 1, 90],
    [38, 63, 1.5, 88], [40, 64.5, 0.5, 86], [43, 65, 1, 90],
    [45, 66, 1, 92], [43, 67, 1, 88], [40, 68, 1, 86],
    [36, 69, 3, 92],
    // mm. 21-24 (beats 72..88): Finale
    [60, 72, 0.5, 100], [64, 72.5, 0.5, 102], [67, 73, 1, 106], [72, 74, 1, 110], [74, 75, 1, 112],
    [76, 76, 1.5, 114], [74, 77.5, 0.5, 110], [72, 78, 1, 108], [71, 79, 1, 104],
    [69, 80, 1, 106], [71, 81, 1, 108], [72, 82, 2, 114],
    [72, 84, 4, 118],
  ];
  for (const [p, s, d, v] of melody) addNote(lead, 0, p, s, d, v, ppq);

  // Channel 1: Electric Piano Chords
  const epiano: Ev[] = [
    metaText(0, 0x03, 'Electric Piano'),
    { tick: 0, prio: 1, bytes: [0xc1, 4] }, // GM Electric Piano 1
    { tick: 0, prio: 1, bytes: [0xb1, 7, 86] },
  ];
  const chords44: Array<[number, number[]]> = [
    [0, [60, 64, 67, 71]], // Cmaj7
    [4, [57, 60, 64, 67]], // Am7
    [8, [60, 64, 67]], [12, [57, 60, 64]],
    [16, [53, 57, 60, 64]], [20, [55, 59, 62, 65]],
    [24, [60, 64, 67]], [28, [53, 57, 60]],
    [32, [57, 60, 64]], [36, [55, 59, 62, 67]],
    [40, [60, 64, 67]], [44, [55, 59, 62]],
    [72, [60, 64, 67]], [76, [53, 57, 60]],
    [80, [55, 59, 62, 65]], [84, [60, 64, 67, 72]],
  ];
  for (const [beat, notes] of chords44) {
    for (const p of notes) {
      addNote(epiano, 1, p, beat, 1.9, 68, ppq);
      addNote(epiano, 1, p, beat + 2, 1.9, 62, ppq);
    }
  }
  const chords34: Array<[number, number[]]> = [
    [48, [57, 60, 64]], [51, [55, 59, 62]],
    [54, [53, 57, 60]], [57, [50, 53, 57]],
    [60, [57, 60, 64]], [63, [53, 57, 60]],
    [66, [55, 59, 62]], [69, [52, 55, 59]],
  ];
  for (const [beat, notes] of chords34) {
    for (const p of notes) {
      addNote(epiano, 1, p, beat + 1, 0.9, 60, ppq);
      addNote(epiano, 1, p, beat + 2, 0.9, 56, ppq);
    }
  }

  // Channel 2: Fingered Bass
  const bass: Ev[] = [
    metaText(0, 0x03, 'Fingered Bass'),
    { tick: 0, prio: 1, bytes: [0xc2, 33] }, // GM Electric Bass (finger)
    { tick: 0, prio: 1, bytes: [0xb2, 7, 96] },
  ];
  const bass44: Array<[number, number, number]> = [
    [0, 48, 55], [4, 45, 52],
    [8, 48, 55], [12, 45, 52],
    [16, 41, 48], [20, 43, 50],
    [24, 48, 55], [28, 41, 48],
    [32, 45, 52], [36, 43, 50],
    [40, 48, 55], [44, 43, 50],
    [72, 48, 55], [76, 41, 48],
    [80, 43, 50], [84, 48, 48],
  ];
  for (const [beat, root, fifth] of bass44) {
    addNote(bass, 2, root, beat, 1.5, 92, ppq);
    addNote(bass, 2, fifth, beat + 1.5, 0.5, 82, ppq);
    addNote(bass, 2, root, beat + 2, 1.5, 88, ppq);
    addNote(bass, 2, fifth, beat + 3.5, 0.5, 80, ppq);
  }
  const bass34: Array<[number, number]> = [
    [48, 45], [51, 43], [54, 41], [57, 38],
    [60, 45], [63, 41], [66, 43], [69, 40],
  ];
  for (const [beat, root] of bass34) {
    addNote(bass, 2, root, beat, 2.8, 90, ppq);
  }

  // Channel 9 (display Ch 10): Drum Kit
  const drums: Ev[] = [
    metaText(0, 0x03, 'Drums'),
    { tick: 0, prio: 1, bytes: [0xb9, 7, 88] },
  ];
  const fourFourBars = [0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 72, 76, 80, 84];
  for (const bar of fourFourBars) {
    addNote(drums, 9, 36, bar, 0.25, 98, ppq); // kick
    addNote(drums, 9, 38, bar + 1, 0.25, 82, ppq); // snare
    addNote(drums, 9, 36, bar + 2, 0.25, 90, ppq); // kick
    if (bar !== 84) {
      addNote(drums, 9, 38, bar + 3, 0.25, 84, ppq); // snare
    }
    for (let h = 0; h < 4; h += 0.5) {
      addNote(drums, 9, 42, bar + h, 0.15, h % 1 === 0 ? 64 : 46, ppq); // hi-hat
    }
    if (bar === 8 || bar === 24 || bar === 72) {
      addNote(drums, 9, 49, bar, 0.5, 80, ppq); // crash
    }
  }
  for (let bar = 48; bar < 72; bar += 3) {
    addNote(drums, 9, 36, bar, 0.25, 86, ppq); // waltz kick
    addNote(drums, 9, 42, bar + 1, 0.15, 56, ppq);
    addNote(drums, 9, 42, bar + 2, 0.15, 52, ppq);
  }

  const tracks = [
    buildTrack(meta),
    buildTrack(lead),
    buildTrack(epiano),
    buildTrack(bass),
    buildTrack(drums),
  ];

  const header = [...ascii('MThd'), ...u32(6), ...u16(1), ...u16(tracks.length), ...u16(ppq)];
  const total = header.length + tracks.reduce((s, t) => s + t.length, 0);
  const out = new Uint8Array(total);
  let p = 0;
  for (const t of [header, ...tracks]) {
    out.set(t, p);
    p += t.length;
  }
  return out;
}

import type {
  KeySigEvent,
  MidiChannelInfo,
  ParsedMidi,
  ProgramEvent,
  RawMidiNote,
  TempoEvent,
  TextMarker,
  TimeSigEvent,
} from '../music/types';
import { getGmInstrumentName } from './gmInstruments';

const textDecoder = new TextDecoder('utf-8', { fatal: false });

function readU16(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) * 0x1000000) +
    (((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0))
  );
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(bytes[offset + i] ?? 0);
  }
  return out;
}

function readVlq(bytes: Uint8Array, offset: number, end: number): { value: number; next: number } {
  let value = 0;
  let pos = offset;
  for (let i = 0; i < 4 && pos < end; i++) {
    const b = bytes[pos++] ?? 0;
    value = (value << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) break;
  }
  return { value, next: pos };
}

function decodeText(bytes: Uint8Array, start: number, length: number): string {
  const slice = bytes.subarray(start, start + length);
  return textDecoder.decode(slice).replace(/\0/g, '').trim();
}

function buildTempoTimeline(rawTempos: Array<{ tick: number; usPerQuarter: number }>, ppq: number): TempoEvent[] {
  const sorted = [...rawTempos].sort((a, b) => a.tick - b.tick);
  // Deduplicate same-tick tempo events keeping the last
  const dedup: Array<{ tick: number; usPerQuarter: number }> = [];
  for (const t of sorted) {
    if (dedup.length > 0 && dedup[dedup.length - 1]!.tick === t.tick) {
      dedup[dedup.length - 1] = t;
    } else {
      dedup.push(t);
    }
  }
  if (dedup.length === 0 || dedup[0]!.tick > 0) {
    dedup.unshift({ tick: 0, usPerQuarter: 500000 }); // default 120 BPM
  }

  const timeline: TempoEvent[] = [];
  let accumSec = 0;
  for (let i = 0; i < dedup.length; i++) {
    const cur = dedup[i]!;
    if (i > 0) {
      const prev = dedup[i - 1]!;
      const deltaTicks = cur.tick - prev.tick;
      accumSec += (deltaTicks / ppq) * (prev.usPerQuarter / 1_000_000);
    }
    timeline.push({
      tick: cur.tick,
      microsecondsPerQuarter: cur.usPerQuarter,
      bpm: Math.round((60_000_000 / cur.usPerQuarter) * 100) / 100,
      startSec: accumSec,
    });
  }
  return timeline;
}

function makeTimeConverters(tempos: TempoEvent[], ppq: number, smpteTicksPerSec: number | null) {
  if (smpteTicksPerSec !== null) {
    return {
      tickToSeconds: (tick: number) => tick / smpteTicksPerSec,
      secondsToTick: (sec: number) => Math.max(0, sec * smpteTicksPerSec),
    };
  }

  const tickToSeconds = (tick: number): number => {
    if (tick <= 0) return 0;
    let lo = 0;
    let hi = tempos.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (tempos[mid]!.tick <= tick) lo = mid;
      else hi = mid - 1;
    }
    const seg = tempos[lo]!;
    return seg.startSec + ((tick - seg.tick) / ppq) * (seg.microsecondsPerQuarter / 1_000_000);
  };

  const secondsToTick = (sec: number): number => {
    if (sec <= 0) return 0;
    let lo = 0;
    let hi = tempos.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (tempos[mid]!.startSec <= sec) lo = mid;
      else hi = mid - 1;
    }
    const seg = tempos[lo]!;
    return seg.tick + ((sec - seg.startSec) / (seg.microsecondsPerQuarter / 1_000_000)) * ppq;
  };

  return { tickToSeconds, secondsToTick };
}

interface PendingNote {
  pitch: number;
  velocity: number;
  startTick: number;
  program: number;
  trackIndex: number;
}

export function parseMidiBuffer(input: ArrayBuffer | Uint8Array, fileName = 'uploaded.mid'): ParsedMidi {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 14 || readAscii(bytes, 0, 4) !== 'MThd') {
    throw new Error('Not a valid Standard MIDI File (missing MThd header).');
  }

  const headerLen = readU32(bytes, 4);
  if (headerLen < 6 || 8 + headerLen > bytes.length) {
    throw new Error('Corrupted MIDI header chunk.');
  }

  const format = readU16(bytes, 8);
  const trackCount = readU16(bytes, 10);
  const division = readU16(bytes, 12);

  let ppq = 480;
  let smpteTicksPerSec: number | null = null;
  if ((division & 0x8000) !== 0) {
    const fpsByte = (division >> 8) & 0xff;
    const negFps = fpsByte > 127 ? fpsByte - 256 : fpsByte;
    const fps = negFps === -29 ? 29.97 : Math.abs(negFps) || 25;
    const ticksPerFrame = division & 0xff || 40;
    smpteTicksPerSec = fps * ticksPerFrame;
    ppq = 480;
  } else {
    ppq = division > 0 ? division : 480;
  }

  const rawTempos: Array<{ tick: number; usPerQuarter: number }> = [];
  const rawTimeSigs: TimeSigEvent[] = [];
  const rawKeySigs: KeySigEvent[] = [];
  const rawMarkers: Array<{ tick: number; text: string; type: 'marker' | 'lyric' | 'text' }> = [];

  const channelNames = new Map<string, string[]>();
  const channelPrograms = new Map<string, ProgramEvent[]>();
  const channelPrimaryProgram = new Map<string, number>();
  const channelVolumes = new Map<string, number>();
  const channelPans = new Map<string, number>();
  const channelNotes = new Map<string, RawMidiNote[]>();
  const portsSeen = new Set<number>();

  const trackTitles: string[] = [];
  let maxTick = 0;
  let nextNoteId = 1;
  let pos = 8 + headerLen;

  for (let trackIndex = 0; trackIndex < trackCount && pos + 8 <= bytes.length; trackIndex++) {
    const chunkId = readAscii(bytes, pos, 4);
    const chunkLen = readU32(bytes, pos + 4);
    pos += 8;
    const trackEnd = Math.min(bytes.length, pos + chunkLen);

    if (chunkId !== 'MTrk') {
      pos = trackEnd;
      continue;
    }

    let cursor = pos;
    let absTick = 0;
    let runningStatus = 0;
    let currentPort = 0;
    let trackName = '';
    const activeNotes = new Map<string, PendingNote[]>();
    const trackCurrentProgram = new Map<string, number>();
    const trackChannelsUsed = new Set<string>();

    const chKey = (port: number, ch: number) => `${port}:${ch}`;

    const closeNote = (key: string, pitch: number, endTick: number) => {
      const stackKey = `${key}:${pitch}`;
      const list = activeNotes.get(stackKey);
      if (!list || list.length === 0) return;
      const start = list.shift()!;
      if (list.length === 0) activeNotes.delete(stackKey);
      const safeEnd = Math.max(start.startTick + 1, endTick);
      let notes = channelNotes.get(key);
      if (!notes) {
        notes = [];
        channelNotes.set(key, notes);
      }
      notes.push({
        id: nextNoteId++,
        port: Number(key.split(':')[0]),
        channel: Number(key.split(':')[1]),
        pitch: start.pitch,
        velocity: start.velocity,
        startTick: start.startTick,
        endTick: safeEnd,
        startSec: 0,
        endSec: 0,
        program: start.program,
        trackIndex: start.trackIndex,
      });
    };

    while (cursor < trackEnd) {
      const deltaRes = readVlq(bytes, cursor, trackEnd);
      cursor = deltaRes.next;
      absTick += deltaRes.value;
      if (cursor >= trackEnd) break;

      let status = bytes[cursor] ?? 0;
      if (status < 0x80) {
        if (runningStatus === 0) {
          cursor++;
          continue;
        }
        status = runningStatus;
      } else {
        cursor++;
        if (status < 0xf0) {
          runningStatus = status;
        } else {
          runningStatus = 0;
        }
      }

      if (status === 0xff) {
        if (cursor >= trackEnd) break;
        const metaType = bytes[cursor++] ?? 0;
        const lenRes = readVlq(bytes, cursor, trackEnd);
        cursor = lenRes.next;
        const dataStart = cursor;
        const dataLen = Math.min(lenRes.value, trackEnd - cursor);
        cursor += dataLen;

        if (metaType === 0x2f) {
          break; // End of track
        } else if (metaType === 0x51 && dataLen >= 3) {
          const us =
            ((bytes[dataStart] ?? 0) << 16) |
            ((bytes[dataStart + 1] ?? 0) << 8) |
            (bytes[dataStart + 2] ?? 0);
          if (us > 0) rawTempos.push({ tick: absTick, usPerQuarter: us });
        } else if (metaType === 0x58 && dataLen >= 2) {
          const numerator = bytes[dataStart] ?? 4;
          const denomPow = bytes[dataStart + 1] ?? 2;
          const denominator = Math.pow(2, denomPow);
          if (numerator > 0 && denominator > 0) {
            rawTimeSigs.push({ tick: absTick, numerator, denominator });
          }
        } else if (metaType === 0x59 && dataLen >= 2) {
          const rawSf = bytes[dataStart] ?? 0;
          const sf = rawSf > 127 ? rawSf - 256 : rawSf;
          const minor = (bytes[dataStart + 1] ?? 0) === 1;
          if (sf >= -7 && sf <= 7) {
            rawKeySigs.push({ tick: absTick, sf, minor });
          }
        } else if (metaType === 0x21 && dataLen >= 1) {
          currentPort = bytes[dataStart] ?? 0;
        } else if (metaType === 0x03) {
          const name = decodeText(bytes, dataStart, dataLen);
          if (name) {
            trackName = name;
            if (!trackTitles.includes(name)) trackTitles.push(name);
          }
        } else if (metaType === 0x04) {
          const inst = decodeText(bytes, dataStart, dataLen);
          if (inst && !trackName) trackName = inst;
        } else if (metaType === 0x05) {
          const text = decodeText(bytes, dataStart, dataLen);
          if (text) rawMarkers.push({ tick: absTick, text, type: 'lyric' });
        } else if (metaType === 0x06) {
          const text = decodeText(bytes, dataStart, dataLen);
          if (text) rawMarkers.push({ tick: absTick, text, type: 'marker' });
        } else if (metaType === 0x01) {
          const text = decodeText(bytes, dataStart, dataLen);
          if (text && text.length <= 48 && !text.startsWith('@')) {
            rawMarkers.push({ tick: absTick, text, type: 'text' });
          }
        }
        continue;
      }

      if (status === 0xf0 || status === 0xf7) {
        const lenRes = readVlq(bytes, cursor, trackEnd);
        cursor = Math.min(trackEnd, lenRes.next + lenRes.value);
        continue;
      }

      if (status > 0xf0) {
        // System common/realtime messages
        if (status === 0xf2) cursor += 2;
        else if (status === 0xf1 || status === 0xf3) cursor += 1;
        continue;
      }

      const eventType = status & 0xf0;
      const channel = status & 0x0f;
      const key = chKey(currentPort, channel);

      if (eventType === 0x80) {
        const pitch = (bytes[cursor++] ?? 0) & 0x7f;
        cursor++; // release velocity
        closeNote(key, pitch, absTick);
      } else if (eventType === 0x90) {
        const pitch = (bytes[cursor++] ?? 0) & 0x7f;
        const velocity = (bytes[cursor++] ?? 0) & 0x7f;
        if (velocity === 0) {
          closeNote(key, pitch, absTick);
        } else {
          portsSeen.add(currentPort);
          trackChannelsUsed.add(key);
          const prog = trackCurrentProgram.get(key) ?? channelPrimaryProgram.get(key) ?? 0;
          const stackKey = `${key}:${pitch}`;
          let list = activeNotes.get(stackKey);
          if (!list) {
            list = [];
            activeNotes.set(stackKey, list);
          }
          list.push({ pitch, velocity, startTick: absTick, program: prog, trackIndex });
        }
      } else if (eventType === 0xa0) {
        cursor += 2; // poly aftertouch
      } else if (eventType === 0xb0) {
        const controller = (bytes[cursor++] ?? 0) & 0x7f;
        const value = (bytes[cursor++] ?? 0) & 0x7f;
        if (controller === 7 && !channelVolumes.has(key)) {
          channelVolumes.set(key, value);
        } else if (controller === 10 && !channelPans.has(key)) {
          channelPans.set(key, value);
        }
      } else if (eventType === 0xc0) {
        const program = (bytes[cursor++] ?? 0) & 0x7f;
        trackCurrentProgram.set(key, program);
        if (!channelPrimaryProgram.has(key)) channelPrimaryProgram.set(key, program);
        let progList = channelPrograms.get(key);
        if (!progList) {
          progList = [];
          channelPrograms.set(key, progList);
        }
        progList.push({ tick: absTick, program });
      } else if (eventType === 0xd0) {
        cursor += 1; // channel pressure
      } else if (eventType === 0xe0) {
        cursor += 2; // pitch bend
      }
    }

    // Close any dangling notes at track end
    for (const [stackKey, list] of activeNotes.entries()) {
      const lastColon = stackKey.lastIndexOf(':');
      const key = stackKey.slice(0, lastColon);
      const pitch = Number(stackKey.slice(lastColon + 1));
      while (list.length > 0) {
        closeNote(key, pitch, absTick);
      }
    }

    if (trackName) {
      for (const key of trackChannelsUsed) {
        let names = channelNames.get(key);
        if (!names) {
          names = [];
          channelNames.set(key, names);
        }
        if (!names.includes(trackName)) names.push(trackName);
      }
    }

    if (absTick > maxTick) maxTick = absTick;
    pos = trackEnd;
  }

  const tempos = buildTempoTimeline(rawTempos, ppq);
  const { tickToSeconds, secondsToTick } = makeTimeConverters(tempos, ppq, smpteTicksPerSec);

  // Deduplicate time signatures by tick
  const sortedMeters = [...rawTimeSigs].sort((a, b) => a.tick - b.tick);
  const timeSigs: TimeSigEvent[] = [];
  for (const m of sortedMeters) {
    if (timeSigs.length > 0 && timeSigs[timeSigs.length - 1]!.tick === m.tick) {
      timeSigs[timeSigs.length - 1] = m;
    } else {
      timeSigs.push(m);
    }
  }
  if (timeSigs.length === 0 || timeSigs[0]!.tick > 0) {
    timeSigs.unshift({ tick: 0, numerator: 4, denominator: 4 });
  }

  // Deduplicate key signatures by tick
  const sortedKeys = [...rawKeySigs].sort((a, b) => a.tick - b.tick);
  const keySigs: KeySigEvent[] = [];
  for (const k of sortedKeys) {
    if (keySigs.length > 0 && keySigs[keySigs.length - 1]!.tick === k.tick) {
      keySigs[keySigs.length - 1] = k;
    } else {
      keySigs.push(k);
    }
  }

  const markers: TextMarker[] = [];
  const lyrics: TextMarker[] = [];
  for (const m of rawMarkers.sort((a, b) => a.tick - b.tick)) {
    const item: TextMarker = {
      tick: m.tick,
      sec: tickToSeconds(m.tick),
      text: m.text,
      type: m.type,
    };
    if (m.type === 'lyric') lyrics.push(item);
    else if (m.type === 'marker') markers.push(item);
  }

  const hasMultiplePorts = portsSeen.size > 1;
  const channels: MidiChannelInfo[] = [];

  for (const [key, notes] of channelNotes.entries()) {
    if (notes.length === 0) continue;
    const [portStr, chStr] = key.split(':');
    const port = Number(portStr);
    const channel = Number(chStr);
    const isPercussion = channel === 9;

    let minPitch = 127;
    let maxPitch = 0;
    for (const n of notes) {
      n.startSec = tickToSeconds(n.startTick);
      n.endSec = tickToSeconds(n.endTick);
      if (n.pitch < minPitch) minPitch = n.pitch;
      if (n.pitch > maxPitch) maxPitch = n.pitch;
      if (n.endTick > maxTick) maxTick = n.endTick;
    }

    notes.sort((a, b) => a.startTick - b.startTick || b.pitch - a.pitch);

    const progEvents = (channelPrograms.get(key) ?? []).sort((a, b) => a.tick - b.tick);
    const program = progEvents[0]?.program ?? channelPrimaryProgram.get(key) ?? 0;
    const instrumentName = getGmInstrumentName(program, isPercussion);
    const names = channelNames.get(key) ?? [];
    const chLabel = hasMultiplePorts ? `P${port + 1}·Ch ${channel + 1}` : `Ch ${channel + 1}`;
    const displayName = names.length > 0 ? names[0]! : instrumentName;

    channels.push({
      key,
      port,
      channel,
      isPercussion,
      name: `${chLabel}: ${displayName}`,
      trackNames: names,
      program,
      instrumentName,
      noteCount: notes.length,
      minPitch,
      maxPitch,
      initialVolume: channelVolumes.get(key) ?? 100,
      initialPan: channelPans.get(key) ?? 64,
      notes,
      programChanges: progEvents,
    });
  }

  channels.sort((a, b) => a.port - b.port || a.channel - b.channel);

  const cleanFileName = fileName.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ').trim();
  const title =
    (format === 1 && trackTitles.length > 0 && channels.length > 1 && !channels.some((c) => c.trackNames[0] === trackTitles[0])
      ? trackTitles[0]!
      : cleanFileName) || 'Untitled MIDI';

  const durationSec = tickToSeconds(maxTick);

  return {
    title,
    fileName,
    format,
    ppq,
    durationTicks: maxTick,
    durationSec,
    tempos,
    timeSigs,
    keySigs,
    markers,
    lyrics,
    channels,
    hasMultiplePorts,
    tickToSeconds,
    secondsToTick,
  };
}

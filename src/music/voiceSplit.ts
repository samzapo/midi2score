import type { MidiChannelInfo, RawMidiNote } from './types';

export interface ExtractedVoiceLayer {
  index: number;
  label: string;
  shortLabel: string;
  notes: RawMidiNote[];
  noteIds: Set<number>;
  minPitch: number;
  maxPitch: number;
  avgPitch: number;
  avgDurationBeats: number;
}

const MAX_LAYERS = 4;

/**
 * Peels off the sustained-aware skyline (highest or lowest sounding note at every moment).
 * Unlike onset-window-only filtering, a long held high note stays intact and blocks shorter
 * lower notes that start underneath it until it releases.
 */
export function peelSustainedSkyline(
  pool: RawMidiNote[],
  ppq: number,
  pickHighest: boolean
): { kept: RawMidiNote[]; rest: RawMidiNote[] } {
  if (pool.length === 0) return { kept: [], rest: [] };

  const startTol = Math.max(12, Math.round(ppq * 0.06));
  const holdTol = Math.max(24, Math.round(ppq * 0.14));

  // Maintain a sliding window of notes that overlap n.startTick within startTol (handles humanized chord roll!)
  const ordered = [...pool].sort((a, b) =>
    a.startTick - b.startTick || (pickHighest ? b.pitch - a.pitch : a.pitch - b.pitch)
  );
  const active: RawMidiNote[] = [];
  const kept: RawMidiNote[] = [];
  const rest: RawMidiNote[] = [];
  let head = 0;

  for (const n of ordered) {
    // Advance lookahead to include any note starting within startTol of n (simultaneous chord onset)
    while (head < ordered.length && ordered[head]!.startTick <= n.startTick + startTol) {
      active.push(ordered[head]!);
      head++;
    }
    // Prune notes that finished before this note's hold window
    for (let i = active.length - 1; i >= 0; i--) {
      if (active[i]!.endTick < n.startTick + holdTol) {
        active.splice(i, 1);
      }
    }

    const blocked = active.some(
      (a) =>
        a !== n &&
        (pickHighest ? a.pitch > n.pitch : a.pitch < n.pitch) &&
        a.startTick <= n.startTick + startTol &&
        a.endTick >= n.startTick + holdTol
    );

    if (blocked) {
      rest.push(n);
    } else {
      kept.push(n);
    }
  }

  return { kept, rest };
}

function hasRealPolyphony(notes: RawMidiNote[], ppq: number): boolean {
  if (notes.length < 2) return false;
  const minOverlap = Math.max(24, Math.round(ppq * 0.14));
  const sorted = [...notes].sort((a, b) => a.startTick - b.startTick);
  let maxEnd = sorted[0]!.endTick;
  for (let i = 1; i < sorted.length; i++) {
    const n = sorted[i]!;
    if (n.startTick + minOverlap < maxEnd) return true;
    if (n.endTick > maxEnd) maxEnd = n.endTick;
  }
  return false;
}

function roleLabel(index: number, total: number): { label: string; shortLabel: string } {
  if (total === 2) {
    return index === 0
      ? { label: 'Voice 1 · High', shortLabel: 'V1 · High' }
      : { label: 'Voice 2 · Low', shortLabel: 'V2 · Low' };
  }
  if (total === 3) {
    if (index === 0) return { label: 'Voice 1 · High', shortLabel: 'V1 · High' };
    if (index === 1) return { label: 'Voice 2 · Mid', shortLabel: 'V2 · Mid' };
    return { label: 'Voice 3 · Low', shortLabel: 'V3 · Low' };
  }
  if (index === 0) return { label: 'Voice 1 · High', shortLabel: 'V1 · High' };
  if (index === total - 1) return { label: `Voice ${total} · Low`, shortLabel: `V${total} · Low` };
  return { label: `Voice ${index + 1} · Mid ${index}`, shortLabel: `V${index + 1} · Mid` };
}

/**
 * Separates a polyphonic MIDI channel into up to 4 sustained-aware voice layers
 * ordered top-to-bottom (highest melody / held notes first).
 * Returns an empty array for monophonic or percussion channels.
 */
export function extractChannelVoices(channel: MidiChannelInfo, ppq: number): ExtractedVoiceLayer[] {
  if (channel.isPercussion || !hasRealPolyphony(channel.notes, ppq)) {
    return [];
  }

  let rem = [...channel.notes];
  const rawLayers: RawMidiNote[][] = [];

  for (let i = 0; i < MAX_LAYERS && rem.length > 0; i++) {
    if (i === MAX_LAYERS - 1) {
      rawLayers.push(rem);
      rem = [];
      break;
    }
    const { kept, rest } = peelSustainedSkyline(rem, ppq, true);
    if (kept.length === 0) break;
    rawLayers.push(kept);
    rem = rest;
  }

  // Merge tiny stray layers (< 3 notes) into the previous layer so the selector stays clean
  const cleaned: RawMidiNote[][] = [];
  for (const lyr of rawLayers) {
    if (lyr.length < 3 && cleaned.length > 0) {
      cleaned[cleaned.length - 1]!.push(...lyr);
    } else {
      cleaned.push(lyr);
    }
  }

  if (cleaned.length <= 1) return [];

  return cleaned.map((notes, index) => {
    notes.sort((a, b) => a.startTick - b.startTick || b.pitch - a.pitch);
    let minPitch = 127;
    let maxPitch = 0;
    let pitchSum = 0;
    let durSum = 0;
    const noteIds = new Set<number>();

    for (const n of notes) {
      noteIds.add(n.id);
      if (n.pitch < minPitch) minPitch = n.pitch;
      if (n.pitch > maxPitch) maxPitch = n.pitch;
      pitchSum += n.pitch;
      durSum += (n.endTick - n.startTick) / ppq;
    }

    const { label, shortLabel } = roleLabel(index, cleaned.length);
    return {
      index,
      label,
      shortLabel,
      notes,
      noteIds,
      minPitch,
      maxPitch,
      avgPitch: pitchSum / notes.length,
      avgDurationBeats: durSum / notes.length,
    };
  });
}

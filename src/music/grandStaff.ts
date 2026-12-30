import type {
  BuiltScore,
  HeldNoteSpan,
  MidiChannelInfo,
  OttavaMode,
  OttavaSpan,
  ParsedMidi,
  RawMidiNote,
  RestSpan,
  ScoreMeasure,
  ScoreOptions,
  StaffSplitMode,
} from './types';
import {
  MeasureAccidentalTracker,
  fifthsToVexKey,
  formatKeyDisplayName,
  midiToShortName,
  spellMidiPitch,
} from './theory';
import {
  applyVoiceFilter,
  buildMeasureSkeleton,
  buildMeasureVoices,
  chooseMeasureQuantizeStepBeats,
  type QuantizedNoteSpan,
} from './quantize';

const MIDDLE_C = 60;

/**
 * Compute integer octave shift so the duration-weighted median pitch centers on Middle C (C4 = 60).
 */
export function computeMiddleCNormalizationOctaves(
  notes: RawMidiNote[],
  transposeSemitones: number,
  isPercussion: boolean
): number {
  if (isPercussion || notes.length === 0) return 0;

  const weighted = notes
    .map((n) => ({
      pitch: n.pitch + transposeSemitones,
      weight: Math.max(0.05, n.endSec - n.startSec),
    }))
    .sort((a, b) => a.pitch - b.pitch);

  const totalWeight = weighted.reduce((s, item) => s + item.weight, 0);
  let acc = 0;
  let medianPitch = weighted[Math.floor(weighted.length / 2)]!.pitch;
  for (const item of weighted) {
    acc += item.weight;
    if (acc >= totalWeight * 0.5) {
      medianPitch = item.pitch;
      break;
    }
  }

  // Keep already-comfortable grand-staff parts (D3..Bb4) at concert octave;
  // shift higher or lower parts by whole octaves to center on Middle C (C4 = 60).
  if (medianPitch >= 50 && medianPitch <= 70) {
    return 0;
  }
  const rawOctaves = Math.round((MIDDLE_C - medianPitch) / 12);
  return Math.max(-4, Math.min(4, rawOctaves));
}

function assignStaff(
  pitch: number,
  prevStaff: 'treble' | 'bass',
  mode: StaffSplitMode,
  isChordSplit: boolean
): 'treble' | 'bass' {
  if (mode === 'treble') return 'treble';
  if (mode === 'bass') return 'bass';
  if (mode === 'c4' || isChordSplit) {
    return pitch >= MIDDLE_C ? 'treble' : 'bass';
  }
  // Phrase hysteresis around Middle C: avoids ping-pong on B3-C4-D4
  if (prevStaff === 'treble') {
    return pitch <= 56 ? 'bass' : 'treble'; // stay treble down to G#3
  }
  return pitch >= 64 ? 'treble' : 'bass'; // stay bass up to E4
}

/**
 * Detects ottava spans (8va/15ma on treble, 8vb/15mb on bass) to keep notes cleanly centered
 * on each staff without excessive ledger lines. Modifies writtenMidis & ottavaShift on slices.
 */
function applyOttavaAnnotations(
  measures: ScoreMeasure[],
  mode: OttavaMode
): OttavaSpan[] {
  if (mode === 'off') return [];

  const allow15 = mode === 'auto';
  const spans: OttavaSpan[] = [];
  let seq = 1;

  const processStaff = (staff: 'treble' | 'bass') => {
    const entries: Array<{ mIdx: number; slice: ScoreMeasure['trebleSlices'][number] }> = [];
    for (const m of measures) {
      const voices =
        staff === 'treble'
          ? [m.trebleSlices, ...m.trebleExtraVoices]
          : [m.bassSlices, ...m.bassExtraVoices];
      for (const list of voices) {
        for (const s of list) {
          if (!s.isRest && s.writtenMidis.length > 0) {
            entries.push({ mIdx: m.index, slice: s });
          }
        }
      }
    }
    entries.sort((a, b) => a.slice.startTick - b.slice.startTick);
    if (entries.length === 0) return;

    // Assign desired ottava shift per note slice with hysteresis
    // Treble comfortable written range: C4 (60) .. A5 (81)
    // Bass comfortable written range: E2 (40) .. C4 (60)
    const shifts = new Array<number>(entries.length).fill(0);
    let cur = 0;

    for (let i = 0; i < entries.length; i++) {
      const midis = entries[i]!.slice.writtenMidis;
      const maxP = Math.max(...midis);
      const minP = Math.min(...midis);

      if (staff === 'treble') {
        if (allow15 && maxP >= 95) cur = -24; // >= B6 -> 15ma
        else if (cur === -24 && maxP >= 88 && minP >= 82) cur = -24;
        else if (maxP >= 83) cur = -12; // >= B5 -> 8va (2 ledger lines zone)
        else if (cur === -12 && minP >= 72 && maxP >= 77) cur = -12; // hold 8va while >= F5
        else cur = 0;
      } else {
        if (allow15 && minP <= 26) cur = 24; // <= D1 -> 15mb
        else if (cur === 24 && minP <= 33 && maxP <= 38) cur = 24;
        else if (minP <= 38) cur = 12; // <= D2 -> 8vb (2 ledger lines zone)
        else if (cur === 12 && maxP <= 48 && minP <= 43) cur = 12; // hold 8vb while <= G2
        else cur = 0;
      }
      shifts[i] = cur;
    }

    // Smooth out tiny gaps: if two non-zero runs of the same shift are separated by <= 2 notes
    // whose shifted pitch stays comfortably on staff, bridge them into one clean bracket.
    for (let i = 1; i < shifts.length - 1; i++) {
      if (shifts[i] !== 0) continue;
      const left = shifts[i - 1]!;
      if (left === 0) continue;
      let j = i;
      while (j < shifts.length && shifts[j] === 0 && j - i < 2) j++;
      if (j < shifts.length && shifts[j] === left) {
        const safeBridge = entries.slice(i, j).every((e) => {
          const shifted = e.slice.writtenMidis.map((p) => p + left);
          return staff === 'treble'
            ? shifted.every((p) => p >= 62 && p <= 82)
            : shifted.every((p) => p >= 38 && p <= 59);
        });
        if (safeBridge) {
          for (let k = i; k < j; k++) shifts[k] = left;
        }
      }
    }

    // Drop single-note ottava blips unless the leap is extreme (>= D6 = 86 or <= C2 = 36)
    let start = 0;
    while (start < shifts.length) {
      const sh = shifts[start]!;
      if (sh === 0) {
        start++;
        continue;
      }
      let end = start;
      while (end + 1 < shifts.length && shifts[end + 1] === sh) end++;
      if (start === end) {
        const e = entries[start]!;
        const extreme =
          (staff === 'treble' && Math.max(...e.slice.writtenMidis) >= 86) ||
          (staff === 'bass' && Math.min(...e.slice.writtenMidis) <= 36);
        if (!extreme) {
          shifts[start] = 0;
        }
      }
      start = end + 1;
    }

    // Apply shifts and build contiguous OttavaSpan records
    start = 0;
    while (start < shifts.length) {
      const sh = shifts[start]!;
      if (sh === 0) {
        start++;
        continue;
      }
      let end = start;
      while (end + 1 < shifts.length && shifts[end + 1] === sh) end++;

      for (let k = start; k <= end; k++) {
        const sl = entries[k]!.slice;
        sl.ottavaShift = sh;
        sl.writtenMidis = sl.writtenMidis.map((p) => Math.max(12, Math.min(108, p + sh)));
      }

      const label: OttavaSpan['label'] =
        sh === -24 ? '15ma'
        : sh === -12 ? '8va'
        : sh === 24 ? '15mb'
        : '8vb';

      spans.push({
        id: `ott-${seq++}`,
        staff,
        label,
        writtenShift: sh,
        startMeasureIndex: entries[start]!.mIdx,
        endMeasureIndex: entries[end]!.mIdx,
        startSliceId: entries[start]!.slice.id,
        endSliceId: entries[end]!.slice.id,
      });

      start = end + 1;
    }
  };

  processStaff('treble');
  processStaff('bass');
  return spans;
}

/** Re-spell all pitches after ottava shifting and compute exact measure-local accidentals. */
function finalizeSpellingAndAccidentals(measures: ScoreMeasure[], options: ScoreOptions) {
  for (const m of measures) {
    const trebleTracker = new MeasureAccidentalTracker(m.keySigFifths);
    const bassTracker = new MeasureAccidentalTracker(m.keySigFifths);

    const run = (slices: ScoreMeasure['trebleSlices'], tracker: MeasureAccidentalTracker) => {
      for (const sl of slices) {
        if (sl.isRest) continue;
        sl.pitches = sl.writtenMidis.map((wm) => {
          const sp = spellMidiPitch(wm, m.keySigFifths, options.enharmonicPref);
          const displayAccidental = sl.tieFromPrev
            ? ''
            : tracker.resolve(sp.letter, sp.accidental, sp.octave);
          return {
            midi: wm,
            letter: sp.letter,
            accidental: sp.accidental,
            displayAccidental,
            octave: sp.octave,
            vexKey: sp.vexKey,
            diatonicStep: sp.diatonicStep,
          };
        });
      }
    };

    const allTreble = [m.trebleSlices, ...m.trebleExtraVoices]
      .flat()
      .sort((a, b) => a.offsetBeats - b.offsetBeats);
    const allBass = [m.bassSlices, ...m.bassExtraVoices]
      .flat()
      .sort((a, b) => a.offsetBeats - b.offsetBeats);
    run(allTreble, trebleTracker);
    run(allBass, bassTracker);
  }
}

function computeRestAndHeldSpans(
  measures: ScoreMeasure[],
  minRestBeats: number,
  minHoldBeats: number,
  enharmonicPref: ScoreOptions['enharmonicPref']
): { restSpans: RestSpan[]; heldNoteSpans: HeldNoteSpan[] } {
  // Mark full-rest measures and group contiguous multi-bar rests
  for (const m of measures) {
    const hasTrebleNote =
      m.trebleSlices.some((s) => !s.isRest) ||
      m.trebleExtraVoices.some((v) => v.some((s) => !s.isRest));
    const hasBassNote =
      m.bassSlices.some((s) => !s.isRest) ||
      m.bassExtraVoices.some((v) => v.some((s) => !s.isRest));
    m.isFullRest = !hasTrebleNote && !hasBassNote;
  }

  let i = 0;
  while (i < measures.length) {
    if (!measures[i]!.isFullRest) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < measures.length && measures[j + 1]!.isFullRest) j++;
    const total = j - i + 1;
    if (total >= 2) {
      for (let k = i; k <= j; k++) {
        measures[k]!.restGroupPos = k - i + 1;
        measures[k]!.restGroupTotal = total;
      }
    }
    i = j + 1;
  }

  // Gather all pitched slices across both staves sorted by startBeatGlobal
  const activeSlices: Array<{
    startBeat: number;
    endBeat: number;
    startSec: number;
    endSec: number;
    measureIndex: number;
    staff: 'treble' | 'bass';
    midi: number;
    label: string;
    sourceNoteId: number;
    isTieOrigin: boolean;
    fullNoteStartSec: number;
    fullNoteEndSec: number;
    fullNoteStartBeats: number;
    fullNoteDurationBeats: number;
    isPercussion: boolean;
  }> = [];

  for (const m of measures) {
    for (const staff of ['treble', 'bass'] as const) {
      const voiceLists =
        staff === 'treble'
          ? [m.trebleSlices, ...m.trebleExtraVoices]
          : [m.bassSlices, ...m.bassExtraVoices];
      for (const slices of voiceLists) {
        for (const sl of slices) {
          if (sl.isRest || sl.writtenMidis.length === 0) continue;
          const topMidi = sl.soundingMidis[sl.soundingMidis.length - 1] ?? sl.writtenMidis[0]!;
          const writtenTop = sl.writtenMidis[sl.writtenMidis.length - 1]!;
          const label = sl.isPercussion
            ? 'Perc.'
            : midiToShortName(writtenTop, m.keySigFifths, enharmonicPref);
          activeSlices.push({
            startBeat: m.startBeatGlobal + sl.offsetBeats,
            endBeat: m.startBeatGlobal + sl.offsetBeats + sl.durationBeats,
            startSec: sl.startSec,
            endSec: sl.endSec,
            measureIndex: m.index,
            staff,
            midi: topMidi,
            label,
            sourceNoteId: sl.sourceNoteIds[0] ?? 0,
            isTieOrigin: sl.isTieOrigin,
            fullNoteStartSec: sl.fullNoteStartSec,
            fullNoteEndSec: sl.fullNoteEndSec,
            fullNoteStartBeats: sl.fullNoteStartBeats,
            fullNoteDurationBeats: sl.fullNoteDurationBeats,
            isPercussion: sl.isPercussion,
          });
        }
      }
    }
  }

  activeSlices.sort((a, b) => a.startBeat - b.startBeat);

  // Merge simultaneous treble+bass active intervals to find genuine silence gaps in the player's part
  const mergedBusy: Array<{ startBeat: number; endBeat: number; startSec: number; endSec: number; firstSlice: (typeof activeSlices)[number] }> = [];
  for (const s of activeSlices) {
    const prev = mergedBusy[mergedBusy.length - 1];
    if (prev && s.startBeat <= prev.endBeat + 0.01) {
      prev.endBeat = Math.max(prev.endBeat, s.endBeat);
      prev.endSec = Math.max(prev.endSec, s.endSec);
    } else {
      mergedBusy.push({ startBeat: s.startBeat, endBeat: s.endBeat, startSec: s.startSec, endSec: s.endSec, firstSlice: s });
    }
  }

  const measureAtBeat = (beat: number): number => {
    for (const m of measures) {
      if (beat >= m.startBeatGlobal - 0.001 && beat < m.startBeatGlobal + m.lengthBeats - 0.001) {
        return m.index;
      }
    }
    return Math.max(0, measures.length - 1);
  };

  const restSpans: RestSpan[] = [];
  let prevEndBeat = 0;
  let prevEndSec = 0;

  for (const busy of mergedBusy) {
    const gapBeats = busy.startBeat - prevEndBeat;
    if (gapBeats >= minRestBeats - 0.01) {
      restSpans.push({
        startSec: prevEndSec,
        endSec: busy.startSec,
        startBeatGlobal: prevEndBeat,
        durationBeats: gapBeats,
        startMeasureIndex: measureAtBeat(prevEndBeat),
        endMeasureIndex: measureAtBeat(Math.max(prevEndBeat, busy.startBeat - 0.05)),
        nextNoteLabel: busy.firstSlice.label,
        nextNoteStaff: busy.firstSlice.staff,
        nextNoteMidi: busy.firstSlice.midi,
      });
    }
    prevEndBeat = Math.max(prevEndBeat, busy.endBeat);
    prevEndSec = Math.max(prevEndSec, busy.endSec);
  }

  const heldNoteSpans: HeldNoteSpan[] = [];
  const seenHoldKeys = new Set<string>();
  for (const s of activeSlices) {
    if (!s.isTieOrigin) continue;
    if (s.fullNoteDurationBeats >= minHoldBeats - 0.01) {
      const k = `${s.sourceNoteId}-${Math.round(s.fullNoteStartBeats * 100)}`;
      if (seenHoldKeys.has(k)) continue;
      seenHoldKeys.add(k);
      heldNoteSpans.push({
        sourceNoteId: s.sourceNoteId,
        label: s.label,
        staff: s.staff,
        midi: s.midi,
        startSec: s.fullNoteStartSec,
        endSec: s.fullNoteEndSec,
        startBeatGlobal: s.fullNoteStartBeats,
        durationBeats: s.fullNoteDurationBeats,
        measureIndex: s.measureIndex,
      });
    }
  }

  return { restSpans, heldNoteSpans };
}

export function buildGrandStaffScore(
  midi: ParsedMidi,
  channel: MidiChannelInfo,
  options: ScoreOptions,
  overrideNotes?: RawMidiNote[],
  voiceBadgeLabel?: string
): BuiltScore {
  const isPercussion = channel.isPercussion;
  const audioTransposeSemitones = isPercussion
    ? 0
    : options.transposeScope === 'all-audio'
      ? options.transposeSemitones
      : 0;
  const writtenTransposeSemitones = isPercussion ? 0 : options.transposeSemitones;

  const baseNotes = overrideNotes ?? channel.notes;
  const filteredNotes = overrideNotes
    ? baseNotes
    : applyVoiceFilter(baseNotes, options.voiceFilter, midi.ppq);
  const normalizationOctaves = options.normalizeToMiddleC
    ? computeMiddleCNormalizationOctaves(filteredNotes, writtenTransposeSemitones, isPercussion)
    : 0;
  const totalOctaveShift = isPercussion ? 0 : normalizationOctaves + options.manualOctaveShift;

  const { measures, baseKeyFifths, baseKeyMinor } = buildMeasureSkeleton(midi, channel, {
    timeSigOverride: options.timeSigOverride,
    keySigOverride: options.keySigOverride,
    transposeSemitones: audioTransposeSemitones,
    enharmonicPref: options.enharmonicPref,
    writtenTranspose: writtenTransposeSemitones,
  });

  // Precompute an adaptive quantization step per measure so fast 16th/32nd runs
  // stay crisp and separated without polluting simple bars with fine rests.
  const measureSteps = measures.map((m) =>
    chooseMeasureQuantizeStepBeats(filteredNotes, m.startTick, m.endTick, midi.ppq, options.quantizeGrid)
  );
  const stepAtTick = (tick: number): number => {
    for (let mi = 0; mi < measures.length; mi++) {
      const m = measures[mi]!;
      if (tick >= m.startTick - midi.ppq * 0.04 && tick < m.endTick - midi.ppq * 0.04) {
        return measureSteps[mi]!;
      }
    }
    return measureSteps[measureSteps.length - 1] ?? 0.25;
  };
  const quantizeTick = (tick: number, forceStep?: number) => {
    const step = forceStep ?? stepAtTick(tick);
    const beats = tick / midi.ppq;
    const snapped = Math.round(beats / step) * step;
    return Math.max(0, snapped);
  };

  // Detect simultaneous onsets (within 0.065 beats) to enable clean chord splitting across C4
  const onsetCounts = new Map<number, number>();
  for (const n of filteredNotes) {
    const qb = Math.round(quantizeTick(n.startTick) * 100);
    onsetCounts.set(qb, (onsetCounts.get(qb) ?? 0) + 1);
  }

  // Assign each note to treble or bass with phrase hysteresis
  let prevStaff: 'treble' | 'bass' = 'treble';
  const noteSpans: QuantizedNoteSpan[] = [];
  let writtenMin = 127;
  let writtenMax = 0;

  for (const n of filteredNotes) {
    const rawStartBeat = n.startTick / midi.ppq;
    const localStep = stepAtTick(n.startTick);
    const startBeat = quantizeTick(n.startTick, localStep);
    let endBeat = quantizeTick(n.endTick, localStep);
    if (endBeat <= startBeat + 0.001) endBeat = startBeat + localStep;

    const soundingMidi = isPercussion
      ? n.pitch
      : Math.max(12, Math.min(108, n.pitch + writtenTransposeSemitones));
    const displayMidi = isPercussion
      ? mapDrumPitchToStaff(n.pitch)
      : Math.max(12, Math.min(108, soundingMidi + totalOctaveShift * 12));

    const sTick = Math.round(startBeat * midi.ppq);
    const eTick = Math.round(endBeat * midi.ppq);

    // Reset hysteresis cleanly at new section markers so phrases don't inherit an unrelated low/high clef
    if (measures.some((m) => m.markerText && Math.abs(m.startBeatGlobal - startBeat) < 0.05)) {
      prevStaff = displayMidi >= MIDDLE_C ? 'treble' : 'bass';
    }

    const qb = Math.round(startBeat * 100);
    const isChord = (onsetCounts.get(qb) ?? 1) >= 2;
    const staff: 'treble' | 'bass' = isPercussion
      ? displayMidi >= MIDDLE_C ? 'treble' : 'bass'
      : assignStaff(displayMidi, prevStaff, options.staffSplit, isChord);
    if (!isChord) prevStaff = staff;

    if (displayMidi < writtenMin) writtenMin = displayMidi;
    if (displayMidi > writtenMax) writtenMax = displayMidi;

    noteSpans.push({
      sourceNoteIds: [n.id],
      staff,
      soundingMidis: [isPercussion ? n.pitch : Math.max(0, Math.min(127, n.pitch + audioTransposeSemitones))],
      writtenMidis: [displayMidi],
      rawStartBeat,
      startBeat,
      endBeat,
      startSec: midi.tickToSeconds(sTick),
      endSec: midi.tickToSeconds(eTick),
      startTick: sTick,
      endTick: eTick,
      isPercussion,
    });
  }

  const trebleByMeasure = buildMeasureVoices(
    measures,
    noteSpans,
    'treble',
    midi.ppq,
    midi,
    options.enharmonicPref,
    options.legatoSnap,
    isPercussion
  );
  const bassByMeasure = buildMeasureVoices(
    measures,
    noteSpans,
    'bass',
    midi.ppq,
    midi,
    options.enharmonicPref,
    options.legatoSnap,
    isPercussion
  );

  for (let i = 0; i < measures.length; i++) {
    measures[i]!.trebleSlices = trebleByMeasure[i]!.primary;
    measures[i]!.trebleExtraVoices = trebleByMeasure[i]!.extras;
    measures[i]!.bassSlices = bassByMeasure[i]!.primary;
    measures[i]!.bassExtraVoices = bassByMeasure[i]!.extras;
  }

  const ottavaSpans = isPercussion ? [] : applyOttavaAnnotations(measures, options.ottavaMode);
  finalizeSpellingAndAccidentals(measures, options);

  const { restSpans, heldNoteSpans } = computeRestAndHeldSpans(
    measures,
    options.restCountdownMinBeats,
    options.holdCountdownMinBeats,
    options.enharmonicPref
  );

  if (filteredNotes.length === 0) {
    writtenMin = 60;
    writtenMax = 60;
  }

  const keySigVex = fifthsToVexKey(baseKeyFifths, baseKeyMinor);
  const keySigDisplayName = isPercussion
    ? 'Percussion'
    : formatKeyDisplayName(baseKeyFifths, baseKeyMinor);

  const summaryBadges: string[] = [];
  if (voiceBadgeLabel) {
    summaryBadges.push(voiceBadgeLabel);
  }
  if (isPercussion) {
    summaryBadges.push('Percussion Rhythm Staff');
  } else {
    summaryBadges.push(keySigDisplayName);
    if (options.normalizeToMiddleC && normalizationOctaves !== 0) {
      summaryBadges.push(
        `Normalized ${normalizationOctaves > 0 ? `+${normalizationOctaves}` : normalizationOctaves} oct → C4`
      );
    } else if (options.normalizeToMiddleC) {
      summaryBadges.push('Centered on C4');
    }
    if (options.manualOctaveShift !== 0) {
      summaryBadges.push(`Octave ${options.manualOctaveShift > 0 ? `+${options.manualOctaveShift}` : options.manualOctaveShift}`);
    }
    if (writtenTransposeSemitones !== 0) {
      summaryBadges.push(
        `Transpose ${writtenTransposeSemitones > 0 ? `+${writtenTransposeSemitones}` : writtenTransposeSemitones} st`
      );
    }
    if (ottavaSpans.length > 0) {
      const up = ottavaSpans.filter((o) => o.writtenShift < 0).length;
      const dn = ottavaSpans.filter((o) => o.writtenShift > 0).length;
      const parts: string[] = [];
      if (up > 0) parts.push(`${up}× 8va`);
      if (dn > 0) parts.push(`${dn}× 8vb`);
      summaryBadges.push(parts.join(' · '));
    }
  }

  return {
    channel,
    keySigVex,
    keySigDisplayName,
    keySigFifths: baseKeyFifths,
    keySigMinor: baseKeyMinor,
    normalizationOctaves,
    totalOctaveShift,
    writtenTransposeSemitones,
    audioTransposeSemitones,
    originalMinPitch: channel.minPitch,
    originalMaxPitch: channel.maxPitch,
    writtenMinPitch: writtenMin,
    writtenMaxPitch: writtenMax,
    renderedNoteCount: filteredNotes.length,
    durationSec: measures.length > 0 ? measures[measures.length - 1]!.endSec : midi.durationSec,
    measures,
    ottavaSpans,
    restSpans,
    heldNoteSpans,
    summaryBadges,
  };
}

/** Map common GM drum kit notes to tidy grand-staff visual lanes (kick/toms low, snare/hats high). */
function mapDrumPitchToStaff(pitch: number): number {
  if (pitch === 35 || pitch === 36) return 45; // Kick -> A2 (bass space 1)
  if (pitch === 41 || pitch === 43) return 48; // Floor tom -> C3
  if (pitch === 45 || pitch === 47) return 52; // Mid tom -> E3
  if (pitch === 38 || pitch === 40 || pitch === 37 || pitch === 39) return 72; // Snare -> C5
  if (pitch === 42 || pitch === 44 || pitch === 46) return 79; // Hi-hat -> G5
  if (pitch === 49 || pitch === 51 || pitch === 57 || pitch === 59) return 81; // Cymbals -> A5
  return pitch >= 45 ? 74 : 48;
}

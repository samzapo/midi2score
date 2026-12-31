import type { BuiltScore, ScoreNoteSlice } from '../music/types';
import { midiToShortName } from '../music/theory';

export interface PitchDetectionResult {
  freqHz: number;
  confidence: number; // 0..1 (1 = perfectly periodic)
  rms: number;
  midiFloat: number;
  midiNearest: number;
  cents: number; // -50..+50 relative to midiNearest
}

export interface PitchDetectOptions {
  minFreq?: number;
  maxFreq?: number;
  /** YIN CMNDF threshold (lower = stricter). Default 0.15 */
  threshold?: number;
  /** Minimum RMS amplitude to trigger detection (noise gate). Default 0.012 */
  minRms?: number;
}

export function freqToMidi(freqHz: number): number {
  return 69 + 12 * Math.log2(freqHz / 440);
}

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]!;
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / samples.length);
}

/**
 * Monophonic fundamental-frequency estimator using the YIN autocorrelation algorithm
 * with cumulative mean normalization and parabolic interpolation for sub-cent accuracy.
 */
export function detectPitchYin(
  samples: Float32Array,
  sampleRate: number,
  options: PitchDetectOptions = {}
): PitchDetectionResult | null {
  const minFreq = options.minFreq ?? 65;
  const maxFreq = options.maxFreq ?? 2100;
  const threshold = options.threshold ?? 0.15;
  const minRms = options.minRms ?? 0.012;

  const rms = computeRms(samples);
  if (rms < minRms) return null;

  const maxLag = Math.min(Math.floor(sampleRate / minFreq), Math.floor(samples.length / 2) - 1);
  const minLag = Math.max(2, Math.floor(sampleRate / maxFreq));
  const halfLen = samples.length - maxLag - 1;
  if (halfLen < 64 || maxLag <= minLag) return null;

  const yinLen = maxLag + 1;
  const yin = new Float32Array(yinLen);

  // Step 1: Squared difference function
  for (let tau = 1; tau <= maxLag; tau++) {
    let sum = 0;
    for (let i = 0; i < halfLen; i++) {
      const diff = samples[i]! - samples[i + tau]!;
      sum += diff * diff;
    }
    yin[tau] = sum;
  }

  // Step 2: Cumulative mean normalized difference function (CMNDF)
  yin[0] = 1;
  let runningSum = 0;
  for (let tau = 1; tau <= maxLag; tau++) {
    runningSum += yin[tau]!;
    yin[tau] = runningSum > 0 ? (yin[tau]! * tau) / runningSum : 1;
  }

  // Step 3: Absolute threshold — first local dip below threshold
  let tauEstimate = -1;
  for (let tau = minLag; tau <= maxLag; tau++) {
    if (yin[tau]! < threshold) {
      while (tau + 1 <= maxLag && yin[tau + 1]! < yin[tau]!) {
        tau++;
      }
      tauEstimate = tau;
      break;
    }
  }

  // Fallback: global minimum if still fairly periodic (< 0.28)
  if (tauEstimate === -1) {
    let bestTau = minLag;
    let bestVal = yin[minLag]!;
    for (let tau = minLag + 1; tau <= maxLag; tau++) {
      if (yin[tau]! < bestVal) {
        bestVal = yin[tau]!;
        bestTau = tau;
      }
    }
    if (bestVal > 0.28) return null;
    tauEstimate = bestTau;
  }

  const confidence = Math.max(0, Math.min(1, 1 - yin[tauEstimate]!));

  // Step 4: Parabolic interpolation around tauEstimate
  let refinedTau = tauEstimate;
  if (tauEstimate > 1 && tauEstimate < maxLag) {
    const s0 = yin[tauEstimate - 1]!;
    const s1 = yin[tauEstimate]!;
    const s2 = yin[tauEstimate + 1]!;
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-8) {
      const shift = (s2 - s0) / denom;
      if (Math.abs(shift) < 1) {
        refinedTau = tauEstimate + shift;
      }
    }
  }

  const freqHz = sampleRate / refinedTau;
  if (!Number.isFinite(freqHz) || freqHz < minFreq || freqHz > maxFreq) return null;

  const midiFloat = freqToMidi(freqHz);
  const midiNearest = Math.round(midiFloat);
  const cents = (midiFloat - midiNearest) * 100;

  return { freqHz, confidence, rms, midiFloat, midiNearest, cents };
}

export interface ListenStep {
  index: number;
  measureIndex: number;
  startSec: number;
  endSec: number;
  /** Sounding concert MIDI pitches accepted at this step (any single match advances) */
  targetSoundingMidis: number[];
  /** Written/display labels corresponding to target notes */
  targetLabels: string[];
  /** Slice IDs rendered at this step for visual highlighting */
  sliceIds: string[];
}

/**
 * Extracts an ordered sequence of playable target steps from a built score.
 * Simultaneous notes/chords across staves or voices (within 45 ms) are grouped so
 * playing any note in the chord on key advances cleanly.
 */
export function buildListenSteps(score: BuiltScore): ListenStep[] {
  const candidates: Array<{ slice: ScoreNoteSlice; measureIndex: number }> = [];

  for (const m of score.measures) {
    const allVoices = [
      m.trebleSlices,
      m.bassSlices,
      ...m.trebleExtraVoices,
      ...m.bassExtraVoices,
    ];
    for (const voice of allVoices) {
      for (const sl of voice) {
        if (!sl.isRest && sl.isTieOrigin && sl.soundingMidis.length > 0 && !sl.isPercussion) {
          candidates.push({ slice: sl, measureIndex: m.index });
        }
      }
    }
  }

  candidates.sort((a, b) => a.slice.startSec - b.slice.startSec);

  const steps: ListenStep[] = [];
  const ONSET_TOL_SEC = 0.045;

  for (const { slice, measureIndex } of candidates) {
    const prev = steps[steps.length - 1];
    if (prev && Math.abs(slice.startSec - prev.startSec) <= ONSET_TOL_SEC) {
      prev.endSec = Math.max(prev.endSec, slice.endSec);
      if (!prev.sliceIds.includes(slice.id)) prev.sliceIds.push(slice.id);
      for (let i = 0; i < slice.soundingMidis.length; i++) {
        const midi = slice.soundingMidis[i]!;
        if (!prev.targetSoundingMidis.includes(midi)) {
          prev.targetSoundingMidis.push(midi);
          const lbl = slice.pitches[i]
            ? `${slice.pitches[i]!.letter}${slice.pitches[i]!.accidental === '#' ? '♯' : slice.pitches[i]!.accidental === 'b' ? '♭' : ''}`
            : midiToShortName(midi).replace(/\d+$/, '');
          if (!prev.targetLabels.includes(lbl)) prev.targetLabels.push(lbl);
        }
      }
      continue;
    }

    const midis: number[] = [];
    const labels: string[] = [];
    for (let i = 0; i < slice.soundingMidis.length; i++) {
      const midi = slice.soundingMidis[i]!;
      if (!midis.includes(midi)) {
        midis.push(midi);
        const p = slice.pitches[i];
        const lbl = p
          ? `${p.letter}${p.accidental === '#' ? '♯' : p.accidental === 'b' ? '♭' : ''}`
          : midiToShortName(midi).replace(/\d+$/, '');
        if (!labels.includes(lbl)) labels.push(lbl);
      }
    }

    steps.push({
      index: steps.length,
      measureIndex,
      startSec: slice.startSec,
      endSec: slice.endSec,
      targetSoundingMidis: midis,
      targetLabels: labels,
      sliceIds: [slice.id],
    });
  }

  return steps;
}

export interface ListenMatchResult {
  matched: boolean;
  matchedMidi: number | null;
  centsError: number;
}

/**
 * Checks whether a detected pitch matches ANY note in the target step/chord.
 * When anyOctave is true, matches pitch class regardless of register.
 */
export function matchesListenStep(
  detectedMidiFloat: number,
  step: ListenStep,
  options: { toleranceCents: number; anyOctave: boolean }
): ListenMatchResult {
  const { toleranceCents, anyOctave } = options;
  let bestMidi: number | null = null;
  let bestAbsCents = Infinity;
  let bestSignedCents = 0;

  for (const target of step.targetSoundingMidis) {
    const diffSemitones = anyOctave
      ? ((((detectedMidiFloat - target) % 12) + 18) % 12) - 6
      : detectedMidiFloat - target;
    const cents = diffSemitones * 100;
    const absCents = Math.abs(cents);
    if (absCents < bestAbsCents) {
      bestAbsCents = absCents;
      bestSignedCents = cents;
      bestMidi = target;
    }
  }

  return {
    matched: bestMidi !== null && bestAbsCents <= toleranceCents,
    matchedMidi: bestMidi,
    centsError: bestSignedCents,
  };
}

export type RepeatTransition = 'none' | 'same-pitch' | 'octave-jump';

/**
 * Classifies how the upcoming target step relates to the note just matched:
 * - 'octave-jump': shares a pitch class (mod 12) in a different octave (e.g. D4 -> D5)
 * - 'same-pitch': exact same MIDI pitch (e.g. D4 -> D4)
 * - 'none': unrelated pitch transition
 */
export function classifyRepeatTransition(
  prevMatchedMidi: number | null,
  nextStep: ListenStep
): RepeatTransition {
  if (prevMatchedMidi === null) return 'none';
  const prevPc = ((prevMatchedMidi % 12) + 12) % 12;
  let hasOctaveJump = false;
  for (const target of nextStep.targetSoundingMidis) {
    if (target === prevMatchedMidi) return 'same-pitch';
    if (((target % 12) + 12) % 12 === prevPc && Math.abs(target - prevMatchedMidi) >= 11) {
      hasOctaveJump = true;
    }
  }
  return hasOctaveJump ? 'octave-jump' : 'none';
}

/**
 * Evaluates a step during an active octave-jump guard: the detected pitch must move
 * to the shifted octave relative to what the player actually played (so playing a whole
 * song shifted down an octave still works, e.g. D3 -> D4 for a written D4 -> D5 jump,
 * while holding D4 never falsely triggers D5).
 */
export function matchesOctaveJumpPitch(
  detectedMidiFloat: number,
  prevDetectedMidi: number,
  prevTargetMidi: number,
  nextStep: ListenStep,
  toleranceCents: number
): boolean {
  const prevPc = ((prevTargetMidi % 12) + 12) % 12;
  for (const target of nextStep.targetSoundingMidis) {
    if (((target % 12) + 12) % 12 !== prevPc) continue;
    const expectedShift = target - prevTargetMidi;
    if (Math.abs(expectedShift) < 11) continue;
    const expectedDetectedMidi = prevDetectedMidi + expectedShift;
    if (Math.abs((detectedMidiFloat - expectedDetectedMidi) * 100) <= toleranceCents) {
      return true;
    }
  }
  return false;
}

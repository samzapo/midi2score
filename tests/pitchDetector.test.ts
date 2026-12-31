import { describe, expect, it } from 'vitest';
import {
  buildListenSteps,
  classifyRepeatTransition,
  detectPitchYin,
  matchesListenStep,
  matchesOctaveJumpPitch,
  midiToFreq,
  type ListenStep,
} from '../src/audio/pitchDetector';
import { parseMidiBuffer } from '../src/midi/parser';
import { createSampleMidiBytes } from '../src/midi/sampleMidi';
import { buildGrandStaffScore } from '../src/music/grandStaff';
import { DEFAULT_SCORE_OPTIONS } from '../src/music/types';

function makeTone(freqHz: number, sampleRate = 48000, len = 2048, harmonics = [1.0]): Float32Array {
  const buf = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    let val = 0;
    for (let h = 0; h < harmonics.length; h++) {
      val += harmonics[h]! * Math.sin((2 * Math.PI * freqHz * (h + 1) * i) / sampleRate);
    }
    buf[i] = val * 0.25;
  }
  return buf;
}

describe('pitchDetector (YIN)', () => {
  it('detects pure sine frequencies accurately across bass to flute registers', () => {
    const cases = [
      { midi: 40, name: 'E2' },
      { midi: 60, name: 'C4' },
      { midi: 69, name: 'A4' },
      { midi: 84, name: 'C6' },
    ];
    for (const c of cases) {
      const targetHz = midiToFreq(c.midi);
      const res = detectPitchYin(makeTone(targetHz, 48000, 2048), 48000);
      expect(res, c.name).not.toBeNull();
      expect(res!.midiNearest).toBe(c.midi);
      expect(Math.abs(res!.cents)).toBeLessThan(8);
    }
  });

  it('locks onto the fundamental even with strong upper harmonics', () => {
    const targetHz = midiToFreq(65); // F4
    const buf = makeTone(targetHz, 44100, 2048, [0.8, 1.0, 0.55, 0.25]);
    const res = detectPitchYin(buf, 44100);
    expect(res).not.toBeNull();
    expect(res!.midiNearest).toBe(65);
    expect(Math.abs(res!.cents)).toBeLessThan(10);
  });

  it('rejects silence below the noise gate', () => {
    const quiet = new Float32Array(2048);
    for (let i = 0; i < quiet.length; i++) {
      quiet[i] = 0.002 * Math.sin(i * 0.1);
    }
    expect(detectPitchYin(quiet, 48000, { minRms: 0.012 })).toBeNull();
  });

  it('matches any single note in a chord and respects anyOctave toggle', () => {
    const chordStep: ListenStep = {
      index: 0,
      measureIndex: 0,
      startSec: 0,
      endSec: 1,
      targetSoundingMidis: [60, 64, 67], // C major triad
      targetLabels: ['C', 'E', 'G'],
      sliceIds: ['s1'],
    };

    // Playing E in same octave matches
    expect(matchesListenStep(64.15, chordStep, { toleranceCents: 45, anyOctave: false }).matched).toBe(true);
    // Playing G an octave higher matches only when anyOctave is enabled
    expect(matchesListenStep(79.05, chordStep, { toleranceCents: 45, anyOctave: true }).matched).toBe(true);
    expect(matchesListenStep(79.05, chordStep, { toleranceCents: 45, anyOctave: false }).matched).toBe(false);
    // Playing F# (off-chord) does not match
    expect(matchesListenStep(66.0, chordStep, { toleranceCents: 45, anyOctave: true }).matched).toBe(false);
    // Playing C slightly out of tolerance does not match
    expect(matchesListenStep(60.6, chordStep, { toleranceCents: 45, anyOctave: true }).matched).toBe(false);
  });

  it('builds ordered listen steps from a real score without rests or tie continuations', () => {
    const midi = parseMidiBuffer(createSampleMidiBytes(), 'sample.mid');
    const ch = midi.channels.find((c) => !c.isPercussion)!;
    const score = buildGrandStaffScore(midi, ch, { ...DEFAULT_SCORE_OPTIONS, selectedChannelKey: ch.key });
    const steps = buildListenSteps(score);

    expect(steps.length).toBeGreaterThan(10);
    for (let i = 1; i < steps.length; i++) {
      expect(steps[i]!.startSec).toBeGreaterThanOrEqual(steps[i - 1]!.startSec);
    }
    expect(steps.every((s) => s.targetSoundingMidis.length >= 1 && s.sliceIds.length >= 1)).toBe(true);
  });

  it('classifies octave jumps vs same-pitch repeats and requires actual octave shift', () => {
    const d4Step: ListenStep = {
      index: 0,
      measureIndex: 3,
      startSec: 5,
      endSec: 5.2,
      targetSoundingMidis: [62], // D4
      targetLabels: ['D'],
      sliceIds: ['d4'],
    };
    const d5Step: ListenStep = {
      index: 1,
      measureIndex: 3,
      startSec: 5.2,
      endSec: 5.5,
      targetSoundingMidis: [74], // D5 (+12 semitones)
      targetLabels: ['D'],
      sliceIds: ['d5'],
    };

    expect(classifyRepeatTransition(62, d5Step)).toBe('octave-jump');
    expect(classifyRepeatTransition(62, d4Step)).toBe('same-pitch');
    expect(classifyRepeatTransition(64, d5Step)).toBe('none');

    // Holding D4 must NOT satisfy the D4 -> D5 octave jump
    expect(matchesOctaveJumpPitch(62.05, 62, 62, d5Step, 45)).toBe(false);
    // Actually jumping up to D5 DOES satisfy D4 -> D5
    expect(matchesOctaveJumpPitch(74.08, 62, 62, d5Step, 45)).toBe(true);
    // Playing shifted down 1 octave (D3 -> D4) also satisfies written D4 -> D5 jump
    expect(matchesOctaveJumpPitch(50.0, 50, 62, d5Step, 45)).toBe(false);
    expect(matchesOctaveJumpPitch(62.0, 50, 62, d5Step, 45)).toBe(true);
  });
});

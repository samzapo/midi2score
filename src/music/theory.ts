import type {
  EnharmonicPreference,
  KeySigEvent,
  MidiChannelInfo,
  NoteLetterMode,
  SpelledPitch,
} from './types';

export type PitchLetter = 'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B';
export type AccidentalSymbol = '' | '#' | 'b' | '##' | 'bb';

const LETTERS: PitchLetter[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const LETTER_TO_PC: Record<PitchLetter, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

const SHARP_ORDER: PitchLetter[] = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
const FLAT_ORDER: PitchLetter[] = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];

const MAJOR_KEY_BY_FIFTHS: Record<number, string> = {
  [-7]: 'Cb', [-6]: 'Gb', [-5]: 'Db', [-4]: 'Ab', [-3]: 'Eb', [-2]: 'Bb', [-1]: 'F',
  0: 'C',
  1: 'G', 2: 'D', 3: 'A', 4: 'E', 5: 'B', 6: 'F#', 7: 'C#',
};

const MINOR_KEY_BY_FIFTHS: Record<number, string> = {
  [-7]: 'Abm', [-6]: 'Ebm', [-5]: 'Bbm', [-4]: 'Fm', [-3]: 'Cm', [-2]: 'Gm', [-1]: 'Dm',
  0: 'Am',
  1: 'Em', 2: 'Bm', 3: 'F#m', 4: 'C#m', 5: 'G#m', 6: 'D#m', 7: 'A#m',
};

const VEX_KEY_TO_INFO = new Map<string, { fifths: number; minor: boolean }>();
for (const [k, v] of Object.entries(MAJOR_KEY_BY_FIFTHS)) {
  VEX_KEY_TO_INFO.set(v, { fifths: Number(k), minor: false });
}
for (const [k, v] of Object.entries(MINOR_KEY_BY_FIFTHS)) {
  VEX_KEY_TO_INFO.set(v, { fifths: Number(k), minor: true });
}

export const KEY_SIG_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'auto', label: 'Auto (from MIDI)' },
  { value: 'C', label: 'C Major (0)' },
  { value: 'G', label: 'G Major (1♯)' },
  { value: 'D', label: 'D Major (2♯)' },
  { value: 'A', label: 'A Major (3♯)' },
  { value: 'E', label: 'E Major (4♯)' },
  { value: 'B', label: 'B Major (5♯)' },
  { value: 'F#', label: 'F♯ Major (6♯)' },
  { value: 'Gb', label: 'G♭ Major (6♭)' },
  { value: 'Db', label: 'D♭ Major (5♭)' },
  { value: 'Ab', label: 'A♭ Major (4♭)' },
  { value: 'Eb', label: 'E♭ Major (3♭)' },
  { value: 'Bb', label: 'B♭ Major (2♭)' },
  { value: 'F', label: 'F Major (1♭)' },
  { value: 'Am', label: 'A Minor (0)' },
  { value: 'Em', label: 'E Minor (1♯)' },
  { value: 'Bm', label: 'B Minor (2♯)' },
  { value: 'F#m', label: 'F♯ Minor (3♯)' },
  { value: 'C#m', label: 'C♯ Minor (4♯)' },
  { value: 'Dm', label: 'D Minor (1♭)' },
  { value: 'Gm', label: 'G Minor (2♭)' },
  { value: 'Cm', label: 'C Minor (3♭)' },
  { value: 'Fm', label: 'F Minor (4♭)' },
  { value: 'Bbm', label: 'B♭ Minor (5♭)' },
];

export const TRANSPOSE_PRESETS: Array<{ label: string; semitones: number }> = [
  { label: 'Concert C (0)', semitones: 0 },
  { label: 'B♭ Tenor/Soprano/Clarinet (+2)', semitones: 2 },
  { label: 'E♭ Alto/Bari Sax (+9)', semitones: 9 },
  { label: 'E♭ Alto Sax 8vb (−3)', semitones: -3 },
  { label: 'F French Horn (+7)', semitones: 7 },
  { label: 'G Alto Flute (+5)', semitones: 5 },
  { label: 'B♭ (−10)', semitones: -10 },
];

export function fifthsToVexKey(fifths: number, minor: boolean): string {
  const clamped = Math.max(-7, Math.min(7, Math.round(fifths)));
  return (minor ? MINOR_KEY_BY_FIFTHS[clamped] : MAJOR_KEY_BY_FIFTHS[clamped]) ?? 'C';
}

export function vexKeyToInfo(vexKey: string): { fifths: number; minor: boolean } {
  return VEX_KEY_TO_INFO.get(vexKey) ?? { fifths: 0, minor: false };
}

export function formatKeyDisplayName(fifths: number, minor: boolean): string {
  const v = fifthsToVexKey(fifths, minor);
  const pretty = v.replace('#', '♯').replace('b', '♭').replace('m', ' Minor');
  return minor ? pretty : `${pretty} Major`;
}

export function keySigAccidentalsMap(fifths: number): Record<PitchLetter, number> {
  const map: Record<PitchLetter, number> = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 };
  if (fifths > 0) {
    for (let i = 0; i < Math.min(7, fifths); i++) map[SHARP_ORDER[i]!] = 1;
  } else if (fifths < 0) {
    for (let i = 0; i < Math.min(7, -fifths); i++) map[FLAT_ORDER[i]!] = -1;
  }
  return map;
}

/** Transpose a key signature around the circle of fifths, choosing the simplest enharmonic (|fifths| <= 6). */
export function transposeKeyFifths(
  fifths: number,
  semitones: number,
  pref: EnharmonicPreference = 'auto'
): number {
  const shift = ((semitones % 12) + 12) % 12;
  if (shift === 0) return fifths;
  // Each semitone moves +7 steps around circle of fifths (mod 12)
  const raw = fifths + ((shift * 7) % 12);
  let normalized = ((raw + 6) % 12 + 12) % 12 - 6; // -6..+5
  if (pref === 'sharp' && normalized < 0 && normalized + 12 <= 7) {
    normalized += 12;
  } else if (pref === 'flat' && normalized > 0 && normalized - 12 >= -7) {
    normalized -= 12;
  } else if (normalized === -6 && pref === 'sharp') {
    normalized = 6;
  }
  return Math.max(-7, Math.min(7, normalized));
}

// Krumhansl-Schmuckler tonal profiles
const KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function pearson(a: number[], b: number[]): number {
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < 12; i++) {
    sumA += a[i]!;
    sumB += b[i]!;
  }
  const meanA = sumA / 12;
  const meanB = sumB / 12;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < 12; i++) {
    const da = a[i]! - meanA;
    const db = b[i]! - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  if (denA === 0 || denB === 0) return -1;
  return num / Math.sqrt(denA * denB);
}

const PC_TO_MAJOR_FIFTHS = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];
const PC_TO_MINOR_FIFTHS = [-3, 4, -1, -6, 1, -4, 3, -2, 5, 0, -5, 2];

export function detectKeyFromChannel(
  channel: MidiChannelInfo,
  midiKeySigs: KeySigEvent[]
): { fifths: number; minor: boolean } {
  if (midiKeySigs.length > 0) {
    return { fifths: midiKeySigs[0]!.sf, minor: midiKeySigs[0]!.minor };
  }
  if (channel.isPercussion || channel.notes.length === 0) {
    return { fifths: 0, minor: false };
  }

  const profile = new Array<number>(12).fill(0);
  for (const n of channel.notes) {
    const dur = Math.max(0.05, n.endSec - n.startSec);
    profile[n.pitch % 12] = (profile[n.pitch % 12] ?? 0) + dur;
  }

  let bestScore = -Infinity;
  let bestFifths = 0;
  let bestMinor = false;

  for (let tonic = 0; tonic < 12; tonic++) {
    const rotated = new Array<number>(12);
    for (let i = 0; i < 12; i++) {
      rotated[i] = profile[(tonic + i) % 12] ?? 0;
    }
    const maj = pearson(rotated, KS_MAJOR);
    if (maj > bestScore) {
      bestScore = maj;
      bestFifths = PC_TO_MAJOR_FIFTHS[tonic] ?? 0;
      bestMinor = false;
    }
    const min = pearson(rotated, KS_MINOR);
    if (min > bestScore) {
      bestScore = min;
      bestFifths = PC_TO_MINOR_FIFTHS[tonic] ?? 0;
      bestMinor = true;
    }
  }

  return { fifths: bestFifths, minor: bestMinor };
}

const SHARP_SPELLING: Array<[PitchLetter, AccidentalSymbol]> = [
  ['C', ''], ['C', '#'], ['D', ''], ['D', '#'], ['E', ''],
  ['F', ''], ['F', '#'], ['G', ''], ['G', '#'], ['A', ''], ['A', '#'], ['B', ''],
];

const FLAT_SPELLING: Array<[PitchLetter, AccidentalSymbol]> = [
  ['C', ''], ['D', 'b'], ['D', ''], ['E', 'b'], ['E', ''],
  ['F', ''], ['G', 'b'], ['G', ''], ['A', 'b'], ['A', ''], ['B', 'b'], ['B', ''],
];

const ACC_TO_OFFSET: Record<AccidentalSymbol, number> = {
  '': 0, '#': 1, 'b': -1, '##': 2, 'bb': -2,
};

function offsetToAcc(offset: number): AccidentalSymbol {
  if (offset === 1) return '#';
  if (offset === -1) return 'b';
  if (offset === 2) return '##';
  if (offset === -2) return 'bb';
  return '';
}

export function spellMidiPitch(
  midi: number,
  keyFifths: number,
  pref: EnharmonicPreference = 'auto'
): { letter: PitchLetter; accidental: AccidentalSymbol; octave: number; diatonicStep: number; vexKey: string } {
  const safeMidi = Math.max(12, Math.min(108, Math.round(midi)));
  const pc = ((safeMidi % 12) + 12) % 12;
  const keyMap = keySigAccidentalsMap(keyFifths);

  // First check if pc matches any diatonic degree of the active key signature directly!
  let letter: PitchLetter | null = null;
  let acc: AccidentalSymbol = '';
  for (const l of LETTERS) {
    const kOffset = keyMap[l];
    if (((LETTER_TO_PC[l] + kOffset) % 12 + 12) % 12 === pc) {
      letter = l;
      acc = offsetToAcc(kOffset);
      break;
    }
  }

  // Otherwise spell chromatically respecting user pref or key signature tendency
  if (letter === null) {
    const useFlats = pref === 'flat' ? true : pref === 'sharp' ? false : keyFifths < 0;
    const table = useFlats ? FLAT_SPELLING : SHARP_SPELLING;
    [letter, acc] = table[pc]!;
  }

  const accOffset = ACC_TO_OFFSET[acc];
  // Octave satisfies: (octave + 1) * 12 + LETTER_TO_PC[letter] + accOffset === safeMidi
  const octave = Math.round((safeMidi - LETTER_TO_PC[letter] - accOffset) / 12) - 1;
  const diatonicStep = octave * 7 + LETTERS.indexOf(letter);
  const vexKey = `${letter.toLowerCase()}${acc}/${octave}`;

  return { letter, accidental: acc, octave, diatonicStep, vexKey };
}

export function midiToShortName(
  midi: number,
  keyFifths = 0,
  pref: EnharmonicPreference = 'auto'
): string {
  const s = spellMidiPitch(midi, keyFifths, pref);
  const prettyAcc = s.accidental.replace(/#/g, '♯').replace(/b/g, '♭');
  return `${s.letter}${prettyAcc}${s.octave}`;
}

const SOLFEGE_MAP: Record<PitchLetter, string> = {
  C: 'Do', D: 'Re', E: 'Mi', F: 'Fa', G: 'Sol', A: 'La', B: 'Si',
};

export function formatNoteLetterText(pitch: SpelledPitch, mode: NoteLetterMode): string {
  if (mode === 'off') return '';
  if (mode === 'letter') return pitch.letter;
  if (mode === 'solfege') {
    const base = SOLFEGE_MAP[pitch.letter];
    const acc = pitch.accidental === '#' ? '♯' : pitch.accidental === 'b' ? '♭' : '';
    return `${base}${acc}`;
  }
  const prettyAcc =
    pitch.accidental === '#' ? '♯'
    : pitch.accidental === 'b' ? '♭'
    : pitch.accidental === '##' ? '𝄪'
    : pitch.accidental === 'bb' ? '𝄫'
    : '';
  if (mode === 'letterOct') {
    return `${pitch.letter}${prettyAcc}${pitch.octave}`;
  }
  // 'letterAcc': compact accidental before letter when altered (matches EZ-Play style!)
  return prettyAcc ? `${prettyAcc}${pitch.letter}` : pitch.letter;
}

export class MeasureAccidentalTracker {
  private keyMap: Record<PitchLetter, number>;
  private active = new Map<string, number>();

  constructor(fifths: number) {
    this.keyMap = keySigAccidentalsMap(fifths);
  }

  resolve(letter: PitchLetter, accidental: AccidentalSymbol, octave: number): SpelledPitch['displayAccidental'] {
    const target = ACC_TO_OFFSET[accidental];
    const key = `${letter}${octave}`;
    const prev = this.active.has(key) ? this.active.get(key)! : this.keyMap[letter];
    if (prev === target) {
      return '';
    }
    this.active.set(key, target);
    if (target === 0) return 'n';
    if (target === 1) return '#';
    if (target === -1) return 'b';
    if (target === 2) return '##';
    return 'bb';
  }
}

export function notePitchColor(letter: PitchLetter): string {
  // High-contrast Boomwhacker-inspired muted studio palette (legible with white text)
  switch (letter) {
    case 'C': return '#c83e3b';
    case 'D': return '#d96b1f';
    case 'E': return '#b88b00';
    case 'F': return '#2e8b57';
    case 'G': return '#0f7e8a';
    case 'A': return '#2f5cb8';
    case 'B': return '#7b3fa0';
  }
}

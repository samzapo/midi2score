export interface TempoEvent {
  tick: number;
  microsecondsPerQuarter: number;
  bpm: number;
  startSec: number;
}

export interface TimeSigEvent {
  tick: number;
  numerator: number;
  denominator: number;
}

export interface KeySigEvent {
  tick: number;
  /** -7 (7 flats) .. +7 (7 sharps) */
  sf: number;
  /** 0 = major, 1 = minor */
  minor: boolean;
}

export interface TextMarker {
  tick: number;
  sec: number;
  text: string;
  type: 'marker' | 'lyric' | 'text';
}

export interface ProgramEvent {
  tick: number;
  program: number;
}

export interface ControlEvent {
  tick: number;
  controller: number;
  value: number;
}

export interface RawMidiNote {
  id: number;
  port: number;
  channel: number; // 0..15
  pitch: number; // 0..127
  velocity: number; // 1..127
  startTick: number;
  endTick: number;
  startSec: number;
  endSec: number;
  program: number;
  trackIndex: number;
}

export interface MidiChannelInfo {
  /** Unique key: `${port}:${channel}` */
  key: string;
  port: number;
  channel: number; // 0..15
  isPercussion: boolean;
  name: string;
  trackNames: string[];
  program: number; // primary GM program (0..127)
  instrumentName: string;
  noteCount: number;
  minPitch: number;
  maxPitch: number;
  initialVolume: number; // 0..127
  initialPan: number; // 0..127
  notes: RawMidiNote[];
  programChanges: ProgramEvent[];
}

export interface ParsedMidi {
  title: string;
  fileName: string;
  format: number;
  ppq: number;
  durationTicks: number;
  durationSec: number;
  tempos: TempoEvent[];
  timeSigs: TimeSigEvent[];
  keySigs: KeySigEvent[];
  markers: TextMarker[];
  lyrics: TextMarker[];
  channels: MidiChannelInfo[];
  hasMultiplePorts: boolean;
  tickToSeconds: (tick: number) => number;
  secondsToTick: (sec: number) => number;
}

export type NoteLetterMode = 'off' | 'letter' | 'letterAcc' | 'letterOct' | 'solfege';
export type ViewMode = 'scroll' | 'twopage';
export type KaraokeAudioMode = 'all' | 'mute-mine' | 'solo-mine';
export type QuantizeGrid = 'auto' | '4' | '8' | '16' | '32';
export type VoiceFilterMode = 'full' | 'melody' | 'bass';
export type EnharmonicPreference = 'auto' | 'sharp' | 'flat';
export type OttavaMode = 'auto' | '8v-only' | 'off';
export type StaffSplitMode = 'auto' | 'c4' | 'treble' | 'bass';
export type ThemeMode = 'ivory' | 'white' | 'dark';
export type TransposeScope = 'written' | 'all-audio';
export type BackingPreset = 'auto' | 'piano' | 'pad' | 'organ' | 'chip';
export type SoloVoice = 'auto' | 'piano' | 'epiano' | 'sax' | 'flute' | 'lead' | 'strings' | 'pluck';
export type ReverbLevel = 'off' | 'room' | 'hall';
export type DelayLevel = 'off' | 'subtle' | 'ambient';
export type PageTurnMode = 'book' | 'half';
export type CountdownUnit = 'beats' | 'seconds' | 'both';

export interface ScoreOptions {
  selectedChannelKey: string;
  /** Optional voice layer index within selectedChannelKey (null = all voices) */
  selectedVoiceIndex: number | null;
  /** Semitones -12..+12 */
  transposeSemitones: number;
  /** Whether transpose shifts only the displayed score (instrument key) or all audio */
  transposeScope: TransposeScope;
  /** Automatically normalize octave to Middle C (C4 = 60) */
  normalizeToMiddleC: boolean;
  /** Additional manual octave shift -3..+3 applied to score display */
  manualOctaveShift: number;
  /** Note-letter inside notehead display mode */
  noteLetters: NoteLetterMode;
  /** Color-code noteheads by pitch class (subtle, readable) */
  colorCodedNotes: boolean;
  /** 'auto' uses MIDI time signatures, or override like '4/4', '3/4', '6/8' */
  timeSigOverride: string;
  /** 'auto' uses MIDI key signature / Krumhansl-Schmuckler, or explicit key like 'C', 'G', 'F', 'Dm' */
  keySigOverride: string;
  enharmonicPref: EnharmonicPreference;
  quantizeGrid: QuantizeGrid;
  /** 0..1 strength for filling tiny staccato gaps into cleaner note durations */
  legatoSnap: number;
  voiceFilter: VoiceFilterMode;
  staffSplit: StaffSplitMode;
  ottavaMode: OttavaMode;
  /** Show courtesy naturals / measure numbers */
  showMeasureNumbers: boolean;
  showLyrics: boolean;
  showMarkers: boolean;
  /** Show chord symbols above treble? No, optional future. Keep measuresPerLine */
  measuresPerLine: number; // 0 = auto
  /** Minimum rest duration in beats to show countdown HUD */
  restCountdownMinBeats: number;
  /** Minimum held note duration in beats to show hold countdown HUD */
  holdCountdownMinBeats: number;
  countdownUnit: CountdownUnit;
  /** View & theme */
  viewMode: ViewMode;
  pageTurnMode: PageTurnMode;
  theme: ThemeMode;
  /** Smooth scroll target vertical ratio (0.25..0.60, default 0.42) */
  scrollAnchorRatio: number;
  /** Playback & audio */
  tempoScale: number; // 0.5..1.5
  karaokeMode: KaraokeAudioMode;
  soloVoice: SoloVoice;
  backingPreset: BackingPreset;
  reverb: ReverbLevel;
  delay: DelayLevel;
  chorus: boolean;
  toneCutoff: number; // 800..12000 Hz
  masterVolume: number; // 0..1
  myPartVolume: number; // 0..1
  accompanimentVolume: number; // 0..1
  metronomeEnabled: boolean;
  metronomeVolume: number; // 0..1
  countInBars: number; // 0, 1, 2
  /** Optional A-B loop (1-based inclusive measure numbers, null = off) */
  loopStartMeasure: number | null;
  loopEndMeasure: number | null;
  /** Channel mute overrides for accompaniment mixer */
  mutedChannels: Record<string, boolean>;
  /** Channel volume trims (0..1.5) */
  channelVolumes: Record<string, number>;
  /** Microphone wait-mode listening preferences */
  micDeviceId: string;
  micSensitivity: number; // RMS gate 0.004..0.06
  listenToleranceCents: number; // 20..75 cents
  listenAnyOctave: boolean;
  listenHoldMs: number; // 25..160 ms steady match before advancing
}

export const DEFAULT_SCORE_OPTIONS: ScoreOptions = {
  selectedChannelKey: '',
  selectedVoiceIndex: null,
  transposeSemitones: 0,
  transposeScope: 'written',
  normalizeToMiddleC: true,
  manualOctaveShift: 0,
  noteLetters: 'letterAcc',
  colorCodedNotes: false,
  timeSigOverride: 'auto',
  keySigOverride: 'auto',
  enharmonicPref: 'auto',
  quantizeGrid: 'auto',
  legatoSnap: 0.35,
  voiceFilter: 'full',
  staffSplit: 'auto',
  ottavaMode: 'auto',
  showMeasureNumbers: true,
  showLyrics: true,
  showMarkers: true,
  measuresPerLine: 0,
  restCountdownMinBeats: 4,
  holdCountdownMinBeats: 3,
  countdownUnit: 'beats',
  viewMode: 'scroll',
  pageTurnMode: 'book',
  theme: 'ivory',
  scrollAnchorRatio: 0.42,
  tempoScale: 1.0,
  karaokeMode: 'mute-mine',
  soloVoice: 'auto',
  backingPreset: 'auto',
  reverb: 'room',
  delay: 'off',
  chorus: false,
  toneCutoff: 7500,
  masterVolume: 0.85,
  myPartVolume: 0.85,
  accompanimentVolume: 0.8,
  metronomeEnabled: false,
  metronomeVolume: 0.45,
  countInBars: 0,
  loopStartMeasure: null,
  loopEndMeasure: null,
  mutedChannels: {},
  channelVolumes: {},
  micDeviceId: '',
  micSensitivity: 0.012,
  listenToleranceCents: 45,
  listenAnyOctave: true,
  listenHoldMs: 65,
};

export interface SpelledPitch {
  midi: number;
  letter: 'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B';
  accidental: '' | '#' | 'b' | '##' | 'bb';
  /** Display accidental needed after checking key signature + measure state */
  displayAccidental: '' | '#' | 'b' | 'n' | '##' | 'bb';
  octave: number;
  /** VexFlow key string e.g. "c#/4" */
  vexKey: string;
  /** Diatonic step index (C0 = 0, D0 = 1, ..., C4 = 28) */
  diatonicStep: number;
}

export interface ScoreNoteSlice {
  /** Unique slice ID across score */
  id: string;
  /** Original raw note IDs included in this chord/slice */
  sourceNoteIds: number[];
  staff: 'treble' | 'bass';
  /** Offset from start of measure in quarter-note beats */
  offsetBeats: number;
  /** Quantized duration in quarter-note beats */
  durationBeats: number;
  /** VexFlow duration token e.g. 'w', 'h', 'q', '8', '16' */
  vexDuration: string;
  dots: number;
  isRest: boolean;
  /** Sounding pitches (after user transposition if applicable, before display octave/ottava) */
  soundingMidis: number[];
  /** Displayed written MIDI pitches (after Middle-C normalization & ottava shift) */
  writtenMidis: number[];
  /** Spelled pitches for rendering & note letters */
  pitches: SpelledPitch[];
  /** Ottava shift applied to this slice in semitones: -24, -12, 0, +12, +24 */
  ottavaShift: number;
  /** Tie flags aligned by chord note index (or single boolean for tie from prev / to next) */
  tieFromPrev: boolean;
  tieToNext: boolean;
  /** Exact wall-clock timing (at tempoScale = 1.0) */
  startSec: number;
  endSec: number;
  startTick: number;
  endTick: number;
  /** Duration of the full tied note (sum across ties) for hold countdowns */
  fullNoteStartSec: number;
  fullNoteEndSec: number;
  fullNoteStartBeats: number;
  fullNoteDurationBeats: number;
  /** True only for the first slice of a tied note */
  isTieOrigin: boolean;
  /** True if this note belongs to a percussion channel */
  isPercussion: boolean;
}

export interface OttavaSpan {
  id: string;
  staff: 'treble' | 'bass';
  /** '8va' (play 1 oct higher), '15ma' (+2 oct), '8vb' (-1 oct), '15mb' (-2 oct) */
  label: '8va' | '15ma' | '8vb' | '15mb';
  /** Semitone shift applied to written pitch (e.g., -12 for 8va display!) */
  writtenShift: number;
  startMeasureIndex: number;
  endMeasureIndex: number;
  startSliceId: string;
  endSliceId: string;
}

export interface RestSpan {
  startSec: number;
  endSec: number;
  startBeatGlobal: number;
  durationBeats: number;
  startMeasureIndex: number;
  endMeasureIndex: number;
  nextNoteLabel: string;
  nextNoteStaff: 'treble' | 'bass';
  nextNoteMidi: number;
}

export interface HeldNoteSpan {
  sourceNoteId: number;
  label: string;
  staff: 'treble' | 'bass';
  midi: number;
  startSec: number;
  endSec: number;
  startBeatGlobal: number;
  durationBeats: number;
  measureIndex: number;
}

export interface ScoreMeasure {
  /** 0-based index */
  index: number;
  /** 1-based measure number for display */
  number: number;
  startTick: number;
  endTick: number;
  startSec: number;
  endSec: number;
  /** Global beat position of start of measure (in quarter-note units) */
  startBeatGlobal: number;
  /** Measure length in quarter-note beats */
  lengthBeats: number;
  timeSig: { numerator: number; denominator: number };
  showTimeSig: boolean;
  /** Key signature name in VexFlow format e.g. 'C', 'G', 'F', 'Dm' */
  keySigVex: string;
  keySigFifths: number;
  keySigMinor: boolean;
  showKeySig: boolean;
  bpm: number;
  showTempo: boolean;
  markerText?: string;
  lyrics: Array<{ offsetBeats: number; text: string }>;
  trebleSlices: ScoreNoteSlice[];
  bassSlices: ScoreNoteSlice[];
  /** Additional simultaneous voices on treble/bass when overlapping notes have different durations */
  trebleExtraVoices: ScoreNoteSlice[][];
  bassExtraVoices: ScoreNoteSlice[][];
  /** True if neither staff has any pitched notes in this measure */
  isFullRest: boolean;
  /** If part of a contiguous multi-bar rest, 1-based bar index inside that rest & total bars */
  restGroupPos?: number;
  restGroupTotal?: number;
}

export interface BuiltScore {
  channel: MidiChannelInfo;
  keySigVex: string;
  keySigDisplayName: string;
  keySigFifths: number;
  keySigMinor: boolean;
  /** Written octave normalization shift applied (in octaves, integer) */
  normalizationOctaves: number;
  /** Total written octave shift (normalization + manual) */
  totalOctaveShift: number;
  /** Written transposition in semitones relative to concert pitch */
  writtenTransposeSemitones: number;
  /** Audio shift in semitones relative to original MIDI */
  audioTransposeSemitones: number;
  /** Original note range (MIDI) & normalized written range (MIDI) */
  originalMinPitch: number;
  originalMaxPitch: number;
  writtenMinPitch: number;
  writtenMaxPitch: number;
  /** Active pitch count */
  renderedNoteCount: number;
  durationSec: number;
  measures: ScoreMeasure[];
  ottavaSpans: OttavaSpan[];
  restSpans: RestSpan[];
  heldNoteSpans: HeldNoteSpan[];
  /** Summary text for user */
  summaryBadges: string[];
}

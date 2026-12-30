import type {
  BackingPreset,
  DelayLevel,
  MidiChannelInfo,
  ParsedMidi,
  ReverbLevel,
  ScoreOptions,
  SoloVoice,
} from '../music/types';
import { getSynthFamily, type SynthFamily } from '../midi/gmInstruments';

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

interface ScheduledNoteCursor {
  channel: MidiChannelInfo;
  nextIdx: number;
}

export class SynthEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private toneFilter: BiquadFilterNode | null = null;
  private dryGain: GainNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbGain: GainNode | null = null;
  private delayNode: DelayNode | null = null;
  private delayFeedback: GainNode | null = null;
  private delayGain: GainNode | null = null;
  private chorusDelayL: DelayNode | null = null;
  private chorusLfo: OscillatorNode | null = null;
  private chorusGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private midi: ParsedMidi | null = null;
  private options: ScoreOptions;
  private selectedVoiceNoteIds: Set<number> | null = null;
  private playing = false;
  private isCountingIn = false;
  private countInEndAudioTime = 0;
  private playbackStartAudioTime = 0;
  private songOffsetSec = 0;
  private schedulerId: number | null = null;
  private cursors: ScheduledNoteCursor[] = [];
  private nextMetroBeat = 0;
  private activeOscNodes = new Set<AudioNode>();
  private onEnded?: () => void;
  private onCountInBeat?: (beatRemaining: number | null) => void;
  private lastCountInShown: number | null = null;

  constructor(
    options: ScoreOptions,
    callbacks?: {
      onEnded?: () => void;
      onCountInBeat?: (beatRemaining: number | null) => void;
    }
  ) {
    this.options = options;
    this.onEnded = callbacks?.onEnded;
    this.onCountInBeat = callbacks?.onCountInBeat;
  }

  private ensureContext(): AudioContext {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return this.ctx;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    this.ctx = ctx;

    this.toneFilter = ctx.createBiquadFilter();
    this.toneFilter.type = 'lowpass';
    this.toneFilter.frequency.value = this.options.toneCutoff;
    this.toneFilter.Q.value = 0.7;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.options.masterVolume * 0.75;

    this.dryGain = ctx.createGain();
    this.dryGain.gain.value = 1.0;

    // Reverb bus
    this.reverbNode = ctx.createConvolver();
    this.reverbGain = ctx.createGain();
    this.reverbGain.gain.value = 0;

    // Delay bus
    this.delayNode = ctx.createDelay(1.0);
    this.delayNode.delayTime.value = 0.28;
    this.delayFeedback = ctx.createGain();
    this.delayFeedback.gain.value = 0.28;
    this.delayGain = ctx.createGain();
    this.delayGain.gain.value = 0;

    // Subtle chorus bus
    this.chorusDelayL = ctx.createDelay(0.05);
    this.chorusDelayL.delayTime.value = 0.015;
    this.chorusLfo = ctx.createOscillator();
    this.chorusLfo.frequency.value = 1.1;
    const lfoDepth = ctx.createGain();
    lfoDepth.gain.value = 0.004;
    this.chorusLfo.connect(lfoDepth);
    lfoDepth.connect(this.chorusDelayL.delayTime);
    this.chorusLfo.start();
    this.chorusGain = ctx.createGain();
    this.chorusGain.gain.value = 0;

    // Routing graph
    this.toneFilter.connect(this.dryGain);
    this.dryGain.connect(this.masterGain);

    this.toneFilter.connect(this.reverbNode);
    this.reverbNode.connect(this.reverbGain);
    this.reverbGain.connect(this.masterGain);

    this.toneFilter.connect(this.delayNode);
    this.delayNode.connect(this.delayFeedback);
    this.delayFeedback.connect(this.delayNode);
    this.delayNode.connect(this.delayGain);
    this.delayGain.connect(this.masterGain);

    this.toneFilter.connect(this.chorusDelayL);
    this.chorusDelayL.connect(this.chorusGain);
    this.chorusGain.connect(this.masterGain);

    this.masterGain.connect(ctx.destination);

    // Build reusable noise buffer for drums / breath transients
    const buf = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buf;

    this.applyEffects();
    return ctx;
  }

  private buildImpulseResponse(level: ReverbLevel) {
    if (!this.ctx || !this.reverbNode) return;
    if (level === 'off') {
      this.reverbNode.buffer = null;
      return;
    }
    const seconds = level === 'hall' ? 2.4 : 1.05;
    const decay = level === 'hall' ? 2.3 : 3.2;
    const length = Math.floor(this.ctx.sampleRate * seconds);
    const ir = this.ctx.createBuffer(2, length, this.ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
      }
    }
    this.reverbNode.buffer = ir;
  }

  private lastReverbLevel: ReverbLevel | null = null;

  private applyEffects() {
    if (!this.ctx || !this.masterGain || !this.toneFilter || !this.reverbGain || !this.delayGain || !this.delayNode || !this.delayFeedback || !this.chorusGain) {
      return;
    }
    const now = this.ctx.currentTime;
    this.masterGain.gain.setTargetAtTime(this.options.masterVolume * 0.72, now, 0.02);
    this.toneFilter.frequency.setTargetAtTime(Math.max(400, Math.min(14000, this.options.toneCutoff)), now, 0.02);

    if (this.lastReverbLevel !== this.options.reverb) {
      this.lastReverbLevel = this.options.reverb;
      this.buildImpulseResponse(this.options.reverb);
    }
    const revAmt = this.options.reverb === 'hall' ? 0.42 : this.options.reverb === 'room' ? 0.2 : 0;
    this.reverbGain.gain.setTargetAtTime(revAmt, now, 0.03);

    const delayMap: Record<DelayLevel, [number, number, number]> = {
      off: [0, 0.25, 0],
      subtle: [0.16, 0.28, 0.26],
      ambient: [0.28, 0.42, 0.42],
    };
    const [dGain, dTime, dFb] = delayMap[this.options.delay];
    this.delayGain.gain.setTargetAtTime(dGain, now, 0.03);
    this.delayNode.delayTime.setTargetAtTime(dTime, now, 0.03);
    this.delayFeedback.gain.setTargetAtTime(dFb, now, 0.03);

    this.chorusGain.gain.setTargetAtTime(this.options.chorus ? 0.28 : 0, now, 0.03);
  }

  loadMidi(midi: ParsedMidi | null) {
    this.stop();
    this.midi = midi;
    this.songOffsetSec = 0;
    this.selectedVoiceNoteIds = null;
  }

  setSelectedVoiceNoteIds(ids: Set<number> | null) {
    this.selectedVoiceNoteIds = ids;
  }

  updateOptions(options: ScoreOptions) {
    const prevTempo = this.options.tempoScale;
    const prevTime = this.getCurrentSongSec();
    this.options = options;
    this.applyEffects();
    if (this.playing && Math.abs(prevTempo - options.tempoScale) > 0.001 && this.ctx) {
      this.songOffsetSec = prevTime;
      this.playbackStartAudioTime = this.ctx.currentTime;
      this.resetCursors(prevTime);
    }
  }

  isPlaying(): boolean {
    return this.playing;
  }

  getCurrentSongSec(): number {
    if (!this.playing || !this.ctx) return this.songOffsetSec;
    if (this.isCountingIn) return this.songOffsetSec;
    const elapsedWall = Math.max(0, this.ctx.currentTime - this.playbackStartAudioTime);
    return this.songOffsetSec + elapsedWall * this.options.tempoScale;
  }

  private resetCursors(fromSongSec: number) {
    if (!this.midi) {
      this.cursors = [];
      return;
    }
    this.cursors = this.midi.channels.map((channel) => {
      let lo = 0;
      let hi = channel.notes.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (channel.notes[mid]!.startSec < fromSongSec - 0.005) lo = mid + 1;
        else hi = mid;
      }
      return { channel, nextIdx: lo };
    });
    this.nextMetroBeat = Math.max(0, Math.ceil(this.midi.secondsToTick(fromSongSec) / this.midi.ppq));
  }

  play(fromSongSec?: number, allowCountIn = false) {
    if (!this.midi) return;
    const ctx = this.ensureContext();
    this.stopAllVoices();

    if (fromSongSec !== undefined) {
      this.songOffsetSec = Math.max(0, Math.min(this.midi.durationSec, fromSongSec));
    }
    if (this.songOffsetSec >= this.midi.durationSec - 0.05) {
      this.songOffsetSec = 0;
    }

    this.playing = true;
    this.resetCursors(this.songOffsetSec);

    const startNow = ctx.currentTime + 0.04;
    if (allowCountIn && this.options.countInBars > 0) {
      const bpm = (this.midi.tempos[0]?.bpm ?? 120) * this.options.tempoScale;
      const beatsPerBar = this.midi.timeSigs[0]?.numerator ?? 4;
      const totalCountBeats = this.options.countInBars * beatsPerBar;
      const beatDur = 60 / Math.max(30, bpm);
      this.isCountingIn = true;
      this.countInEndAudioTime = startNow + totalCountBeats * beatDur;
      this.playbackStartAudioTime = this.countInEndAudioTime;
      for (let b = 0; b < totalCountBeats; b++) {
        this.scheduleClick(startNow + b * beatDur, b % beatsPerBar === 0, Math.max(0.35, this.options.metronomeVolume));
      }
    } else {
      this.isCountingIn = false;
      this.playbackStartAudioTime = startNow;
      this.lastCountInShown = null;
      this.onCountInBeat?.(null);
    }

    if (this.schedulerId !== null) window.clearInterval(this.schedulerId);
    this.schedulerId = window.setInterval(() => this.scheduleTick(), 25);
    this.scheduleTick();
  }

  pause() {
    if (!this.playing) return;
    this.songOffsetSec = this.getCurrentSongSec();
    this.stop();
  }

  stop() {
    this.playing = false;
    this.isCountingIn = false;
    this.lastCountInShown = null;
    this.onCountInBeat?.(null);
    if (this.schedulerId !== null) {
      window.clearInterval(this.schedulerId);
      this.schedulerId = null;
    }
    this.stopAllVoices();
  }

  seek(songSec: number) {
    if (!this.midi) return;
    const clamped = Math.max(0, Math.min(this.midi.durationSec, songSec));
    if (this.playing) {
      this.play(clamped, false);
    } else {
      this.songOffsetSec = clamped;
    }
  }

  private stopAllVoices() {
    for (const node of this.activeOscNodes) {
      try {
        if ('stop' in node && typeof (node as OscillatorNode).stop === 'function') {
          (node as OscillatorNode).stop();
        }
        node.disconnect();
      } catch {
        // Ignore already-stopped nodes
      }
    }
    this.activeOscNodes.clear();
  }

  private routeNote(ch: MidiChannelInfo, isNoteInMyVoice: boolean): { play: boolean; gain: number; isMyPart: boolean } {
    const chTrim = this.options.channelVolumes[ch.key] ?? 1.0;
    const midiVol = (ch.initialVolume || 100) / 110;

    if (isNoteInMyVoice) {
      if (this.options.karaokeMode === 'mute-mine') return { play: false, gain: 0, isMyPart: true };
      return { play: true, gain: this.options.myPartVolume * chTrim * midiVol, isMyPart: true };
    }

    if (this.options.karaokeMode === 'solo-mine') return { play: false, gain: 0, isMyPart: false };
    if (this.options.mutedChannels[ch.key]) return { play: false, gain: 0, isMyPart: false };
    return { play: true, gain: this.options.accompanimentVolume * chTrim * midiVol, isMyPart: false };
  }

  private resolveVoice(ch: MidiChannelInfo, isSelected: boolean): SynthFamily {
    if (ch.isPercussion) return 'drums';
    if (isSelected && this.options.soloVoice !== 'auto') {
      const m: Record<Exclude<SoloVoice, 'auto'>, SynthFamily> = {
        piano: 'piano',
        epiano: 'epiano',
        sax: 'reed',
        flute: 'flute',
        lead: 'lead',
        strings: 'strings',
        pluck: 'guitar',
      };
      return m[this.options.soloVoice];
    }
    if (!isSelected && this.options.backingPreset !== 'auto') {
      const p: Record<Exclude<BackingPreset, 'auto'>, SynthFamily> = {
        piano: 'piano',
        pad: 'pad',
        organ: 'organ',
        chip: 'lead',
      };
      return p[this.options.backingPreset];
    }
    return getSynthFamily(ch.program, ch.isPercussion);
  }

  private scheduleTick() {
    if (!this.playing || !this.ctx || !this.midi) return;
    const now = this.ctx.currentTime;

    if (this.isCountingIn) {
      if (now >= this.countInEndAudioTime - 0.015) {
        this.isCountingIn = false;
        this.lastCountInShown = null;
        this.onCountInBeat?.(null);
      } else {
        const bpm = (this.midi.tempos[0]?.bpm ?? 120) * this.options.tempoScale;
        const beatDur = 60 / Math.max(30, bpm);
        const rem = Math.max(1, Math.ceil((this.countInEndAudioTime - now) / beatDur));
        if (rem !== this.lastCountInShown) {
          this.lastCountInShown = rem;
          this.onCountInBeat?.(rem);
        }
        return;
      }
    }

    const lookaheadWall = 0.14;
    const scale = Math.max(0.25, this.options.tempoScale);
    const audioTranspose = this.options.transposeScope === 'all-audio' ? this.options.transposeSemitones : 0;

    const currentSongSec = this.songOffsetSec + Math.max(0, now - this.playbackStartAudioTime) * scale;
    const horizonSongSec = currentSongSec + lookaheadWall * scale;

    // Schedule metronome clicks if enabled
    if (this.options.metronomeEnabled && this.options.metronomeVolume > 0.01) {
      const horizonTick = this.midi.secondsToTick(horizonSongSec);
      const beatsPerBar = this.midi.timeSigs[0]?.numerator ?? 4;
      while (this.nextMetroBeat * this.midi.ppq <= horizonTick) {
        const tick = this.nextMetroBeat * this.midi.ppq;
        const noteSongSec = this.midi.tickToSeconds(tick);
        const when = this.playbackStartAudioTime + (noteSongSec - this.songOffsetSec) / scale;
        if (when >= now - 0.02) {
          this.scheduleClick(when, this.nextMetroBeat % beatsPerBar === 0, this.options.metronomeVolume);
        }
        this.nextMetroBeat++;
      }
    }

    // Schedule notes per channel (supporting per-voice isolation inside a polyphonic channel!)
    for (const cursor of this.cursors) {
      const ch = cursor.channel;
      const isSelectedCh = ch.key === this.options.selectedChannelKey;
      const hasVoiceFilter = isSelectedCh && this.selectedVoiceNoteIds !== null;
      const myRoute = this.routeNote(ch, true);
      const otherRoute = this.routeNote(ch, false);
      const myVoice = this.resolveVoice(ch, true);
      const otherVoice = this.resolveVoice(ch, false);

      while (cursor.nextIdx < ch.notes.length) {
        const n = ch.notes[cursor.nextIdx]!;
        if (n.startSec > horizonSongSec) break;
        cursor.nextIdx++;
        const isMyNote = isSelectedCh && (!hasVoiceFilter || this.selectedVoiceNoteIds!.has(n.id));
        const route = isMyNote ? myRoute : otherRoute;
        if (!route.play || route.gain <= 0.005) continue;

        const voice = isMyNote ? myVoice : otherVoice;
        const when = this.playbackStartAudioTime + (n.startSec - this.songOffsetSec) / scale;
        if (when < now - 0.05) continue;
        const dur = Math.max(0.04, (n.endSec - n.startSec) / scale);
        const velGain = (n.velocity / 127) * route.gain;
        const pitch = ch.isPercussion ? n.pitch : Math.max(12, Math.min(108, n.pitch + audioTranspose));

        if (voice === 'drums') {
          this.triggerDrum(pitch, Math.max(now, when), velGain);
        } else {
          this.triggerNote(voice, midiToFreq(pitch), Math.max(now, when), dur, velGain);
        }
      }
    }

    // Loop or end handling
    if (this.midi.durationSec > 0 && currentSongSec >= this.midi.durationSec + 0.15) {
      this.songOffsetSec = 0;
      this.stop();
      this.onEnded?.();
    }
  }

  private scheduleClick(when: number, accent: boolean, volume: number) {
    if (!this.ctx || !this.masterGain) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 1180 : 820, when);
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(volume * (accent ? 0.36 : 0.2), when + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.045);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(when);
    osc.stop(when + 0.06);
  }

  private triggerNote(family: SynthFamily, freq: number, when: number, dur: number, vel: number) {
    if (!this.ctx || !this.toneFilter) return;
    const ctx = this.ctx;
    const env = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    env.connect(filter);
    filter.connect(this.toneFilter);

    const oscs: OscillatorNode[] = [];
    let release = 0.16;
    const peak = Math.min(0.45, Math.max(0.01, vel * 0.28));

    if (family === 'piano') {
      const o1 = ctx.createOscillator();
      const o2 = ctx.createOscillator();
      o1.type = 'triangle';
      o2.type = 'sine';
      o1.frequency.setValueAtTime(freq, when);
      o2.frequency.setValueAtTime(freq * 2, when);
      const g2 = ctx.createGain();
      g2.gain.value = 0.22;
      o1.connect(env);
      o2.connect(g2);
      g2.connect(env);
      filter.frequency.setValueAtTime(Math.min(9000, freq * 6.5), when);
      filter.frequency.exponentialRampToValueAtTime(Math.max(400, freq * 2.1), when + Math.min(dur + 0.1, 0.7));
      env.gain.setValueAtTime(0.0001, when);
      env.gain.linearRampToValueAtTime(peak * 1.15, when + 0.008);
      env.gain.exponentialRampToValueAtTime(Math.max(0.0008, peak * 0.42), when + Math.min(dur, 0.5));
      env.gain.exponentialRampToValueAtTime(0.0001, when + dur + 0.22);
      release = 0.24;
      oscs.push(o1, o2);
    } else if (family === 'epiano') {
      const car = ctx.createOscillator();
      const mod = ctx.createOscillator();
      const modG = ctx.createGain();
      car.type = 'sine';
      mod.type = 'sine';
      car.frequency.setValueAtTime(freq, when);
      mod.frequency.setValueAtTime(freq * 3, when);
      modG.gain.setValueAtTime(freq * 0.7, when);
      modG.gain.exponentialRampToValueAtTime(1, when + Math.min(dur, 0.5));
      mod.connect(modG);
      modG.connect(car.frequency);
      car.connect(env);
      filter.frequency.value = 4200;
      env.gain.setValueAtTime(0.0001, when);
      env.gain.linearRampToValueAtTime(peak, when + 0.01);
      env.gain.exponentialRampToValueAtTime(0.0001, when + dur + 0.3);
      release = 0.32;
      oscs.push(car, mod);
    } else if (family === 'reed' || family === 'brass') {
      const o1 = ctx.createOscillator();
      o1.type = 'sawtooth';
      o1.frequency.setValueAtTime(freq, when);
      // Gentle vibrato for expressive saxophone / wind feel
      const vib = ctx.createOscillator();
      const vibG = ctx.createGain();
      vib.frequency.value = family === 'reed' ? 5.2 : 4.6;
      vibG.gain.setValueAtTime(0, when);
      vibG.gain.linearRampToValueAtTime(freq * 0.0045, when + Math.min(0.28, dur * 0.5));
      vib.connect(vibG);
      vibG.connect(o1.frequency);
      o1.connect(env);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(family === 'reed' ? 1450 : 2100, when);
      filter.Q.value = family === 'reed' ? 1.8 : 1.0;
      env.gain.setValueAtTime(0.0001, when);
      env.gain.linearRampToValueAtTime(peak * 0.92, when + 0.045);
      env.gain.setValueAtTime(peak * 0.85, when + Math.max(0.05, dur - 0.03));
      env.gain.exponentialRampToValueAtTime(0.0001, when + dur + 0.14);
      release = 0.16;
      oscs.push(o1, vib);
    } else if (family === 'flute') {
      const o1 = ctx.createOscillator();
      o1.type = 'sine';
      o1.frequency.setValueAtTime(freq, when);
      const vib = ctx.createOscillator();
      const vibG = ctx.createGain();
      vib.frequency.value = 5.4;
      vibG.gain.value = freq * 0.003;
      vib.connect(vibG);
      vibG.connect(o1.frequency);
      o1.connect(env);
      filter.frequency.value = 3200;
      env.gain.setValueAtTime(0.0001, when);
      env.gain.linearRampToValueAtTime(peak * 0.95, when + 0.055);
      env.gain.setValueAtTime(peak * 0.88, when + Math.max(0.06, dur - 0.02));
      env.gain.exponentialRampToValueAtTime(0.0001, when + dur + 0.18);
      release = 0.2;
      oscs.push(o1, vib);
    } else if (family === 'bass') {
      const o1 = ctx.createOscillator();
      o1.type = 'triangle';
      const o2 = ctx.createOscillator();
      o2.type = 'sawtooth';
      o1.frequency.setValueAtTime(freq, when);
      o2.frequency.setValueAtTime(freq, when);
      const g2 = ctx.createGain();
      g2.gain.value = 0.25;
      o1.connect(env);
      o2.connect(g2);
      g2.connect(env);
      filter.frequency.setValueAtTime(Math.min(1800, freq * 4.5), when);
      filter.frequency.exponentialRampToValueAtTime(Math.max(180, freq * 1.8), when + 0.22);
      env.gain.setValueAtTime(0.0001, when);
      env.gain.linearRampToValueAtTime(peak * 1.25, when + 0.012);
      env.gain.exponentialRampToValueAtTime(Math.max(0.001, peak * 0.55), when + Math.min(dur, 0.35));
      env.gain.exponentialRampToValueAtTime(0.0001, when + dur + 0.12);
      release = 0.14;
      oscs.push(o1, o2);
    } else if (family === 'strings' || family === 'pad') {
      const o1 = ctx.createOscillator();
      const o2 = ctx.createOscillator();
      o1.type = 'sawtooth';
      o2.type = 'triangle';
      o1.frequency.setValueAtTime(freq * 0.997, when);
      o2.frequency.setValueAtTime(freq * 1.003, when);
      o1.connect(env);
      o2.connect(env);
      filter.frequency.value = family === 'pad' ? 1200 : 2100;
      const att = family === 'pad' ? 0.16 : 0.09;
      env.gain.setValueAtTime(0.0001, when);
      env.gain.linearRampToValueAtTime(peak * 0.65, when + att);
      env.gain.setValueAtTime(peak * 0.6, when + Math.max(att, dur - 0.04));
      env.gain.exponentialRampToValueAtTime(0.0001, when + dur + 0.36);
      release = 0.38;
      oscs.push(o1, o2);
    } else if (family === 'organ') {
      const o1 = ctx.createOscillator();
      const o2 = ctx.createOscillator();
      o1.type = 'sine';
      o2.type = 'triangle';
      o1.frequency.setValueAtTime(freq, when);
      o2.frequency.setValueAtTime(freq * 2, when);
      const g2 = ctx.createGain();
      g2.gain.value = 0.35;
      o1.connect(env);
      o2.connect(g2);
      g2.connect(env);
      filter.frequency.value = 2800;
      env.gain.setValueAtTime(0.0001, when);
      env.gain.linearRampToValueAtTime(peak * 0.72, when + 0.015);
      env.gain.setValueAtTime(peak * 0.7, when + Math.max(0.02, dur - 0.01));
      env.gain.exponentialRampToValueAtTime(0.0001, when + dur + 0.06);
      release = 0.08;
      oscs.push(o1, o2);
    } else if (family === 'lead') {
      const o1 = ctx.createOscillator();
      o1.type = 'square';
      o1.frequency.setValueAtTime(freq, when);
      o1.connect(env);
      filter.frequency.value = 2400;
      env.gain.setValueAtTime(0.0001, when);
      env.gain.linearRampToValueAtTime(peak * 0.55, when + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, when + dur + 0.08);
      release = 0.1;
      oscs.push(o1);
    } else {
      // guitar / bell / pluck
      const o1 = ctx.createOscillator();
      o1.type = family === 'bell' ? 'sine' : 'sawtooth';
      o1.frequency.setValueAtTime(freq, when);
      o1.connect(env);
      filter.frequency.setValueAtTime(family === 'bell' ? 6000 : 3200, when);
      filter.frequency.exponentialRampToValueAtTime(550, when + Math.min(dur + 0.1, 0.45));
      env.gain.setValueAtTime(0.0001, when);
      env.gain.linearRampToValueAtTime(peak * 0.9, when + 0.005);
      env.gain.exponentialRampToValueAtTime(0.0001, when + Math.max(dur, 0.18) + 0.18);
      release = 0.2;
      oscs.push(o1);
    }

    const stopAt = when + dur + release;
    for (const o of oscs) {
      this.activeOscNodes.add(o);
      o.start(when);
      o.stop(stopAt);
      o.onended = () => {
        this.activeOscNodes.delete(o);
        if (o === oscs[0]) {
          env.disconnect();
          filter.disconnect();
        }
      };
    }
  }

  private triggerDrum(note: number, when: number, vel: number) {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const amp = Math.min(0.42, Math.max(0.02, vel * 0.36));

    if (note === 35 || note === 36) {
      // Kick
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(140, when);
      osc.frequency.exponentialRampToValueAtTime(42, when + 0.11);
      g.gain.setValueAtTime(amp * 1.1, when);
      g.gain.exponentialRampToValueAtTime(0.0001, when + 0.2);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(when);
      osc.stop(when + 0.22);
    } else if (note === 38 || note === 40 || note === 39) {
      // Snare / clap
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1850;
      const g = ctx.createGain();
      g.gain.setValueAtTime(amp * 0.72, when);
      g.gain.exponentialRampToValueAtTime(0.0001, when + 0.14);
      noise.connect(bp);
      bp.connect(g);
      g.connect(this.masterGain);
      noise.start(when);
      noise.stop(when + 0.16);
    } else if (note === 42 || note === 44 || note === 46) {
      // Hi-hat
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 6500;
      const g = ctx.createGain();
      const decay = note === 46 ? 0.2 : 0.055;
      g.gain.setValueAtTime(amp * 0.34, when);
      g.gain.exponentialRampToValueAtTime(0.0001, when + decay);
      noise.connect(hp);
      hp.connect(g);
      g.connect(this.masterGain);
      noise.start(when);
      noise.stop(when + decay + 0.02);
    } else if (note === 49 || note === 51 || note === 57 || note === 59) {
      // Crash / ride cymbal
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 4800;
      const g = ctx.createGain();
      g.gain.setValueAtTime(amp * 0.36, when);
      g.gain.exponentialRampToValueAtTime(0.0001, when + 0.45);
      noise.connect(hp);
      hp.connect(g);
      g.connect(this.masterGain);
      noise.start(when);
      noise.stop(when + 0.48);
    } else {
      // Tom / percussion fallback
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      const baseFreq = 95 + (note % 24) * 8;
      osc.frequency.setValueAtTime(baseFreq * 1.3, when);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.7, when + 0.1);
      g.gain.setValueAtTime(amp * 0.55, when);
      g.gain.exponentialRampToValueAtTime(0.0001, when + 0.14);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(when);
      osc.stop(when + 0.16);
    }
  }
}

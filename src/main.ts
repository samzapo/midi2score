import './styles.css';
import {
  DEFAULT_SCORE_OPTIONS,
  type BuiltScore,
  type ParsedMidi,
  type ScoreOptions,
  type ViewMode,
} from './music/types';
import { parseMidiBuffer } from './midi/parser';
import { createSampleMidiBytes } from './midi/sampleMidi';
import { exportMidiBytes } from './midi/writer';
import { buildGrandStaffScore } from './music/grandStaff';
import { extractChannelVoices, type ExtractedVoiceLayer } from './music/voiceSplit';
import {
  groupMeasuresIntoSystems,
  groupSystemsIntoPages,
  computeTwoPageSpreadIndices,
  type MeasureGroup,
  type PageLayout,
} from './render/paginator';
import { renderGrandStaffSystem, type RenderedSystemGeometry } from './render/vexRenderer';
import { HighlightEngine } from './render/highlightEngine';
import { SynthEngine } from './audio/synthEngine';
import { MicListener, listAudioInputDevices, type AudioInputDeviceInfo } from './audio/micListener';
import {
  buildListenSteps,
  classifyRepeatTransition,
  matchesListenStep,
  matchesOctaveJumpPitch,
  type ListenStep,
  type RepeatTransition,
} from './audio/pitchDetector';
import { CountdownHud } from './ui/countdownHud';
import { ListenHud } from './ui/listenHud';
import {
  bindDrawerEvents,
  escapeHtml,
  formatTime,
  renderChannelBarHtml,
  renderLandingHtml,
  renderSettingsDrawerContent,
  renderShortcutsModalHtml,
  type DrawerTab,
} from './ui/controls';
import { icons } from './ui/icons';

const STORAGE_KEY = 'midi2score.prefs.v1';

function loadSavedOptions(): ScoreOptions {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SCORE_OPTIONS };
    const parsed = JSON.parse(raw) as Partial<ScoreOptions>;
    return {
      ...DEFAULT_SCORE_OPTIONS,
      ...parsed,
      selectedChannelKey: '',
      selectedVoiceIndex: null,
      mutedChannels: {},
      channelVolumes: {},
      loopStartMeasure: null,
      loopEndMeasure: null,
    };
  } catch {
    return { ...DEFAULT_SCORE_OPTIONS };
  }
}

function saveOptions(opts: ScoreOptions) {
  try {
    const toSave: Partial<ScoreOptions> = { ...opts };
    delete toSave.selectedChannelKey;
    delete toSave.selectedVoiceIndex;
    delete toSave.mutedChannels;
    delete toSave.channelVolumes;
    delete toSave.loopStartMeasure;
    delete toSave.loopEndMeasure;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(toSave));
  } catch {
    // Ignore storage quota errors
  }
}

class Midi2ScoreApp {
  private root: HTMLElement;
  private options: ScoreOptions = loadSavedOptions();
  private midi: ParsedMidi | null = null;
  private score: BuiltScore | null = null;
  private activeChannelVoices: ExtractedVoiceLayer[] = [];
  private lastVoicesChannelKey = '';
  private systems: MeasureGroup[] = [];
  private renderedSystems: RenderedSystemGeometry[] = [];
  private pages: PageLayout[] = [];
  private currentSpread: [number, number | null] = [0, null];
  private activeMeasureIndex = 0;
  private activeSystemIndex = 0;
  private activePageIndex = 0;
  private drawerOpen = false;
  private drawerTab: DrawerTab = 'score';
  private shortcutsOpen = false;
  private isFullscreen = false;
  private chromeHideTimer: number | null = null;
  private resizeTimer: number | null = null;
  private toastTimer: number | null = null;
  private rafId: number | null = null;
  private fontsReady = false;

  private synth: SynthEngine;
  private mic: MicListener;
  private audioInputs: AudioInputDeviceInfo[] = [];
  private listenActive = false;
  private listenSteps: ListenStep[] = [];
  private listenStepIndex = 0;
  private listenMatchedSliceIds = new Set<string>();
  private listenMatchAccumMs = 0;
  private listenLastPollMs = 0;
  private listenFlashUntilMs = 0;
  private listenLastMatchedMidi: number | null = null;
  private listenPrevDetectedMidi: number | null = null;
  private listenRepeatMode: RepeatTransition = 'none';
  private listenQuietAccumMs = 0;
  private listenPeakRmsSinceMatch = 0;
  private listenMinRmsSinceMatch = Infinity;
  private highlighter: HighlightEngine;
  private countdownHud: CountdownHud;
  private listenHud: ListenHud;

  private shellEl!: HTMLElement;
  private fileInput!: HTMLInputElement;
  private scoreViewport!: HTMLElement;
  private drawerEl!: HTMLElement;
  private channelBar!: HTMLElement;
  private topBar!: HTMLElement;
  private transportBar!: HTMLElement;
  private toastEl!: HTMLElement;
  private modalHost!: HTMLElement;
  private focusGuideEl!: HTMLElement;
  private pageSpreadHost: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private lastSpreadRenderKey = '';

  constructor(root: HTMLElement) {
    this.root = root;
    this.countdownHud = new CountdownHud();
    this.mic = new MicListener();
    this.listenHud = new ListenHud({
      onSkip: () => this.skipListenStep(),
      onStop: () => this.stopListen(false),
    });
    this.synth = new SynthEngine(this.options, {
      onEnded: () => {
        this.syncPlayButton();
        this.updateVisualFrame(0, false, true);
        this.revealChrome();
      },
      onCountInBeat: (beat) => {
        this.countdownHud.updateCountIn(beat);
      },
    });
    this.highlighter = new HighlightEngine(this.options, (spread) => {
      this.currentSpread = spread;
      this.mountVisibleSpreadPages();
    });

    this.buildShell();
    this.applyTheme();
    this.bindGlobalEvents();
    this.startRafLoop();

    if (document.fonts && document.fonts.ready) {
      void document.fonts.ready.then(() => {
        this.fontsReady = true;
        if (this.score) this.renderScoreView();
      });
    } else {
      this.fontsReady = true;
    }
  }

  private buildShell() {
    this.root.innerHTML = `
      <div class="app-shell" id="app-shell">
        <input id="midi-file-input" type="file" accept=".mid,.midi,audio/midi,audio/x-midi" hidden />
        <header class="top-bar hidden" id="top-bar"></header>
        <nav class="channel-bar hidden" id="channel-bar" aria-label="MIDI Channels"></nav>
        <main class="stage-wrap" id="stage-wrap">
          <div class="score-viewport" id="score-viewport"></div>
          <div class="scroll-focus-guide hidden" id="scroll-focus-guide"></div>
          <aside class="settings-drawer hidden" id="settings-drawer" aria-label="Score and Audio Settings"></aside>
        </main>
        <footer class="transport-bar hidden" id="transport-bar"></footer>
        <div id="modal-host"></div>
        <div class="toast hidden" id="toast"></div>
      </div>
    `;

    this.shellEl = this.root.querySelector('#app-shell')!;
    this.fileInput = this.root.querySelector('#midi-file-input')!;
    this.topBar = this.root.querySelector('#top-bar')!;
    this.channelBar = this.root.querySelector('#channel-bar')!;
    this.scoreViewport = this.root.querySelector('#score-viewport')!;
    this.drawerEl = this.root.querySelector('#settings-drawer')!;
    this.transportBar = this.root.querySelector('#transport-bar')!;
    this.modalHost = this.root.querySelector('#modal-host')!;
    this.toastEl = this.root.querySelector('#toast')!;
    this.focusGuideEl = this.root.querySelector('#scroll-focus-guide')!;

    this.shellEl.appendChild(this.countdownHud.el);
    this.shellEl.appendChild(this.countdownHud.countInEl);
    this.shellEl.appendChild(this.listenHud.el);

    this.fileInput.addEventListener('change', () => {
      const f = this.fileInput.files?.[0];
      if (f) void this.loadFile(f);
      this.fileInput.value = '';
    });

    this.renderLanding();

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.score) return;
        if (this.resizeTimer !== null) window.clearTimeout(this.resizeTimer);
        this.resizeTimer = window.setTimeout(() => {
          this.renderScoreView();
        }, 120);
      });
      this.resizeObserver.observe(this.scoreViewport);
    }
  }

  private renderLanding() {
    this.topBar.classList.add('hidden');
    this.channelBar.classList.add('hidden');
    this.transportBar.classList.add('hidden');
    this.drawerEl.classList.add('hidden');
    this.focusGuideEl.classList.add('hidden');
    this.countdownHud.update(null, this.options.countdownUnit);
    this.scoreViewport.innerHTML = renderLandingHtml();

    const drop = this.scoreViewport.querySelector<HTMLElement>('#landing-dropzone');
    drop?.addEventListener('click', () => this.fileInput.click());
    drop?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.fileInput.click();
      }
    });
    this.scoreViewport.querySelector('#btn-load-sample')?.addEventListener('click', () => {
      this.loadSampleMidi();
    });
    this.scoreViewport.querySelector('#btn-landing-shortcuts')?.addEventListener('click', () => {
      this.toggleShortcuts(true);
    });
  }

  private bindGlobalEvents() {
    // Drag-and-drop MIDI anywhere on window
    const onDragOver = (e: DragEvent) => {
      e.preventDefault();
      const dz = this.scoreViewport.querySelector('#landing-dropzone');
      dz?.classList.add('is-dragover');
    };
    const onDragLeave = () => {
      const dz = this.scoreViewport.querySelector('#landing-dropzone');
      dz?.classList.remove('is-dragover');
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      onDragLeave();
      const file = e.dataTransfer?.files?.[0];
      if (file) void this.loadFile(file);
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);

    // Reveal chrome on mouse movement during fullscreen
    this.shellEl.addEventListener('pointermove', () => {
      if (this.isFullscreen) this.revealChrome();
    });

    // Browser Fullscreen change sync
    document.addEventListener('fullscreenchange', () => {
      const browserFs = Boolean(document.fullscreenElement);
      if (!browserFs && this.isFullscreen && this.shellEl.classList.contains('is-fullscreen')) {
        // User pressed browser Esc
        this.setFullscreenState(false);
      }
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      if (e.key === '?' || (e.shiftKey && e.key === '/')) {
        e.preventDefault();
        this.toggleShortcuts(!this.shortcutsOpen);
        return;
      }
      if (e.key === 'Escape') {
        if (this.shortcutsOpen) {
          this.toggleShortcuts(false);
          return;
        }
        if (this.isFullscreen) {
          void this.toggleFullscreen(false);
          return;
        }
        if (this.drawerOpen) {
          this.drawerOpen = false;
          this.renderDrawer();
          return;
        }
        return;
      }

      if (!this.score) return;

      if (e.code === 'Space') {
        e.preventDefault();
        this.togglePlayPause();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        this.skipMeasure(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.skipMeasure(-1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.skipLine(1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        this.skipLine(-1);
      } else if (e.key === 'Home' || e.key === '0') {
        e.preventDefault();
        this.seekToMeasure(0);
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        void this.toggleFullscreen(!this.isFullscreen);
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        this.toggleKaraokeMute();
      } else if (e.key === 'w' || e.key === 'W') {
        e.preventDefault();
        void this.toggleListen();
      } else if (e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        const next = this.options.noteLetters === 'off' ? 'letterAcc' : 'off';
        this.updateOptions({ noteLetters: next }, false, true);
        this.showToast(next === 'off' ? 'Note letters hidden' : 'Note letters shown inside notes');
      } else if (e.key === 'c' || e.key === 'C') {
        e.preventDefault();
        this.updateOptions({ metronomeEnabled: !this.options.metronomeEnabled }, false, false);
        this.showToast(this.options.metronomeEnabled ? 'Metronome ON' : 'Metronome OFF');
      } else if (e.key === '[') {
        e.preventDefault();
        const next = Math.max(0.5, Math.round((this.options.tempoScale - 0.1) * 100) / 100);
        this.updateOptions({ tempoScale: next }, false, false);
        this.showToast(`Tempo ${Math.round(next * 100)}%`);
      } else if (e.key === ']') {
        e.preventDefault();
        const next = Math.min(1.5, Math.round((this.options.tempoScale + 0.1) * 100) / 100);
        this.updateOptions({ tempoScale: next }, false, false);
        this.showToast(`Tempo ${Math.round(next * 100)}%`);
      }
    });
  }

  private async loadFile(file: File) {
    try {
      const buf = await file.arrayBuffer();
      const parsed = parseMidiBuffer(buf, file.name);
      if (parsed.channels.length === 0) {
        this.showToast('This MIDI file contains no playable note events.', true);
        return;
      }
      this.activateMidi(parsed);
      this.showToast(`Loaded "${parsed.title}" (${parsed.channels.length} ${parsed.channels.length === 1 ? 'channel' : 'channels'})`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to parse MIDI file.';
      this.showToast(msg, true);
    }
  }

  private loadSampleMidi() {
    const bytes = createSampleMidiBytes();
    const parsed = parseMidiBuffer(bytes, 'Twilight_Harbor.mid');
    this.activateMidi(parsed);
    this.showToast('Loaded built-in 4-channel sample: Twilight Harbor');
  }

  private activateMidi(parsed: ParsedMidi) {
    this.stopListen(true);
    this.synth.stop();
    this.midi = parsed;
    this.synth.loadMidi(parsed);

    // Pick first melodic channel as default score (skipping percussion if melodic exists)
    const defaultCh = parsed.channels.find((c) => !c.isPercussion) ?? parsed.channels[0]!;
    this.options = {
      ...this.options,
      selectedChannelKey: defaultCh.key,
      selectedVoiceIndex: null,
      mutedChannels: {},
      channelVolumes: {},
      loopStartMeasure: null,
      loopEndMeasure: null,
    };
    this.lastVoicesChannelKey = '';
    this.synth.updateOptions(this.options);

    this.topBar.classList.remove('hidden');
    this.channelBar.classList.remove('hidden');
    this.transportBar.classList.remove('hidden');

    this.rebuildScore();
    this.renderTopBar();
    this.renderChannelBar();
    this.renderTransportBar();
    this.renderDrawer();
    this.renderScoreView();
    this.updateVisualFrame(0, false, true);
  }

  private rebuildScore() {
    if (!this.midi) return;
    const ch =
      this.midi.channels.find((c) => c.key === this.options.selectedChannelKey) ??
      this.midi.channels[0];
    if (!ch) return;
    this.options.selectedChannelKey = ch.key;

    if (this.lastVoicesChannelKey !== ch.key) {
      this.lastVoicesChannelKey = ch.key;
      this.activeChannelVoices = extractChannelVoices(ch, this.midi.ppq);
      if (
        this.options.selectedVoiceIndex !== null &&
        this.options.selectedVoiceIndex >= this.activeChannelVoices.length
      ) {
        this.options.selectedVoiceIndex = null;
      }
    }

    const selectedVoice =
      this.options.selectedVoiceIndex !== null
        ? this.activeChannelVoices[this.options.selectedVoiceIndex]
        : undefined;

    this.synth.setSelectedVoiceNoteIds(selectedVoice ? selectedVoice.noteIds : null);
    this.score = buildGrandStaffScore(
      this.midi,
      ch,
      this.options,
      selectedVoice ? selectedVoice.notes : undefined,
      selectedVoice ? selectedVoice.label : undefined
    );
    this.synth.updateOptions(this.options);
    this.highlighter.setOptions(this.options);
    this.listenSteps = buildListenSteps(this.score);
    if (this.listenActive) {
      this.listenMatchedSliceIds.clear();
      this.syncListenCursorToMeasure(this.activeMeasureIndex, true);
    }
  }

  private updateOptions(patch: Partial<ScoreOptions>, rebuildScore = false, rerender = false) {
    const wasPlaying = this.synth.isPlaying();
    const curSec = this.synth.getCurrentSongSec();
    this.options = { ...this.options, ...patch };
    saveOptions(this.options);

    if ('theme' in patch) this.applyTheme();
    this.synth.updateOptions(this.options);
    this.highlighter.setOptions(this.options);

    if (rebuildScore) {
      this.rebuildScore();
    }
    if (this.midi) {
      this.renderTopBar();
      this.renderChannelBar();
      this.renderTransportBar();
      if (this.drawerOpen) this.renderDrawer();
    }
    if (rerender && this.score) {
      this.renderScoreView();
    }
    this.updateVisualFrame(curSec, wasPlaying, true);
  }

  private applyTheme() {
    document.documentElement.dataset.theme = this.options.theme;
  }

  private selectChannel(key: string) {
    if (!this.midi || key === this.options.selectedChannelKey) return;
    this.updateOptions({ selectedChannelKey: key, selectedVoiceIndex: null }, true, true);
  }

  private selectVoice(voiceIndex: number | null) {
    if (!this.midi || voiceIndex === this.options.selectedVoiceIndex) return;
    this.updateOptions({ selectedVoiceIndex: voiceIndex }, true, true);
    if (voiceIndex === null) {
      this.showToast('Showing all voices');
    } else {
      const v = this.activeChannelVoices[voiceIndex];
      if (v) this.showToast(`${v.label} isolated (${v.notes.length} notes)`);
    }
  }

  private toggleChannelMute(key: string) {
    if (key === this.options.selectedChannelKey) {
      this.toggleKaraokeMute();
      return;
    }
    const nextMuted = { ...this.options.mutedChannels };
    nextMuted[key] = !nextMuted[key];
    this.updateOptions({ mutedChannels: nextMuted }, false, false);
  }

  private setChannelVolume(key: string, vol: number) {
    const nextVols = { ...this.options.channelVolumes, [key]: vol };
    this.options = { ...this.options, channelVolumes: nextVols };
    this.synth.updateOptions(this.options);
  }

  private toggleKaraokeMute() {
    const next = this.options.karaokeMode === 'mute-mine' ? 'all' : 'mute-mine';
    this.updateOptions({ karaokeMode: next }, false, false);
    this.showToast(next === 'mute-mine' ? 'Karaoke: Your part muted' : 'Playing all channels');
  }

  private renderTopBar() {
    if (!this.midi || !this.score) return;
    const badges = this.score.summaryBadges
      .map((b) => `<span class="meta-badge">${escapeHtml(b)}</span>`)
      .join('');

    this.topBar.innerHTML = `
      <div class="top-left">
        <div class="brand">
          <span class="brand-mark">${icons.music}</span>
          <span>midi2score</span>
        </div>
        <button class="btn btn-sm" id="btn-upload-new" type="button" title="Upload a MIDI file">${icons.upload} Open .mid</button>
        <div class="song-meta">
          <div class="song-title" title="${escapeHtml(this.midi.title)}">${escapeHtml(this.midi.title)}</div>
          <div class="badge-row">${badges}</div>
        </div>
      </div>

      <div class="top-center">
        <div class="segmented" role="group" aria-label="View Mode">
          <button class="seg-btn ${this.options.viewMode === 'scroll' ? 'active' : ''}" data-view-mode="scroll" type="button">${icons.scroll} Scroll</button>
          <button class="seg-btn ${this.options.viewMode === 'twopage' ? 'active' : ''}" data-view-mode="twopage" type="button">${icons.book} 2-Page</button>
        </div>
      </div>

      <div class="top-right">
        <button class="btn btn-sm ${this.isFullscreen ? 'btn-primary' : ''}" id="btn-fullscreen" type="button" title="Toggle Fullscreen (F)">
          ${this.isFullscreen ? icons.minimize : icons.maximize} ${this.isFullscreen ? 'Exit' : 'Fullscreen'}
        </button>
        <button class="btn btn-sm ${this.drawerOpen ? 'btn-primary' : ''}" id="btn-settings" type="button" title="Settings & Channel Mixer">
          ${icons.sliders} Options
        </button>
        <button class="btn btn-icon btn-sm" id="btn-shortcuts" type="button" title="Keyboard Shortcuts (?)">${icons.help}</button>
      </div>
    `;

    this.topBar.querySelector('#btn-upload-new')?.addEventListener('click', () => this.fileInput.click());
    this.topBar.querySelectorAll<HTMLButtonElement>('[data-view-mode]').forEach((b) => {
      b.addEventListener('click', () => {
        this.updateOptions({ viewMode: b.dataset.viewMode as ViewMode }, false, true);
      });
    });
    this.topBar.querySelector('#btn-fullscreen')?.addEventListener('click', () => void this.toggleFullscreen(!this.isFullscreen));
    this.topBar.querySelector('#btn-settings')?.addEventListener('click', () => {
      this.drawerOpen = !this.drawerOpen;
      this.renderTopBar();
      this.renderDrawer();
      // Re-fit score width smoothly after drawer toggles
      window.setTimeout(() => this.renderScoreView(), 40);
    });
    this.topBar.querySelector('#btn-shortcuts')?.addEventListener('click', () => this.toggleShortcuts(true));
  }

  private renderChannelBar() {
    if (!this.midi) return;
    this.channelBar.innerHTML = renderChannelBarHtml(this.midi, this.options, this.activeChannelVoices);
    this.channelBar.querySelectorAll<HTMLButtonElement>('[data-select-channel]').forEach((b) => {
      b.addEventListener('click', () => this.selectChannel(b.dataset.selectChannel!));
    });
    this.channelBar.querySelectorAll<HTMLButtonElement>('[data-select-voice]').forEach((b) => {
      b.addEventListener('click', () => {
        const val = b.dataset.selectVoice;
        this.selectVoice(val === 'all' ? null : Number(val));
      });
    });
  }

  private renderTransportBar() {
    if (!this.midi || !this.score) return;
    const isPlaying = this.synth.isPlaying();
    const curSec = this.synth.getCurrentSongSec();
    const dur = Math.max(0.1, this.score.durationSec);
    const tsOptions = ['auto', '4/4', '3/4', '2/4', '6/8', '12/8', '5/4', '7/8']
      .map((ts) => `<option value="${ts}" ${this.options.timeSigOverride === ts ? 'selected' : ''}>${ts === 'auto' ? 'Auto Meter' : ts}</option>`)
      .join('');

    this.transportBar.innerHTML = `
      <div class="scrubber-row">
        <span class="time-readout" id="time-readout">${formatTime(curSec)} / ${formatTime(dur)}</span>
        <input class="scrubber" id="timeline-scrubber" type="range" min="0" max="${dur.toFixed(2)}" step="0.05" value="${curSec.toFixed(2)}" aria-label="Playback position" />
        <span class="bar-readout" id="bar-readout">Bar 1/${this.score.measures.length}</span>
      </div>
      <div class="controls-row">
        <div class="controls-left">
          <button class="btn btn-icon btn-sm" id="btn-restart" type="button" title="Restart (Home / 0)">${icons.skipStart}</button>
          <button class="btn btn-icon btn-sm" id="btn-prev-line" type="button" title="Previous line (↑)">${icons.up}</button>
          <button class="btn btn-icon btn-sm" id="btn-prev-bar" type="button" title="Previous measure (←)">${icons.prev}</button>
          <button class="play-btn" id="btn-play-pause" type="button" title="Play / Pause (Space)">${isPlaying ? icons.pause : icons.play}</button>
          <button class="btn btn-icon btn-sm" id="btn-next-bar" type="button" title="Next measure (→)">${icons.next}</button>
          <button class="btn btn-icon btn-sm" id="btn-next-line" type="button" title="Next line (↓)">${icons.down}</button>
        </div>

        <div class="controls-center">
          <div class="segmented" role="group" aria-label="Karaoke audio mix">
            <button class="seg-btn ${this.options.karaokeMode === 'all' ? 'active' : ''}" data-q-karaoke="all" type="button">All</button>
            <button class="seg-btn karaoke-mute ${this.options.karaokeMode === 'mute-mine' ? 'active' : ''}" data-q-karaoke="mute-mine" type="button">Mute Mine</button>
            <button class="seg-btn karaoke-solo ${this.options.karaokeMode === 'solo-mine' ? 'active' : ''}" data-q-karaoke="solo-mine" type="button">Solo</button>
          </div>
          <button class="btn btn-sm ${this.listenActive ? 'btn-teal' : ''}" id="btn-listen" type="button" title="Microphone Wait Mode: advances as you play each note (W)">
            ${icons.mic} ${this.listenActive ? 'Listening' : 'Listen'}
          </button>
          <select class="quick-select" id="q-voice" title="My part synth voice">
            <option value="auto" ${this.options.soloVoice === 'auto' ? 'selected' : ''}>Voice: Auto</option>
            <option value="sax" ${this.options.soloVoice === 'sax' ? 'selected' : ''}>Voice: Sax</option>
            <option value="piano" ${this.options.soloVoice === 'piano' ? 'selected' : ''}>Voice: Piano</option>
            <option value="epiano" ${this.options.soloVoice === 'epiano' ? 'selected' : ''}>Voice: E-Piano</option>
            <option value="flute" ${this.options.soloVoice === 'flute' ? 'selected' : ''}>Voice: Flute</option>
            <option value="strings" ${this.options.soloVoice === 'strings' ? 'selected' : ''}>Voice: Strings</option>
            <option value="lead" ${this.options.soloVoice === 'lead' ? 'selected' : ''}>Voice: Lead</option>
          </select>
        </div>

        <div class="controls-right">
          <span class="quick-group">
            <span>Tr</span>
            <button class="btn btn-sm btn-icon" id="q-tr-dn" type="button" style="width:26px;height:28px;" title="Transpose down 1 semitone">−</button>
            <span class="quick-val">${this.options.transposeSemitones > 0 ? `+${this.options.transposeSemitones}` : this.options.transposeSemitones}</span>
            <button class="btn btn-sm btn-icon" id="q-tr-up" type="button" style="width:26px;height:28px;" title="Transpose up 1 semitone">+</button>
          </span>
          <button class="btn btn-sm ${this.options.noteLetters !== 'off' ? 'btn-primary' : ''}" id="q-letters" type="button" title="Toggle note letters inside noteheads (L)">ABC</button>
          <select class="quick-select" id="q-timesig" title="Time Signature">${tsOptions}</select>
          <button class="btn btn-sm ${this.options.metronomeEnabled ? 'btn-primary' : ''}" id="q-tempo-pill" type="button" title="Click to toggle Metronome (C)">${Math.round(this.options.tempoScale * 100)}%</button>
        </div>
      </div>
    `;

    this.transportBar.querySelector('#btn-restart')?.addEventListener('click', () => this.seekToMeasure(0));
    this.transportBar.querySelector('#btn-prev-line')?.addEventListener('click', () => this.skipLine(-1));
    this.transportBar.querySelector('#btn-next-line')?.addEventListener('click', () => this.skipLine(1));
    this.transportBar.querySelector('#btn-prev-bar')?.addEventListener('click', () => this.skipMeasure(-1));
    this.transportBar.querySelector('#btn-next-bar')?.addEventListener('click', () => this.skipMeasure(1));
    this.transportBar.querySelector('#btn-play-pause')?.addEventListener('click', () => this.togglePlayPause());

    this.transportBar.querySelector('#timeline-scrubber')?.addEventListener('input', (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      this.synth.seek(val);
      this.updateVisualFrame(val, this.synth.isPlaying(), true);
    });

    this.transportBar.querySelectorAll<HTMLButtonElement>('[data-q-karaoke]').forEach((b) => {
      b.addEventListener('click', () => {
        this.updateOptions({ karaokeMode: b.dataset.qKaraoke as ScoreOptions['karaokeMode'] }, false, false);
      });
    });

    this.transportBar.querySelector('#btn-listen')?.addEventListener('click', () => {
      void this.toggleListen();
    });
    this.transportBar.querySelector('#q-voice')?.addEventListener('change', (e) => {
      this.updateOptions({ soloVoice: (e.target as HTMLSelectElement).value as ScoreOptions['soloVoice'] }, false, false);
    });
    this.transportBar.querySelector('#q-tr-dn')?.addEventListener('click', () => {
      this.updateOptions({ transposeSemitones: Math.max(-12, this.options.transposeSemitones - 1) }, true, true);
    });
    this.transportBar.querySelector('#q-tr-up')?.addEventListener('click', () => {
      this.updateOptions({ transposeSemitones: Math.min(12, this.options.transposeSemitones + 1) }, true, true);
    });
    this.transportBar.querySelector('#q-letters')?.addEventListener('click', () => {
      const next = this.options.noteLetters === 'off' ? 'letterAcc' : 'off';
      this.updateOptions({ noteLetters: next }, false, true);
    });
    this.transportBar.querySelector('#q-timesig')?.addEventListener('change', (e) => {
      this.updateOptions({ timeSigOverride: (e.target as HTMLSelectElement).value }, true, true);
    });
    this.transportBar.querySelector('#q-tempo-pill')?.addEventListener('click', () => {
      this.updateOptions({ metronomeEnabled: !this.options.metronomeEnabled }, false, false);
      this.showToast(this.options.metronomeEnabled ? 'Metronome ON' : 'Metronome OFF');
    });
  }

  private renderDrawer() {
    if (!this.drawerOpen || !this.midi || !this.score) {
      this.drawerEl.classList.add('hidden');
      return;
    }
    this.drawerEl.classList.remove('hidden');

    const tabs: Array<{ id: DrawerTab; label: string }> = [
      { id: 'score', label: 'Score' },
      { id: 'audio', label: 'Karaoke Audio' },
      { id: 'practice', label: 'Practice' },
      { id: 'display', label: 'Display' },
    ];

    this.drawerEl.innerHTML = `
      <div class="drawer-header">
        <h2>Options &amp; Mixer</h2>
        <button class="btn btn-icon btn-sm" id="btn-close-drawer" type="button" aria-label="Close options">${icons.close}</button>
      </div>
      <div class="drawer-tabs">
        ${tabs
          .map(
            (t) =>
              `<button class="drawer-tab ${this.drawerTab === t.id ? 'active' : ''}" data-drawer-tab="${t.id}" type="button">${t.label}</button>`
          )
          .join('')}
      </div>
      <div class="drawer-body" id="drawer-body">
        ${renderSettingsDrawerContent(this.drawerTab, this.midi, this.score, this.options, this.audioInputs, this.listenActive)}
      </div>
    `;

    this.drawerEl.querySelector('#btn-close-drawer')?.addEventListener('click', () => {
      this.drawerOpen = false;
      this.renderTopBar();
      this.renderDrawer();
      window.setTimeout(() => this.renderScoreView(), 40);
    });
    this.drawerEl.querySelectorAll<HTMLButtonElement>('[data-drawer-tab]').forEach((b) => {
      b.addEventListener('click', () => {
        this.drawerTab = b.dataset.drawerTab as DrawerTab;
        this.renderDrawer();
        if (this.drawerTab === 'practice' && this.audioInputs.length === 0) {
          void this.refreshAudioInputs(false);
        }
      });
    });

    const body = this.drawerEl.querySelector<HTMLElement>('#drawer-body')!;
    bindDrawerEvents(body, this.options, {
      updateOptions: (patch, rebuild, rerender) => this.updateOptions(patch, rebuild, rerender),
      selectChannel: (k) => this.selectChannel(k),
      toggleChannelMute: (k) => this.toggleChannelMute(k),
      setChannelVolume: (k, v) => this.setChannelVolume(k, v),
      printScore: () => this.printScore(),
      exportMidi: () => this.exportCurrentMidi(),
      toggleListen: () => void this.toggleListen(),
      refreshMics: () => void this.refreshAudioInputs(true),
      changeMicDevice: (deviceId) => void this.changeMicDevice(deviceId),
    });
  }

  private renderScoreView() {
    if (!this.midi || !this.score) return;
    if (!this.fontsReady) return;

    const viewW = Math.max(400, this.scoreViewport.clientWidth);
    const viewH = Math.max(360, this.scoreViewport.clientHeight);
    this.renderedSystems = [];
    this.lastSpreadRenderKey = '';

    if (this.options.viewMode === 'scroll') {
      this.focusGuideEl.classList.remove('hidden');
      this.focusGuideEl.style.top = `${Math.round(this.options.scrollAnchorRatio * 100)}%`;

      const paperW = this.isFullscreen ? viewW - 12 : Math.min(1660, viewW - 44);
      const sysW = Math.max(380, paperW - 36);
      const sysH = this.isFullscreen ? Math.max(230, Math.min(280, Math.round(viewH * 0.34))) : 238;

      this.systems = groupMeasuresIntoSystems(this.score, sysW, this.options.measuresPerLine);
      this.pages = groupSystemsIntoPages(this.systems, Math.max(1, Math.floor(viewH / sysH)));

      this.scoreViewport.innerHTML = '';
      const track = document.createElement('div');
      track.className = 'scroll-track';
      const paper = document.createElement('div');
      paper.className = 'scroll-paper';
      paper.style.width = `${paperW}px`;

      const header = document.createElement('div');
      header.className = 'paper-header';
      header.innerHTML = `
        <h1 class="paper-title">${escapeHtml(this.midi.title)}</h1>
        <p class="paper-subtitle">${escapeHtml(this.score.channel.name)} · ${escapeHtml(this.score.summaryBadges.join(' · '))}</p>
      `;
      paper.appendChild(header);

      for (const group of this.systems) {
        const rendered = renderGrandStaffSystem({
          score: this.score,
          group,
          width: sysW,
          height: sysH,
          options: this.options,
          onMeasureClick: (mIdx) => this.seekToMeasure(mIdx),
        });
        this.renderedSystems.push(rendered);
        paper.appendChild(rendered.container);
      }

      track.appendChild(paper);
      this.scoreViewport.appendChild(track);
      this.pageSpreadHost = null;

      this.highlighter.bind(this.score, this.renderedSystems, this.pages, this.scoreViewport, track);
    } else {
      // Two-Page Spread Mode: fill entire monitor with 2 side-by-side pages!
      this.focusGuideEl.classList.add('hidden');

      const padX = this.isFullscreen ? 28 : 36;
      const gap = this.isFullscreen ? 14 : 18;
      const availPageW = Math.max(320, Math.floor((viewW - padX - gap) / 2) - 26);
      const availPageH = Math.max(300, viewH - (this.isFullscreen ? 32 : 36) - 70);
      const sysH = availPageH >= 880 ? 226 : availPageH >= 660 ? 216 : 204;
      const sysPerPage = Math.max(1, Math.floor(availPageH / sysH));
      const firstPageCap = Math.max(1, Math.floor((availPageH - 58) / sysH));

      this.systems = groupMeasuresIntoSystems(this.score, availPageW, this.options.measuresPerLine);
      this.pages = groupSystemsIntoPages(this.systems, sysPerPage, firstPageCap);

      for (const group of this.systems) {
        const rendered = renderGrandStaffSystem({
          score: this.score,
          group,
          width: availPageW,
          height: sysH,
          options: this.options,
          onMeasureClick: (mIdx) => this.seekToMeasure(mIdx),
        });
        this.renderedSystems.push(rendered);
      }

      this.scoreViewport.innerHTML = '';
      const host = document.createElement('div');
      host.className = 'twopage-stage';
      this.scoreViewport.appendChild(host);

      const prevBtn = document.createElement('button');
      prevBtn.className = 'spread-nav-btn left';
      prevBtn.type = 'button';
      prevBtn.innerHTML = icons.prev;
      prevBtn.title = 'Previous spread';
      prevBtn.addEventListener('click', () => this.stepSpread(-1));
      const nextBtn = document.createElement('button');
      nextBtn.className = 'spread-nav-btn right';
      nextBtn.type = 'button';
      nextBtn.innerHTML = icons.next;
      nextBtn.title = 'Next spread';
      nextBtn.addEventListener('click', () => this.stepSpread(1));
      this.scoreViewport.appendChild(prevBtn);
      this.scoreViewport.appendChild(nextBtn);

      this.pageSpreadHost = host;
      this.currentSpread = computeTwoPageSpreadIndices(
        this.activePageIndex,
        this.pages.length,
        this.options.pageTurnMode
      );
      this.highlighter.bind(this.score, this.renderedSystems, this.pages, this.scoreViewport, null);
      this.mountVisibleSpreadPages(true);
    }

    this.updateVisualFrame(this.synth.getCurrentSongSec(), this.synth.isPlaying(), true);
  }

  private mountVisibleSpreadPages(force = false) {
    if (!this.pageSpreadHost || !this.midi || !this.score) return;
    const key = `${this.currentSpread[0]}-${this.currentSpread[1] ?? 'none'}`;
    if (!force && key === this.lastSpreadRenderKey) return;
    this.lastSpreadRenderKey = key;

    this.pageSpreadHost.innerHTML = '';
    for (const pIdx of this.currentSpread) {
      const card = document.createElement('div');
      card.className = 'page-card';
      if (pIdx === null || !this.pages[pIdx]) {
        card.classList.add('is-empty');
        card.innerHTML = `<span style="font-size:13px;opacity:0.55;">End of score</span>`;
        this.pageSpreadHost.appendChild(card);
        continue;
      }
      const page = this.pages[pIdx]!;
      if (pIdx === 0) {
        const hdr = document.createElement('div');
        hdr.className = 'page-card-header';
        hdr.innerHTML = `
          <div class="page-card-title">${escapeHtml(this.midi.title)}</div>
          <div class="page-card-sub">${escapeHtml(this.score.channel.name)} · ${escapeHtml(this.score.summaryBadges.join(' · '))}</div>
        `;
        card.appendChild(hdr);
      }
      const body = document.createElement('div');
      body.className = 'page-card-body';
      for (const sysGroup of page.systems) {
        const r = this.renderedSystems[sysGroup.systemIndex];
        if (r) body.appendChild(r.container);
      }
      card.appendChild(body);
      const footer = document.createElement('div');
      footer.className = 'page-card-footer';
      footer.textContent = `Page ${pIdx + 1} of ${this.pages.length} · mm. ${page.startMeasureIndex + 1}–${page.endMeasureIndex + 1}`;
      card.appendChild(footer);
      this.pageSpreadHost.appendChild(card);
    }
  }

  private stepSpread(delta: number) {
    if (this.pages.length <= 1) return;
    const step = this.options.pageTurnMode === 'book' ? 2 : 1;
    const targetPage = Math.max(0, Math.min(this.pages.length - 1, this.currentSpread[0] + delta * step));
    const page = this.pages[targetPage];
    if (page) {
      this.seekToMeasure(page.startMeasureIndex);
    }
  }

  private togglePlayPause() {
    if (!this.score) return;
    if (this.listenActive) {
      this.stopListen(true);
    }
    if (this.synth.isPlaying()) {
      this.synth.pause();
      // Keep fullscreen chrome hidden on Space pause; mouse movement reveals it.
    } else {
      const cur = this.synth.getCurrentSongSec();
      const useCountIn = cur < 0.08 && this.options.countInBars > 0;
      this.synth.play(cur, useCountIn);
      if (this.isFullscreen && !this.shellEl.classList.contains('chrome-hidden')) {
        this.scheduleChromeHide();
      }
    }
    this.syncPlayButton();
  }

  private syncPlayButton() {
    const btn = this.transportBar.querySelector('#btn-play-pause');
    if (btn) btn.innerHTML = this.synth.isPlaying() ? icons.pause : icons.play;
  }

  private seekToMeasure(measureIndex: number) {
    if (!this.score || this.score.measures.length === 0) return;
    const clamped = Math.max(0, Math.min(this.score.measures.length - 1, measureIndex));
    const target = this.score.measures[clamped]!;
    if (this.listenActive) {
      this.syncListenCursorToMeasure(clamped, true);
      return;
    }
    this.synth.seek(target.startSec);
    this.updateVisualFrame(target.startSec, this.synth.isPlaying(), true);
  }

  private skipMeasure(delta: number) {
    this.seekToMeasure(this.activeMeasureIndex + delta);
  }

  private skipLine(delta: number) {
    if (this.systems.length === 0) return;
    const targetIdx = Math.max(0, Math.min(this.systems.length - 1, this.activeSystemIndex + delta));
    const sys = this.systems[targetIdx]!;
    this.seekToMeasure(sys.startMeasureIndex);
  }

  private startRafLoop() {
    const loop = () => {
      if (this.score) {
        const playing = this.synth.isPlaying();
        let sec = this.synth.getCurrentSongSec();

        // A-B Measure Loop enforcement
        if (
          playing &&
          this.options.loopStartMeasure !== null &&
          this.options.loopEndMeasure !== null &&
          this.score.measures.length > 0
        ) {
          const sIdx = Math.max(0, Math.min(this.score.measures.length - 1, Math.min(this.options.loopStartMeasure, this.options.loopEndMeasure) - 1));
          const eIdx = Math.max(0, Math.min(this.score.measures.length - 1, Math.max(this.options.loopStartMeasure, this.options.loopEndMeasure) - 1));
          const loopEndSec = this.score.measures[eIdx]!.endSec;
          if (sec >= loopEndSec - 0.02) {
            sec = this.score.measures[sIdx]!.startSec;
            this.synth.seek(sec);
          }
        }

        if (playing) {
          this.updateVisualFrame(sec, true, false);
        } else if (this.listenActive) {
          this.pollListenFrame();
        }
      }
      this.rafId = window.requestAnimationFrame(loop);
    };
    this.rafId = window.requestAnimationFrame(loop);
  }

  private updateVisualFrame(timeSec: number, isPlaying: boolean, snapScroll: boolean) {
    if (!this.score) return;
    const frame = this.highlighter.update(timeSec, isPlaying, snapScroll);
    this.activeMeasureIndex = frame.activeMeasureIndex;
    this.activeSystemIndex = frame.activeSystemIndex;
    this.activePageIndex = frame.activePageIndex;
    this.countdownHud.update(frame.countdown, this.options.countdownUnit);

    const scrubber = this.transportBar.querySelector<HTMLInputElement>('#timeline-scrubber');
    if (scrubber) scrubber.value = String(Math.min(this.score.durationSec, Math.max(0, timeSec)));
    const timeRead = this.transportBar.querySelector('#time-readout');
    if (timeRead) timeRead.textContent = `${formatTime(timeSec)} / ${formatTime(this.score.durationSec)}`;
    const barRead = this.transportBar.querySelector('#bar-readout');
    if (barRead) {
      const m = this.score.measures[this.activeMeasureIndex];
      const tsTxt = m ? ` · ${m.timeSig.numerator}/${m.timeSig.denominator} · ♩=${Math.round(m.bpm * this.options.tempoScale)}` : '';
      barRead.textContent = `Bar ${this.activeMeasureIndex + 1}/${this.score.measures.length}${tsTxt}`;
    }
  }

  private async toggleFullscreen(enable: boolean) {
    if (enable) {
      try {
        if (this.shellEl.requestFullscreen && !document.fullscreenElement) {
          await this.shellEl.requestFullscreen();
        }
      } catch {
        // Graceful fallback to viewport fullscreen inside restricted embeds
      }
      this.setFullscreenState(true);
    } else {
      try {
        if (document.fullscreenElement && document.exitFullscreen) {
          await document.exitFullscreen();
        }
      } catch {
        // Ignore
      }
      this.setFullscreenState(false);
    }
  }

  private setFullscreenState(enabled: boolean) {
    this.isFullscreen = enabled;
    this.shellEl.classList.toggle('is-fullscreen', enabled);
    if (!enabled) {
      this.revealChrome();
    } else if (this.synth.isPlaying()) {
      this.scheduleChromeHide();
    }
    this.renderTopBar();
    window.setTimeout(() => this.renderScoreView(), 60);
  }

  private revealChrome() {
    this.shellEl.classList.remove('chrome-hidden');
    if (this.chromeHideTimer !== null) {
      window.clearTimeout(this.chromeHideTimer);
      this.chromeHideTimer = null;
    }
    if (this.isFullscreen && this.synth.isPlaying()) {
      this.scheduleChromeHide();
    }
  }

  private scheduleChromeHide() {
    if (this.chromeHideTimer !== null) window.clearTimeout(this.chromeHideTimer);
    this.chromeHideTimer = window.setTimeout(() => {
      if (this.isFullscreen && this.synth.isPlaying() && !this.drawerOpen) {
        this.shellEl.classList.add('chrome-hidden');
      }
    }, 2800);
  }

  private toggleShortcuts(open: boolean) {
    this.shortcutsOpen = open;
    if (!open) {
      this.modalHost.innerHTML = '';
      return;
    }
    this.modalHost.innerHTML = renderShortcutsModalHtml();
    this.modalHost.querySelector('#btn-close-shortcuts')?.addEventListener('click', () => this.toggleShortcuts(false));
    this.modalHost.querySelector('#shortcuts-modal')?.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).id === 'shortcuts-modal') this.toggleShortcuts(false);
    });
  }

  private printScore() {
    if (!this.score) return;
    const prevMode = this.options.viewMode;
    if (prevMode !== 'scroll') {
      this.options = { ...this.options, viewMode: 'scroll' };
      this.renderScoreView();
    }
    window.setTimeout(() => {
      window.print();
      if (prevMode !== 'scroll') {
        this.options = { ...this.options, viewMode: prevMode };
        this.renderScoreView();
      }
    }, 120);
  }

  private exportCurrentMidi() {
    if (!this.midi) return;
    const bytes = exportMidiBytes(this.midi, {
      transposeSemitones: this.options.transposeSemitones,
      tempoScale: this.options.tempoScale,
    });
    const copy = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(copy).set(bytes);
    const blob = new Blob([copy], { type: 'audio/midi' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const base = this.midi.fileName.replace(/\.[^/.]+$/, '');
    const suffix = this.options.transposeSemitones !== 0 ? `_tr${this.options.transposeSemitones > 0 ? '+' : ''}${this.options.transposeSemitones}` : '';
    a.download = `${base}${suffix}.mid`;
    a.click();
    URL.revokeObjectURL(url);
    this.showToast(`Exported ${a.download}`);
  }

  private showToast(msg: string, isError = false) {
    this.toastEl.textContent = msg;
    this.toastEl.classList.toggle('is-error', isError);
    this.toastEl.classList.remove('hidden');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.add('hidden');
    }, 2800);
  }

  private async refreshAudioInputs(showToastOnDone: boolean) {
    this.audioInputs = await listAudioInputDevices();
    if (this.drawerOpen && this.drawerTab === 'practice') {
      this.renderDrawer();
    }
    if (showToastOnDone) {
      const count = this.audioInputs.length;
      this.showToast(count === 0 ? 'No microphones found' : `Found ${count} microphone${count === 1 ? '' : 's'}`);
    }
  }

  private async changeMicDevice(deviceId: string) {
    this.options = { ...this.options, micDeviceId: deviceId };
    saveOptions(this.options);
    if (this.listenActive) {
      try {
        const info = await this.mic.start(deviceId);
        this.showToast(`Mic switched: ${info.label}`);
      } catch (err) {
        this.stopListen(true);
        const msg = err instanceof Error ? err.message : 'Unable to switch microphone.';
        this.showToast(msg, true);
      }
    }
  }

  private async toggleListen() {
    if (!this.score) return;
    if (this.listenActive) {
      this.stopListen(false);
      return;
    }

    if (this.score.channel.isPercussion) {
      this.showToast('Microphone pitch tracking works on melodic channels (not percussion).', true);
      return;
    }

    this.listenSteps = buildListenSteps(this.score);
    if (this.listenSteps.length === 0) {
      this.showToast('No pitched notes found in the selected part.', true);
      return;
    }

    // Pause synth playback so the microphone doesn't pick up app audio
    if (this.synth.isPlaying()) {
      this.synth.pause();
      this.syncPlayButton();
    }

    try {
      const info = await this.mic.start(this.options.micDeviceId);
      // Refresh device labels now that permission has been granted
      this.audioInputs = await listAudioInputDevices();
      if (!this.options.micDeviceId && this.mic.getActiveDeviceId()) {
        // Keep system default selected unless user explicitly chose one
      }
      this.listenActive = true;
      this.listenMatchedSliceIds.clear();
      this.listenMatchAccumMs = 0;
      this.listenLastPollMs = performance.now();
      this.listenFlashUntilMs = 0;
      this.listenLastMatchedMidi = null;
      this.listenPrevDetectedMidi = null;
      this.listenRepeatMode = 'none';
      this.listenQuietAccumMs = 0;
      this.listenPeakRmsSinceMatch = 0;
      this.listenMinRmsSinceMatch = Infinity;

      this.syncListenCursorToMeasure(this.activeMeasureIndex, true);
      this.renderTransportBar();
      if (this.drawerOpen && this.drawerTab === 'practice') this.renderDrawer();
      this.showToast(`Listening (${info.label}) — play the highlighted note`);
    } catch (err) {
      const msg = err instanceof Error && err.name === 'NotAllowedError'
        ? 'Microphone permission denied — allow mic access in your browser.'
        : err instanceof Error
          ? err.message
          : 'Could not open microphone.';
      this.showToast(msg, true);
    }
  }

  private stopListen(silent: boolean) {
    const wasActive = this.listenActive;
    this.listenActive = false;
    this.mic.stop();
    this.listenMatchedSliceIds.clear();
    this.listenMatchAccumMs = 0;
    this.listenRepeatMode = 'none';
    this.listenQuietAccumMs = 0;
    this.listenLastMatchedMidi = null;
    this.listenPrevDetectedMidi = null;
    this.listenPeakRmsSinceMatch = 0;
    this.listenMinRmsSinceMatch = Infinity;
    this.highlighter.setListenState(null, new Set());
    this.listenHud.update({
      active: false,
      step: null,
      stepIndex: 0,
      totalSteps: this.listenSteps.length,
      detected: null,
      rms: 0,
      gateRms: this.options.micSensitivity,
      matchedFlash: false,
      holdProgress: 0,
      centsError: null,
      isComplete: false,
    });
    if (wasActive && this.midi) {
      this.renderTransportBar();
      if (this.drawerOpen && this.drawerTab === 'practice') this.renderDrawer();
      this.updateVisualFrame(this.synth.getCurrentSongSec(), this.synth.isPlaying(), true);
      if (!silent) this.showToast('Microphone listening stopped');
    }
  }

  private syncListenCursorToMeasure(measureIndex: number, snapScroll: boolean) {
    if (!this.score || this.listenSteps.length === 0) return;
    let idx = this.listenSteps.findIndex((s) => s.measureIndex >= measureIndex);
    if (idx === -1) idx = this.listenSteps.length - 1;
    this.listenStepIndex = idx;
    this.listenMatchAccumMs = 0;
    this.listenRepeatMode = 'none';
    this.listenQuietAccumMs = 0;
    this.listenLastMatchedMidi = null;
    this.listenPrevDetectedMidi = null;
    this.listenPeakRmsSinceMatch = 0;
    this.listenMinRmsSinceMatch = Infinity;

    // Remove matched coloring from steps at or after the jumped-to cursor
    for (let i = idx; i < this.listenSteps.length; i++) {
      for (const id of this.listenSteps[i]!.sliceIds) {
        this.listenMatchedSliceIds.delete(id);
      }
    }

    const step = this.listenSteps[this.listenStepIndex]!;
    this.highlighter.setListenState(new Set(step.sliceIds), this.listenMatchedSliceIds);
    this.synth.seek(step.startSec);
    this.updateVisualFrame(step.startSec, false, snapScroll);
    this.listenHud.update({
      active: true,
      step,
      stepIndex: this.listenStepIndex,
      totalSteps: this.listenSteps.length,
      detected: null,
      rms: 0,
      gateRms: this.options.micSensitivity,
      matchedFlash: false,
      holdProgress: 0,
      centsError: null,
      isComplete: false,
    });
  }

  private skipListenStep() {
    if (!this.listenActive || this.listenSteps.length === 0) return;
    if (this.listenStepIndex >= this.listenSteps.length - 1) {
      this.listenStepIndex = this.listenSteps.length;
      this.highlighter.setListenState(new Set(), this.listenMatchedSliceIds);
      this.listenHud.update({
        active: true,
        step: null,
        stepIndex: this.listenSteps.length,
        totalSteps: this.listenSteps.length,
        detected: null,
        rms: 0,
        gateRms: this.options.micSensitivity,
        matchedFlash: false,
        holdProgress: 0,
        centsError: null,
        isComplete: true,
      });
      return;
    }
    this.listenStepIndex++;
    this.listenMatchAccumMs = 0;
    this.listenRepeatMode = 'none';
    this.listenQuietAccumMs = 0;
    const nextStep = this.listenSteps[this.listenStepIndex]!;
    this.highlighter.setListenState(new Set(nextStep.sliceIds), this.listenMatchedSliceIds);
    this.synth.seek(nextStep.startSec);
    this.updateVisualFrame(nextStep.startSec, true, false);
  }

  private pollListenFrame() {
    const now = performance.now();
    const dt = Math.min(80, Math.max(0, now - this.listenLastPollMs));
    this.listenLastPollMs = now;

    const isComplete = this.listenStepIndex >= this.listenSteps.length;
    const step = isComplete ? null : this.listenSteps[this.listenStepIndex]!;
    const { rms, pitch } = this.mic.poll(this.options.micSensitivity);
    const gate = this.options.micSensitivity;

    let centsError: number | null = null;
    let isMatchedNow = false;

    // Track continuous quiet time and RMS envelope dip for clean re-articulation detection
    if (rms < gate * 0.85) {
      this.listenQuietAccumMs += dt;
    } else {
      this.listenQuietAccumMs = 0;
    }
    if (this.listenRepeatMode !== 'none') {
      if (rms > this.listenPeakRmsSinceMatch) this.listenPeakRmsSinceMatch = rms;
      if (rms < this.listenMinRmsSinceMatch) this.listenMinRmsSinceMatch = rms;
    }

    if (step && pitch) {
      const m = matchesListenStep(pitch.midiFloat, step, {
        toleranceCents: this.options.listenToleranceCents,
        anyOctave: this.options.listenAnyOctave,
      });
      centsError = m.centsError;
      isMatchedNow = m.matched;

      // Guard repeated notes & octave jumps (NO blind timer auto-advance!)
      if (this.listenRepeatMode === 'same-pitch' && this.listenLastMatchedMidi !== null) {
        const prevDiff = this.options.listenAnyOctave
          ? Math.abs(((((pitch.midiFloat - this.listenLastMatchedMidi) % 12) + 18) % 12) - 6) * 100
          : Math.abs(pitch.midiFloat - this.listenLastMatchedMidi) * 100;
        const leftPitch = prevDiff > this.options.listenToleranceCents * 1.25;
        const freshAttack =
          this.listenPeakRmsSinceMatch > 0 &&
          this.listenMinRmsSinceMatch <= this.listenPeakRmsSinceMatch * 0.45 &&
          rms >= Math.max(gate * 1.25, this.listenMinRmsSinceMatch * 1.7);
        if (leftPitch || freshAttack) {
          this.listenRepeatMode = 'none';
        }
      } else if (
        this.listenRepeatMode === 'octave-jump' &&
        this.listenLastMatchedMidi !== null &&
        this.listenPrevDetectedMidi !== null
      ) {
        // Allow matching cleanly if player plays a different pitch class in a chord,
        // OR actually jumps into the shifted octave relative to what they played!
        const prevPc = ((this.listenLastMatchedMidi % 12) + 12) % 12;
        const matchedDifferentPc =
          m.matched && m.matchedMidi !== null && ((m.matchedMidi % 12) + 12) % 12 !== prevPc;
        const jumpedOctave = matchesOctaveJumpPitch(
          pitch.midiFloat,
          this.listenPrevDetectedMidi,
          this.listenLastMatchedMidi,
          step,
          this.options.listenToleranceCents
        );
        if (matchedDifferentPc || jumpedOctave) {
          isMatchedNow = true;
        } else {
          // Still sustaining the old octave — block false auto-progression!
          isMatchedNow = false;
        }
      }

      if (isMatchedNow && this.listenRepeatMode !== 'same-pitch') {
        this.listenMatchAccumMs += dt;
        if (this.listenMatchAccumMs >= this.options.listenHoldMs) {
          for (const id of step.sliceIds) {
            this.listenMatchedSliceIds.add(id);
          }
          this.listenLastMatchedMidi = m.matchedMidi;
          this.listenPrevDetectedMidi = Math.round(pitch.midiFloat);
          this.listenFlashUntilMs = now + 240;
          this.listenMatchAccumMs = 0;
          this.listenQuietAccumMs = 0;
          this.listenPeakRmsSinceMatch = rms;
          this.listenMinRmsSinceMatch = rms;
          this.listenStepIndex++;

          const nextStep = this.listenSteps[this.listenStepIndex];
          if (nextStep) {
            this.listenRepeatMode = classifyRepeatTransition(this.listenLastMatchedMidi, nextStep);
            this.highlighter.setListenState(new Set(nextStep.sliceIds), this.listenMatchedSliceIds);
            this.synth.seek(nextStep.startSec);
            this.updateVisualFrame(nextStep.startSec, true, false);
          } else {
            this.listenRepeatMode = 'none';
            this.highlighter.setListenState(new Set(), this.listenMatchedSliceIds);
            this.updateVisualFrame(step.endSec, false, false);
            this.showToast('Part complete! Great playing.');
          }
        }
      } else {
        this.listenMatchAccumMs = Math.max(0, this.listenMatchAccumMs - dt * 1.5);
      }
    } else {
      // Quiet below gate for a real breath/release unlocks repeated-note & octave-jump guards
      if (this.listenRepeatMode === 'same-pitch' && this.listenQuietAccumMs >= 35) {
        this.listenRepeatMode = 'none';
      } else if (this.listenRepeatMode === 'octave-jump' && this.listenQuietAccumMs >= 45) {
        this.listenRepeatMode = 'none';
      }
      this.listenMatchAccumMs = Math.max(0, this.listenMatchAccumMs - dt * 1.5);
    }

    // Keep smooth scroll tracking live toward active listen step
    if (step && this.options.viewMode === 'scroll') {
      this.highlighter.update(step.startSec, true, false);
    }

    const activeStep = this.listenStepIndex < this.listenSteps.length ? this.listenSteps[this.listenStepIndex]! : null;
    this.listenHud.update({
      active: true,
      step: activeStep,
      stepIndex: this.listenStepIndex,
      totalSteps: this.listenSteps.length,
      detected: pitch,
      rms,
      gateRms: gate,
      matchedFlash: now < this.listenFlashUntilMs,
      holdProgress: Math.min(1, this.listenMatchAccumMs / Math.max(1, this.options.listenHoldMs)),
      centsError,
      isComplete: this.listenStepIndex >= this.listenSteps.length,
    });
  }

  destroy() {
    if (this.rafId !== null) window.cancelAnimationFrame(this.rafId);
    this.resizeObserver?.disconnect();
    this.mic.stop();
    this.synth.stop();
  }
}

const root = document.getElementById('app');
if (root) {
  new Midi2ScoreApp(root);
}

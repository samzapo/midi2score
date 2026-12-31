import type {
  BackingPreset,
  BuiltScore,
  CountdownUnit,
  DelayLevel,
  EnharmonicPreference,
  NoteLetterMode,
  OttavaMode,
  PageTurnMode,
  ParsedMidi,
  QuantizeGrid,
  ReverbLevel,
  ScoreOptions,
  SoloVoice,
  StaffSplitMode,
  ThemeMode,
  TransposeScope,
  VoiceFilterMode,
} from '../music/types';
import { KEY_SIG_OPTIONS, TRANSPOSE_PRESETS, midiToShortName } from '../music/theory';
import type { ExtractedVoiceLayer } from '../music/voiceSplit';
import type { AudioInputDeviceInfo } from '../audio/micListener';
import { icons } from './icons';

export type DrawerTab = 'score' | 'audio' | 'practice' | 'display';

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatTime(sec: number): string {
  const safe = Math.max(0, sec);
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function renderLandingHtml(): string {
  return `
    <div class="landing">
      <div class="landing-card">
        <div class="brand-mark" style="width:52px;height:52px;border-radius:15px;margin:0 auto;">${icons.music}</div>
        <h1 class="landing-title">midi2score</h1>
        <p class="landing-lead">
          Turn any multi-channel <strong>.mid</strong> file into a crisp, sight-readable <strong>grand-staff karaoke score</strong> — normalized to Middle C with automatic <em>8va / 8vb</em> brackets, optional letters inside noteheads, per-channel backing tracks, and full-monitor reading modes.
        </p>

        <div class="dropzone" id="landing-dropzone" role="button" tabindex="0" aria-label="Upload MIDI file">
          <div class="dropzone-icon">${icons.upload}</div>
          <div class="dropzone-title">Drop a .mid file here, or click to browse</div>
          <div class="dropzone-sub">Supports Standard MIDI Format 0, 1 &amp; 2 · Up to 16 channels per port · 100% in-browser</div>
        </div>

        <div class="landing-actions">
          <button class="btn btn-primary" id="btn-load-sample" type="button">
            ${icons.sparkles} Try Multi-Channel Sample ("Twilight Harbor")
          </button>
          <button class="btn" id="btn-landing-shortcuts" type="button">
            ${icons.help} Keyboard Shortcuts
          </button>
        </div>

        <div class="feature-grid">
          <div class="feature-pill">
            <strong>Grand Staff + Ottava</strong>
            <span>Auto-normalized to Middle C with clean 8va / 8vb / 15ma / 15mb brackets.</span>
          </div>
          <div class="feature-pill">
            <strong>Note Letters &amp; Transpose</strong>
            <span>Bold letters inside noteheads, instrument presets, and key/meter overrides.</span>
          </div>
          <div class="feature-pill">
            <strong>Karaoke &amp; Fullscreen</strong>
            <span>Mute your channel, synth voices &amp; FX, rest/hold countdowns, 2-page &amp; smooth scroll.</span>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function renderShortcutsModalHtml(): string {
  return `
    <div class="modal-backdrop" id="shortcuts-modal">
      <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="sc-title">
        <div class="modal-header">
          <h3 id="sc-title">Keyboard Shortcuts</h3>
          <button class="btn btn-icon btn-sm" id="btn-close-shortcuts" type="button" aria-label="Close">${icons.close}</button>
        </div>
        <div class="shortcut-grid">
          <kbd>Space</kbd><span>Play / Pause</span>
          <kbd>→</kbd><span>Skip forward one measure</span>
          <kbd>←</kbd><span>Skip back one measure</span>
          <kbd>↓</kbd><span>Skip down one line (system)</span>
          <kbd>↑</kbd><span>Skip up one line (system)</span>
          <kbd>0 / Home</kbd><span>Restart from measure 1</span>
          <kbd>F</kbd><span>Toggle Fullscreen mode</span>
          <kbd>M</kbd><span>Toggle Karaoke Mute My Part</span>
          <kbd>W</kbd><span>Toggle Microphone Wait / Listen Mode</span>
          <kbd>L</kbd><span>Toggle letters inside noteheads</span>
          <kbd>C</kbd><span>Toggle metronome click</span>
          <kbd>[ / ]</kbd><span>Slower / Faster practice tempo</span>
          <kbd>?</kbd><span>Show / hide this dialog</span>
          <kbd>Esc</kbd><span>Close panel or exit fullscreen</span>
        </div>
      </div>
    </div>
  `;
}

export function renderChannelBarHtml(
  midi: ParsedMidi,
  options: ScoreOptions,
  voices: ExtractedVoiceLayer[] = []
): string {
  const countText = midi.channels.length === 1 ? '1 part' : `${midi.channels.length} parts`;
  const chips = midi.channels
    .map((ch) => {
      const isSelected = ch.key === options.selectedChannelKey;
      const isMuted = isSelected
        ? options.karaokeMode === 'mute-mine' && options.selectedVoiceIndex === null
        : options.karaokeMode === 'solo-mine' || Boolean(options.mutedChannels[ch.key]);
      const range = ch.isPercussion
        ? `${ch.noteCount} hits`
        : `${midiToShortName(ch.minPitch)}–${midiToShortName(ch.maxPitch)}`;
      const portTag = midi.hasMultiplePorts ? `P${ch.port + 1}·` : '';
      const shortTitle = ch.trackNames[0] || ch.instrumentName;
      return `
        <button class="ch-chip ${isSelected ? 'active' : ''} ${isMuted ? 'is-muted' : ''}"
                type="button" data-select-channel="${escapeHtml(ch.key)}"
                title="${escapeHtml(ch.name)} (${ch.noteCount} notes)">
          <span class="ch-dot"></span>
          <span>${portTag}Ch ${ch.channel + 1} · ${escapeHtml(shortTitle)}</span>
          <span class="ch-range">${escapeHtml(range)}</span>
        </button>
      `;
    })
    .join('');

  let voiceHtml = '';
  if (voices.length >= 2) {
    const selCh = midi.channels.find((c) => c.key === options.selectedChannelKey);
    const totalNotes = selCh?.noteCount ?? voices.reduce((s, v) => s + v.notes.length, 0);
    const allBtn = `
      <button class="voice-chip ${options.selectedVoiceIndex === null ? 'active' : ''}"
              type="button" data-select-voice="all"
              title="Show and play all ${voices.length} tracked voices together">
        <span>All Voices</span>
        <span class="ch-range">${totalNotes}</span>
      </button>
    `;
    const vBtns = voices
      .map((v) => {
        const isActive = options.selectedVoiceIndex === v.index;
        const range = `${midiToShortName(v.minPitch)}–${midiToShortName(v.maxPitch)}`;
        const durHint = `avg ${v.avgDurationBeats.toFixed(1)}b`;
        return `
          <button class="voice-chip ${isActive ? 'active' : ''}"
                  type="button" data-select-voice="${v.index}"
                  title="${escapeHtml(v.label)} · ${range} · ${v.notes.length} notes (${durHint}). In Karaoke Mute Mine, only this voice is muted while the remaining voices play as accompaniment.">
            <span>${escapeHtml(v.shortLabel)}</span>
            <span class="ch-range">${escapeHtml(range)} · ${v.notes.length}</span>
          </button>
        `;
      })
      .join('');
    voiceHtml = `<span class="channel-divider" aria-hidden="true"></span><span class="channel-label">Voices</span>${allBtn}${vBtns}`;
  }

  return `<span class="channel-label">${countText}</span>${chips}${voiceHtml}`;
}

export function renderSettingsDrawerContent(
  tab: DrawerTab,
  midi: ParsedMidi,
  score: BuiltScore,
  options: ScoreOptions,
  audioInputs: AudioInputDeviceInfo[] = [],
  listenActive = false
): string {
  if (tab === 'score') {
    const presetOptions = TRANSPOSE_PRESETS.map(
      (p) => `<option value="${p.semitones}" ${options.transposeSemitones === p.semitones ? 'selected' : ''}>${escapeHtml(p.label)}</option>`
    ).join('');

    const keyOptions = KEY_SIG_OPTIONS.map(
      (k) => `<option value="${escapeHtml(k.value)}" ${options.keySigOverride === k.value ? 'selected' : ''}>${escapeHtml(k.label)}</option>`
    ).join('');

    const timeSigs = ['auto', '4/4', '3/4', '2/4', '6/8', '12/8', '2/2', '5/4', '7/8'];
    const tsOpts = timeSigs
      .map((ts) => `<option value="${ts}" ${options.timeSigOverride === ts ? 'selected' : ''}>${ts === 'auto' ? 'Auto (from MIDI)' : ts}</option>`)
      .join('');

    return `
      <div class="field">
        <div class="field-row">
          <label for="opt-transpose-range">Transposition (semitones)</label>
          <span class="quick-val">${options.transposeSemitones > 0 ? `+${options.transposeSemitones}` : options.transposeSemitones} st</span>
        </div>
        <input id="opt-transpose-range" type="range" min="-12" max="12" step="1" value="${options.transposeSemitones}" />
        <select id="opt-transpose-preset">
          <option value="">Instrument preset…</option>
          ${presetOptions}
        </select>
        <div class="segmented" style="width:100%;">
          <button class="seg-btn ${options.transposeScope === 'written' ? 'active' : ''}" style="flex:1;justify-content:center;" data-set-transpose-scope="written" type="button">Written Key Only</button>
          <button class="seg-btn ${options.transposeScope === 'all-audio' ? 'active' : ''}" style="flex:1;justify-content:center;" data-set-transpose-scope="all-audio" type="button">Shift Song Audio</button>
        </div>
        <span class="field-hint">Use <em>Written Key Only</em> when playing a transposing horn (e.g. E♭/B♭) with concert backing.</span>
      </div>

      <div class="drawer-divider"></div>

      <label class="toggle-line">
        <span>Normalize octave to Middle C (C4)</span>
        <input id="opt-norm-c4" type="checkbox" ${options.normalizeToMiddleC ? 'checked' : ''} />
      </label>

      <div class="field">
        <div class="field-row">
          <label for="opt-manual-oct">Manual octave shift</label>
          <span class="quick-val">${options.manualOctaveShift > 0 ? `+${options.manualOctaveShift}` : options.manualOctaveShift} oct</span>
        </div>
        <input id="opt-manual-oct" type="range" min="-3" max="3" step="1" value="${options.manualOctaveShift}" />
      </div>

      <div class="field">
        <label for="opt-ottava">Ottava lines (8va / 8vb)</label>
        <select id="opt-ottava">
          <option value="auto" ${options.ottavaMode === 'auto' ? 'selected' : ''}>Auto (8va / 8vb / 15ma / 15mb)</option>
          <option value="8v-only" ${options.ottavaMode === '8v-only' ? 'selected' : ''}>8va / 8vb only</option>
          <option value="off" ${options.ottavaMode === 'off' ? 'selected' : ''}>Off (show ledger lines)</option>
        </select>
      </div>

      <div class="field">
        <label for="opt-staff-split">Grand staff split</label>
        <select id="opt-staff-split">
          <option value="auto" ${options.staffSplit === 'auto' ? 'selected' : ''}>Auto (phrase hysteresis)</option>
          <option value="c4" ${options.staffSplit === 'c4' ? 'selected' : ''}>Strict Middle C (C4)</option>
          <option value="treble" ${options.staffSplit === 'treble' ? 'selected' : ''}>Treble clef only</option>
          <option value="bass" ${options.staffSplit === 'bass' ? 'selected' : ''}>Bass clef only</option>
        </select>
      </div>

      <div class="drawer-divider"></div>

      <div class="field">
        <label for="opt-note-letters">Note letters inside noteheads</label>
        <select id="opt-note-letters">
          <option value="letterAcc" ${options.noteLetters === 'letterAcc' ? 'selected' : ''}>Letter + accidental (♯F, ♭B)</option>
          <option value="letter" ${options.noteLetters === 'letter' ? 'selected' : ''}>Letter only (A–G)</option>
          <option value="letterOct" ${options.noteLetters === 'letterOct' ? 'selected' : ''}>Letter + octave (C4, G5)</option>
          <option value="solfege" ${options.noteLetters === 'solfege' ? 'selected' : ''}>Solfège (Do–Re–Mi)</option>
          <option value="off" ${options.noteLetters === 'off' ? 'selected' : ''}>Off (standard noteheads)</option>
        </select>
      </div>

      <label class="toggle-line">
        <span>Color-code notes by pitch</span>
        <input id="opt-color-notes" type="checkbox" ${options.colorCodedNotes ? 'checked' : ''} />
      </label>

      <div class="field">
        <label for="opt-time-sig">Time signature</label>
        <select id="opt-time-sig">${tsOpts}</select>
      </div>

      <div class="field">
        <label for="opt-key-sig">Key signature override</label>
        <select id="opt-key-sig">${keyOptions}</select>
      </div>

      <div class="field">
        <label for="opt-enharmonic">Enharmonic spelling</label>
        <select id="opt-enharmonic">
          <option value="auto" ${options.enharmonicPref === 'auto' ? 'selected' : ''}>Auto (simplest key)</option>
          <option value="sharp" ${options.enharmonicPref === 'sharp' ? 'selected' : ''}>Prefer Sharps (♯)</option>
          <option value="flat" ${options.enharmonicPref === 'flat' ? 'selected' : ''}>Prefer Flats (♭)</option>
        </select>
      </div>

      <div class="drawer-divider"></div>

      <div class="field">
        <label for="opt-voice-filter">Voice filter (simplify chords)</label>
        <select id="opt-voice-filter">
          <option value="full" ${options.voiceFilter === 'full' ? 'selected' : ''}>Full polyphonic part</option>
          <option value="melody" ${options.voiceFilter === 'melody' ? 'selected' : ''}>Top melody only (monophonic)</option>
          <option value="bass" ${options.voiceFilter === 'bass' ? 'selected' : ''}>Lowest bass line only</option>
        </select>
      </div>

      <div class="field">
        <label for="opt-quantize">Rhythm quantization grid</label>
        <select id="opt-quantize">
          <option value="auto" ${options.quantizeGrid === 'auto' ? 'selected' : ''}>Auto (per-bar 1/8, 1/16, 1/32)</option>
          <option value="4" ${options.quantizeGrid === '4' ? 'selected' : ''}>Quarter note (1/4)</option>
          <option value="8" ${options.quantizeGrid === '8' ? 'selected' : ''}>Eighth note (1/8)</option>
          <option value="16" ${options.quantizeGrid === '16' ? 'selected' : ''}>Sixteenth note (1/16)</option>
          <option value="32" ${options.quantizeGrid === '32' ? 'selected' : ''}>Thirty-second note (1/32)</option>
        </select>
      </div>

      <div class="field">
        <div class="field-row">
          <label for="opt-legato">Clean up tiny staccato gaps</label>
          <span class="quick-val">${Math.round(options.legatoSnap * 100)}%</span>
        </div>
        <input id="opt-legato" type="range" min="0" max="1" step="0.05" value="${options.legatoSnap}" />
      </div>

      <div class="field">
        <label for="opt-mpl">Measures per line</label>
        <select id="opt-mpl">
          <option value="0" ${options.measuresPerLine === 0 ? 'selected' : ''}>Auto (adaptive spacing)</option>
          ${[2, 3, 4, 5, 6, 8].map((n) => `<option value="${n}" ${options.measuresPerLine === n ? 'selected' : ''}>${n} measures</option>`).join('')}
        </select>
      </div>

      <span class="field-hint">
        Current part range: <strong>${midiToShortName(score.originalMinPitch)}–${midiToShortName(score.originalMaxPitch)}</strong> → written <strong>${midiToShortName(score.writtenMinPitch)}–${midiToShortName(score.writtenMaxPitch)}</strong> (${score.renderedNoteCount} notes).
      </span>
    `;
  }

  if (tab === 'audio') {
    const mixerRows = midi.channels
      .map((ch) => {
        const isSel = ch.key === options.selectedChannelKey;
        const muted = isSel
          ? options.karaokeMode === 'mute-mine'
          : Boolean(options.mutedChannels[ch.key]);
        const vol = options.channelVolumes[ch.key] ?? 1.0;
        const portTag = midi.hasMultiplePorts ? `Port ${ch.port + 1} · ` : '';
        return `
          <div class="mixer-row ${isSel ? 'is-selected' : ''}">
            <div class="mixer-top">
              <div style="min-width:0;">
                <div class="mixer-name">${portTag}Ch ${ch.channel + 1}: ${escapeHtml(ch.trackNames[0] || ch.instrumentName)}</div>
                <div class="mixer-sub">${escapeHtml(ch.instrumentName)} · ${ch.noteCount} notes</div>
              </div>
              <div class="mixer-actions">
                <button class="btn btn-sm ${isSel ? 'btn-primary' : ''}" type="button" data-mixer-select="${escapeHtml(ch.key)}">${isSel ? 'Playing' : 'Score'}</button>
                <button class="btn btn-icon btn-sm" type="button" data-mixer-mute="${escapeHtml(ch.key)}" title="${muted ? 'Unmute' : 'Mute'}">${muted ? icons.mute : icons.volume}</button>
              </div>
            </div>
            <input type="range" min="0" max="1.5" step="0.05" value="${vol}" data-mixer-vol="${escapeHtml(ch.key)}" aria-label="Volume for channel ${ch.channel + 1}" />
          </div>
        `;
      })
      .join('');

    return `
      <div class="field">
        <label>Karaoke Mix Mode</label>
        <div class="segmented" style="width:100%;">
          <button class="seg-btn ${options.karaokeMode === 'all' ? 'active' : ''}" style="flex:1;justify-content:center;" data-set-karaoke="all" type="button">Play All</button>
          <button class="seg-btn karaoke-mute ${options.karaokeMode === 'mute-mine' ? 'active' : ''}" style="flex:1;justify-content:center;" data-set-karaoke="mute-mine" type="button">Mute Mine</button>
          <button class="seg-btn karaoke-solo ${options.karaokeMode === 'solo-mine' ? 'active' : ''}" style="flex:1;justify-content:center;" data-set-karaoke="solo-mine" type="button">Solo Mine</button>
        </div>
      </div>

      <div class="field">
        <label for="opt-solo-voice">My part synth voice (when unmuted)</label>
        <select id="opt-solo-voice">
          <option value="auto" ${options.soloVoice === 'auto' ? 'selected' : ''}>Auto (match MIDI patch)</option>
          <option value="sax" ${options.soloVoice === 'sax' ? 'selected' : ''}>Alto Sax (warm reed + vibrato)</option>
          <option value="piano" ${options.soloVoice === 'piano' ? 'selected' : ''}>Acoustic Piano</option>
          <option value="epiano" ${options.soloVoice === 'epiano' ? 'selected' : ''}>Electric Piano (FM tines)</option>
          <option value="flute" ${options.soloVoice === 'flute' ? 'selected' : ''}>Flute / Ocarina</option>
          <option value="strings" ${options.soloVoice === 'strings' ? 'selected' : ''}>String Ensemble</option>
          <option value="lead" ${options.soloVoice === 'lead' ? 'selected' : ''}>Synth Lead</option>
          <option value="pluck" ${options.soloVoice === 'pluck' ? 'selected' : ''}>Acoustic Pluck</option>
        </select>
      </div>

      <div class="field">
        <label for="opt-backing-preset">Accompaniment backing style</label>
        <select id="opt-backing-preset">
          <option value="auto" ${options.backingPreset === 'auto' ? 'selected' : ''}>Auto (GM instrument match)</option>
          <option value="piano" ${options.backingPreset === 'piano' ? 'selected' : ''}>Soft Piano Backing</option>
          <option value="pad" ${options.backingPreset === 'pad' ? 'selected' : ''}>Warm Pad Backing</option>
          <option value="organ" ${options.backingPreset === 'organ' ? 'selected' : ''}>Organ Backing</option>
          <option value="chip" ${options.backingPreset === 'chip' ? 'selected' : ''}>Retro Synth</option>
        </select>
      </div>

      <div class="drawer-divider"></div>

      <div class="field">
        <label for="opt-reverb">Reverb space</label>
        <select id="opt-reverb">
          <option value="off" ${options.reverb === 'off' ? 'selected' : ''}>Off (dry)</option>
          <option value="room" ${options.reverb === 'room' ? 'selected' : ''}>Room</option>
          <option value="hall" ${options.reverb === 'hall' ? 'selected' : ''}>Concert Hall</option>
        </select>
      </div>

      <div class="field">
        <label for="opt-delay">Echo / delay</label>
        <select id="opt-delay">
          <option value="off" ${options.delay === 'off' ? 'selected' : ''}>Off</option>
          <option value="subtle" ${options.delay === 'subtle' ? 'selected' : ''}>Subtle</option>
          <option value="ambient" ${options.delay === 'ambient' ? 'selected' : ''}>Ambient</option>
        </select>
      </div>

      <label class="toggle-line">
        <span>Stereo chorus shimmer</span>
        <input id="opt-chorus" type="checkbox" ${options.chorus ? 'checked' : ''} />
      </label>

      <div class="field">
        <div class="field-row">
          <label for="opt-tone">Tone warmth (low-pass filter)</label>
          <span class="quick-val">${(options.toneCutoff / 1000).toFixed(1)}kHz</span>
        </div>
        <input id="opt-tone" type="range" min="1000" max="12000" step="250" value="${options.toneCutoff}" />
      </div>

      <div class="field">
        <div class="field-row"><label for="opt-master-vol">Master volume</label><span class="quick-val">${Math.round(options.masterVolume * 100)}%</span></div>
        <input id="opt-master-vol" type="range" min="0" max="1" step="0.02" value="${options.masterVolume}" />
      </div>
      <div class="field">
        <div class="field-row"><label for="opt-mine-vol">My part volume</label><span class="quick-val">${Math.round(options.myPartVolume * 100)}%</span></div>
        <input id="opt-mine-vol" type="range" min="0" max="1.2" step="0.02" value="${options.myPartVolume}" />
      </div>
      <div class="field">
        <div class="field-row"><label for="opt-acc-vol">Accompaniment volume</label><span class="quick-val">${Math.round(options.accompanimentVolume * 100)}%</span></div>
        <input id="opt-acc-vol" type="range" min="0" max="1.2" step="0.02" value="${options.accompanimentVolume}" />
      </div>

      <div class="drawer-divider"></div>

      <div class="field">
        <label>MIDI Channel Mixer (${midi.channels.length} active)</label>
        <div class="mixer-list">${mixerRows}</div>
      </div>
    `;
  }

  if (tab === 'practice') {
    const maxBar = Math.max(1, score.measures.length);
    const micOptions = [
      `<option value="" ${options.micDeviceId === '' ? 'selected' : ''}>System default microphone</option>`,
      ...audioInputs.map(
        (d) =>
          `<option value="${escapeHtml(d.deviceId)}" ${options.micDeviceId === d.deviceId ? 'selected' : ''}>${escapeHtml(d.label)}</option>`
      ),
    ].join('');

    return `
      <div class="field">
        <div class="field-row">
          <label>Microphone Listen (Wait Mode)</label>
          <span class="quick-val">${listenActive ? 'Listening' : 'Off'}</span>
        </div>
        <button class="btn ${listenActive ? 'btn-teal' : 'btn-primary'}" id="btn-drawer-listen" type="button" style="width:100%;justify-content:center;">
          ${icons.mic} ${listenActive ? 'Stop Listening (W)' : 'Start Listening (W)'}
        </button>
        <div style="display:flex;gap:6px;margin-top:4px;">
          <select id="opt-mic-device" style="flex:1;min-width:0;" aria-label="Microphone device">${micOptions}</select>
          <button class="btn btn-sm" id="btn-refresh-mics" type="button" title="Refresh microphone list">Refresh</button>
        </div>
        <span class="field-hint">Single-note pitch tracking via mic. For chords, any note in the chord advances. Octave jumps require shifting octave or re-attacking.</span>
      </div>

      <label class="toggle-line">
        <span>Match any octave (on key)</span>
        <input id="opt-listen-any-oct" type="checkbox" ${options.listenAnyOctave ? 'checked' : ''} />
      </label>

      <div class="field">
        <div class="field-row">
          <label for="opt-listen-tol">Pitch tolerance</label>
          <span class="quick-val">±${options.listenToleranceCents}¢</span>
        </div>
        <input id="opt-listen-tol" type="range" min="20" max="75" step="5" value="${options.listenToleranceCents}" />
      </div>

      <div class="field">
        <div class="field-row">
          <label for="opt-mic-gate">Mic noise gate (sensitivity)</label>
          <span class="quick-val">${options.micSensitivity.toFixed(3)}</span>
        </div>
        <input id="opt-mic-gate" type="range" min="0.004" max="0.05" step="0.002" value="${options.micSensitivity}" />
        <span class="field-hint">Lower catches quieter webcam mics; raise if room noise triggers false notes.</span>
      </div>

      <div class="field">
        <div class="field-row">
          <label for="opt-listen-hold">Match hold time</label>
          <span class="quick-val">${options.listenHoldMs} ms</span>
        </div>
        <input id="opt-listen-hold" type="range" min="25" max="160" step="5" value="${options.listenHoldMs}" />
      </div>

      <div class="drawer-divider"></div>

      <div class="field">
        <div class="field-row">
          <label for="opt-tempo-scale">Practice tempo</label>
          <span class="quick-val">${Math.round(options.tempoScale * 100)}%</span>
        </div>
        <input id="opt-tempo-scale" type="range" min="0.5" max="1.5" step="0.05" value="${options.tempoScale}" />
        <div class="btn-grid">
          <button class="btn btn-sm" type="button" data-set-tempo="0.75">75% Slow</button>
          <button class="btn btn-sm" type="button" data-set-tempo="1">100% Normal</button>
        </div>
      </div>

      <div class="drawer-divider"></div>

      <label class="toggle-line">
        <span>Metronome click track</span>
        <input id="opt-metro" type="checkbox" ${options.metronomeEnabled ? 'checked' : ''} />
      </label>

      <div class="field">
        <div class="field-row"><label for="opt-metro-vol">Metronome volume</label><span class="quick-val">${Math.round(options.metronomeVolume * 100)}%</span></div>
        <input id="opt-metro-vol" type="range" min="0" max="1" step="0.05" value="${options.metronomeVolume}" />
      </div>

      <div class="field">
        <label for="opt-count-in">Count-in before playback</label>
        <select id="opt-count-in">
          <option value="0" ${options.countInBars === 0 ? 'selected' : ''}>Off</option>
          <option value="1" ${options.countInBars === 1 ? 'selected' : ''}>1 measure</option>
          <option value="2" ${options.countInBars === 2 ? 'selected' : ''}>2 measures</option>
        </select>
      </div>

      <div class="drawer-divider"></div>

      <div class="field">
        <label>A–B Measure Loop</label>
        <div class="btn-grid">
          <input id="opt-loop-start" type="number" min="1" max="${maxBar}" placeholder="Start bar" value="${options.loopStartMeasure ?? ''}" />
          <input id="opt-loop-end" type="number" min="1" max="${maxBar}" placeholder="End bar" value="${options.loopEndMeasure ?? ''}" />
        </div>
        <button class="btn btn-sm" id="btn-clear-loop" type="button">Clear Loop</button>
      </div>

      <div class="drawer-divider"></div>

      <div class="field">
        <div class="field-row">
          <label for="opt-rest-min">Rest countdown threshold</label>
          <span class="quick-val">${options.restCountdownMinBeats} beats</span>
        </div>
        <input id="opt-rest-min" type="range" min="2" max="12" step="1" value="${options.restCountdownMinBeats}" />
      </div>

      <div class="field">
        <div class="field-row">
          <label for="opt-hold-min">Held note countdown threshold</label>
          <span class="quick-val">${options.holdCountdownMinBeats} beats</span>
        </div>
        <input id="opt-hold-min" type="range" min="2" max="8" step="0.5" value="${options.holdCountdownMinBeats}" />
      </div>

      <div class="field">
        <label for="opt-cd-unit">Countdown readout unit</label>
        <select id="opt-cd-unit">
          <option value="beats" ${options.countdownUnit === 'beats' ? 'selected' : ''}>Beats remaining</option>
          <option value="seconds" ${options.countdownUnit === 'seconds' ? 'selected' : ''}>Seconds remaining</option>
          <option value="both" ${options.countdownUnit === 'both' ? 'selected' : ''}>Both beats &amp; seconds</option>
        </select>
      </div>
    `;
  }

  // Display & Export
  return `
    <div class="field">
      <label for="opt-theme">Score paper theme</label>
      <select id="opt-theme">
        <option value="ivory" ${options.theme === 'ivory' ? 'selected' : ''}>Warm Ivory Paper</option>
        <option value="white" ${options.theme === 'white' ? 'selected' : ''}>Crisp White Paper</option>
        <option value="dark" ${options.theme === 'dark' ? 'selected' : ''}>Dark Stage (Low Light)</option>
      </select>
    </div>

    <div class="field">
      <label for="opt-page-turn">Two-page fullscreen turn style</label>
      <select id="opt-page-turn">
        <option value="book" ${options.pageTurnMode === 'book' ? 'selected' : ''}>Book turn (pages 1–2 → 3–4)</option>
        <option value="half" ${options.pageTurnMode === 'half' ? 'selected' : ''}>Look-ahead turn (active + next page)</option>
      </select>
    </div>

    <div class="field">
      <div class="field-row">
        <label for="opt-scroll-anchor">Continuous scroll focal height</label>
        <span class="quick-val">${Math.round(options.scrollAnchorRatio * 100)}%</span>
      </div>
      <input id="opt-scroll-anchor" type="range" min="0.28" max="0.58" step="0.02" value="${options.scrollAnchorRatio}" />
      <span class="field-hint">42% keeps the active line near center while showing more upcoming music below.</span>
    </div>

    <div class="drawer-divider"></div>

    <label class="toggle-line">
      <span>Show measure numbers</span>
      <input id="opt-show-mnum" type="checkbox" ${options.showMeasureNumbers ? 'checked' : ''} />
    </label>
    <label class="toggle-line">
      <span>Show section markers</span>
      <input id="opt-show-markers" type="checkbox" ${options.showMarkers ? 'checked' : ''} />
    </label>
    <label class="toggle-line">
      <span>Show MIDI lyrics</span>
      <input id="opt-show-lyrics" type="checkbox" ${options.showLyrics ? 'checked' : ''} />
    </label>

    <div class="drawer-divider"></div>

    <div class="btn-grid">
      <button class="btn" id="btn-print-score" type="button">${icons.printer} Print / PDF</button>
      <button class="btn" id="btn-export-midi" type="button">${icons.download} Export .mid</button>
    </div>
    <span class="field-hint">Export saves your transposed multi-channel MIDI at the current practice tempo.</span>
  `;
}

export function bindDrawerEvents(
  drawerBody: HTMLElement,
  options: ScoreOptions,
  actions: {
    updateOptions: (patch: Partial<ScoreOptions>, rebuildScore?: boolean, rerender?: boolean) => void;
    selectChannel: (key: string) => void;
    toggleChannelMute: (key: string) => void;
    setChannelVolume: (key: string, vol: number) => void;
    printScore: () => void;
    exportMidi: () => void;
    toggleListen: () => void;
    refreshMics: () => void;
    changeMicDevice: (deviceId: string) => void;
  }
) {
  const on = <T extends HTMLElement>(sel: string, ev: string, fn: (el: T, e: Event) => void) => {
    const el = drawerBody.querySelector<T>(sel);
    if (el) el.addEventListener(ev, (e) => fn(el, e));
  };

  // Score tab
  on<HTMLInputElement>('#opt-transpose-range', 'input', (el) => {
    actions.updateOptions({ transposeSemitones: Number(el.value) }, true, true);
  });
  on<HTMLSelectElement>('#opt-transpose-preset', 'change', (el) => {
    if (el.value !== '') {
      actions.updateOptions({ transposeSemitones: Number(el.value) }, true, true);
    }
  });
  drawerBody.querySelectorAll<HTMLButtonElement>('[data-set-transpose-scope]').forEach((b) => {
    b.addEventListener('click', () => {
      actions.updateOptions({ transposeScope: b.dataset.setTransposeScope as TransposeScope }, true, true);
    });
  });
  on<HTMLInputElement>('#opt-norm-c4', 'change', (el) => actions.updateOptions({ normalizeToMiddleC: el.checked }, true, true));
  on<HTMLInputElement>('#opt-manual-oct', 'input', (el) => actions.updateOptions({ manualOctaveShift: Number(el.value) }, true, true));
  on<HTMLSelectElement>('#opt-ottava', 'change', (el) => actions.updateOptions({ ottavaMode: el.value as OttavaMode }, true, true));
  on<HTMLSelectElement>('#opt-staff-split', 'change', (el) => actions.updateOptions({ staffSplit: el.value as StaffSplitMode }, true, true));
  on<HTMLSelectElement>('#opt-note-letters', 'change', (el) => actions.updateOptions({ noteLetters: el.value as NoteLetterMode }, false, true));
  on<HTMLInputElement>('#opt-color-notes', 'change', (el) => actions.updateOptions({ colorCodedNotes: el.checked }, false, true));
  on<HTMLSelectElement>('#opt-time-sig', 'change', (el) => actions.updateOptions({ timeSigOverride: el.value }, true, true));
  on<HTMLSelectElement>('#opt-key-sig', 'change', (el) => actions.updateOptions({ keySigOverride: el.value }, true, true));
  on<HTMLSelectElement>('#opt-enharmonic', 'change', (el) => actions.updateOptions({ enharmonicPref: el.value as EnharmonicPreference }, true, true));
  on<HTMLSelectElement>('#opt-voice-filter', 'change', (el) => actions.updateOptions({ voiceFilter: el.value as VoiceFilterMode }, true, true));
  on<HTMLSelectElement>('#opt-quantize', 'change', (el) => actions.updateOptions({ quantizeGrid: el.value as QuantizeGrid }, true, true));
  on<HTMLInputElement>('#opt-legato', 'input', (el) => actions.updateOptions({ legatoSnap: Number(el.value) }, true, true));
  on<HTMLSelectElement>('#opt-mpl', 'change', (el) => actions.updateOptions({ measuresPerLine: Number(el.value) }, false, true));

  // Audio tab
  drawerBody.querySelectorAll<HTMLButtonElement>('[data-set-karaoke]').forEach((b) => {
    b.addEventListener('click', () => {
      actions.updateOptions({ karaokeMode: b.dataset.setKaraoke as ScoreOptions['karaokeMode'] }, false, false);
    });
  });
  on<HTMLSelectElement>('#opt-solo-voice', 'change', (el) => actions.updateOptions({ soloVoice: el.value as SoloVoice }, false, false));
  on<HTMLSelectElement>('#opt-backing-preset', 'change', (el) => actions.updateOptions({ backingPreset: el.value as BackingPreset }, false, false));
  on<HTMLSelectElement>('#opt-reverb', 'change', (el) => actions.updateOptions({ reverb: el.value as ReverbLevel }, false, false));
  on<HTMLSelectElement>('#opt-delay', 'change', (el) => actions.updateOptions({ delay: el.value as DelayLevel }, false, false));
  on<HTMLInputElement>('#opt-chorus', 'change', (el) => actions.updateOptions({ chorus: el.checked }, false, false));
  on<HTMLInputElement>('#opt-tone', 'input', (el) => actions.updateOptions({ toneCutoff: Number(el.value) }, false, false));
  on<HTMLInputElement>('#opt-master-vol', 'input', (el) => actions.updateOptions({ masterVolume: Number(el.value) }, false, false));
  on<HTMLInputElement>('#opt-mine-vol', 'input', (el) => actions.updateOptions({ myPartVolume: Number(el.value) }, false, false));
  on<HTMLInputElement>('#opt-acc-vol', 'input', (el) => actions.updateOptions({ accompanimentVolume: Number(el.value) }, false, false));

  drawerBody.querySelectorAll<HTMLButtonElement>('[data-mixer-select]').forEach((b) => {
    b.addEventListener('click', () => actions.selectChannel(b.dataset.mixerSelect!));
  });
  drawerBody.querySelectorAll<HTMLButtonElement>('[data-mixer-mute]').forEach((b) => {
    b.addEventListener('click', () => actions.toggleChannelMute(b.dataset.mixerMute!));
  });
  drawerBody.querySelectorAll<HTMLInputElement>('[data-mixer-vol]').forEach((inp) => {
    inp.addEventListener('input', () => actions.setChannelVolume(inp.dataset.mixerVol!, Number(inp.value)));
  });

  // Practice tab
  on<HTMLButtonElement>('#btn-drawer-listen', 'click', () => actions.toggleListen());
  on<HTMLButtonElement>('#btn-refresh-mics', 'click', () => actions.refreshMics());
  on<HTMLSelectElement>('#opt-mic-device', 'change', (el) => actions.changeMicDevice(el.value));
  on<HTMLInputElement>('#opt-listen-any-oct', 'change', (el) => actions.updateOptions({ listenAnyOctave: el.checked }, false, false));
  on<HTMLInputElement>('#opt-listen-tol', 'input', (el) => actions.updateOptions({ listenToleranceCents: Number(el.value) }, false, false));
  on<HTMLInputElement>('#opt-mic-gate', 'input', (el) => actions.updateOptions({ micSensitivity: Number(el.value) }, false, false));
  on<HTMLInputElement>('#opt-listen-hold', 'input', (el) => actions.updateOptions({ listenHoldMs: Number(el.value) }, false, false));
  on<HTMLInputElement>('#opt-tempo-scale', 'input', (el) => actions.updateOptions({ tempoScale: Number(el.value) }, false, false));
  drawerBody.querySelectorAll<HTMLButtonElement>('[data-set-tempo]').forEach((b) => {
    b.addEventListener('click', () => actions.updateOptions({ tempoScale: Number(b.dataset.setTempo) }, false, false));
  });
  on<HTMLInputElement>('#opt-metro', 'change', (el) => actions.updateOptions({ metronomeEnabled: el.checked }, false, false));
  on<HTMLInputElement>('#opt-metro-vol', 'input', (el) => actions.updateOptions({ metronomeVolume: Number(el.value) }, false, false));
  on<HTMLSelectElement>('#opt-count-in', 'change', (el) => actions.updateOptions({ countInBars: Number(el.value) }, false, false));
  on<HTMLInputElement>('#opt-loop-start', 'change', (el) => {
    const val = el.value ? Number(el.value) : null;
    actions.updateOptions({ loopStartMeasure: val }, false, false);
  });
  on<HTMLInputElement>('#opt-loop-end', 'change', (el) => {
    const val = el.value ? Number(el.value) : null;
    actions.updateOptions({ loopEndMeasure: val }, false, false);
  });
  on<HTMLButtonElement>('#btn-clear-loop', 'click', () => actions.updateOptions({ loopStartMeasure: null, loopEndMeasure: null }, false, false));
  on<HTMLInputElement>('#opt-rest-min', 'input', (el) => actions.updateOptions({ restCountdownMinBeats: Number(el.value) }, true, false));
  on<HTMLInputElement>('#opt-hold-min', 'input', (el) => actions.updateOptions({ holdCountdownMinBeats: Number(el.value) }, true, true));
  on<HTMLSelectElement>('#opt-cd-unit', 'change', (el) => actions.updateOptions({ countdownUnit: el.value as CountdownUnit }, false, false));

  // Display tab
  on<HTMLSelectElement>('#opt-theme', 'change', (el) => actions.updateOptions({ theme: el.value as ThemeMode }, false, true));
  on<HTMLSelectElement>('#opt-page-turn', 'change', (el) => actions.updateOptions({ pageTurnMode: el.value as PageTurnMode }, false, true));
  on<HTMLInputElement>('#opt-scroll-anchor', 'input', (el) => actions.updateOptions({ scrollAnchorRatio: Number(el.value) }, false, false));
  on<HTMLInputElement>('#opt-show-mnum', 'change', (el) => actions.updateOptions({ showMeasureNumbers: el.checked }, false, true));
  on<HTMLInputElement>('#opt-show-markers', 'change', (el) => actions.updateOptions({ showMarkers: el.checked }, false, true));
  on<HTMLInputElement>('#opt-show-lyrics', 'change', (el) => actions.updateOptions({ showLyrics: el.checked }, false, true));
  on<HTMLButtonElement>('#btn-print-score', 'click', () => actions.printScore());
  on<HTMLButtonElement>('#btn-export-midi', 'click', () => actions.exportMidi());

  void options;
}

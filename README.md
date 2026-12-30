# midi2score

Convert uploaded Standard MIDI files (`.mid` / `.midi`, Format 0, 1, and 2) into readable **grand-staff karaoke sheet music** directly in the browser — zero backend required.

## Highlights

- **Multi-channel separation (up to 16 channels per port):** Every active MIDI channel gets its own score and mixer strip. In karaoke mode, choose **Play All**, **Mute Mine** (play along with the remaining channels as accompaniment), or **Solo Mine**.
- **Grand staff centered on Middle C + ottava annotations:** Automatic duration-weighted octave normalization toward `C4` with phrase-hysteresis treble/bass splitting and automatic dashed **`8va` / `15ma` / `8vb` / `15mb`** brackets to keep notes readable.
- **Note letters inside noteheads:** Toggle bold letters directly inside noteheads (**Letter + accidental**, **Letter only**, **Letter + octave**, **Solfège**, or **Off**), with optional pitch color-coding.
- **Transposition, time signature, and key signature controls:** Semitone transposition (`−12..+12`) with instrument presets (E♭, B♭, F, G), **Written Key Only** vs **Shift Song Audio**, meter overrides (`4/4`, `3/4`, `2/4`, `6/8`, `12/8`, `2/2`, `5/4`, `7/8`), key/enharmonic overrides, rhythm quantization, legato gap cleanup, and voice filtering (**Full**, **Top Melody**, **Bass**).
- **Karaoke transport & highlighting:**
  - `Space` — Play / Pause
  - `→` / `←` — Skip forward / back one measure
  - `↓` / `↑` — Skip down / up one line (system)
  - `0` / `Home` — Restart from measure 1
  - `F` — Fullscreen mode (**Continuous Scroll** or **Two-Page Spread**)
  - `M` — Mute / unmute your part
  - `L` — Toggle note letters inside noteheads
  - `C` — Toggle metronome click
  - `[` / `]` — Slower / faster practice tempo
- **Long rest & held-note countdowns:** Radial countdown HUD for multi-beat rests (with next-note preview and `Rest k/N` bar cues) and sustained notes (with live hold bars).
- **Built-in Web Audio synthesizer & effects:** Selectable solo voice (Sax, Piano, E-Piano, Flute/Ocarina, Strings, Lead, Pluck), accompaniment presets, GM drum synthesis, reverb, delay, stereo chorus, tone warmth filter, metronome, count-in, and A–B measure looping.
- **Fullscreen reading modes & export:**
  - **Continuous Scroll Mode:** Full-width single systems smoothly gliding through the vertical focal line with no page-turn discontinuities.
  - **Two-Page Mode:** Side-by-side monitor-filling spread with book turn or look-ahead half-page turn.
  - **Themes:** Warm Ivory, Crisp White, and Dark Stage.
  - **Export:** Print / Save PDF stylesheet and transposed multi-channel `.mid` export.

## Development

```bash
npm install
npm test
npm run build
npm run dev
```

## GitHub Pages Deployment

Pushes to `main` run `.github/workflows/deploy-pages.yml` (Node 22, `npm ci`, `npm test`, `npm run build`) and publish `dist/` via GitHub Pages Actions. Enable **Settings → Pages → Build and deployment → Source: GitHub Actions** once in the repository settings.

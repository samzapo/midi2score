import { computeRms, detectPitchYin, type PitchDetectionResult } from './pitchDetector';

export interface AudioInputDeviceInfo {
  deviceId: string;
  label: string;
}

export async function listAudioInputDevices(): Promise<AudioInputDeviceInfo[]> {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
    return [];
  }
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    const inputs = all.filter((d) => d.kind === 'audioinput');
    return inputs.map((d, idx) => ({
      deviceId: d.deviceId,
      label: d.label || `Microphone ${idx + 1}`,
    }));
  } catch {
    return [];
  }
}

export interface MicSampleFrame {
  rms: number;
  pitch: PitchDetectionResult | null;
}

/**
 * Captures live microphone audio (default or selected webcam/USB mic) with
 * music-friendly constraints (no speech noise suppression or AGC cutting out held notes)
 * and polls monophonic pitch detection via YIN.
 */
export class MicListener {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private buffer: Float32Array<ArrayBuffer> | null = null;
  private active = false;
  private deviceId = '';

  isActive(): boolean {
    return this.active;
  }

  getActiveDeviceId(): string {
    return this.deviceId;
  }

  async start(deviceId = ''): Promise<{ label: string }> {
    this.stop();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone access is not available in this browser or context (requires HTTPS).');
    }

    const baseAudio: MediaTrackConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: deviceId ? { ...baseAudio, deviceId: { exact: deviceId } } : baseAudio,
      });
    } catch (err) {
      // If a previously saved device was unplugged, fall back cleanly to default input
      if (deviceId) {
        stream = await navigator.mediaDevices.getUserMedia({ audio: baseAudio });
      } else {
        throw err;
      }
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0;
    source.connect(analyser);

    const track = stream.getAudioTracks()[0];
    const trackSettings = track?.getSettings?.();
    this.deviceId = trackSettings?.deviceId || deviceId || '';
    this.stream = stream;
    this.ctx = ctx;
    this.source = source;
    this.analyser = analyser;
    this.buffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
    this.active = true;

    return { label: track?.label || 'Default Microphone' };
  }

  poll(minRms: number): MicSampleFrame {
    if (!this.active || !this.analyser || !this.buffer || !this.ctx) {
      return { rms: 0, pitch: null };
    }
    this.analyser.getFloatTimeDomainData(this.buffer);
    const rms = computeRms(this.buffer);
    const pitch = detectPitchYin(this.buffer, this.ctx.sampleRate, {
      minRms,
      threshold: 0.15,
      minFreq: 65,
      maxFreq: 2100,
    });
    return { rms, pitch };
  }

  stop() {
    this.active = false;
    if (this.source) {
      try {
        this.source.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      this.source = null;
    }
    this.analyser = null;
    this.buffer = null;
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore stop errors
        }
      }
      this.stream = null;
    }
    if (this.ctx) {
      try {
        void this.ctx.close();
      } catch {
        // Ignore close errors
      }
      this.ctx = null;
    }
  }
}

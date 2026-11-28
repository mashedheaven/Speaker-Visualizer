// ──────────────────────────────────────────────
// speech.js – microphone capture + Gemini / OpenAI transcription
// ──────────────────────────────────────────────
//
// Audio is captured as raw PCM through Web Audio and encoded to 16 kHz mono
// WAV per utterance. That works identically in Chromium and in macOS WebKit
// (which the Tauri shell uses and which can't record audio/webm), and WAV is
// accepted by both Gemini and Whisper.

import { EventEmitter, getApiKeys } from './utils.js';
import { getSharedAudioContext } from './audioContext.js';

const TARGET_RATE = 16000;
const MAX_CHUNK_SEC = 15;     // safety flush during long monologues
const VOICE_RMS = 0.012;      // RMS above which a frame counts as speech

/**
 * Events:
 *   'interim'      → (text: string)   '...' while a chunk is being transcribed
 *   'final'        → (text: string)
 *   'stateChange'  → ('idle' | 'listening')
 *   'error'        → (message: string)
 */
export class SpeechEngine extends EventEmitter {
  constructor() {
    super();
    this.state = 'idle';
    this.stream = null;
    this.provider = 'gemini';
    this.apiKey = '';
    this.model = 'gemini-3.5-flash';
    this._ctx = null;
    this._source = null;
    this._proc = null;
    this._sink = null;
    this._frames = [];
    this._frameCount = 0;
    this._voiced = false;
    this._mutedByTTS = false;
  }

  static isSupported() {
    return !!(navigator.mediaDevices?.getUserMedia && (window.AudioContext || window.webkitAudioContext));
  }

  setMutedByTTS(muted) { this._mutedByTTS = !!muted; }

  getStream() { return this.stream; }

  async start() {
    if (this.state === 'listening') return;
    const keys = getApiKeys();
    this.provider = keys.provider || 'gemini';
    this.apiKey = this.provider === 'openai' ? keys.openai : keys.gemini;
    if (keys.model) this.model = keys.model;
    if (!this.apiKey) {
      this.emit('error', `${this.provider === 'openai' ? 'OpenAI' : 'Gemini'} API key is required for transcription.`);
      return;
    }
    if (!SpeechEngine.isSupported()) {
      this.emit('error', 'Microphone capture is not supported in this environment.');
      return;
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (err) {
      this.emit('error', `Microphone access denied: ${err.message}`);
      return;
    }

    this._ctx = getSharedAudioContext();
    if (this._ctx.state === 'suspended') await this._ctx.resume().catch(() => {});
    this._source = this._ctx.createMediaStreamSource(this.stream);
    // ScriptProcessor is deprecated but universally available and needs no
    // extra worklet file; at 4096 frames it costs next to nothing.
    this._proc = this._ctx.createScriptProcessor(4096, 1, 1);
    this._sink = this._ctx.createGain();
    this._sink.gain.value = 0;              // keep the graph pulling without audible output
    this._proc.onaudioprocess = (e) => this._onAudio(e.inputBuffer.getChannelData(0));
    this._source.connect(this._proc);
    this._proc.connect(this._sink);
    this._sink.connect(this._ctx.destination);

    this._resetChunk();
    this._setState('listening');
  }

  _onAudio(input) {
    if (this.state !== 'listening') return;
    const copy = new Float32Array(input);
    this._frames.push(copy);
    this._frameCount += copy.length;
    if (!this._mutedByTTS && !this._voiced) {
      let sum = 0;
      for (let i = 0; i < copy.length; i++) sum += copy[i] * copy[i];
      if (Math.sqrt(sum / copy.length) > VOICE_RMS) this._voiced = true;
    }
    if (this._frameCount >= this._ctx.sampleRate * MAX_CHUNK_SEC) this.flushAndTranscribe();
  }

  _resetChunk() {
    this._frames = [];
    this._frameCount = 0;
    this._voiced = false;
  }

  /** Close the current utterance and send it for transcription (if it had speech). */
  flushAndTranscribe() {
    if (!this._ctx || !this._frames.length) return;
    const frames = this._frames;
    const voiced = this._voiced;
    const rate = this._ctx.sampleRate;
    this._resetChunk();
    // Ignore blips shorter than ~0.4 s and chunks with no speech at all.
    const total = frames.reduce((n, f) => n + f.length, 0);
    if (!voiced || total < rate * 0.4) return;
    const wav = encodeWav(downsample(frames, total, rate, TARGET_RATE), TARGET_RATE);
    this._transcribe(wav);
  }

  async _transcribe(wav, attempt = 0) {
    this.emit('interim', '...');
    try {
      const text = this.provider === 'openai' ? await this._whisper(wav) : await this._gemini(wav);
      this.emit('interim', '');
      if (text) this.emit('final', text);
    } catch (err) {
      if (/\b429\b/.test(err.message) && attempt < 3) {
        await new Promise(r => setTimeout(r, 2000 * 2 ** attempt));
        return this._transcribe(wav, attempt + 1);
      }
      this.emit('interim', '');
      this.emit('error', `Transcription failed: ${err.message}`);
    }
  }

  async _gemini(wav) {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent?key=${encodeURIComponent(this.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            parts: [
              { text: 'Transcribe this speech verbatim. Output only the transcript text. If there is no intelligible speech, output nothing.' },
              { inlineData: { mimeType: 'audio/wav', data: await toBase64(wav) } },
            ],
          }],
          generationConfig: { temperature: 0 },
        }),
      });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(`${res.status} ${j.error?.message || 'Gemini error'}`);
    }
    const data = await res.json();
    const text = (data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
    if (!text || /^\[.*\]$/.test(text) || /^(no (speech|audio)|silence)\.?$/i.test(text)) return null;
    return text;
  }

  async _whisper(wav) {
    const form = new FormData();
    form.append('file', wav, 'speech.wav');
    form.append('model', 'whisper-1');
    form.append('response_format', 'text');
    const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}` },
      body: form,
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(`${res.status} ${j.error?.message || 'OpenAI error'}`);
    }
    const text = (await res.text()).trim();
    return text.length > 1 ? text : null;
  }

  stop() {
    this._setState('idle');
    if (this._proc) this._proc.onaudioprocess = null;
    try { this._source?.disconnect(); this._proc?.disconnect(); this._sink?.disconnect(); } catch { /* already gone */ }
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = this._source = this._proc = this._sink = null;
    this._resetChunk();
  }

  toggle() { return this.state === 'listening' ? this.stop() : this.start(); }

  _setState(state) {
    if (this.state !== state) {
      this.state = state;
      this.emit('stateChange', state);
    }
  }
}

// ── PCM helpers ──────────────────────────────────────────────────────

function downsample(frames, total, fromRate, toRate) {
  const ratio = fromRate / toRate;
  const outLen = Math.floor(total / ratio);
  const out = new Float32Array(outLen);
  // Flatten lazily: walk frames with a running offset, averaging each window.
  let frameIdx = 0, frameOff = 0, consumed = 0;
  const next = () => {
    while (frameIdx < frames.length && frameOff >= frames[frameIdx].length) { frameIdx++; frameOff = 0; }
    if (frameIdx >= frames.length) return 0;
    consumed++;
    return frames[frameIdx][frameOff++];
  };
  for (let i = 0; i < outLen; i++) {
    const end = Math.floor((i + 1) * ratio);
    let sum = 0, n = 0;
    while (consumed < end) { sum += next(); n++; }
    out[i] = n ? sum / n : 0;
  }
  return out;
}

function encodeWav(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0, o = 44; i < samples.length; i++, o += 2) {
    const x = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onloadend = () => resolve(String(r.result).split(',')[1]);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

// ─────────────────────────────────────────────────────────────────────
// AudioAnalyzer – microphone → AnalyserNode → canvas waveform bars
// ─────────────────────────────────────────────────────────────────────

/**
 * Captures microphone audio via the Web Audio API and exposes frequency
 * data for real-time waveform visualisation on a `<canvas>`.
 *
 * Can accept an existing MediaStream (shared with SpeechEngine)
 * to avoid requesting a second mic stream.
 */
export class AudioAnalyzer {
  constructor() {
    this.audioContext = null;
    this.analyser = null;
    this.dataArray = null;
    this.source = null;
    this.isActive = false;
    this._ownsStream = false;
    this._stream = null;
  }

  /**
   * Initialize the Web Audio pipeline.
   * @param {MediaStream} [existingStream] Optional shared stream from SpeechEngine
   */
  async start(existingStream) {
    let stream;
    if (existingStream) {
      stream = existingStream;
      this._ownsStream = false;
    } else {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (err) {
        throw new Error(`Microphone access denied: ${err.message}`);
      }
      this._ownsStream = true;
    }
    this._stream = stream;

    this.audioContext = getSharedAudioContext();
    this.analyser = this.audioContext.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.8;

    this.source = this.audioContext.createMediaStreamSource(stream);
    this.source.connect(this.analyser);

    this.dataArray = new Uint8Array(this.analyser.frequencyBinCount);
    this.isActive = true;
  }

  /**
   * Snapshot current frequency data into `this.dataArray` and return it.
   * @returns {Uint8Array | null}
   */
  getFrequencyData() {
    if (!this.analyser || !this.isActive) return null;
    this.analyser.getByteFrequencyData(this.dataArray);
    return this.dataArray;
  }

  /**
   * Render a frequency-bar waveform onto the given `<canvas>`.
   * @param {HTMLCanvasElement} canvas
   */
  renderWaveform(canvas) {
    const ctx = canvas.getContext('2d');
    const data = this.getFrequencyData();
    const width = canvas.width;
    const height = canvas.height;

    ctx.clearRect(0, 0, width, height);

    if (!data) return;

    const barCount = 32;
    const barGap = 2;
    const barWidth = (width / barCount) - barGap;

    for (let i = 0; i < barCount; i++) {
      const dataIndex = Math.floor(i * data.length / barCount);
      const value = data[dataIndex] / 255;
      const barHeight = Math.max(2, value * height * 0.9);

      const hue = 190 + (i / barCount) * 80;
      ctx.fillStyle = `hsla(${hue}, 80%, 60%, ${0.4 + value * 0.6})`;

      const x = i * (barWidth + barGap);
      const y = (height - barHeight) / 2;

      ctx.beginPath();
      ctx.roundRect(x, y, barWidth, barHeight, 2);
      ctx.fill();
    }
  }

  /** Tear down the audio pipeline and release the microphone. */
  stop() {
    this.isActive = false;
    this.source?.disconnect();

    // Only stop stream tracks if we own them (not shared)
    if (this._ownsStream && this._stream) {
      this._stream.getTracks().forEach(t => t.stop());
    }

    this.audioContext = null;
    this.analyser = null;
    this.dataArray = null;
    this.source = null;
    this._stream = null;
  }
}

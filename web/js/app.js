// app.js — wires microphone → transcript → director → stage.

import { SpeechEngine, AudioAnalyzer } from './speech.js';
import { Director } from './director.js';
import { Stage } from './stage.js';
import { KIND_HUE, TOPIC_HUES, kindLabel, h } from './scenes.js';
import { SettingsPanel } from './settings.js';
import { initSettings } from './utils.js';
import { hasLLM } from './lib/llm.js';
import { onToggleListen, wireExternalLinks } from './platform.js';

const $ = (id) => document.getElementById(id);

class App {
  constructor() {
    this.root = $('app');
    this.speech = new SpeechEngine();
    this.analyzer = new AudioAnalyzer();
    this.director = new Director();
    this.stage = new Stage($('viewport'), $('reel'));
    this.settings = new SettingsPanel();

    this.hold = false;
    this.queue = [];             // decisions that arrived while held { d, at }
    this.lines = [];             // recent caption lines { text, marks: [{ text, hue }] }
    this.sessionStart = 0;
    this.levels = new Array(60).fill(0);
    this._raf = null;
    this._silence = null;

    this._bind();
    this._drawMeter();
    this._setStatus('idle');
  }

  // ── Wiring ─────────────────────────────────────────────────────────

  _bind() {
    $('listen-btn').addEventListener('click', () => this.toggleListening());
    $('idle-listen').addEventListener('click', () => this.toggleListening());
    $('settings-btn').addEventListener('click', () => this.settings.open());
    $('hold-btn').addEventListener('click', () => this.toggleHold());
    $('blank-btn').addEventListener('click', () => this.stage.toggleBlank());
    $('hold-btn-phone').addEventListener('click', () => this.toggleHold());
    $('blank-btn-phone').addEventListener('click', () => this.stage.toggleBlank());
    $('present-btn').addEventListener('click', () => this.togglePresent());
    $('idle-type').addEventListener('click', () => $('type-input').focus());
    $('queue-release').addEventListener('click', () => this.toggleHold());
    $('queue-discard').addEventListener('click', () => this.discardQueue());

    $('try-chips').addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (chip) this.hearLine(chip.textContent.trim(), true);
    });

    $('type-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = $('type-input');
      const v = input.value.trim();
      if (!v) return;
      input.value = '';
      this.hearLine(v, true);
    });

    this.speech.on('final', (text) => this.hearLine(text));
    this.speech.on('interim', (text) => this._renderCaption(text === '...' ? '…' : ''));
    this.speech.on('stateChange', (state) => this._onSpeechState(state));
    this.speech.on('error', (msg) => this.toast(msg, 'error'));
    this.speech.on('warning', (msg) => this.toast(msg));

    this.director.on('thinking', (on) => {
      this.root.classList.toggle('is-thinking', on);
      this._setStatus(on ? 'reading' : (this.speech.state === 'listening' ? 'listening' : 'idle'));
    });
    this.director.on('decision', (d) => this._onDecision(d));
    this.director.on('error', (msg) => this.toast(msg, 'error'));

    this.stage.on('change', (item) => {
      this.director.setCurrentScene(item ? item.specs : null);
      this.root.dataset.scene = item ? 'on' : 'off';
      const blank = this.stage.isBlank;
      $('blank-btn').setAttribute('aria-pressed', String(blank));
      $('blank-btn-phone').setAttribute('aria-pressed', String(blank));
      $('blankout').setAttribute('aria-hidden', String(!blank));
      this._renderPill();
    });

    window.addEventListener('settings-changed', () => this._checkKeys());
    this._checkKeys();

    document.addEventListener('keydown', (e) => {
      if (document.querySelector('dialog[open]')) return;
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName);
      if (typing) {
        if (e.key === 'Escape') e.target.blur();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) {
        if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.code === 'KeyV') { e.preventDefault(); this.toggleListening(); }
        return;
      }
      switch (e.key) {
        case ' ': if (e.target.tagName !== 'BUTTON') { e.preventDefault(); this.toggleListening(); } break;
        case 'ArrowRight': e.preventDefault(); this.stage.next(); break;
        case 'ArrowLeft': e.preventDefault(); this.stage.prev(); break;
        case 'Escape': this.stage.toggleBlank(); break;
        case 'h': case 'H': this.toggleHold(); break;
        case 'f': case 'F': this.togglePresent(); break;
        case '/': e.preventDefault(); this.root.classList.remove('is-presenting'); $('type-input').focus(); break;
      }
    });

    onToggleListen(() => this.toggleListening());
    wireExternalLinks();
    setInterval(() => this._tickClock(), 1000);
  }

  _checkKeys() {
    this.root.classList.toggle('is-offline', !hasLLM());
    if (!hasLLM()) {
      this.toast('No AI key yet — running in offline mode (places, prices, weather, simple sums). Add a key in Settings for full direction.', 'info', 7000);
    }
  }

  // ── Listening ──────────────────────────────────────────────────────

  async toggleListening() {
    if (this.speech.state === 'listening') {
      this.speech.flushAndTranscribe();
      this.speech.stop();
      this.analyzer.stop();
      cancelAnimationFrame(this._raf);
      clearTimeout(this._silence);
      this.levels.fill(0);
      this._drawMeter();
      return;
    }
    if (!this.settings.hasRequiredKeys()) {
      this.toast('Transcription needs a Gemini or OpenAI key. Opening Settings.');
      this.settings.open();
      return;
    }
    await this.speech.start();
    const stream = this.speech.getStream();
    if (!stream) return;
    try { await this.analyzer.start(stream); } catch (e) { console.warn(e); }
    this.sessionStart = this.sessionStart || Date.now();
    this._loop();
  }

  _loop() {
    const data = this.analyzer.getFrequencyData();
    if (data) {
      let sum = 0;
      for (let i = 2; i < 48; i++) sum += data[i];
      const level = Math.min(1, sum / 46 / 140);
      this.levels.push(level);
      this.levels.shift();
      // Flush the chunk to STT after ~1.1 s of quiet following speech.
      if (level > 0.06) {
        clearTimeout(this._silence);
        this._silence = setTimeout(() => {
          if (this.speech.state === 'listening') this.speech.flushAndTranscribe();
        }, 1100);
      }
    }
    this._drawMeter();
    this._raf = requestAnimationFrame(() => this._loop());
  }

  _onSpeechState(state) {
    const on = state === 'listening';
    $('listen-btn').setAttribute('aria-pressed', String(on));
    $('listen-label').textContent = on ? 'Listening' : 'Listen';
    this.root.querySelector('.idle-listen__label').textContent = on ? 'Listening…' : 'Start listening';
    this.root.classList.toggle('is-listening', on);
    if (!this.director.busy) this._setStatus(on ? 'listening' : 'idle');
  }

  // ── Transcript → director ──────────────────────────────────────────

  hearLine(text, immediate = false) {
    const clean = String(text).trim();
    if (!clean) return;
    this.lines.push({ text: clean, marks: [] });
    if (this.lines.length > 3) this.lines.shift();
    this._renderCaption();
    this.director.hear(clean, { immediate });
  }

  _onDecision(d) {
    // Underline the words that brought each topic up, in that topic's hue.
    const topics = d.topics || [{ trigger: d.trigger, scene: d.scene }];
    const hues = d.topics ? topics.map((_, i) => TOPIC_HUES[i % TOPIC_HUES.length]) : [this._hueFor(d)];
    topics.forEach((t, i) => this._mark(t.trigger, hues[i]));

    if (this.hold) {
      this.queue.push({ d, at: $('session-clock').textContent, hues });
      this._renderQueue();
      return;
    }
    this._apply(d);
  }

  _apply(d) {
    if (d.topics) this.stage.showTopics(d.topics);
    else if (d.action === 'update' && this.stage.current) this.stage.update(d.scene);
    else this.stage.show(d.scene, d.trigger);
  }

  _hueFor(d) {
    // An update to one card of a cluster keeps that card's hue.
    const cur = this.stage.current;
    if (d.action === 'update' && cur) {
      const at = cur.specs.findIndex(s => s.kind === d.scene.kind);
      if (at >= 0) return cur.hues[at];
    }
    return KIND_HUE[d.scene.kind] || 'var(--signal)';
  }

  _mark(trigger, hue) {
    if (!trigger) return;
    const t = trigger.toLowerCase();
    const line = [...this.lines].reverse().find(l => l.text.toLowerCase().includes(t));
    if (!line || line.marks.some(m => m.text.toLowerCase() === t)) return;
    line.marks.push({ text: trigger, hue });
    this._renderCaption();
  }

  toggleHold() {
    this.hold = !this.hold;
    for (const id of ['hold-btn', 'hold-btn-phone']) $(id).setAttribute('aria-pressed', String(this.hold));
    this.root.classList.toggle('is-held', this.hold);
    if (!this.hold) {
      const waiting = this.queue.splice(0);
      waiting.forEach(q => this._apply(q.d));
    }
    this._renderQueue();
  }

  discardQueue() {
    this.queue = [];
    this._renderQueue();
  }

  _renderQueue() {
    const n = this.queue.length;
    this.root.classList.toggle('has-pending', n > 0);
    $('queue').hidden = !(this.hold && n > 0);
    $('queue-count').textContent = `Waiting · ${n}`;
    $('queue-list').replaceChildren(...this.queue.map(({ d, at, hues }) => {
      const specs = d.topics ? d.topics.map(t => t.scene) : [d.scene];
      return h('li', { class: 'queue__item' },
        h('span', { class: 'micro queue__kind' },
          h('span', { class: 'queue__dots' }, hues.map(hue => h('span', { class: 'dot', style: { '--hue': hue } }))),
          specs.length > 1 ? `${specs.length} topics` : kindLabel(specs[0].kind)),
        h('span', { class: 'queue__title' }, specs.length > 1 ? specs.map(s => s.title).join(' · ') : specs[0].title),
        h('span', { class: 'queue__at' }, `Heard at ${at}`));
    }));
    this._renderPill();
  }

  _renderPill() {
    let label = '';
    if (this.hold) label = this.queue.length ? `Hold · ${this.queue.length} waiting` : 'Hold';
    else if (this.stage.isBlank) label = 'Blank';
    else if (this.stage.current) label = `Scene ${String(this.stage.current.n).padStart(2, '0')}`;
    $('scene-label').textContent = label;
    this.root.classList.toggle('has-scene-label', !!label);
  }

  togglePresent() {
    this.root.classList.toggle('is-presenting');
  }

  // ── Rendering bits ─────────────────────────────────────────────────

  _renderCaption(interim = '') {
    const box = $('caption');
    box.replaceChildren(...this.lines.map((l, i) => {
      const p = document.createElement('p');
      p.className = `caption__line${i === this.lines.length - 1 ? ' is-latest' : ''}`;
      p.append(...markUp(l.text, l.marks));
      return p;
    }));
    if (interim) {
      const p = document.createElement('p');
      p.className = 'caption__line caption__line--interim';
      p.textContent = interim;
      box.append(p);
    }
    if (!box.children.length) {
      const p = document.createElement('p');
      p.className = 'caption__line caption__line--hint';
      p.textContent = 'Your words will scroll here as they\'re transcribed.';
      box.append(p);
    }
  }

  _drawMeter() {
    const c = $('meter');
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth || 240, hgt = c.clientHeight || 40;
    if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(hgt * dpr); }
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, hgt);
    const css = getComputedStyle(this.root);
    const n = this.levels.length;
    const step = w / n;
    const mid = hgt / 2;
    for (let i = 0; i < n; i++) {
      const v = this.levels[i];
      const bh = Math.max(1, v * (hgt - 4));
      const age = i / n;
      // Bars that caught speech glow in the listening colour; quiet ones stay grey.
      ctx.fillStyle = v > 0.06 ? css.getPropertyValue('--signal') : css.getPropertyValue('--ink-3');
      ctx.globalAlpha = 0.3 + age * 0.7;
      const bx = Math.round(i * step), by = Math.round(mid - bh / 2), bw = Math.max(1, step - 2), bhh = Math.round(bh);
      if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(bx, by, bw, bhh, Math.min(2, bw / 2)); ctx.fill(); }
      else ctx.fillRect(bx, by, bw, bhh);
    }
    ctx.globalAlpha = 1;
  }

  _setStatus(state) {
    const labels = { idle: 'Idle', listening: 'Listening', reading: 'Reading' };
    $('status-text').textContent = labels[state] || state;
    this.root.dataset.state = state;
  }

  _tickClock() {
    if (!this.sessionStart || this.speech.state !== 'listening') return;
    const s = Math.floor((Date.now() - this.sessionStart) / 1000);
    const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
    $('session-clock').textContent = `${hh ? `${hh}:` : ''}${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  }

  toast(message, kind = 'info', ms = 4500) {
    const region = $('toasts');
    const last = region.lastElementChild;
    if (last && last.dataset.msg === message) return;
    const t = document.createElement('div');
    t.className = `toast toast--${kind}`;
    t.dataset.msg = message;
    t.textContent = message;
    region.append(t);
    setTimeout(() => { t.classList.add('is-out'); setTimeout(() => t.remove(), 300); }, ms);
  }
}

/** Split a caption line into text and <mark>s, one per trigger, without overlaps. */
function markUp(text, marks) {
  const lower = text.toLowerCase();
  const spans = marks
    .map(m => ({ at: lower.indexOf(m.text.toLowerCase()), len: m.text.length, hue: m.hue }))
    .filter(m => m.at >= 0)
    .sort((a, b) => a.at - b.at);
  const out = [];
  let pos = 0;
  for (const m of spans) {
    if (m.at < pos) continue;
    if (m.at > pos) out.push(text.slice(pos, m.at));
    const mark = document.createElement('mark');
    mark.style.setProperty('--hue', m.hue);
    mark.textContent = text.slice(m.at, m.at + m.len);
    out.push(mark);
    pos = m.at + m.len;
  }
  if (pos < text.length) out.push(text.slice(pos));
  return out;
}

document.addEventListener('DOMContentLoaded', async () => {
  await initSettings();
  window.app = new App();
});

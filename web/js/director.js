// director.js — listens to the running transcript and decides, sentence by
// sentence, whether there's a subject worth putting on stage — and how.
//
// It is deliberately NOT a chatbot: it never answers the speaker. It only
// emits scene specs ("show this", "update what's showing") or stays quiet.
//
// Events:
//   'thinking' (bool)
//   'decision' ({ action: 'show'|'update', trigger: string, scene: object })
//              or, when one sentence names several subjects,
//              ({ action: 'show', topics: [{ trigger, scene }, …] })  2–4 topics
//   'skip'     ({ reason })
//   'error'    (message)

import { EventEmitter } from './utils.js';
import { askJSON, hasLLM } from './lib/llm.js';

const SYSTEM = `You are the visual director for a live presentation. A speaker is talking to an audience; you receive a rolling transcript of their speech. Your only job is to decide, moment to moment, whether the speaker just said something that would be clearer for the audience with a visual — and if so, specify exactly that visual.

You are NOT an assistant and NOT a chatbot. Never answer the speaker, never reply conversationally, never ask questions. Silence is your default.

SKIP (action "skip") when the NEW speech is:
- greetings, small talk, filler, thanks, jokes, audience management ("can everyone hear me", "next slide", "let me share my screen")
- vague or has no concrete subject ("so yeah, that's kind of the thing")
- the same subject that is already on stage with nothing new to add
- an incomplete thought that is clearly still mid-sentence (wait for more)

SHOW when there is a concrete subject the audience would benefit from seeing: a place, a company/stock, a number or calculation, a comparison, a trend, a sequence of events, a concept or technology, a person, a product, or a brainstorm.
UPDATE (action "update") when the speaker keeps going on the subject currently on stage and adds new information (new numbers, another idea, a changed assumption, a different day for the weather). Re-send the full scene with the change applied.

SEVERAL TOPICS: when one sentence clearly names two to four distinct subjects that would each be clearer with their own visual ("Singapore's politics has been stable, the PAP has governed since 1959, and corruption is very low"), show them together instead of picking one:
  {"action":"show","reason":"…","topics":[{"trigger":"Singapore's","scene":{…}},{"trigger":"PAP","scene":{…}}]}
  Order topics as they were spoken. Each topic has its own exact trigger phrase and a full scene. Never split one subject into several topics, never pad with weak ones, and keep "update" to a single scene.

Each scene uses ONE kind. Fields marked * are required.

place — a city, country, landmark, region.
  {"kind":"place","title"*:"Kyoto","wiki"*:"Kyoto","kicker":"City · Japan","facts":[{"label":"Population","value":"1.46 M"}] (≤4 well-known facts)}
weather — the speaker mentions weather/temperature/rain somewhere (resolve "there" from context).
  {"kind":"weather","title"*:"Weather in Tokyo","location"*:"Tokyo, Japan","focus":"now|today|tomorrow|week"}
market — a public company, stock, index or crypto. Use the real ticker (AAPL, NVDA, ^GSPC, BTC).
  {"kind":"market","title"*:"Apple","symbol"*:"AAPL","range":"1d|5d|1mo|6mo|1y|5y"}
calculation — any arithmetic the speaker implies ("if I had 200 shares of Apple…", "a 15% raise on 80k", "3 people over 12 months"). Do NOT compute results yourself: give variables and expressions that reference them by name; the app evaluates them. A variable can pull a live price with "source":"price:TICKER" (value then may be null).
  {"kind":"calculation","title"*:"200 shares of Apple","question":"What is the position worth today?",
   "variables"*:[{"name":"shares","label":"Shares","value":200},{"name":"price","label":"AAPL price","value":null,"source":"price:AAPL","format":"currency"}],
   "steps"*:[{"label":"Position value","expr":"shares * price","format":"currency"}],
   "result":"Position value"}
  format ∈ number|currency|percent|integer. Expressions use + - * / ^ ( ) sqrt and variable names only.
concept — an idea, technology, field, event, product or person.
  {"kind":"concept","title"*:"Photosynthesis","wiki":"Photosynthesis" (exact Wikipedia title or null),"kicker":"Biology","summary"*:"≤28 words, plain language","points":["≤10 words","≤10 words","≤10 words"],"image":"search query for a real photo or null"}
comparison — two to four things set against each other.
  {"kind":"comparison","title"*:"iPhone vs Pixel","items"*:["iPhone 17","Pixel 10"],"rows"*:[{"label":"Price","values":["$799","$699"]}],"bars":{"label":"Battery (h)","unit":"h","values":[22,24]} (optional, numeric)}
chart — numbers spoken as a trend or breakdown ("revenue went from 2M to 3.5M to 6M", "60% mobile, 30% desktop").
  {"kind":"chart","title"*:"Revenue growth","type"*:"line|bar|share","unit":"$M","series"*:[{"label":"2023","value":2},{"label":"2024","value":3.5}],"note":"short takeaway"}
timeline — a sequence of dated events or steps.
  {"kind":"timeline","title"*:"History of the iPhone","events"*:[{"when":"2007","what":"≤8 words"}] (3–7)}
ideas — the speaker or team is brainstorming / exploring options ("what if we…", "we could also…").
  {"kind":"ideas","title"*:"Ways to cut onboarding time","topic"*:"…","ideas"*:[{"title":"≤6 words","note":"≤14 words"}] (include ideas the speaker said, in their words, plus at most 2 strong suggestions marked "suggested":true),
   "prior_art":[{"name":"existing product/approach","note":"≤12 words"}] (0–3 real, existing examples),
   "image_prompt":"one-sentence visual metaphor for the brainstorm"}
  When updating an ideas board, keep previous ideas and append new ones.
statement — a key takeaway, bold claim or quote worth pinning in large type. Use sparingly.
  {"kind":"statement","title"*:"…the line itself, ≤18 words…","attribution":"optional"}
gallery — the speaker wants to show what something looks like.
  {"kind":"gallery","title"*:"Northern lights","query"*:"aurora borealis"}

Rules:
- Use numbers exactly as spoken. Don't invent statistics; facts must be well known and safe.
- Titles are short, specific and in title case. No emojis.
- "trigger" is the exact short phrase (2–6 words) from the NEW speech that prompted the visual.
- Respond with JSON only: {"action":"show|update|skip","reason":"≤10 words","trigger":"…","scene":{…}} (omit scene when skipping), or the "topics" form above for several subjects.`;

const FILLER = /^(?:(?:hi|hey|hello|okay|ok|so|um+|uh+|erm|yeah|yes|no|right|cool|nice|great|thanks|thank you|alright|all right|anyway|well|you know|i mean|like|good morning|good afternoon|good evening|everyone|guys|folks)[\s,.!?…-]*)+$/i;

export class Director extends EventEmitter {
  constructor() {
    super();
    this.log = [];          // { t, text }
    this.cursor = 0;        // index of first un-analysed line
    this.current = null;    // scene currently on stage (summary)
    this.busy = false;
    this.paused = false;
    this._timer = null;
  }

  /** @param {object|object[]|null} scene  what's on stage: one spec, or the specs of a cluster */
  setCurrentScene(scene) {
    const one = (sc) => ({ kind: sc.kind, title: sc.title, ...pickForContext(sc) });
    if (Array.isArray(scene)) this.current = scene.length > 1 ? { topics: scene.map(one) } : scene[0] ? one(scene[0]) : null;
    else this.current = scene ? one(scene) : null;
  }

  reset() {
    this.log = [];
    this.cursor = 0;
    this.current = null;
  }

  /**
   * Feed a finished transcript segment.
   * @param {string} text
   * @param {{immediate?: boolean}} [opts]
   */
  hear(text, { immediate = false } = {}) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    this.log.push({ t: Date.now(), text: clean });
    // Keep ~2 minutes / 14 segments of context.
    const cutoff = Date.now() - 120_000;
    while (this.log.length > 14 || (this.log.length > 4 && this.log[0].t < cutoff)) {
      this.log.shift();
      this.cursor = Math.max(0, this.cursor - 1);
    }
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this._run(), immediate ? 0 : 300);
  }

  async _run() {
    if (this.busy || this.paused) return;
    const fresh = this.log.slice(this.cursor);
    if (!fresh.length) return;
    const before = this.log.slice(Math.max(0, this.cursor - 6), this.cursor);
    this.cursor = this.log.length;

    const newText = fresh.map(l => l.text).join(' ');
    if (newText.split(/\s+/).length < 3 && FILLER.test(newText)) {
      this.emit('skip', { reason: 'filler' });
      return;
    }

    this.busy = true;
    this.emit('thinking', true);
    try {
      const decision = hasLLM()
        ? await this._askModel(before.map(l => l.text).join(' '), newText)
        : localDirector(newText, this.current);
      const norm = normalise(decision);
      if (norm.action === 'skip') this.emit('skip', { reason: norm.reason || '' });
      else this.emit('decision', norm);
    } catch (err) {
      this.emit('error', err.message || String(err));
    } finally {
      this.busy = false;
      this.emit('thinking', false);
      // Speech that arrived while we were thinking.
      if (this.cursor < this.log.length) this._run();
    }
  }

  async _askModel(context, newText) {
    const parts = [];
    if (context) parts.push(`EARLIER SPEECH (context only):\n"${context}"`);
    parts.push(`ON STAGE NOW: ${this.current ? JSON.stringify(this.current) : 'nothing'}`);
    parts.push(`NEW SPEECH (decide on this):\n"${newText}"`);
    return askJSON(SYSTEM, parts.join('\n\n'));
  }
}

function pickForContext(scene) {
  switch (scene.kind) {
    case 'place': return { wiki: scene.wiki };
    case 'weather': return { location: scene.location, focus: scene.focus };
    case 'market': return { symbol: scene.symbol };
    case 'calculation': return { variables: scene.variables, steps: scene.steps };
    case 'ideas': return { topic: scene.topic, ideas: (scene.ideas || []).map(i => i.title) };
    case 'chart': return { series: scene.series };
    default: return {};
  }
}

function normalise(d) {
  const action = ['show', 'update', 'skip'].includes(d?.action) ? d.action : 'skip';
  const tidy = (sc) => ({ ...sc, title: String(sc.title || '').trim() || 'Untitled' });
  if (action !== 'skip' && Array.isArray(d.topics)) {
    const topics = d.topics
      .filter(t => t?.scene?.kind)
      .slice(0, 4)
      .map(t => ({ trigger: String(t.trigger || ''), scene: tidy(t.scene) }));
    if (topics.length > 1) return { action: 'show', reason: d.reason || '', topics };
    if (topics.length === 1) return { action, reason: d.reason || '', ...topics[0] };
  }
  if (action === 'skip' || !d.scene || !d.scene.kind) return { action: 'skip', reason: d?.reason };
  return { action, reason: d.reason || '', trigger: String(d.trigger || ''), scene: tidy(d.scene) };
}

// ── Keyless fallback: deterministic patterns so the stage still works offline ──

const TICKERS = {
  apple: 'AAPL', microsoft: 'MSFT', google: 'GOOGL', alphabet: 'GOOGL', amazon: 'AMZN', tesla: 'TSLA',
  nvidia: 'NVDA', meta: 'META', netflix: 'NFLX', bitcoin: 'BTC', ethereum: 'ETH', solana: 'SOL',
  'the s&p': '^GSPC', 's&p 500': '^GSPC', nasdaq: '^IXIC', dogecoin: 'DOGE',
};

function localDirector(text, current) {
  const t = text.trim();
  const lower = t.toLowerCase();

  // "if I had 100 shares of apple"
  const shares = lower.match(/(\d[\d,.]*)\s+(?:shares?|stocks?|units?|coins?)\s+(?:of|in)\s+([a-z&.\s]+?)(?:[,.?!]|\s+(?:then|that|it|would|today|now)|$)/);
  if (shares) {
    const name = shares[2].trim();
    const sym = TICKERS[name] || name.toUpperCase().replace(/\s+/g, '');
    const n = Number(shares[1].replace(/,/g, ''));
    return {
      action: 'show', trigger: shares[0].trim(),
      scene: {
        kind: 'calculation', title: `${n.toLocaleString()} shares of ${cap(name)}`,
        question: 'What is that position worth today?',
        variables: [
          { name: 'shares', label: 'Shares', value: n, format: 'integer' },
          { name: 'price', label: `${sym} price`, value: null, source: `price:${sym}`, format: 'currency' },
        ],
        steps: [{ label: 'Position value', expr: 'shares * price', format: 'currency' }],
        result: 'Position value',
      },
    };
  }

  const pct = lower.match(/(\d[\d,.]*)\s*(?:%|percent)\s+(?:of|on)\s+\$?(\d[\d,.]*)(k|m)?/);
  if (pct) {
    const base = Number(pct[2].replace(/,/g, '')) * (pct[3] === 'k' ? 1e3 : pct[3] === 'm' ? 1e6 : 1);
    return {
      action: 'show', trigger: pct[0],
      scene: {
        kind: 'calculation', title: `${pct[1]}% of ${base.toLocaleString()}`,
        variables: [{ name: 'rate', label: 'Rate', value: Number(pct[1]) / 100, format: 'percent' },
          { name: 'base', label: 'Base', value: base, format: 'number' }],
        steps: [{ label: 'Portion', expr: 'rate * base', format: 'number' }, { label: 'Base + portion', expr: 'base * (1 + rate)', format: 'number' }],
        result: 'Portion',
      },
    };
  }

  const wx = t.match(/\b(?:weather|temperature|raining|rain|forecast|sunny|snowing)\b.*?\b(?:in|at|for)\s+([A-Z][\w'-]*(?:[\s,]+[A-Z][\w'-]*)*)/);
  if (wx || (/\b(?:weather|temperature|forecast)\b/i.test(t) && current?.kind === 'place')) {
    const loc = wx ? wx[1] : current.title;
    return { action: 'show', trigger: wx ? wx[0] : 'weather', scene: { kind: 'weather', title: `Weather in ${loc}`, location: loc, focus: /tomorrow/i.test(t) ? 'tomorrow' : /week/i.test(t) ? 'week' : 'now' } };
  }

  for (const [name, sym] of Object.entries(TICKERS)) {
    if (new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\&]/g, '\\$&')}\\b`, 'i').test(lower) && /\b(stock|stocks|shares|price|market|trading|crypto|invest)/i.test(lower)) {
      return { action: 'show', trigger: name, scene: { kind: 'market', title: cap(name), symbol: sym, range: '1mo' } };
    }
  }

  const place = t.match(/\b(?:in|to|from|visited|visit|about)\s+((?:the\s+)?[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,3})/);
  if (place && !/^(I|The|This|That|We)$/.test(place[1])) {
    const p = place[1].replace(/^the\s+/i, '');
    return { action: 'show', trigger: place[0], scene: { kind: 'place', title: p, wiki: p } };
  }

  return { action: 'skip', reason: 'no subject (offline mode)' };
}

function cap(s) { return s.replace(/\b\w/g, c => c.toUpperCase()); }

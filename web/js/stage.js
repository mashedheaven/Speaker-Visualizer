// stage.js — owns the visible scene, the reel of past scenes, and transitions.
//
// An item on stage is either one scene, or a cluster: several topics the
// director pulled out of a single sentence, drawn side by side as cards, each
// in the hue that its words are underlined with in the captions.

import { EventEmitter } from './utils.js';
import { buildScene, h, kindLabel, KIND_HUE, TOPIC_HUES } from './scenes.js';

export class Stage extends EventEmitter {
  /**
   * @param {HTMLElement} viewport  where the scene renders
   * @param {HTMLElement} reel      list of past scenes
   */
  constructor(viewport, reel) {
    super();
    this.viewport = viewport;
    this.reel = reel;
    this.items = [];      // { n, specs, triggers, hues, el, cards }
    this.index = -1;      // currently displayed item, -1 = blank
    this.lastIndex = -1;  // what Esc brings back
  }

  get current() { return this.items[this.index] || null; }
  get isBlank() { return this.index === -1 && this.items.length > 0; }

  /** One scene. */
  show(spec, trigger = '') {
    return this.showTopics([{ scene: spec, trigger }]);
  }

  /**
   * One or more topics from the same stretch of speech.
   * @param {{scene: object, trigger?: string}[]} topics
   */
  showTopics(topics) {
    const n = this.items.length + 1;
    const item = this._build(topics, n);
    this.items.push(item);
    this.index = this.items.length - 1;
    this._swap(item, 'enter');
    this._load(item);
    this._renderReel();
    this.emit('change', item);
    return item;
  }

  update(spec) {
    const cur = this.current;
    const at = cur ? cur.specs.findIndex(s => s.kind === spec.kind) : -1;
    if (at < 0) return this.show(spec);

    const card = cur.specs.length > 1;
    const built = buildScene(spec, cur.n, cur.specs[at], { hue: cur.hues[at], card });
    const old = cur.cards[at];
    cur.specs[at] = spec;
    cur.cards[at] = built.el;
    built.el.classList.add('is-updating');
    if (card) {
      old.replaceWith(built.el);
    } else {
      cur.el = built.el;
      built.el.classList.add('is-current');
      old.replaceWith(built.el);
    }
    built.load();
    this._renderReel();
    this.emit('change', cur);
    return cur;
  }

  goto(i) {
    if (i < 0 || i >= this.items.length || i === this.index) return;
    const dir = this.index !== -1 && i < this.index ? 'back' : 'enter';
    this.index = i;
    this._swap(this.items[i], dir);
    this._renderReel();
    this.emit('change', this.items[i]);
  }

  // From a blank stage either arrow brings back what was last shown.
  next() { this.goto(this.index < 0 ? Math.max(0, this.lastIndex) : this.index + 1); }
  prev() { this.goto(this.index < 0 ? (this.lastIndex >= 0 ? this.lastIndex : this.items.length - 1) : this.index - 1); }

  blank() {
    if (this.index === -1) return;
    this.lastIndex = this.index;
    this.index = -1;
    this._swap(null, 'enter');
    this._renderReel();
    this.emit('change', null);
  }

  /** Esc: clear the stage, or bring back what was on it. */
  toggleBlank() {
    if (this.isBlank && this.lastIndex >= 0) this.goto(this.lastIndex);
    else this.blank();
  }

  clear() {
    this.items = [];
    this.index = -1;
    this.lastIndex = -1;
    this._swap(null, 'enter');
    this._renderReel();
    this.emit('change', null);
  }

  /** Short name for an item, used in the reel, the hold queue and the status pill. */
  static label(item) {
    if (!item) return '';
    return item.specs.length > 1 ? `${item.specs[0].title} · ${item.specs.length} topics` : item.specs[0].title;
  }

  // ── Building ───────────────────────────────────────────────────────

  _build(topics, n) {
    const specs = topics.map(t => t.scene);
    const triggers = topics.map(t => t.trigger || '');
    if (specs.length === 1) {
      const hue = KIND_HUE[specs[0].kind];
      const built = buildScene(specs[0], n, null, { hue });
      return { n, specs, triggers, hues: [hue], el: built.el, cards: [built.el], loaders: [built] };
    }

    const hues = specs.map((_, i) => TOPIC_HUES[i % TOPIC_HUES.length]);
    const built = specs.map((sc, i) => buildScene(sc, n, null, { hue: hues[i], card: true }));
    built.forEach((b, i) => b.el.style.setProperty('--i', i));
    const live = h('span', { class: 'micro cluster__live' }, h('span', { class: 'dot' }), 'Filling in live data');
    const el = h('section', { class: 'cluster', 'data-count': String(specs.length), 'aria-label': `Scene ${n}: ${specs.length} topics` },
      h('header', { class: 'cluster__head' },
        h('div', { class: 'cluster__topics' },
          h('span', { class: 'micro' }, `Scene ${String(n).padStart(2, '0')} · ${specs.length} topics from one sentence`),
          h('div', { class: 'cluster__chips' }, specs.map((sc, i) =>
            h('span', { class: 'chip chip--static', style: { '--hue': hues[i] } }, sc.title)))),
        live),
      h('div', { class: 'cluster__grid' }, built.map(b => b.el)));
    return { n, specs, triggers, hues, el, cards: built.map(b => b.el), loaders: built };
  }

  _load(item) {
    const jobs = item.loaders.map(b => b.load());
    delete item.loaders;
    if (item.specs.length > 1) {
      item.el.classList.add('is-filling');
      Promise.allSettled(jobs).then(() => item.el.classList.remove('is-filling'));
    }
  }

  _swap(item, dir) {
    const leaving = [...this.viewport.querySelectorAll(':scope > .is-current')];
    leaving.forEach(el => {
      el.classList.remove('is-current', 'is-entering', 'is-back', 'is-updating');
      el.classList.add('is-leaving');
      el.setAttribute('aria-hidden', 'true');
      setTimeout(() => el.remove(), 520);
    });
    this.viewport.classList.toggle('has-scene', !!item);
    this.viewport.classList.toggle('is-blank', !item && this.items.length > 0);
    if (!item) return;
    item.el.classList.remove('is-leaving', 'is-updating');
    item.el.removeAttribute('aria-hidden');
    item.el.classList.add('is-current', dir === 'back' ? 'is-back' : 'is-entering');
    this.viewport.append(item.el);
  }

  _renderReel() {
    this.reel.replaceChildren(...this.items.map((it, i) => {
      const many = it.specs.length > 1;
      return h('li', {},
        h('button', {
          type: 'button',
          class: `reel__item${i === this.index ? ' is-active' : ''}`,
          'aria-current': i === this.index ? 'true' : null,
          title: Stage.label(it),
          onclick: () => this.goto(i),
        },
        h('span', { class: 'reel__no' }, String(it.n).padStart(2, '0')),
        h('span', { class: 'reel__dots', 'aria-hidden': 'true' }, it.hues.map(hue => h('span', { class: 'dot', style: { '--hue': hue } }))),
        h('span', { class: 'reel__kind' }, many ? 'Topics' : kindLabel(it.specs[0].kind)),
        h('span', { class: 'reel__title' }, Stage.label(it))));
    }));
    this.reel.querySelector('.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    this.reel.closest('.reel')?.classList.toggle('is-empty', this.items.length === 0);
  }
}

// stage.js — owns the visible scene, the reel of past scenes, and transitions.

import { EventEmitter } from './utils.js';
import { buildScene, h } from './scenes.js';

export class Stage extends EventEmitter {
  /**
   * @param {HTMLElement} viewport  where the scene renders
   * @param {HTMLElement} reel      list of past scenes
   */
  constructor(viewport, reel) {
    super();
    this.viewport = viewport;
    this.reel = reel;
    this.items = [];      // { spec, el, n }
    this.index = -1;      // currently displayed item, -1 = blank
  }

  get current() { return this.items[this.index] || null; }

  show(spec) {
    const n = this.items.length + 1;
    const built = buildScene(spec, n);
    const item = { spec, el: built.el, n };
    this.items.push(item);
    this._swap(item, 'enter');
    this.index = this.items.length - 1;
    built.load();
    this._renderReel();
    this.emit('change', item);
    return item;
  }

  update(spec) {
    const cur = this.current;
    if (!cur || cur.spec.kind !== spec.kind) return this.show(spec);
    const built = buildScene(spec, cur.n, cur.spec);
    const old = cur.el;
    cur.spec = spec;
    cur.el = built.el;
    built.el.classList.add('is-updating');
    old.replaceWith(built.el);
    built.load();
    this._renderReel();
    this.emit('change', cur);
    return cur;
  }

  goto(i) {
    if (i < 0 || i >= this.items.length || i === this.index) return;
    const dir = i > this.index ? 'enter' : 'back';
    this.index = i;
    this._swap(this.items[i], dir);
    this._renderReel();
    this.emit('change', this.items[i]);
  }

  next() { this.goto(this.index + 1); }
  prev() { this.goto(this.index < 0 ? this.items.length - 1 : this.index - 1); }

  blank() {
    if (this.index === -1) return;
    this.index = -1;
    this._swap(null, 'enter');
    this._renderReel();
    this.emit('change', null);
  }

  clear() {
    this.items = [];
    this.index = -1;
    this._swap(null, 'enter');
    this._renderReel();
    this.emit('change', null);
  }

  _swap(item, dir) {
    const leaving = [...this.viewport.querySelectorAll(':scope > .scene')];
    leaving.forEach(el => {
      el.classList.remove('is-entering', 'is-back', 'is-updating');
      el.classList.add('is-leaving');
      el.setAttribute('aria-hidden', 'true');
      setTimeout(() => el.remove(), 520);
    });
    this.viewport.classList.toggle('has-scene', !!item);
    if (!item) return;
    item.el.classList.remove('is-leaving', 'is-updating');
    item.el.removeAttribute('aria-hidden');
    item.el.classList.add(dir === 'back' ? 'is-back' : 'is-entering');
    this.viewport.append(item.el);
  }

  _renderReel() {
    this.reel.replaceChildren(...this.items.map((it, i) =>
      h('li', {},
        h('button', {
          type: 'button',
          class: `reel__item${i === this.index ? ' is-active' : ''}`,
          'aria-current': i === this.index ? 'true' : null,
          title: it.spec.title,
          onclick: () => this.goto(i),
        },
        h('span', { class: 'reel__no' }, String(it.n).padStart(2, '0')),
        h('span', { class: 'reel__kind' }, it.spec.kind),
        h('span', { class: 'reel__title' }, it.spec.title)))));
    this.reel.querySelector('.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    this.reel.closest('.reel')?.classList.toggle('is-empty', this.items.length === 0);
  }
}

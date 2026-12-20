// scenes.js — one renderer per scene kind. Each returns { el, load } where
// `el` is shown immediately (with skeleton state) and `load()` fetches any
// live data and fills it in.

import * as wiki from './sources/wiki.js';
import * as weather from './sources/weather.js';
import * as market from './sources/market.js';
import { evaluate } from './lib/calc.js';
import { generateImage } from './lib/llm.js';

// ── DOM helpers ────────────────────────────────────────────────────────

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') {
      // Custom properties need setProperty; Object.assign silently drops them.
      for (const [p, pv] of Object.entries(v)) el.style.setProperty(p.startsWith('--') ? p : p.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`), pv);
    }
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const NS = 'http://www.w3.org/2000/svg';
function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  for (const kid of kids.flat()) if (kid) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}

function photo(src, alt, cls = 'photo') {
  const wrap = h('figure', { class: `${cls} is-loading` });
  if (!src) { wrap.classList.add('is-empty'); return wrap; }
  const im = h('img', { alt: alt || '', decoding: 'async', referrerpolicy: 'no-referrer' });
  im.onload = () => wrap.classList.remove('is-loading');
  im.onerror = () => { wrap.classList.remove('is-loading'); wrap.classList.add('is-empty'); };
  im.src = src;
  wrap.append(im);
  return wrap;
}

// ── Number formatting ─────────────────────────────────────────────────

export function fmt(v, format = 'number', currency = 'USD') {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  v = Number(v);
  const abs = Math.abs(v);
  switch (format) {
    case 'currency': {
      const digits = abs >= 1000 ? 0 : abs >= 1 ? 2 : 4;
      try {
        return new Intl.NumberFormat(undefined, { style: 'currency', currency, currencyDisplay: 'narrowSymbol', maximumFractionDigits: digits, minimumFractionDigits: digits === 4 ? 2 : digits }).format(v);
      } catch { return `$${v.toFixed(digits)}`; }
    }
    case 'percent': return `${(v * 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
    case 'integer': return Math.round(v).toLocaleString();
    default: return v.toLocaleString(undefined, { maximumFractionDigits: abs < 1 ? 4 : abs < 100 ? 2 : 0 });
  }
}

function compact(v) {
  return Number(v).toLocaleString(undefined, { notation: 'compact', maximumFractionDigits: 1 });
}

/** "$M" + 2 → "$2M", "%" + 60 → "60%", "users" + 5 → "5 users" */
function withUnit(v, unit = '', short = true) {
  const n = short ? compact(v) : fmt(v);
  if (!unit) return n;
  const m = unit.match(/^([$€£¥₹])(.*)$/);
  if (m) return `${m[1]}${n}${m[2]}`;
  if (unit === '%' || /^[kKMBx]$/.test(unit)) return `${n}${unit}`;
  return `${n} ${unit}`;
}

function countUp(el, to, format, currency) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce || !Number.isFinite(to)) { el.textContent = fmt(to, format, currency); return; }
  const start = performance.now();
  const dur = 900;
  const tick = (now) => {
    const p = Math.min(1, (now - start) / dur);
    const e = 1 - Math.pow(1 - p, 4);
    el.textContent = fmt(to * e, format, currency);
    if (p < 1) requestAnimationFrame(tick);
    else el.textContent = fmt(to, format, currency);
  };
  requestAnimationFrame(tick);
}

// ── Chart primitives (SVG) ─────────────────────────────────────────────

function lineChart(values, { w = 800, h = 260, pad = 8, area = true, labels = null, dots = false } = {}) {
  const svg = s('svg', { viewBox: `0 0 ${w} ${h}`, class: 'chart', preserveAspectRatio: 'none', role: 'img' });
  if (!values.length) return svg;
  const min = Math.min(...values), max = Math.max(...values);
  const span = max - min || 1;
  const x = (i) => pad + (i / Math.max(1, values.length - 1)) * (w - pad * 2);
  const y = (v) => pad + (1 - (v - min) / span) * (h - pad * 2);
  // Grid: four hairlines
  for (let i = 0; i <= 3; i++) {
    const gy = pad + (i / 3) * (h - pad * 2);
    svg.append(s('line', { x1: 0, x2: w, y1: gy, y2: gy, class: 'chart__grid' }));
  }
  const pts = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  if (area) svg.append(s('path', { d: `M${pts[0]} L${pts.join(' L')} L${x(values.length - 1)},${h} L${x(0)},${h} Z`, class: 'chart__area' }));
  svg.append(s('path', { d: `M${pts.join(' L')}`, class: 'chart__line', pathLength: 1 }));
  if (dots) values.forEach((v, i) => svg.append(s('circle', { cx: x(i), cy: y(v), r: 4, class: 'chart__dot' })));
  const last = values.length - 1;
  svg.append(s('circle', { cx: x(last), cy: y(values[last]), r: 5, class: 'chart__head' }));
  if (labels) svg.dataset.labels = labels.join('|');
  return svg;
}

function glyph(family, size = 120) {
  const g = s('svg', { viewBox: '0 0 120 120', width: size, height: size, class: `glyph glyph--${family}`, 'aria-hidden': 'true' });
  const sun = (cx, cy, r) => {
    g.append(s('circle', { cx, cy, r, class: 'glyph__sun' }));
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      g.append(s('line', { x1: cx + Math.cos(a) * (r + 8), y1: cy + Math.sin(a) * (r + 8), x2: cx + Math.cos(a) * (r + (i % 3 ? 13 : 18)), y2: cy + Math.sin(a) * (r + (i % 3 ? 13 : 18)), class: 'glyph__ray' }));
    }
  };
  const cloud = (dx = 0, dy = 0) => g.append(s('path', { d: `M${28 + dx} ${84 + dy} h58 a16 16 0 0 0 -4 -31 a22 22 0 0 0 -42 -4 a15 15 0 0 0 -12 35 z`, class: 'glyph__cloud' }));
  if (family === 'clear') sun(60, 60, 20);
  else if (family === 'partly') { sun(44, 44, 14); cloud(10, 6); }
  else if (family === 'cloud') cloud();
  else if (family === 'fog') { cloud(0, -10); [86, 96, 106].forEach((y, i) => g.append(s('line', { x1: 22 + i * 6, x2: 98 - i * 4, y1: y, y2: y, class: 'glyph__ray' }))); }
  else if (family === 'snow') { cloud(0, -12); [[40, 96], [60, 104], [80, 96]].forEach(([x, y]) => g.append(s('text', { x, y, class: 'glyph__flake', 'text-anchor': 'middle' }, '✳'))); }
  else if (family === 'storm') { cloud(0, -12); g.append(s('path', { d: 'M62 76 l-10 18 h10 l-6 16 l18 -24 h-10 l6 -10 z', class: 'glyph__bolt' })); }
  else { cloud(0, -12); [40, 58, 76].forEach((x) => g.append(s('line', { x1: x, y1: 86, x2: x - 6, y2: 104, class: 'glyph__rain' }))); }
  return g;
}

/** Wireframe orthographic globe, rotated so the place sits on the central meridian. */
function globe(lat, size = 180) {
  const r = 80, c = 90;
  const g = s('svg', { viewBox: '0 0 180 180', width: size, height: size, class: 'globe', 'aria-hidden': 'true' });
  g.append(s('circle', { cx: c, cy: c, r, class: 'globe__rim' }));
  for (let p = -60; p <= 60; p += 30) {
    const yy = c - r * Math.sin(p * Math.PI / 180);
    const hw = r * Math.cos(p * Math.PI / 180);
    g.append(s('line', { x1: c - hw, x2: c + hw, y1: yy, y2: yy, class: p === 0 ? 'globe__eq' : 'globe__line' }));
  }
  for (let m = 30; m < 90; m += 30) {
    const rx = r * Math.sin(m * Math.PI / 180);
    g.append(s('ellipse', { cx: c, cy: c, rx, ry: r, class: 'globe__line' }));
  }
  g.append(s('line', { x1: c, x2: c, y1: c - r, y2: c + r, class: 'globe__line' }));
  const py = c - r * Math.sin(lat * Math.PI / 180);
  g.append(s('circle', { cx: c, cy: py, r: 14, class: 'globe__ping' }));
  g.append(s('circle', { cx: c, cy: py, r: 4, class: 'globe__dot' }));
  return g;
}

function coord(lat, lon) {
  const f = (v, p, n) => `${Math.abs(v).toFixed(2)}°${v >= 0 ? p : n}`;
  return `${f(lat, 'N', 'S')}  ${f(lon, 'E', 'W')}`;
}

function localTime(offsetSec) {
  const d = new Date(Date.now() + offsetSec * 1000);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
}

function note(text, cls = 'scene__note') { return h('p', { class: cls }, text); }

// ── Scene shell ───────────────────────────────────────────────────────

const KIND_LABEL = {
  place: 'Place', weather: 'Weather', market: 'Market', calculation: 'Calculation', concept: 'Concept',
  comparison: 'Comparison', chart: 'Figures', timeline: 'Timeline', ideas: 'Brainstorm', statement: 'Key point', gallery: 'Visuals',
};

/** One hue per kind for single scenes. Read from CSS so the palette lives in one place. */
export const KIND_HUE = {
  place: 'var(--hue-place)', weather: 'var(--hue-weather)', market: 'var(--hue-market)', calculation: 'var(--hue-calc)',
  chart: 'var(--hue-calc)', concept: 'var(--hue-concept)', comparison: 'var(--hue-concept)', timeline: 'var(--hue-concept)',
  ideas: 'var(--hue-ideas)', statement: 'var(--signal)', gallery: 'var(--hue-market)',
};

/** Topics that come from one sentence take these in the order they were spoken. */
export const TOPIC_HUES = ['var(--hue-place)', 'var(--hue-concept)', 'var(--hue-market)', 'var(--hue-calc)'];

export const kindLabel = (kind) => KIND_LABEL[kind] || kind;

function shell(scene, index, { hue, card } = {}) {
  const body = h('div', { class: 'scene__body' });
  const kicker = h('span', { class: 'scene__kicker' }, scene.kicker || '');
  const badge = h('span', { class: 'scene__badge' });
  const source = h('span', { class: 'scene__source' });
  const el = h('article', {
    class: `scene scene--${scene.kind}${card ? ' scene--card' : ''} glass`,
    'data-kind': scene.kind,
    style: { '--hue': hue || KIND_HUE[scene.kind] || 'var(--signal)' },
  },
    h('header', { class: 'scene__head' },
      h('div', { class: 'scene__heading' },
        h('div', { class: 'scene__meta' },
          h('span', { class: 'scene__dot', 'aria-hidden': 'true' }),
          card ? null : h('span', { class: 'scene__no' }, String(index).padStart(2, '0')),
          h('span', { class: 'scene__kind' }, kindLabel(scene.kind)),
          kicker),
        h(card ? 'h3' : 'h2', { class: 'scene__title' }, scene.title)),
      badge),
    body,
    h('footer', { class: 'scene__foot' }, source));
  return { el, body, kicker, badge, source };
}

// ── Renderers ─────────────────────────────────────────────────────────

const R = {};

R.place = (sc, ui) => {
  const media = h('div', { class: 'place__media' }, photo(null, sc.title, 'photo photo--hero'));
  const desc = h('p', { class: 'place__desc' });
  const extract = h('p', { class: 'place__extract' });
  const facts = h('dl', { class: 'facts' }, (sc.facts || []).slice(0, 4).map(f => h('div', {}, h('dt', {}, f.label), h('dd', {}, f.value))));
  const geo = h('div', { class: 'place__geo' });
  ui.body.append(h('div', { class: 'place' }, media, h('div', { class: 'place__info' }, desc, extract, facts, geo)));

  return async () => {
    const w = await wiki.summary(sc.wiki || sc.title);
    if (w) {
      media.replaceChildren(photo(w.image, w.title, 'photo photo--hero'));
      if (!sc.kicker && w.description) ui.kicker.textContent = w.description.replace(/^./, c => c.toUpperCase());
      else if (w.description) desc.textContent = w.description.replace(/^./, c => c.toUpperCase());
      extract.textContent = w.extract;
      ui.source.textContent = 'Wikipedia';
    }
    let lat = w?.coords?.lat, lon = w?.coords?.lon;
    if (lat == null) {
      try { const g = await weather.geocode(sc.wiki || sc.title); lat = g.lat; lon = g.lon; } catch { /* no coords */ }
    }
    if (lat != null) {
      const readout = h('div', { class: 'readout' }, h('span', { class: 'readout__label' }, 'Position'), h('span', { class: 'readout__value' }, coord(lat, lon)));
      geo.replaceChildren(globe(lat, 150), h('div', { class: 'place__geo-data' }, readout));
      try {
        const fc = await weather.forecast({ lat, lon });
        geo.lastChild.append(
          h('div', { class: 'readout' }, h('span', { class: 'readout__label' }, 'Local time'), h('span', { class: 'readout__value' }, localTime(fc.utcOffset))),
          h('div', { class: 'readout' }, h('span', { class: 'readout__label' }, 'Now'), h('span', { class: 'readout__value' }, `${Math.round(fc.current.temp)}°C · ${fc.current.label}`)));
        ui.source.textContent = 'Wikipedia · Open-Meteo';
      } catch { /* optional */ }
    }
  };
};

R.weather = (sc, ui) => {
  const wrap = h('div', { class: 'wx is-loading' });
  ui.body.append(wrap);
  return async () => {
    const loc = await weather.geocode(sc.location || sc.title);
    const fc = await weather.forecast(loc);
    ui.kicker.textContent = [loc.region, loc.country].filter(Boolean).join(' · ');
    ui.source.textContent = `Open-Meteo · local time ${localTime(fc.utcOffset)}`;
    const focusDay = sc.focus === 'tomorrow' ? fc.daily[1] : null;
    const temp = focusDay ? focusDay.hi : fc.current.temp;
    const code = focusDay ? focusDay.code : fc.current.code;
    const label = focusDay ? focusDay.label : fc.current.label;
    const big = h('span', { class: 'wx__temp' });
    countUp(big, Math.round(temp), 'integer');
    const curve = lineChart(fc.hourly.map(p => p.temp), { w: 900, h: 140, pad: 10 });
    const hours = h('div', { class: 'wx__hours' }, fc.hourly.filter((_, i) => i % 4 === 0).map(p => h('span', {}, p.t.slice(11, 16))));
    const days = h('ol', { class: 'wx__days' }, fc.daily.map((d, i) =>
      h('li', { class: (focusDay && i === 1) || (sc.focus === 'today' && i === 0) ? 'is-focus' : '' },
        h('span', { class: 'wx__day' }, i === 0 ? 'Today' : new Date(d.t + 'T12:00').toLocaleDateString([], { weekday: 'short' })),
        glyph(weather.conditionFamily(d.code), 36),
        h('span', { class: 'wx__hilo' }, h('b', {}, `${Math.round(d.hi)}°`), ` ${Math.round(d.lo)}°`),
        d.pop != null ? h('span', { class: 'wx__pop' }, `${d.pop}%`) : null)));
    wrap.classList.remove('is-loading');
    wrap.classList.toggle('wx--week', sc.focus === 'week');
    wrap.replaceChildren(...[
      h('div', { class: 'wx__now' },
        glyph(weather.conditionFamily(code), 150),
        h('div', { class: 'wx__reading' },
          h('div', { class: 'wx__tempwrap' }, big, h('span', { class: 'wx__unit' }, '°C')),
          h('div', { class: 'wx__label' }, focusDay ? `Tomorrow · ${label}` : label)),
        h('dl', { class: 'facts facts--stack' },
          focusDay
            ? [h('div', {}, h('dt', {}, 'Low'), h('dd', {}, `${Math.round(focusDay.lo)}°`)), h('div', {}, h('dt', {}, 'Rain chance'), h('dd', {}, `${focusDay.pop ?? '—'}%`))]
            : [h('div', {}, h('dt', {}, 'Feels like'), h('dd', {}, `${Math.round(fc.current.feels)}°`)),
              h('div', {}, h('dt', {}, 'Humidity'), h('dd', {}, `${fc.current.humidity}%`)),
              h('div', {}, h('dt', {}, 'Wind'), h('dd', {}, `${Math.round(fc.current.wind)} km/h`))])),
      sc.focus === 'week' ? null : h('div', { class: 'wx__curve' }, h('span', { class: 'micro' }, 'Next 24 hours'), curve, hours),
      days].filter(Boolean));
  };
};

R.market = (sc, ui) => {
  const wrap = h('div', { class: 'mkt is-loading' }, h('div', { class: 'skeleton skeleton--chart' }));
  ui.body.append(wrap);
  return async () => {
    const q = await market.quote(sc.symbol, sc.range || '1mo');
    const up = q.change >= 0;
    ui.kicker.textContent = [q.symbol, q.exchange].filter(Boolean).join(' · ');
    ui.source.textContent = `${q.exchange || 'Market data'} · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    if (sc.title.toUpperCase() === q.symbol) ui.el.querySelector('.scene__title').textContent = q.name;
    const price = h('span', { class: 'mkt__price' });
    countUp(price, q.price, 'currency', q.currency);
    const vals = q.series.map(p => p.v);
    const chart = lineChart(vals, { w: 1000, h: 300, pad: 6 });
    chart.classList.add(up ? 'is-up' : 'is-down');
    const hi = Math.max(...vals), lo = Math.min(...vals);
    const fmtDate = (t) => new Date(t).toLocaleDateString([], q.range === '1d' ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric' });
    wrap.classList.remove('is-loading');
    wrap.replaceChildren(
      h('div', { class: 'mkt__top' },
        price,
        h('span', { class: `delta ${up ? 'delta--up' : 'delta--down'}` },
          `${up ? '▲' : '▼'} ${fmt(Math.abs(q.change), 'currency', q.currency)}  ${up ? '+' : '−'}${Math.abs(q.changePct).toFixed(2)}%`),
        h('span', { class: 'micro' }, `over ${({ '1d': 'today', '5d': '5 days', '1mo': '1 month', '3mo': '3 months', '6mo': '6 months', '1y': '1 year', '5y': '5 years' })[q.range] || q.range}`)),
      h('div', { class: 'mkt__chart' },
        h('div', { class: 'mkt__axis' }, h('span', {}, fmt(hi, 'currency', q.currency)), h('span', {}, fmt(lo, 'currency', q.currency))),
        chart),
      h('div', { class: 'mkt__dates' }, h('span', {}, fmtDate(q.series[0].t)), h('span', {}, fmtDate(q.series.at(-1).t))));
  };
};

R.calculation = (sc, ui) => {
  const wrap = h('div', { class: 'calc' });
  ui.body.append(wrap);
  return async () => {
    const vars = {};
    const varRows = [];
    let currency = 'USD';
    for (const v of sc.variables || []) {
      let value = v.value;
      let src = null;
      const m = String(v.source || '').match(/^price:(.+)$/i);
      if (m) {
        try {
          const q = await market.quote(m[1], '1d');
          value = q.price; currency = q.currency || currency; src = `live · ${q.symbol}`;
        } catch (e) {
          if (value == null) throw new Error(`Couldn't fetch a live price for ${m[1]}`);
          src = 'as stated';
        }
      }
      vars[v.name] = Number(value);
      varRows.push({ label: v.label || v.name, value: Number(value), format: v.format || 'number', src });
    }
    const steps = [];
    for (const st of sc.steps || []) {
      const val = evaluate(st.expr, vars);
      const slug = (st.name || st.label || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
      if (slug) vars[slug] = val;
      // Show the expression with the numbers substituted in.
      const shown = String(st.expr).replace(/[A-Za-z_][A-Za-z0-9_]*/g, (name) =>
        name in vars && !['sqrt', 'abs', 'log', 'ln', 'pi'].includes(name) ? Number(vars[name]).toLocaleString(undefined, { maximumFractionDigits: 2 }) : name)
        .replace(/\*/g, '×').replace(/\//g, '÷');
      steps.push({ label: st.label, value: val, format: st.format || 'number', shown });
    }
    const finalStep = steps.find(x => x.label === sc.result) || steps.at(-1);
    if (sc.question) ui.kicker.textContent = sc.question;
    ui.badge.textContent = 'No model maths';
    ui.source.textContent = varRows.some(r => r.src?.startsWith('live')) ? 'Live price · computed on device' : 'Computed on device';

    const ledger = h('ol', { class: 'ledger' });
    varRows.forEach((r, i) => ledger.append(
      h('li', { class: 'ledger__row', style: { '--i': i } },
        h('span', { class: 'ledger__label' }, r.label, r.src ? h('em', {}, r.src) : null),
        h('span', { class: 'ledger__leader' }),
        h('span', { class: 'ledger__value' }, fmt(r.value, r.format, currency)))));
    steps.forEach((st, i) => {
      if (st === finalStep) return;
      ledger.append(h('li', { class: 'ledger__row ledger__row--step', style: { '--i': varRows.length + i } },
        h('span', { class: 'ledger__label' }, st.label, h('em', {}, st.shown)),
        h('span', { class: 'ledger__leader' }),
        h('span', { class: 'ledger__value' }, fmt(st.value, st.format, currency))));
    });
    const result = h('span', { class: 'calc__result' });
    wrap.replaceChildren(
      ledger,
      h('div', { class: 'calc__final' },
        h('span', { class: 'micro' }, finalStep?.label || 'Result'),
        h('span', { class: 'calc__expr' }, finalStep ? `${finalStep.shown} =` : ''),
        result));
    if (finalStep) countUp(result, finalStep.value, finalStep.format, currency);
  };
};

R.concept = (sc, ui) => {
  const media = h('div', { class: 'concept__media' });
  const lead = h('p', { class: 'concept__lead' }, sc.summary || '');
  const points = h('ol', { class: 'points' }, (sc.points || []).slice(0, 4).map((p, i) => h('li', { style: { '--i': i } }, h('span', { class: 'points__n' }, String(i + 1).padStart(2, '0')), h('span', {}, p))));
  ui.body.append(h('div', { class: 'concept' }, h('div', { class: 'concept__text' }, lead, points), media));
  return async () => {
    let img = null;
    if (sc.wiki) {
      const w = await wiki.summary(sc.wiki).catch(() => null);
      if (w) {
        img = w.image;
        if (!sc.summary) lead.textContent = w.extract.split('. ').slice(0, 2).join('. ');
        if (!sc.kicker && w.description) ui.kicker.textContent = w.description;
        ui.source.textContent = 'Wikipedia';
      }
    }
    if (!img && sc.image) img = (await wiki.images(sc.image, 1).catch(() => []))[0]?.src;
    if (img) media.append(photo(img, sc.title, 'photo photo--tall'));
    else media.classList.add('is-empty');
  };
};

R.comparison = (sc, ui) => {
  const items = (sc.items || []).slice(0, 4);
  const table = h('div', { class: 'cmp', style: { '--cols': items.length } },
    h('div', { class: 'cmp__row cmp__row--head' }, h('span', {}), items.map((it, i) => h('span', { class: 'cmp__item', style: { '--i': i } }, it))),
    (sc.rows || []).slice(0, 7).map((r, ri) => h('div', { class: 'cmp__row', style: { '--r': ri } },
      h('span', { class: 'cmp__label' }, r.label),
      items.map((_, i) => h('span', { class: 'cmp__cell' }, r.values?.[i] ?? '—')))));
  ui.body.append(table);
  const b = sc.bars;
  if (b && Array.isArray(b.values) && b.values.length) {
    const max = Math.max(...b.values.map(Number).filter(Number.isFinite), 0) || 1;
    ui.body.append(h('div', { class: 'bars' },
      h('span', { class: 'micro' }, b.label || ''),
      items.map((it, i) => h('div', { class: 'bars__row' },
        h('span', { class: 'bars__name' }, it),
        h('span', { class: 'bars__track' }, h('span', { class: 'bars__fill', style: { '--w': `${(Number(b.values[i]) / max) * 100}%`, '--i': i } })),
        h('span', { class: 'bars__val' }, withUnit(b.values[i], b.unit || '', false))))));
  }
  return null;
};

R.chart = (sc, ui) => {
  const series = (sc.series || []).filter(p => Number.isFinite(Number(p.value))).slice(0, 12);
  const vals = series.map(p => Number(p.value));
  const u = sc.unit || '';
  if (sc.note) ui.kicker.textContent = sc.note;
  let viz;
  if (sc.type === 'share') {
    const total = vals.reduce((a, b) => a + b, 0) || 1;
    viz = h('div', { class: 'share' },
      h('div', { class: 'share__bar' }, series.map((p, i) => h('span', { class: 'share__seg', style: { '--w': `${(vals[i] / total) * 100}%`, '--i': i } }))),
      h('ol', { class: 'share__legend' }, series.map((p, i) => h('li', { style: { '--i': i } },
        h('span', { class: 'share__swatch' }), h('span', { class: 'share__label' }, p.label),
        h('span', { class: 'share__val' }, u === '%' ? `${fmt(vals[i])}%` : `${withUnit(vals[i], u, false)} · ${Math.round((vals[i] / total) * 100)}%`)))));
  } else if (sc.type === 'line') {
    viz = h('div', { class: 'linefig' },
      lineChart(vals, { w: 1000, h: 320, pad: 16, dots: true }),
      h('div', { class: 'linefig__labels', style: { '--n': series.length } }, series.map((p, i) => h('span', {}, h('b', {}, withUnit(vals[i], u)), p.label))));
  } else {
    const max = Math.max(...vals, 0) || 1;
    viz = h('div', { class: 'cols', style: { '--n': series.length } }, series.map((p, i) =>
      h('div', { class: 'cols__col', style: { '--h': `${Math.max(2, (vals[i] / max) * 100)}%`, '--i': i } },
        h('span', { class: 'cols__val' }, withUnit(vals[i], u)),
        h('span', { class: 'cols__bar' }),
        h('span', { class: 'cols__label' }, p.label))));
  }
  ui.body.append(viz);
  ui.source.textContent = 'As stated by speaker';
  return null;
};

R.timeline = (sc, ui) => {
  const ev = (sc.events || []).slice(0, 7);
  ui.body.append(h('ol', { class: 'tl', style: { '--n': ev.length } },
    ev.map((e, i) => h('li', { class: 'tl__ev', style: { '--i': i } },
      h('span', { class: 'tl__when' }, e.when), h('span', { class: 'tl__tick' }), h('span', { class: 'tl__what' }, e.what)))));
  return null;
};

R.ideas = (sc, ui, prev) => {
  const ideas = (sc.ideas || []).slice(0, 9);
  const prevTitles = new Set((prev?.ideas || []).map(i => i.title));
  const board = h('ol', { class: 'board' }, ideas.map((it, i) =>
    h('li', { class: `card${it.suggested ? ' card--suggested' : ''}${prev && !prevTitles.has(it.title) ? ' card--new' : ''}`, style: { '--i': i } },
      h('span', { class: 'card__n' }, String(i + 1).padStart(2, '0'), it.suggested ? h('em', {}, 'suggested') : null),
      h('strong', { class: 'card__title' }, it.title),
      it.note ? h('span', { class: 'card__note' }, it.note) : null)));
  const art = h('figure', { class: 'ideas__art is-loading' }, h('figcaption', { class: 'micro' }, 'Rendering illustration'));
  const prior = (sc.prior_art || []).length
    ? h('div', { class: 'prior' }, h('span', { class: 'micro' }, 'Already out there'),
      h('ul', {}, sc.prior_art.slice(0, 3).map(p => h('li', {}, h('b', {}, p.name), p.note ? ` — ${p.note}` : ''))))
    : null;
  ui.kicker.textContent = sc.topic || '';
  ui.badge.textContent = `${ideas.length} ideas · listening for more`;
  ui.body.append(h('div', { class: 'ideas' }, board, h('aside', { class: 'ideas__side' }, art, prior)));
  ui.source.textContent = 'Live board';

  return async () => {
    // Reuse the previous illustration while the board is just growing.
    if (prev?._image && prev.topic === sc.topic) { setArt(prev._image, 'Generated illustration'); sc._image = prev._image; return; }
    let src = null;
    try { src = await generateImage(sc.image_prompt || `A visual metaphor for: ${sc.topic || sc.title}`); } catch (e) { console.warn('image gen:', e.message); }
    // Abstract brainstorm topics rarely have a meaningful stock photo, so
    // without a generated image we let the board and prior art fill the space.
    if (src) { sc._image = src; setArt(src, 'Generated illustration'); } else art.remove();
  };
  function setArt(src, credit) {
    art.replaceChildren(photo(src, sc.title, 'photo photo--art'), h('figcaption', { class: 'micro' }, credit));
    art.classList.remove('is-loading');
  }
};

R.statement = (sc, ui) => {
  ui.el.querySelector('.scene__title').remove();
  ui.body.append(h('blockquote', { class: 'stmt' },
    h('p', { class: 'stmt__text' }, sc.title),
    sc.attribution ? h('cite', { class: 'stmt__cite' }, sc.attribution) : null));
  return null;
};

R.gallery = (sc, ui) => {
  const grid = h('div', { class: 'mosaic' }, [0, 1, 2, 3, 4].map(() => h('div', { class: 'photo is-loading' })));
  ui.body.append(grid);
  return async () => {
    const imgs = await wiki.images(sc.query || sc.title, 5);
    if (!imgs.length) throw new Error('No images found');
    grid.replaceChildren(...imgs.map((im, i) => {
      const f = photo(im.src, im.caption);
      f.style.setProperty('--i', i);
      f.append(h('figcaption', {}, im.caption));
      return f;
    }));
    ui.source.textContent = imgs[0].credit;
  };
};

/**
 * Build a scene.
 * @param {object} scene  director scene spec
 * @param {number} index  1-based scene number
 * @param {object} [prev] previous version of this scene when updating
 * @param {{hue?: string, card?: boolean}} [look]  card = one of several topics on stage at once
 */
export function buildScene(scene, index, prev, look = {}) {
  const ui = shell(scene, index, look);
  ui.el.dataset.title = scene.title;
  const render = R[scene.kind] || R.concept;
  const loader = render(scene, ui, prev);
  return {
    el: ui.el,
    async load() {
      if (!loader) return;
      ui.el.classList.add('is-loading');
      try {
        await loader();
      } catch (err) {
        ui.body.append(note(`Live data unavailable — ${err.message}`, 'scene__error'));
      } finally {
        ui.el.classList.remove('is-loading');
      }
    },
  };
}

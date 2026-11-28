// wiki.js — Wikipedia summaries + Wikimedia / Unsplash imagery

import { Cache, getApiKeys } from '../utils.js';

const cache = new Cache(30 * 60 * 1000);

/**
 * Fetch a Wikipedia summary (title, description, extract, image, coordinates).
 * Falls back to a search when the exact title doesn't exist.
 * @param {string} title
 */
export async function summary(title) {
  if (!title) return null;
  const key = `sum:${title.toLowerCase()}`;
  if (cache.has(key)) return cache.get(key);

  const get = async (t) => {
    const r = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(t.replace(/ /g, '_'))}?redirect=true`);
    if (!r.ok) return null;
    const d = await r.json();
    if (d.type === 'disambiguation') return null;
    return d;
  };

  let d = await get(title).catch(() => null);
  if (!d) {
    const r = await fetch(`https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(title)}&limit=1&format=json&origin=*`).catch(() => null);
    const hit = r && r.ok ? (await r.json())[1]?.[0] : null;
    if (hit) d = await get(hit).catch(() => null);
  }
  const out = d ? {
    title: d.title,
    description: d.description || '',
    extract: d.extract || '',
    image: d.originalimage?.source || d.thumbnail?.source || null,
    coords: d.coordinates || null,
    url: d.content_urls?.desktop?.page || null,
  } : null;
  cache.set(key, out);
  return out;
}

/**
 * Find a handful of real photographs for a query.
 * @param {string} query
 * @param {number} [n]
 */
export async function images(query, n = 6) {
  const key = `img:${query.toLowerCase()}:${n}`;
  if (cache.has(key)) return cache.get(key);
  const k = getApiKeys();
  let out = [];

  if (k.unsplash) {
    try {
      const r = await fetch(`https://api.unsplash.com/search/photos?query=${encodeURIComponent(query)}&per_page=${n}&orientation=landscape`,
        { headers: { Authorization: `Client-ID ${k.unsplash}` } });
      if (r.ok) {
        out = (await r.json()).results.map(p => ({ src: p.urls.regular, caption: p.alt_description || query, credit: p.user?.name ? `${p.user.name} / Unsplash` : 'Unsplash' }));
      }
    } catch { /* fall through */ }
  }

  if (!out.length) {
    // Wikimedia Commons file search: actual photographs of the subject.
    try {
      const r = await fetch(`https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6` +
        `&gsrsearch=${encodeURIComponent(`${query} filetype:bitmap`)}&gsrlimit=${n * 2}&prop=imageinfo&iiprop=url|size&iiurlwidth=1400&format=json&origin=*`);
      if (r.ok) {
        const pages = Object.values((await r.json()).query?.pages || {});
        out = pages
          .sort((a, b) => (a.index || 0) - (b.index || 0))
          .map(p => ({ p, ii: p.imageinfo?.[0] }))
          .filter(({ ii }) => ii?.thumburl && ii.width >= 800 && ii.width >= ii.height * 0.9)
          .slice(0, n)
          .map(({ p, ii }) => ({ src: ii.thumburl, caption: p.title.replace(/^File:/, '').replace(/\.[a-z]+$/i, '').replace(/[_-]+/g, ' '), credit: 'Wikimedia Commons' }));
      }
    } catch { /* fall through */ }
  }

  if (!out.length) {
    try {
      const r = await fetch(`https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}` +
        `&gsrlimit=${n * 2}&prop=pageimages&piprop=thumbnail&pithumbsize=1200&format=json&origin=*`);
      if (r.ok) {
        const pages = Object.values((await r.json()).query?.pages || {});
        out = pages
          .sort((a, b) => (a.index || 0) - (b.index || 0))
          .filter(p => p.thumbnail?.source && !/\.svg/i.test(p.thumbnail.source))
          .slice(0, n)
          .map(p => ({ src: p.thumbnail.source, caption: p.title, credit: 'Wikimedia' }));
      }
    } catch { /* ignore */ }
  }
  cache.set(key, out);
  return out;
}

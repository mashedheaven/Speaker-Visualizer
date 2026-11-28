// market.js — live quotes + price history.
// Uses Yahoo Finance's chart endpoint via the Rust backend (no CORS there),
// and CoinGecko directly for crypto when running in a plain browser.

import { Cache } from '../utils.js';
import { isDesktop, fetchJSON } from '../platform.js';

const cache = new Cache(2 * 60 * 1000);

const CRYPTO = {
  BTC: 'bitcoin', ETH: 'ethereum', SOL: 'solana', DOGE: 'dogecoin', ADA: 'cardano',
  XRP: 'ripple', BNB: 'binancecoin', AVAX: 'avalanche-2', DOT: 'polkadot', LTC: 'litecoin',
};

const RANGE_DAYS = { '1d': 1, '5d': 5, '1mo': 30, '3mo': 90, '6mo': 180, '1y': 365, '5y': 1825 };

/** Normalise "BTC", "BTC-USD", "bitcoin" → { yahoo: 'BTC-USD', crypto: 'bitcoin' } */
function resolve(symbol) {
  const s = String(symbol || '').trim().toUpperCase().replace(/^\$/, '');
  const base = s.replace(/-USD$/, '');
  const byName = Object.entries(CRYPTO).find(([, id]) => id.toUpperCase() === base);
  const sym = byName ? byName[0] : base;
  if (CRYPTO[sym]) return { display: sym, yahoo: `${sym}-USD`, crypto: CRYPTO[sym] };
  return { display: s, yahoo: s, crypto: null };
}

/**
 * @param {string} symbol  ticker (AAPL, TSLA, BTC, ^GSPC …)
 * @param {string} [range] 1d | 5d | 1mo | 3mo | 6mo | 1y | 5y
 * @returns {Promise<{symbol, name, currency, price, prevClose, change, changePct, series: {t:number, v:number}[]}>}
 */
export async function quote(symbol, range = '1mo') {
  const r = resolve(symbol);
  if (!RANGE_DAYS[range]) range = '1mo';
  const key = `${r.yahoo}:${range}`;
  if (cache.has(key)) return cache.get(key);

  let out = null;
  let lastErr = null;
  const bridge = isDesktop;
  // Yahoo has no CORS headers; outside the desktop app only crypto (CoinGecko) works.
  if (bridge || !r.crypto) {
    try {
      out = await yahoo(r, range);
    } catch (e) { lastErr = bridge ? e : new Error('Stock quotes need the desktop app (npm run dev)'); }
  }
  if (!out && r.crypto) {
    try { out = await coingecko(r, range); } catch (e) { lastErr = e; }
  }
  if (!out) throw lastErr || new Error(`No market data for ${r.display}`);
  cache.set(key, out);
  return out;
}

async function getJSON(url) {
  if (isDesktop) return fetchJSON(url);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function yahoo(r, range) {
  const interval = range === '1d' ? '5m' : range === '5d' ? '30m' : range === '5y' ? '1wk' : '1d';
  const j = await getJSON(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(r.yahoo)}?range=${range}&interval=${interval}`);
  const res = j?.chart?.result?.[0];
  if (!res) throw new Error(j?.chart?.error?.description || `Unknown symbol ${r.display}`);
  const m = res.meta;
  const closes = res.indicators?.quote?.[0]?.close || [];
  const series = (res.timestamp || []).map((t, i) => ({ t: t * 1000, v: closes[i] })).filter(p => Number.isFinite(p.v));
  const price = m.regularMarketPrice ?? series.at(-1)?.v;
  const first = series[0]?.v ?? m.chartPreviousClose;
  const prevClose = m.chartPreviousClose ?? first;
  const change = price - first;
  return {
    symbol: r.display,
    name: m.longName || m.shortName || r.display,
    currency: m.currency || 'USD',
    exchange: m.fullExchangeName || m.exchangeName || '',
    price, prevClose, change,
    changePct: first ? (change / first) * 100 : 0,
    dayHigh: m.regularMarketDayHigh, dayLow: m.regularMarketDayLow,
    range, series,
  };
}

async function coingecko(r, range) {
  const days = RANGE_DAYS[range];
  const res = await fetch(`https://api.coingecko.com/api/v3/coins/${r.crypto}/market_chart?vs_currency=usd&days=${days}`);
  if (!res.ok) throw new Error(`CoinGecko ${res.status}`);
  const j = await res.json();
  const series = (j.prices || []).map(([t, v]) => ({ t, v }));
  if (!series.length) throw new Error(`No data for ${r.display}`);
  const price = series.at(-1).v;
  const first = series[0].v;
  return {
    symbol: r.display,
    name: r.crypto.replace(/-\d+$/, '').replace(/^./, c => c.toUpperCase()),
    currency: 'USD', exchange: 'CoinGecko',
    price, prevClose: first, change: price - first, changePct: ((price - first) / first) * 100,
    range, series,
  };
}

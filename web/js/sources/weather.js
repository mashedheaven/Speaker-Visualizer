// weather.js — Open-Meteo (free, keyless) geocoding + forecast

import { Cache } from '../utils.js';

const cache = new Cache(10 * 60 * 1000);

const CODES = {
  0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast',
  45: 'Fog', 48: 'Rime fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle',
  56: 'Freezing drizzle', 57: 'Freezing drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain',
  66: 'Freezing rain', 67: 'Freezing rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow',
  77: 'Snow grains', 80: 'Showers', 81: 'Showers', 82: 'Violent showers', 85: 'Snow showers',
  86: 'Snow showers', 95: 'Thunderstorm', 96: 'Thunderstorm, hail', 99: 'Thunderstorm, hail',
};

/** Coarse condition family used to pick the glyph. */
export function conditionFamily(code) {
  if (code === 0 || code === 1) return 'clear';
  if (code === 2) return 'partly';
  if (code === 3) return 'cloud';
  if (code === 45 || code === 48) return 'fog';
  if (code >= 71 && code <= 77 || code === 85 || code === 86) return 'snow';
  if (code >= 95) return 'storm';
  return 'rain';
}

export async function geocode(name) {
  const key = `geo:${name.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit) return hit;
  // Open-Meteo matches on the bare place name; strip trailing ", Country".
  const bare = name.split(',')[0].trim();
  const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(bare)}&count=5&language=en&format=json`);
  if (!res.ok) throw new Error(`Geocoding failed (${res.status})`);
  const list = (await res.json()).results || [];
  if (!list.length) throw new Error(`Couldn't find "${name}"`);
  const hint = name.split(',').slice(1).join(',').trim().toLowerCase();
  const best = (hint && list.find(r => `${r.country} ${r.admin1}`.toLowerCase().includes(hint))) || list[0];
  const out = { name: best.name, region: best.admin1, country: best.country, lat: best.latitude, lon: best.longitude };
  cache.set(key, out);
  return out;
}

/**
 * @param {{lat:number, lon:number}} loc
 */
export async function forecast(loc) {
  const key = `wx:${loc.lat.toFixed(2)},${loc.lon.toFixed(2)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}` +
    `&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day` +
    `&hourly=temperature_2m,precipitation_probability&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
    `&timezone=auto&forecast_days=7`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Forecast failed (${res.status})`);
  const d = await res.json();
  const nowIdx = Math.max(0, d.hourly.time.findIndex(t => t >= d.current.time.slice(0, 13)));
  const out = {
    tz: d.timezone,
    utcOffset: d.utc_offset_seconds,
    current: {
      temp: d.current.temperature_2m,
      feels: d.current.apparent_temperature,
      humidity: d.current.relative_humidity_2m,
      wind: d.current.wind_speed_10m,
      code: d.current.weather_code,
      label: CODES[d.current.weather_code] || '—',
      isDay: !!d.current.is_day,
    },
    hourly: d.hourly.time.slice(nowIdx, nowIdx + 24).map((t, i) => ({
      t, temp: d.hourly.temperature_2m[nowIdx + i], pop: d.hourly.precipitation_probability?.[nowIdx + i] ?? null,
    })),
    daily: d.daily.time.map((t, i) => ({
      t, code: d.daily.weather_code[i], label: CODES[d.daily.weather_code[i]] || '—',
      hi: d.daily.temperature_2m_max[i], lo: d.daily.temperature_2m_min[i],
      pop: d.daily.precipitation_probability_max?.[i] ?? null,
    })),
  };
  cache.set(key, out);
  return out;
}

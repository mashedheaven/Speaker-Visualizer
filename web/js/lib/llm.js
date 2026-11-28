// llm.js — thin provider layer for Gemini / OpenAI (JSON text + image generation)

import { getApiKeys } from '../utils.js';

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/models';

export function hasLLM() {
  const k = getApiKeys();
  return (k.provider === 'openai') ? !!k.openai : !!k.gemini;
}

/**
 * Ask the configured model for a JSON object.
 * @param {string} system
 * @param {string} user
 * @param {{signal?: AbortSignal, maxTokens?: number}} [opts]
 */
export async function askJSON(system, user, opts = {}) {
  const k = getApiKeys();
  const raw = k.provider === 'openai'
    ? await openaiChat(k, system, user, opts)
    : await geminiChat(k, system, user, opts);
  const cleaned = String(raw || '{}').replace(/^```(?:json)?\s*|\s*```$/gi, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    // Salvage the first {...} block if the model wrapped it in prose.
    const m = cleaned.match(/\{[\s\S]*\}/);
    if (m) return JSON.parse(m[0]);
    throw new Error('Model returned malformed JSON');
  }
}

async function geminiChat(k, system, user, { signal, maxTokens = 1400 }) {
  const model = k.model || 'gemini-3.5-flash';
  const res = await fetch(`${GEMINI}/${model}:generateContent?key=${encodeURIComponent(k.gemini)}`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: { temperature: 0.2, maxOutputTokens: maxTokens, responseMimeType: 'application/json' },
    }),
  });
  if (!res.ok) throw new Error(await errText(res, 'Gemini'));
  const data = await res.json();
  return data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '{}';
}

async function openaiChat(k, system, user, { signal, maxTokens = 1400 }) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${k.openai}` },
    body: JSON.stringify({
      model: k.openaiModel || 'gpt-4.1-mini',
      temperature: 0.2,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }),
  });
  if (!res.ok) throw new Error(await errText(res, 'OpenAI'));
  const data = await res.json();
  return data.choices?.[0]?.message?.content || '{}';
}

/**
 * Generate an illustration. Returns a data: URL, or null if unavailable.
 * @param {string} prompt
 */
export async function generateImage(prompt) {
  const k = getApiKeys();
  if (k.imageGen === 'disabled') return null;
  const styled = `${prompt}. Conceptual editorial illustration, muted warm palette on near-black, ` +
    `single strong subject, generous negative space, no text, no logos, no watermark.`;

  if (k.provider === 'openai' && k.openai) {
    const res = await fetch('https://api.openai.com/v1/images/generations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${k.openai}` },
      body: JSON.stringify({ model: k.openaiImageModel || 'gpt-image-1', prompt: styled, size: '1536x1024', n: 1 }),
    });
    if (!res.ok) throw new Error(await errText(res, 'OpenAI image'));
    const b64 = (await res.json()).data?.[0]?.b64_json;
    return b64 ? `data:image/png;base64,${b64}` : null;
  }

  if (!k.gemini) return null;
  const model = k.imageModel || 'gemini-2.5-flash-image';
  const res = await fetch(`${GEMINI}/${model}:generateContent?key=${encodeURIComponent(k.gemini)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: styled }] }],
      generationConfig: { responseModalities: ['IMAGE'] },
    }),
  });
  if (!res.ok) throw new Error(await errText(res, 'Gemini image'));
  const parts = (await res.json()).candidates?.[0]?.content?.parts || [];
  const img = parts.find(p => p.inlineData?.data || p.inline_data?.data);
  const inline = img?.inlineData || img?.inline_data;
  return inline ? `data:${inline.mimeType || inline.mime_type || 'image/png'};base64,${inline.data}` : null;
}

async function errText(res, who) {
  const j = await res.json().catch(() => ({}));
  return `${who} ${res.status}: ${j.error?.message || res.statusText}`;
}

// platform.js — the only place that knows whether we're inside the Tauri
// desktop shell or a plain browser. Everything else calls these helpers.

const T = window.__TAURI__;

export const isDesktop = !!T?.core?.invoke;
export const isMac = /Mac/i.test(navigator.platform || navigator.userAgent);

const invoke = (cmd, args) => T.core.invoke(cmd, args);

/** @returns {Promise<object|null>} */
export async function loadSettings() {
  if (!isDesktop) return null;
  return invoke('load_settings');
}

export async function saveSettings(settings) {
  if (!isDesktop) return false;
  return invoke('save_settings', { settings });
}

/** Fetch JSON from an allow-listed host via Rust (sidesteps CORS). Desktop only. */
export async function fetchJSON(url) {
  if (!isDesktop) throw new Error('Native fetch is only available in the desktop app');
  return invoke('fetch_json', { url });
}

export function onToggleListen(cb) {
  if (!isDesktop) return;
  T.event.listen('toggle-listen', () => cb());
}

/** Route target=_blank links to the system browser inside the desktop app. */
export function wireExternalLinks() {
  if (!isDesktop) return;
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href]');
    if (!a || !/^https?:/i.test(a.href)) return;
    if (a.target === '_blank' || a.origin !== location.origin) {
      e.preventDefault();
      invoke('open_external', { url: a.href }).catch(() => {});
    }
  });
}

if (isDesktop) document.documentElement.classList.add('is-desktop-app');
if (isDesktop && isMac) document.documentElement.classList.add('is-mac-app');

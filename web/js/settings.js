import { getApiKeys, setApiKeys, bindModalDialogDismiss, closeTopLayer } from './utils.js';

const FIELDS = {
  provider: ['#api-provider', 'gemini'],
  gemini: ['#gemini-key', ''],
  model: ['#gemini-model', 'gemini-3.5-flash'],
  openai: ['#openai-key', ''],
  openaiModel: ['#openai-model', ''],
  imageGen: ['#image-gen', 'enabled'],
  imageModel: ['#image-model', ''],
  unsplash: ['#unsplash-key', ''],
};

export class SettingsPanel {
  constructor() {
    this.dialog = document.getElementById('settings-dialog');
    if (!this.dialog) return;
    this.dialog.querySelectorAll('.settings__close').forEach(b => b.addEventListener('click', () => this.close()));
    this.dialog.querySelector('.settings__save')?.addEventListener('click', () => this.save());
    this.dialog.querySelector('#api-provider')?.addEventListener('change', () => this._syncProvider());
    this.dialog.querySelectorAll('.settings__toggle-vis').forEach(btn => btn.addEventListener('click', () => {
      const input = btn.parentElement.querySelector('input');
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.setAttribute('aria-pressed', String(show));
    }));
    bindModalDialogDismiss(this.dialog);
  }

  _syncProvider() {
    const p = this.dialog.querySelector('#api-provider').value;
    this.dialog.querySelector('#gemini-group').hidden = p !== 'gemini';
    this.dialog.querySelector('#openai-group').hidden = p !== 'openai';
  }

  open() {
    const keys = getApiKeys();
    for (const [k, [sel, def]] of Object.entries(FIELDS)) {
      const el = this.dialog.querySelector(sel);
      if (el) el.value = keys[k] ?? def;
    }
    this._syncProvider();
    this.dialog.showModal();
  }

  async save() {
    const next = { ...getApiKeys() };
    for (const [k, [sel, def]] of Object.entries(FIELDS)) {
      const el = this.dialog.querySelector(sel);
      if (el) next[k] = el.value.trim() || def;
    }
    await setApiKeys(next);
    window.dispatchEvent(new CustomEvent('settings-changed'));
    this.close();
  }

  close() { closeTopLayer(this.dialog); }

  hasRequiredKeys() {
    const k = getApiKeys();
    return (k.provider || 'gemini') === 'openai' ? !!k.openai : !!k.gemini;
  }
}

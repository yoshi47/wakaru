import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, loadApiKey, saveApiKey, saveSettings, settingsFrom } from '../src/settings';

const store = new Map<string, unknown>();
vi.stubGlobal('chrome', {
  storage: {
    local: {
      get: async (key: string) => (store.has(key) ? { [key]: store.get(key) } : {}),
      set: async (items: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(items)) store.set(k, v);
      },
      remove: async (key: string) => void store.delete(key),
    },
  },
});

beforeEach(() => store.clear());

describe('the cloud API keys', () => {
  it('are stored apart from the settings, which never carry them', async () => {
    await saveApiKey('gateway', 'gateway-secret');
    await saveApiKey('plamo-api', 'plamo-secret');
    await saveSettings({ ...DEFAULT_SETTINGS, engine: 'plamo-api' });
    expect(await loadApiKey('gateway')).toBe('gateway-secret');
    expect(await loadApiKey('plamo-api')).toBe('plamo-secret');
    const saved = JSON.stringify(store.get('settings'));
    expect(saved).not.toContain('gateway-secret');
    expect(saved).not.toContain('plamo-secret');
  });

  it('are removed when saved empty, one engine at a time', async () => {
    await saveApiKey('gateway', 'gateway-secret');
    await saveApiKey('plamo-api', 'plamo-secret');
    await saveApiKey('gateway', '');
    expect(await loadApiKey('gateway')).toBe('');
    expect(await loadApiKey('plamo-api')).toBe('plamo-secret');
  });
});

describe('settingsFrom', () => {
  it('starts in Japanese, with the microphone off', () => {
    const s = settingsFrom(undefined);
    expect(s.engine).toBe(DEFAULT_SETTINGS.engine);
    expect(s.langMode).toBe('ja');
    expect(s.mic).toBe(false);
  });

  it('turns the microphone on only when it was saved as true', () => {
    expect(settingsFrom({ mic: true }).mic).toBe(true);
    expect(settingsFrom({ mic: false }).mic).toBe(false);
    // An older settings object has no mic, or something else: do not start capturing.
    expect(settingsFrom({ mic: 'yes' as unknown as boolean }).mic).toBe(false);
  });

  it('keeps the valid fields it knows', () => {
    const s = settingsFrom({ engine: 'chrome', langMode: 'en', glossary: ['PLaMo'], mic: true });
    expect(s.engine).toBe('chrome');
    expect(s.langMode).toBe('en');
    expect(s.glossary).toEqual(['PLaMo']);
    expect(s.mic).toBe(true);
  });

  it('falls back for an unknown engine, language or glossary', () => {
    const s = settingsFrom({
      engine: 'other' as 'plamo',
      langMode: 'fr' as 'ja',
      glossary: ['ok', 1] as unknown as string[],
    });
    expect(s.engine).toBe(DEFAULT_SETTINGS.engine);
    expect(s.langMode).toBe('ja');
    expect(s.glossary).toEqual(DEFAULT_SETTINGS.glossary);
  });

  it('keeps the AI Gateway engine and its model', () => {
    const s = settingsFrom({ engine: 'gateway', gatewayModel: ' openai/gpt-x ' });
    expect(s.engine).toBe('gateway');
    expect(s.gatewayModel).toBe('openai/gpt-x');
  });

  it('keeps the PLaMo API engine and a model it offers, and nothing else', () => {
    const s = settingsFrom({ engine: 'plamo-api', plamoApiModel: 'plamo-3.0-translate' });
    expect(s.engine).toBe('plamo-api');
    expect(s.plamoApiModel).toBe('plamo-3.0-translate');
    expect(settingsFrom(undefined).plamoApiModel).toBe('plamo-3.0-translate-trial');
    expect(settingsFrom({ plamoApiModel: 'plamo-9' as 'plamo-3.0-translate' }).plamoApiModel).toBe(
      'plamo-3.0-translate-trial',
    );
  });

  it('falls back to the default model for an empty or missing one', () => {
    expect(settingsFrom(undefined).gatewayModel).toBe(DEFAULT_SETTINGS.gatewayModel);
    expect(settingsFrom({ gatewayModel: '  ' }).gatewayModel).toBe(DEFAULT_SETTINGS.gatewayModel);
    expect(settingsFrom({ gatewayModel: 3 as unknown as string }).gatewayModel).toBe(DEFAULT_SETTINGS.gatewayModel);
    expect(settingsFrom({ gatewayModel: 'openrouter/x-1.5:free' }).gatewayModel).toBe('openrouter/x-1.5:free');
    expect(settingsFrom({ gatewayModel: 'https://github.com/org/repo/pull/1' }).gatewayModel).toBe(
      DEFAULT_SETTINGS.gatewayModel,
    );
  });
});

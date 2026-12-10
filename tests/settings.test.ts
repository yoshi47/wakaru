import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, loadGatewayKey, saveGatewayKey, saveSettings, settingsFrom } from '../src/settings';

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

describe('the AI Gateway key', () => {
  it('is stored apart from the settings, which never carry it', async () => {
    await saveGatewayKey('secret-key');
    await saveSettings({ ...DEFAULT_SETTINGS, engine: 'gateway' });
    expect(await loadGatewayKey()).toBe('secret-key');
    expect(JSON.stringify(store.get('settings'))).not.toContain('secret-key');
  });

  it('is removed when saved empty', async () => {
    await saveGatewayKey('secret-key');
    await saveGatewayKey('');
    expect(store.has('gatewayApiKey')).toBe(false);
    expect(await loadGatewayKey()).toBe('');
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

import { DEFAULT_GLOSSARY } from './asr/glossary';
/** Cheap and quick, which a translation per utterance needs more than depth. */
export const DEFAULT_GATEWAY_MODEL = 'anthropic/claude-haiku-5.5';

export type Engine = 'plamo' | 'chrome' | 'gateway';
const ENGINES: readonly string[] = ['plamo', 'chrome', 'gateway'];

/** Which recognizers run. `ja` skips the English one, whose hallucinations cost a Japanese meeting. */
export type LangMode = 'auto' | 'ja' | 'en';

export type Settings = {
  engine: Engine;
  /** The AI Gateway model id (provider/model). The API key is stored apart: see loadGatewayKey. */
  gatewayModel: string;
  langMode: LangMode;
  /** Mix the microphone into the recognized audio. Off unless the user turns it on. */
  mic: boolean;
  /** Terms the ja recognizer is biased towards (see asr/glossary.ts). */
  glossary: string[];
  windowMs: number;
  enMinConfidence: number;
  /** Used when ja is empty and en has at most 3 words. */
  enShortMinConfidence: number;
  stallMs: number;
  /** Mix -60 dBFS noise into the recognized audio (Task 1-6). */
  noise: boolean;
  /** The silence that closes a paragraph just started (see Paragrapher). */
  paragraphMaxGapMs: number;
  /** The silence that closes a paragraph at paragraphMaxTokens. */
  paragraphMinGapMs: number;
  /** A paragraph is not extended past this many estimated tokens. */
  paragraphMaxTokens: number;
};

export const DEFAULT_SETTINGS: Settings = {
  engine: 'plamo',
  gatewayModel: DEFAULT_GATEWAY_MODEL,
  // The panel starts in Japanese on a new install (see loadSettings); the harness and unit uses
  // keep both recognizers.
  langMode: 'auto',
  mic: false,
  glossary: [...DEFAULT_GLOSSARY],
  windowMs: 800,
  enMinConfidence: 0.9,
  enShortMinConfidence: 0.6,
  stallMs: 1200,
  noise: true,
  paragraphMaxGapMs: 3000,
  paragraphMinGapMs: 1000,
  paragraphMaxTokens: 80,
};

const LANG_MODES: readonly string[] = ['auto', 'ja', 'en'];
const MODEL_ID = /^[\w.-]+\/[\w.:-]+$/;

/**
 * Only what the user chooses is kept: the engine and its AI Gateway model, the language mode, the
 * microphone choice and the glossary. Why not the tuning parameters: the panel no longer shows
 * them, so values stored by its earlier debug form would stick unseen, and tuned defaults would
 * never reach those users.
 * Saving replaces whatever an earlier version stored.
 *
 * A new install starts in Japanese (the panel's language). English and mixed meetings are one
 * setting away; DEFAULT_SETTINGS keeps auto for the harness, which exercises both recognizers.
 */
export function settingsFrom(saved: Partial<Settings> | undefined): Settings {
  const engine = saved?.engine;
  const langMode = saved?.langMode;
  const glossary = saved?.glossary;
  const savedModel = typeof saved?.gatewayModel === 'string' ? saved.gatewayModel.trim() : '';
  // provider/model only: the field was free text once, and a URL pasted there broke the request.
  const gatewayModel = MODEL_ID.test(savedModel) ? savedModel : '';
  return {
    ...DEFAULT_SETTINGS,
    engine: ENGINES.includes(engine ?? '') ? (engine as Engine) : DEFAULT_SETTINGS.engine,
    gatewayModel: gatewayModel || DEFAULT_SETTINGS.gatewayModel,
    langMode: LANG_MODES.includes(langMode ?? '') ? (langMode as LangMode) : 'ja',
    // Only an explicit true turns the microphone on: a settings object saved before this field
    // existed must not start capturing it.
    mic: saved?.mic === true,
    glossary:
      Array.isArray(glossary) && glossary.every((s) => typeof s === 'string')
        ? [...glossary]
        : [...DEFAULT_SETTINGS.glossary],
  };
}

export async function loadSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.local.get('settings');
  return settingsFrom(settings as Partial<Settings> | undefined);
}

export async function saveSettings(
  settings: Pick<Settings, 'engine' | 'gatewayModel' | 'langMode' | 'mic' | 'glossary'>,
): Promise<void> {
  await chrome.storage.local.set({
    settings: {
      engine: settings.engine,
      gatewayModel: settings.gatewayModel,
      langMode: settings.langMode,
      mic: settings.mic,
      glossary: settings.glossary,
    },
  });
}

/**
 * The AI Gateway API key, stored apart from the settings so that nothing that prints or copies the
 * settings carries it. Local only: storage.sync would copy it to every signed-in Chrome.
 */
export async function loadGatewayKey(): Promise<string> {
  const { gatewayApiKey } = await chrome.storage.local.get('gatewayApiKey');
  return typeof gatewayApiKey === 'string' ? gatewayApiKey : '';
}

export async function saveGatewayKey(key: string): Promise<void> {
  if (key) await chrome.storage.local.set({ gatewayApiKey: key });
  else await chrome.storage.local.remove('gatewayApiKey');
}

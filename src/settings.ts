import { DEFAULT_GLOSSARY } from './asr/glossary';
/** Cheap and quick, which a translation per utterance needs more than depth. */
export const DEFAULT_GATEWAY_MODEL = 'anthropic/claude-haiku-5.5';

/** The translation models of PLaMo API: the same model, free until 2027-01-31 as the trial. */
export const PLAMO_API_MODELS = [
  { id: 'plamo-3.0-translate-trial', label: 'PLaMo 3.0 Translate Trial（2027年1月31日まで無料）' },
  { id: 'plamo-3.0-translate', label: 'PLaMo 3.0 Translate（入力 60円・出力 250円）' },
] as const;
export type PlamoApiModel = (typeof PLAMO_API_MODELS)[number]['id'];
export const DEFAULT_PLAMO_API_MODEL: PlamoApiModel = 'plamo-3.0-translate-trial';
export const isPlamoApiModel = (id: string): id is PlamoApiModel => PLAMO_API_MODELS.some((m) => m.id === id);

export type Engine = 'plamo' | 'chrome' | 'gateway' | 'plamo-api';
const ENGINES: readonly string[] = ['plamo', 'chrome', 'gateway', 'plamo-api'];

/** The engines that call a service with the user's own API key. */
export type CloudEngine = 'gateway' | 'plamo-api';

/** Which recognizers run. `ja` skips the English one, whose hallucinations cost a Japanese meeting. */
export type LangMode = 'auto' | 'ja' | 'en';

export type Settings = {
  engine: Engine;
  /** The AI Gateway model id (provider/model). The API keys are stored apart: see loadApiKey. */
  gatewayModel: string;
  /** The PLaMo API translation model: the free trial or the paid one. */
  plamoApiModel: PlamoApiModel;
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
  plamoApiModel: DEFAULT_PLAMO_API_MODEL,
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
 * Only what the user chooses is kept: the engine and its cloud models, the language mode, the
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
  const plamoApiModel = saved?.plamoApiModel;
  return {
    ...DEFAULT_SETTINGS,
    engine: ENGINES.includes(engine ?? '') ? (engine as Engine) : DEFAULT_SETTINGS.engine,
    gatewayModel: gatewayModel || DEFAULT_SETTINGS.gatewayModel,
    plamoApiModel:
      typeof plamoApiModel === 'string' && isPlamoApiModel(plamoApiModel) ? plamoApiModel : DEFAULT_SETTINGS.plamoApiModel,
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
  settings: Pick<Settings, 'engine' | 'gatewayModel' | 'plamoApiModel' | 'langMode' | 'mic' | 'glossary'>,
): Promise<void> {
  await chrome.storage.local.set({
    settings: {
      engine: settings.engine,
      gatewayModel: settings.gatewayModel,
      plamoApiModel: settings.plamoApiModel,
      langMode: settings.langMode,
      mic: settings.mic,
      glossary: settings.glossary,
    },
  });
}

const KEY_STORAGE: Record<CloudEngine, string> = { gateway: 'gatewayApiKey', 'plamo-api': 'plamoApiKey' };

/**
 * A cloud engine's API key, stored apart from the settings so that nothing that prints or copies
 * the settings carries it. Local only: storage.sync would copy it to every signed-in Chrome.
 */
export async function loadApiKey(engine: CloudEngine): Promise<string> {
  const name = KEY_STORAGE[engine];
  const { [name]: key } = await chrome.storage.local.get(name);
  return typeof key === 'string' ? key : '';
}

export async function saveApiKey(engine: CloudEngine, key: string): Promise<void> {
  const name = KEY_STORAGE[engine];
  if (key) await chrome.storage.local.set({ [name]: key });
  else await chrome.storage.local.remove(name);
}

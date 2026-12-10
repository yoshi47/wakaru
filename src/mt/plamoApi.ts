import { DEFAULT_PLAMO_API_MODEL } from '../settings';
import type { Lang } from '../shared/lang';
import type { Direction, PrepareProgress, TranslatorBackend } from './backend';
import { errorDetail, requestJson, withinPrepare } from './cloud';
import { History } from './plamo/history';

export const PLAMO_API_URL = 'https://api.platform.preferredai.jp/v1';
const SERVICE = 'PLaMo API';
const TRIAL = 'plamo-3.0-translate-trial';

/**
 * Tells the model what the text is: it may lack punctuation, and a meeting's words. The model
 * takes it as context for the whole request, not as text to translate.
 */
const CONTEXT = 'オンライン会議の発言を音声認識で書き起こしたものです。句読点の抜けや誤認識を含むことがあります。';

const WIDE = /[　-鿿＀-￯]/;

/**
 * The glossary as terms kept as they are: names written in Latin letters read the same in both
 * languages. Why not the Japanese terms too: the glossary is for the recognizer, with no
 * translations, and mapping 見積もり to itself would leave it untranslated in English.
 */
function glossaryArg(terms: readonly string[]): { glossary?: { source: string; target: string }[] } {
  const kept = [...new Set(terms.map((t) => t.trim()))].filter((t) => t && !WIDE.test(t) && !t.includes('<|'));
  return kept.length ? { glossary: kept.map((t) => ({ source: t, target: t })) } : {};
}

/** The API rejects text with what looks like a PLaMo special token: a zero-width space after `<`. */
const escape = (text: string) => text.replaceAll('<|', '<​|');

export type PlamoApiOptions = {
  apiKey: string;
  model: string;
  /** Read at each request: the glossary can change between sessions without a new backend. */
  glossary?: () => readonly string[];
  fetch?: typeof fetch;
};

function plamoError(status: number, body: string, model: string | null): Error {
  if (status === 401 || status === 403) return new Error('PLaMo API の API キーが無効です');
  if (status === 402) return new Error('PLaMo API の利用枠が不足しています');
  if (status === 404 && model === TRIAL) {
    // The trial is offered until 2027-01-31 only.
    return new Error('お試し版のモデルが見つかりません。提供が終わっていれば、モデルを有料版に切り替えてください');
  }
  if (status === 404 && model) return new Error(`モデル「${model}」が見つかりません`);
  if (status === 429) return new Error('PLaMo API へのリクエストが多すぎます');
  const detail = errorDetail(body);
  return new Error(`PLaMo API エラー（${status}）${detail ? `: ${detail}` : ''}`);
}

/**
 * PFN's PLaMo API, with its translation model. Unlike a chat model it takes no instructions: the
 * direction goes in `chat_template_kwargs`, and a `system` message is refused.
 */
export class PlamoApiBackend implements TranslatorBackend {
  readonly id = 'plamo-api';
  readonly fast = true;
  readonly timeoutMs = 15_000;
  readonly model: string;
  readonly #apiKey: string;
  readonly #fetch: typeof fetch;
  readonly #glossary: () => readonly string[];
  readonly #history = new History();
  #ready = false;
  #disposed = false;

  constructor(opts: PlamoApiOptions) {
    this.#apiKey = opts.apiKey.trim();
    this.model = opts.model.trim() || DEFAULT_PLAMO_API_MODEL;
    this.#glossary = opts.glossary ?? (() => []);
    this.#fetch = opts.fetch ?? fetch.bind(globalThis);
  }

  get ready(): boolean {
    return this.#ready;
  }

  /**
   * Checks the key, so that a wrong one fails at 準備 rather than on every utterance. Why not the
   * model against GET /models too: whether that list includes the translation models is not
   * documented, and the select offers only the two that exist.
   */
  async prepare(_onProgress?: (p: PrepareProgress) => void, _directions?: readonly Direction[]): Promise<void> {
    if (!this.#apiKey) throw new Error('API キーが設定されていません');
    // No model in the messages: this request does not name one.
    await withinPrepare(SERVICE, this.timeoutMs, (signal) => this.#request('GET', '/models', undefined, signal, null));
    if (!this.#disposed) this.#ready = true;
  }

  async translate(text: string, from: Lang, to: Lang, signal: AbortSignal, opts: { key: number }): Promise<string> {
    if (!this.#ready) throw new Error('PLaMo API が準備されていません');
    // The direction is the whole request's: earlier pairs of the other direction cannot be sent.
    const history = this.#history.pairsExcept(opts.key).filter((p) => p.from === from && p.to === to);
    const res = (await this.#request(
      'POST',
      '/chat/completions',
      {
        model: this.model,
        messages: [
          ...history.flatMap((p) => [
            { role: 'user', content: escape(p.text) },
            { role: 'assistant', content: escape(p.translation) },
          ]),
          { role: 'user', content: escape(text) },
        ],
        chat_template_kwargs: { source_lang: from, target_lang: to, context: CONTEXT, ...glossaryArg(this.#glossary()) },
        temperature: 0,
        stream: false,
      },
      signal,
    )) as { choices?: { message?: { content?: unknown } }[] };
    const content = res.choices?.[0]?.message?.content;
    const translation = typeof content === 'string' ? content.trim() : '';
    if (!translation) throw new Error('PLaMo API から訳文が返りませんでした');
    this.#history.add({ text, translation, from, to }, opts.key);
    return translation;
  }

  clearContext(): void {
    this.#history.clear();
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    this.#ready = false;
    this.#history.clear();
  }

  #request(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    signal?: AbortSignal,
    model: string | null = this.model,
  ): Promise<unknown> {
    return requestJson({
      fetch: this.#fetch,
      url: `${PLAMO_API_URL}${path}`,
      apiKey: this.#apiKey,
      method,
      body,
      ...(signal ? { signal } : {}),
      service: SERVICE,
      error: (status, text) => plamoError(status, text, model),
    });
  }
}

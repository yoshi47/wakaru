import { describe, expect, it } from 'vitest';
import { PLAMO_API_URL, PlamoApiBackend } from '../src/mt/plamoApi';

type Call = { url: string; init: RequestInit };
type Body = {
  model: string;
  messages: { role: string; content: string }[];
  chat_template_kwargs: { source_lang: string; target_lang: string; context?: string };
  temperature: number;
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const completion = (content: string) => json({ choices: [{ message: { content } }] });

/** A fetch that answers GET /models with `models` and each chat completion with `chat`. */
function stub(chat: (body: Body) => Response, models: () => Response = () => json({ data: [] })) {
  const calls: Call[] = [];
  const fetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    return url.endsWith('/chat/completions') ? chat(JSON.parse(init.body as string) as Body) : models();
  }) as typeof globalThis.fetch;
  const lastBody = () => JSON.parse(calls.at(-1)!.init.body as string) as Body;
  return { calls, fetch, lastBody };
}

const signal = () => new AbortController().signal;

async function prepared(fetch: typeof globalThis.fetch, model = 'plamo-3.0-translate-trial') {
  const b = new PlamoApiBackend({ apiKey: ' plamo-key ', model, fetch });
  await b.prepare();
  return b;
}

describe('PlamoApiBackend.prepare', () => {
  it('checks the key against the model list', async () => {
    const { calls, fetch } = stub(() => completion('x'));
    const b = await prepared(fetch);
    expect(b.ready).toBe(true);
    expect(calls.map((c) => c.url)).toEqual([`${PLAMO_API_URL}/models`]);
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer plamo-key');
  });

  it('fails without a key, before any request', async () => {
    const { calls, fetch } = stub(() => completion('x'));
    await expect(new PlamoApiBackend({ apiKey: '', model: '', fetch }).prepare()).rejects.toThrow('API キーが設定されていません');
    expect(calls).toHaveLength(0);
  });

  it('says the key is wrong on a 401', async () => {
    const { fetch } = stub(
      () => completion('x'),
      () => json({ message: 'Unauthorized' }, 401),
    );
    const b = new PlamoApiBackend({ apiKey: 'bad', model: 'plamo-3.0-translate-trial', fetch });
    await expect(b.prepare()).rejects.toThrow('PLaMo API の API キーが無効です');
    expect(b.ready).toBe(false);
  });
});

describe('PlamoApiBackend.translate', () => {
  it('sends the direction as template arguments, with no system message', async () => {
    const { fetch, lastBody } = stub(() => completion(' Hello. '));
    const b = await prepared(fetch);
    expect(await b.translate('こんにちは', 'ja', 'en', signal(), { key: 1 })).toBe('Hello.');
    const body = lastBody();
    expect(body.model).toBe('plamo-3.0-translate-trial');
    expect(body.messages).toEqual([{ role: 'user', content: 'こんにちは' }]);
    expect(body.chat_template_kwargs).toMatchObject({ source_lang: 'ja', target_lang: 'en' });
    expect(body.temperature).toBe(0);
  });

  it('sends earlier pairs of the same direction only, without the earlier version of this paragraph', async () => {
    let n = 0;
    const { fetch, lastBody } = stub(() => completion(`T${++n}`));
    const b = await prepared(fetch);
    await b.translate('一つ目', 'ja', 'en', signal(), { key: 1 });
    await b.translate('Second', 'en', 'ja', signal(), { key: 2 });
    await b.translate('三つ目', 'ja', 'en', signal(), { key: 3 });
    await b.translate('三つ目、続き', 'ja', 'en', signal(), { key: 3 });
    expect(lastBody().messages).toEqual([
      { role: 'user', content: '一つ目' },
      { role: 'assistant', content: 'T1' },
      { role: 'user', content: '三つ目、続き' },
    ]);
  });

  it('keeps text that looks like a PLaMo token from being refused, in the context too', async () => {
    const { fetch, lastBody } = stub(() => completion('b <|plamo:msg|>'));
    const b = await prepared(fetch);
    await b.translate('a <|plamo:tag|> b', 'en', 'ja', signal(), { key: 1 });
    await b.translate('next', 'en', 'ja', signal(), { key: 2 });
    const body = lastBody();
    expect(body.messages).toHaveLength(3);
    for (const m of body.messages) expect(m.content).not.toContain('<|plamo:');
  });

  it('says what the text is, and keeps names in Latin letters as they are', async () => {
    const { fetch, lastBody } = stub(() => completion('ok'));
    const b = new PlamoApiBackend({
      apiKey: 'k',
      model: 'plamo-3.0-translate-trial',
      glossary: () => ['wakaru', '見積もり', ' wakaru '],
      fetch,
    });
    await b.prepare();
    await b.translate('wakaru の見積もり', 'ja', 'en', signal(), { key: 1 });
    const body = lastBody() as Body & { chat_template_kwargs: { glossary?: unknown } };
    expect(body.messages.every((m) => m.role !== 'system')).toBe(true);
    expect(body.chat_template_kwargs.context).toContain('音声認識');
    // 見積もり has no translation to give: mapping it to itself would keep it in Japanese.
    expect(body.chat_template_kwargs.glossary).toEqual([{ source: 'wakaru', target: 'wakaru' }]);
  });

  it('says the trial may have ended when its model is gone', async () => {
    const { fetch } = stub(() => json({ message: 'not found' }, 404));
    const b = await prepared(fetch);
    await expect(b.translate('一', 'ja', 'en', signal(), { key: 1 })).rejects.toThrow('有料版に切り替えて');
  });

  it('shows the body when the error has no message field', async () => {
    const { fetch } = stub(() => json({ detail: 'bad request' }, 422));
    const b = await prepared(fetch);
    await expect(b.translate('一', 'ja', 'en', signal(), { key: 1 })).rejects.toThrow('bad request');
  });

  it('keeps a failed translation out of the context', async () => {
    let fail = true;
    const { fetch, lastBody } = stub(() => (fail ? json({ message: 'boom' }, 500) : completion('ok')));
    const b = await prepared(fetch);
    await expect(b.translate('失敗', 'ja', 'en', signal(), { key: 1 })).rejects.toThrow('PLaMo API エラー（500）: boom');
    fail = false;
    await b.translate('次', 'ja', 'en', signal(), { key: 2 });
    expect(lastBody().messages).toHaveLength(1);
  });

  it('refuses after dispose', async () => {
    const { fetch } = stub(() => completion('ok'));
    const b = await prepared(fetch);
    await b.dispose();
    await expect(b.translate('一', 'ja', 'en', signal(), { key: 1 })).rejects.toThrow('準備されていません');
  });
});

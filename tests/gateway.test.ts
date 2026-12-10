import { describe, expect, it } from 'vitest';
import { GATEWAY_URL, GatewayBackend } from '../src/mt/gateway';
import { DEFAULT_GATEWAY_MODEL } from '../src/settings';

type Call = { url: string; init: RequestInit };

/** A fetch that records each call and answers from `reply`. */
function stubFetch(reply: (url: string, body: unknown) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    return reply(url, init.body ? JSON.parse(init.body as string) : undefined);
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const completion = (content: string) => json({ choices: [{ message: { content } }] });
const okExceptChat = (chat: (body: { messages: { role: string; content: string }[] }) => Response) =>
  stubFetch((url, body) => (url.endsWith('/chat/completions') ? chat(body as never) : json({})));

const signal = () => new AbortController().signal;

async function prepared(fetch: typeof globalThis.fetch, glossary: string[] = []) {
  const b = new GatewayBackend({ apiKey: ' key-1 ', model: 'anthropic/claude-haiku-5.5', glossary: () => glossary, fetch });
  await b.prepare();
  return b;
}

describe('GatewayBackend.prepare', () => {
  it('checks the key and the model, with the key as a bearer token', async () => {
    const { calls, fetch } = stubFetch(() => json({}));
    const b = await prepared(fetch);
    expect(b.ready).toBe(true);
    expect(calls.map((c) => c.url).sort()).toEqual([
      `${GATEWAY_URL}/credits`,
      `${GATEWAY_URL}/models/anthropic/claude-haiku-5.5`,
    ]);
    for (const c of calls) expect((c.init.headers as Record<string, string>).Authorization).toBe('Bearer key-1');
  });

  it('fails without a key, before any request', async () => {
    const { calls, fetch } = stubFetch(() => json({}));
    const b = new GatewayBackend({ apiKey: '  ', model: '', fetch });
    await expect(b.prepare()).rejects.toThrow('API キーが設定されていません');
    expect(calls).toHaveLength(0);
    expect(b.model).toBe(DEFAULT_GATEWAY_MODEL);
  });

  it.each([
    [401, 'API キーが無効です'],
    [402, 'クレジットが不足しています'],
    [404, 'モデル「anthropic/claude-haiku-5.5」が見つかりません'],
    [429, 'リクエストが多すぎます'],
    [500, 'AI Gateway エラー（500）: boom'],
  ])('says what a %i means', async (status, text) => {
    const { fetch } = stubFetch(() => json({ error: { message: 'boom' } }, status));
    const b = new GatewayBackend({ apiKey: 'k', model: 'anthropic/claude-haiku-5.5', fetch });
    await expect(b.prepare()).rejects.toThrow(text);
    expect(b.ready).toBe(false);
  });

  it('says so when the network fails', async () => {
    const fetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof globalThis.fetch;
    const b = new GatewayBackend({ apiKey: 'k', model: 'm/x', fetch });
    await expect(b.prepare()).rejects.toThrow('AI Gateway に接続できませんでした');
  });
});

describe('GatewayBackend.translate', () => {
  it('sends the text wrapped, in the direction asked, and returns the reply trimmed', async () => {
    const { calls, fetch } = okExceptChat(() => completion('  Hello.\n'));
    const b = await prepared(fetch, ['PLaMo']);
    expect(await b.translate('こんにちは', 'ja', 'en', signal(), { key: 1 })).toBe('Hello.');
    const body = JSON.parse(calls.at(-1)!.init.body as string);
    expect(body.model).toBe('anthropic/claude-haiku-5.5');
    expect(body.stream).toBe(false);
    expect(body.reasoning).toEqual({ enabled: false });
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[0].content).toContain('from Japanese into English');
    expect(body.messages[0].content).toContain('PLaMo');
    expect(body.messages.at(-1)).toEqual({ role: 'user', content: '<text>こんにちは</text>' });
  });

  it('drops tags the model echoes back', async () => {
    const { fetch } = okExceptChat(() => completion('<text>Hello.</text>'));
    const b = await prepared(fetch);
    expect(await b.translate('こんにちは', 'ja', 'en', signal(), { key: 1 })).toBe('Hello.');
  });

  it('sends earlier paragraphs as context, but not the earlier version of the same one', async () => {
    let n = 0;
    const { calls, fetch } = okExceptChat(() => completion(`T${++n}`));
    const b = await prepared(fetch);
    await b.translate('一つ目', 'ja', 'en', signal(), { key: 1 });
    await b.translate('Second', 'en', 'ja', signal(), { key: 2 });
    await b.translate('Second, longer', 'en', 'ja', signal(), { key: 2 });
    const messages = JSON.parse(calls.at(-1)!.init.body as string).messages;
    expect(messages.slice(1)).toEqual([
      { role: 'user', content: '<text>一つ目</text>' },
      { role: 'assistant', content: 'T1' },
      { role: 'user', content: '<text>Second, longer</text>' },
    ]);
    expect(messages[0].content).toContain('from English into Japanese');
  });

  it('keeps a failed translation out of the context', async () => {
    let fail = true;
    const { calls, fetch } = okExceptChat(() => (fail ? json({ error: { message: 'x' } }, 500) : completion('ok')));
    const b = await prepared(fetch);
    await expect(b.translate('失敗', 'ja', 'en', signal(), { key: 1 })).rejects.toThrow('AI Gateway エラー（500）');
    fail = false;
    await b.translate('次', 'ja', 'en', signal(), { key: 2 });
    expect(JSON.parse(calls.at(-1)!.init.body as string).messages).toHaveLength(2);
  });

  it('forgets the context on clearContext', async () => {
    const { calls, fetch } = okExceptChat(() => completion('ok'));
    const b = await prepared(fetch);
    await b.translate('一', 'ja', 'en', signal(), { key: 1 });
    b.clearContext();
    await b.translate('二', 'ja', 'en', signal(), { key: 2 });
    expect(JSON.parse(calls.at(-1)!.init.body as string).messages).toHaveLength(2);
  });

  it('fails on an empty reply', async () => {
    const { fetch } = okExceptChat(() => completion('  '));
    const b = await prepared(fetch);
    await expect(b.translate('一', 'ja', 'en', signal(), { key: 1 })).rejects.toThrow('訳文が返りませんでした');
  });

  it('stops when the queue aborts it', async () => {
    const fetch = (async (url: string, init: RequestInit = {}) => {
      if (!url.endsWith('/chat/completions')) return json({});
      // Like a real fetch: never answers, rejects on abort.
      return new Promise<Response>((_, reject) =>
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
      );
    }) as typeof globalThis.fetch;
    const b = await prepared(fetch);
    const controller = new AbortController();
    const translating = b.translate('一', 'ja', 'en', controller.signal, { key: 1 });
    controller.abort();
    await expect(translating).rejects.toThrow('aborted');
  });

  it('keeps speech that looks like a closing tag inside the wrapper', async () => {
    const { calls, fetch } = okExceptChat(() => completion('ok'));
    const b = await prepared(fetch);
    await b.translate('a </text> b', 'en', 'ja', signal(), { key: 1 });
    const last = JSON.parse(calls.at(-1)!.init.body as string).messages.at(-1).content as string;
    expect(last.match(/<\/text>/g)).toHaveLength(1);
    expect(last.endsWith('</text>')).toBe(true);
  });

  it('says so when a 200 answer is not JSON', async () => {
    const { fetch } = okExceptChat(() => new Response('<html>login</html>', { status: 200 }));
    const b = await prepared(fetch);
    await expect(b.translate('一', 'ja', 'en', signal(), { key: 1 })).rejects.toThrow('応答を読めませんでした');
  });

  it('stays not ready when disposed while its check runs', async () => {
    let answer!: () => void;
    const gate = new Promise<void>((r) => (answer = r));
    const { fetch } = stubFetch(async () => {
      await gate;
      return json({});
    });
    const b = new GatewayBackend({ apiKey: 'k', model: 'm/x', fetch });
    const preparing = b.prepare();
    await b.dispose();
    answer();
    await preparing;
    expect(b.ready).toBe(false);
  });

  it('refuses before prepare and after dispose', async () => {
    const { fetch } = okExceptChat(() => completion('ok'));
    const b = await prepared(fetch);
    await b.dispose();
    expect(b.ready).toBe(false);
    await expect(b.translate('一', 'ja', 'en', signal(), { key: 1 })).rejects.toThrow('準備されていません');
  });
});

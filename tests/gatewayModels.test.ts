import { describe, expect, it } from 'vitest';
import { chatModels, fetchChatModels, modelGroups, modelLabel, RECOMMENDED_MODELS } from '../src/mt/gatewayModels';

const entry = (id: string, type = 'language', input = '0.0000001', output = '0.0000005') => ({
  id,
  name: id.split('/')[1]!.toUpperCase(),
  owned_by: id.split('/')[0],
  type,
  pricing: { input, output },
});

const catalog = {
  data: [
    entry('openai/b'),
    entry('google/gemini-3.1-flash-lite', 'language', '0.00000025', '0.0000015'),
    entry('openai/a'),
    entry('google/veo', 'video'),
    entry('anthropic/claude-haiku-5.5'),
  ],
};

describe('chatModels', () => {
  it('keeps the chat models only, by provider then name, with prices per million tokens', () => {
    const models = chatModels(catalog);
    expect(models.map((m) => m.id)).toEqual([
      'anthropic/claude-haiku-5.5',
      'google/gemini-3.1-flash-lite',
      'openai/a',
      'openai/b',
    ]);
    expect(models[1]).toMatchObject({ input: 0.25, output: 1.5 });
  });

  it('skips ids it cannot use, and shows no price when there is none', () => {
    const models = chatModels({
      data: [{ id: 3, type: 'language' }, { id: 'noslash', type: 'language' }, { id: 'x/free', type: 'language' }],
    });
    expect(models.map((m) => m.id)).toEqual(['x/free']);
    expect(modelLabel(models[0]!)).toBe('x/free');
  });

  it('gives nothing for a body it does not know', () => {
    expect(chatModels(null)).toEqual([]);
    expect(chatModels({ data: 'x' })).toEqual([]);
  });
});

describe('fetchChatModels', () => {
  it('reads the public catalog, without a key', async () => {
    let seen: RequestInit | undefined;
    const fetch = (async (_url: string, init?: RequestInit) => {
      seen = init;
      return new Response(JSON.stringify(catalog));
    }) as typeof globalThis.fetch;
    expect(await fetchChatModels(fetch)).toHaveLength(4);
    expect(seen?.headers).toBeUndefined();
  });

  it('fails on an error status', async () => {
    const fetch = (async () => new Response('', { status: 503 })) as typeof globalThis.fetch;
    await expect(fetchChatModels(fetch)).rejects.toThrow('503');
  });
});

describe('modelGroups', () => {
  it('puts the recommended in the catalog first, then every model by provider', () => {
    const groups = modelGroups(chatModels(catalog), 'openai/a');
    // The recommended are not repeated under their provider: anthropic and google have none left.
    expect(groups.map((g) => g.label)).toEqual(['おすすめ', 'openai']);
    // gemini-3.5-flash is recommended but not in this catalog.
    expect(groups[0]!.models.map((m) => m.id)).toEqual(['anthropic/claude-haiku-5.5', 'google/gemini-3.1-flash-lite']);
  });

  it('keeps a recommended model the catalog no longer has, when it is the one in use', () => {
    const groups = modelGroups(chatModels(catalog), 'google/gemini-3.5-flash');
    expect(groups[0]).toMatchObject({ label: '選択中', models: [{ id: 'google/gemini-3.5-flash' }] });
  });

  it('offers the recommended alone without the catalog', () => {
    const groups = modelGroups([], RECOMMENDED_MODELS[0]!.id);
    expect(groups).toEqual([{ label: 'おすすめ', models: [...RECOMMENDED_MODELS] }]);
  });

  it('keeps a saved model the catalog no longer has', () => {
    const groups = modelGroups(chatModels(catalog), 'mistral/gone');
    expect(groups[0]).toMatchObject({ label: '選択中', models: [{ id: 'mistral/gone' }] });
  });
});

describe('modelLabel', () => {
  it('shows the prices when known', () => {
    expect(modelLabel(RECOMMENDED_MODELS[0]!)).toBe('Claude Haiku 5.5（入力 $0.1・出力 $0.5）');
    expect(modelLabel({ id: 'x/y', name: 'Y', owner: 'x', input: null, output: null })).toBe('Y');
  });
});

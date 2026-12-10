import { GATEWAY_URL } from './gateway';

/** A model the select offers. Prices are USD per million tokens, null when the catalog gives none. */
export type GatewayModel = { id: string; name: string; owner: string; input: number | null; output: number | null };

/** Shown first: quick and cheap, which a translation per utterance needs more than depth. */
export const RECOMMENDED_MODELS: readonly GatewayModel[] = [
  { id: 'anthropic/claude-haiku-5.5', name: 'Claude Haiku 5.5', owner: 'anthropic', input: 0.1, output: 0.5 },
  { id: 'google/gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash Lite', owner: 'google', input: 0.25, output: 1.5 },
  { id: 'google/gemini-3.5-flash', name: 'Gemini 3.5 Flash', owner: 'google', input: 1.5, output: 9 },
];

type CatalogEntry = { id?: unknown; name?: unknown; owned_by?: unknown; type?: unknown; pricing?: { input?: unknown; output?: unknown } };

const perMillion = (v: unknown): number | null => {
  const n = typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.round(n * 1e6 * 1000) / 1000 : null;
};

/** The chat models of the catalog (GET /v1/models), by provider and then name. */
export function chatModels(catalog: unknown): GatewayModel[] {
  const data = (catalog as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return [];
  return (data as CatalogEntry[])
    .filter((m) => m.type === 'language' && typeof m.id === 'string' && m.id.includes('/'))
    .map((m) => {
      const id = m.id as string;
      return {
        id,
        name: typeof m.name === 'string' && m.name ? m.name : id,
        owner: typeof m.owned_by === 'string' && m.owned_by ? m.owned_by : id.split('/')[0]!,
        input: perMillion(m.pricing?.input),
        output: perMillion(m.pricing?.output),
      };
    })
    .sort((a, b) => a.owner.localeCompare(b.owner) || a.name.localeCompare(b.name));
}

/** The catalog needs no key: the list can show before one is entered. */
export async function fetchChatModels(fetcher: typeof fetch = fetch.bind(globalThis)): Promise<GatewayModel[]> {
  const res = await fetcher(`${GATEWAY_URL}/models`);
  if (!res.ok) throw new Error(`モデル一覧を取得できませんでした（${res.status}）`);
  return chatModels(await res.json());
}

export type ModelGroup = { label: string; models: GatewayModel[] };

/**
 * The select's groups: the recommended first, then every chat model by provider. Without the
 * catalog (offline), the recommended only. The saved model stays choosable even if the catalog no
 * longer has it: the select would otherwise show another model than the one in use.
 */
export function modelGroups(all: readonly GatewayModel[], current: string): ModelGroup[] {
  const byId = new Map(all.map((m) => [m.id, m]));
  const recommended = all.length ? RECOMMENDED_MODELS.flatMap((r) => byId.get(r.id) ?? []) : [...RECOMMENDED_MODELS];
  const groups: ModelGroup[] = [{ label: 'おすすめ', models: recommended }];
  const owners = new Map<string, GatewayModel[]>();
  // Not again under their provider: a screen reader would count them twice.
  const shown = new Set(recommended.map((m) => m.id));
  for (const m of all) if (!shown.has(m.id)) owners.set(m.owner, [...(owners.get(m.owner) ?? []), m]);
  for (const [owner, models] of owners) groups.push({ label: owner, models });
  if (!recommended.some((m) => m.id === current) && !byId.has(current)) {
    groups.unshift({ label: '選択中', models: [{ id: current, name: current, owner: '', input: null, output: null }] });
  }
  return groups.filter((g) => g.models.length);
}

/** "Claude Haiku 5.5（入力 $0.1・出力 $0.5）": per million tokens, as #gateway-note says. */
export function modelLabel(m: GatewayModel): string {
  return m.input === null || m.output === null ? m.name : `${m.name}（入力 $${m.input}・出力 $${m.output}）`;
}

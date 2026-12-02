import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isSameTarget, loadTarget, onTargetChange, saveTarget, targetAlive, type Target } from '../src/shared/target';

type Change = { oldValue?: unknown; newValue?: unknown };
type Listener = (changes: Record<string, Change>, area: string) => void;

const store = new Map<string, unknown>();
const listeners: Listener[] = [];

const notify = (changes: Record<string, Change>): void => {
  for (const listener of listeners) listener(changes, 'session');
};

const session = {
  get: vi.fn(async (key: string) => (store.has(key) ? { [key]: store.get(key) } : {})),
  set: vi.fn(async (items: Record<string, unknown>) => {
    const changes: Record<string, Change> = {};
    for (const [key, value] of Object.entries(items)) {
      changes[key] = { oldValue: store.get(key), newValue: value };
      store.set(key, value);
    }
    notify(changes);
  }),
};

vi.stubGlobal('chrome', {
  storage: {
    session,
    onChanged: { addListener: (listener: Listener) => listeners.push(listener) },
  },
  tabs: {
    get: vi.fn(async (tabId: number) => {
      if (tabId === 1) return { id: 1, windowId: 10 };
      throw new Error('No tab with id');
    }),
  },
});

const target = (tabId: number, windowId: number, title = `tab ${tabId}`): Target => ({
  tabId,
  windowId,
  title,
});

beforeEach(() => {
  store.clear();
  listeners.length = 0;
});

describe('target storage', () => {
  it('keeps each window apart', async () => {
    const a = target(1, 10, 'A');
    const b = target(2, 20, 'B');
    await saveTarget(a);
    await saveTarget(b);
    expect(await loadTarget(10)).toEqual(a);
    expect(await loadTarget(20)).toEqual(b);
    expect(await loadTarget(30)).toBeNull();
  });

  it('tells the closed target apart from a later one', () => {
    expect(isSameTarget(target(1, 10), target(1, 10))).toBe(true);
    expect(isSameTarget(target(1, 10, 'renamed'), target(1, 10))).toBe(true);
    expect(isSameTarget(target(2, 10), target(1, 10))).toBe(false);
    expect(isSameTarget(target(1, 20), target(1, 10))).toBe(false);
    expect(isSameTarget(null, target(1, 10))).toBe(false);
    expect(isSameTarget(target(1, 10), null)).toBe(false);
  });

  it('reports a tab that is gone or moved', async () => {
    expect(await targetAlive(target(1, 10))).toBe(true);
    expect(await targetAlive(target(1, 20))).toBe(false);
    expect(await targetAlive(target(2, 10))).toBe(false);
  });

  it('listens to its own window only', async () => {
    const seen: (Target | null)[] = [];
    onTargetChange(10, (t) => seen.push(t));
    await saveTarget(target(1, 10, 'A'));
    await saveTarget(target(2, 20, 'B'));
    expect(seen).toEqual([target(1, 10, 'A')]);
  });
});

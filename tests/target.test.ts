import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isSameTarget,
  loadActiveTab,
  loadTarget,
  onActiveTabChange,
  onTargetChange,
  saveTarget,
  siteOf,
  targetAlive,
  targetLabel,
  targetName,
  type Target,
} from '../src/shared/target';

type Change = { oldValue?: unknown; newValue?: unknown };
type Listener = (changes: Record<string, Change>, area: string) => void;
type Activated = (info: { tabId: number; windowId: number }) => void;

const store = new Map<string, unknown>();
const listeners: Listener[] = [];
const activatedListeners: Activated[] = [];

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

/** The active-tab read must name the window and ask for the active tab only. */
const query = vi.fn(async ({ active, windowId }: { active?: boolean; windowId?: number }) => {
  if (!active) throw new Error('loadActiveTab must ask for the active tab');
  return windowId === 10 ? [{ id: 7, windowId: 10 }] : [];
});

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
    query,
    onActivated: { addListener: (listener: Activated) => activatedListeners.push(listener) },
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
  activatedListeners.length = 0;
  query.mockClear();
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

describe('active tab', () => {
  it('reads the tab the window shows', async () => {
    expect(await loadActiveTab(10)).toBe(7);
    expect(await loadActiveTab(20)).toBeNull();
    expect(query).toHaveBeenCalledWith({ active: true, windowId: 10 });
  });

  it('has no active tab when the window cannot be read', async () => {
    query.mockRejectedValueOnce(new Error('No window with id'));
    expect(await loadActiveTab(10)).toBeNull();
  });

  it('reports switches in its own window only', () => {
    const seen: number[] = [];
    onActiveTabChange(10, (tabId) => seen.push(tabId));
    for (const listener of activatedListeners) {
      listener({ tabId: 7, windowId: 10 });
      listener({ tabId: 8, windowId: 20 });
    }
    expect(seen).toEqual([7]);
  });
});

describe('naming the target', () => {
  it('uses the title, then the site, then the meeting tab', () => {
    const titled = target(1, 10, 'Weekly sync');
    expect(targetLabel(titled)).toBe('Weekly sync');
    expect(targetName(titled)).toBe('「Weekly sync」');
    expect(targetLabel({ tabId: 1, windowId: 10, title: '', site: 'meet.google.com' })).toBe(
      'meet.google.com のタブ',
    );
    expect(targetName({ tabId: 1, windowId: 10, title: '', site: 'meet.google.com' })).toBe(
      'meet.google.com のタブ',
    );
    expect(targetLabel({ tabId: 1, windowId: 10, title: '' })).toBe('会議のタブ');
    expect(targetName({ tabId: 1, windowId: 10, title: '' })).toBe('会議のタブ');
  });

  it('takes the host from an http(s) URL only', () => {
    expect(siteOf('https://meet.google.com/abc-defg-hij')).toBe('meet.google.com');
    expect(siteOf('http://127.0.0.1:5173/room')).toBe('127.0.0.1');
    expect(siteOf('chrome://newtab/')).toBeUndefined();
    expect(siteOf('file:///tmp/meeting.html')).toBeUndefined();
    expect(siteOf('not a url')).toBeUndefined();
    expect(siteOf(undefined)).toBeUndefined();
  });
});

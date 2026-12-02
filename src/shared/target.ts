/** The tab whose audio is captured: the one the user clicked the action icon on. */
export type Target = { tabId: number; title: string; windowId: number };

/** Each window's panel has its own target: a click in one window must not clear another's. */
const targetKey = (windowId: number) => `target:${windowId}`;

export async function loadTarget(windowId: number): Promise<Target | null> {
  const key = targetKey(windowId);
  const { [key]: target } = await chrome.storage.session.get(key);
  return (target as Target | undefined) ?? null;
}

export async function saveTarget(target: Target): Promise<void> {
  await chrome.storage.session.set({ [targetKey(target.windowId)]: target });
}

/** Whether both describe the same tab in the same window. */
export function isSameTarget(a: Target | null, b: Target | null): boolean {
  return !!a && !!b && a.tabId === b.tabId && a.windowId === b.windowId;
}

/** Whether the tab is still there, and still in `windowId`. */
export async function targetAlive(target: Target): Promise<boolean> {
  try {
    const tab = await chrome.tabs.get(target.tabId);
    return tab.windowId === target.windowId;
  } catch {
    return false;
  }
}

export function onTargetChange(windowId: number, listener: (target: Target | null) => void): void {
  const key = targetKey(windowId);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && key in changes) {
      listener((changes[key]?.newValue as Target | undefined) ?? null);
    }
  });
}

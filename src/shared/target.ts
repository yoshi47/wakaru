/** The tab whose audio is captured: the one the user clicked the action icon on. */
export type Target = {
  tabId: number;
  title: string;
  windowId: number;
  /** The host of its URL, kept for a title that was empty when the icon was clicked. */
  site?: string;
};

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

/** The tab `windowId` shows: the one the user is looking at, not necessarily the target. */
export async function loadActiveTab(windowId: number): Promise<number | null> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    return tab?.id ?? null;
  } catch {
    // The window can be gone while the panel is closing: there is then nothing to compare.
    return null;
  }
}

/** Tells when the window's active tab changes: switching tabs does not change the target. */
export function onActiveTabChange(windowId: number, listener: (tabId: number) => void): void {
  chrome.tabs.onActivated.addListener((info) => {
    if (info.windowId === windowId) listener(info.tabId);
  });
}

/** The host of a tab's URL, for naming a target whose title is empty. http(s) only. */
export function siteOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.hostname || undefined : undefined;
  } catch {
    return undefined;
  }
}

/** How the target is named in the top bar: its title, else its site, else the meeting tab. */
export function targetLabel(target: Target): string {
  return target.title || (target.site ? `${target.site} のタブ` : '会議のタブ');
}

/** The target as a noun phrase in a sentence: a quoted title, a site, or the meeting tab. */
export function targetName(target: Target): string {
  return target.title ? `「${target.title}」` : targetLabel(target);
}

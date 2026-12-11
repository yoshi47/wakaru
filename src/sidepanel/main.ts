import { LangDetector } from '../asr/langDetect';
import { startTabAudio } from '../audio/tabAudio';
import type { Direction, PrepareProgress, TranslatorBackend } from '../mt/backend';
import { ChromeBackend } from '../mt/chrome';
import { GatewayBackend } from '../mt/gateway';
import { fetchChatModels, modelGroups, modelLabel, type GatewayModel } from '../mt/gatewayModels';
import { PlamoBackend } from '../mt/plamo/backend';
import { PlamoApiBackend } from '../mt/plamoApi';
import {
  DEFAULT_SETTINGS,
  isPlamoApiModel,
  PLAMO_API_MODELS,
  loadApiKey,
  loadSettings,
  saveApiKey,
  saveSettings,
  type CloudEngine,
  type LangMode,
  type Settings,
} from '../settings';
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
} from '../shared/target';
import { modelFile } from '../mt/plamo/modelStore';
import { languageDetectorApi, speechRecognition, translatorApi } from '../types/web-ai';
import { FIRST_MESSAGE, FIRST_RUN_LABEL, MODEL_MB, offTargetNotice } from './messages';
import { Session } from './session';
import { canOfferChrome, CONTROLS, isFirstRun, next, type Control, type Event, type State } from './state';
import { Transcript } from './transcript';
import { byId, LogView, SubtitleView, type Check } from './ui';

const LOCALES: Record<LangMode, readonly string[]> = {
  auto: ['ja-JP', 'en-US'],
  ja: ['ja-JP'],
  en: ['en-US'],
};
/** The translation directions the session will use; Chrome makes only these. */
const directionsFor = (mode: LangMode): readonly Direction[] =>
  mode === 'auto'
    ? [
        ['ja', 'en'],
        ['en', 'ja'],
      ]
    : mode === 'ja'
      ? [['ja', 'en']]
      : [['en', 'ja']];
const ENGINE_LABEL: Record<TranslatorBackend['id'], string> = {
  plamo: 'PLaMo',
  chrome: 'Chrome 翻訳',
  gateway: 'AI Gateway',
  'plamo-api': 'PLaMo API',
};
const isCloud = (id: TranslatorBackend['id']): id is CloudEngine => id === 'gateway' || id === 'plamo-api';
const keyMessage = (engine: CloudEngine) => `設定で ${ENGINE_LABEL[engine]} の API キーを入力してください`;

const err = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** A synchronous throw (no SpeechRecognition at all, say) as a rejection, so that preparing still settles. */
const attempt = <T>(f: () => Promise<T>): Promise<T> => {
  try {
    return f();
  } catch (e) {
    return Promise.reject(e);
  }
};

const STATE_LABEL: Record<State, string> = {
  idle: '未準備',
  preparing: '準備中',
  ready: '準備完了',
  starting: '開始中',
  running: '聞き取り中',
  stopping: '停止中',
  error: 'エラー',
};

/** Only auto needs a warning: the English recognizer hears Japanese words as English. */
const LANG_DESC: Record<LangMode, string> = {
  auto: '英語側の誤認識が出ることがあります',
  ja: '',
  en: '',
};

/** The top bar shows the one action of the state, or a spinner while it waits. */
const BUSY: ReadonlySet<State> = new Set(['preparing', 'starting', 'stopping']);

const buttons: Record<Exclude<Control, 'engine'>, HTMLButtonElement> = {
  start: byId('start'),
  stop: byId('stop'),
  clear: byId('clear'),
  export: byId('export'),
};
/** Shown (and only enabled) in their state; the others are icon buttons, disabled instead. */
const ACTIONS = new Set<Control>(['start', 'stop']);
const READY_MESSAGE = '「開始」を押すと、対象タブの音声（マイクがオンのときは自分の声も）を聞き取ります';
const demo = new URLSearchParams(location.search).has('demo');
const busyButton = byId<HTMLButtonElement>('busy');
const actionsEl = document.querySelector<HTMLElement>('.actions')!;
const engineField = byId<HTMLFieldSetElement>('engine');
const engineInputs = [...engineField.querySelectorAll<HTMLInputElement>('input[name="engine"]')];
const langField = byId<HTMLFieldSetElement>('lang');
const langInputs = [...langField.querySelectorAll<HTMLInputElement>('input[name="lang"]')];
const langHelp = byId<HTMLButtonElement>('lang-help');
const langDesc = byId('lang-desc');
const heroLangSetup = byId('hero-lang-setup');
const heroLangField = byId<HTMLFieldSetElement>('hero-lang');
const heroLangInputs = [...heroLangField.querySelectorAll<HTMLInputElement>('input[name="hero-lang"]')];
const heroLangDesc = byId('hero-lang-desc');
const heroMicSetup = byId('hero-mic-setup');
const heroMicEl = byId<HTMLInputElement>('hero-mic');
const micEl = byId<HTMLInputElement>('mic');
const micPermissionButton = byId<HTMLButtonElement>('mic-permission');
const micBadge = byId('mic-badge');
const engineHint = byId('engine-hint');
const glossaryEl = byId<HTMLTextAreaElement>('glossary');
const messageEl = byId('message');
const offTargetEl = byId('off-target');
const progressEl = byId<HTMLProgressElement>('progress');
const settingsNote = byId('settings-note');
engineHint.textContent = `PLaMo は訳が自然で、初回に${MODEL_MB}MBのモデルをダウンロードします。Chrome 翻訳は軽くて速く、直訳寄りです。AI Gateway と PLaMo API は自分の API キーでクラウドのモデルを使い、聞き取った文字を送って翻訳します。`;
/** A cloud engine's fields in the settings sheet: shown while it is the engine. */
type CloudSetup = { box: HTMLElement; keyEl: HTMLInputElement; modelEl: HTMLSelectElement };
/** One panel per engine, in the same place: the current engine's is shown. */
const enginePanels = [...document.querySelectorAll<HTMLElement>('.engine-panels > [data-engine]')];
const cloudSetups: Record<CloudEngine, CloudSetup> = {
  gateway: {
    box: byId('gateway-setup'),
    keyEl: byId<HTMLInputElement>('gateway-key'),
    modelEl: byId<HTMLSelectElement>('gateway-model'),
  },
  'plamo-api': {
    box: byId('plamo-api-setup'),
    keyEl: byId<HTMLInputElement>('plamo-api-key'),
    modelEl: byId<HTMLSelectElement>('plamo-api-model'),
  },
};
const CLOUD_ENGINES = Object.keys(cloudSetups) as CloudEngine[];
const gatewayModelEl = cloudSetups.gateway.modelEl;
/** Where each cloud engine's model lives in the settings. */
const MODEL_FIELD = { gateway: 'gatewayModel', 'plamo-api': 'plamoApiModel' } as const satisfies Record<
  CloudEngine,
  keyof Settings
>;
/** The sheet head is sticky: the space above a field starts under it, not at the sheet's top. */
const sheetHead = document.querySelector<HTMLElement>('.sheet-head')!;
/** Each ? with its hint: the hint opens above, unless the head leaves no room for it there. */
const hints = [...document.querySelectorAll<HTMLButtonElement>('.hint-button')].flatMap((button) => {
  const hint = document.getElementById(button.getAttribute('aria-describedby')?.split(' ')[0] ?? '');
  return hint ? [{ button, hint }] : [];
});
const placeHints = (): void => {
  for (const { button, hint } of hints) {
    const room = button.getBoundingClientRect().top - sheetHead.getBoundingClientRect().bottom;
    // The 6px gap and a little air, so that the hint does not touch the head. A hidden hint
    // measures 0: below is the safe side (it is placed again whenever it can be shown).
    const height = hint.offsetHeight;
    hint.classList.toggle('below', height === 0 || room < height + 12);
  }
};
for (const { button } of hints) {
  button.addEventListener('pointerenter', placeHints);
  button.addEventListener('focus', placeHints);
}
// A focused hint stays open while the sheet scrolls or the window resizes: keep its side right.
document.querySelector('.sheet')?.addEventListener('scroll', placeHints, { passive: true });
window.addEventListener('resize', placeHints);
/** Which setting the shared note was focused from, to return the focus when it unlocks. */
let noteFrom: 'engine' | 'lang' | 'mic' | 'cloud' | null = null;
const titleEl = byId('target-title');
const bannerEl = byId('banner');
const heroText = byId('hero-text');
const heroStart = byId<HTMLButtonElement>('start-hero');
const chromeHero = byId<HTMLButtonElement>('chrome-hero');
const utterancesEl = byId('utterances');
/** What the hero says in the states that have no message of their own (the first run has its label). */
const HERO_TEXT: Partial<Record<State, string>> = {
  starting: '開始しています',
  running: '話し始めると、ここに字幕が出ます',
  stopping: '停止しています',
  // The banner says what went wrong and that 開始 retries.
  error: '',
};
const STOPPED_MESSAGE = '停止しました。「開始」でもう一度聞き取ります';
const TARGET_GONE_MESSAGE = '対象のタブが閉じられました。会議のタブでアイコンを押してください';
const NO_TARGET_MESSAGE = '会議のタブでアイコンを押すと、そのタブを対象にします';
const QUIET: ReadonlySet<State> = new Set(['starting', 'running', 'stopping']);
const engineStatus = byId('engine-status');
const streamEl = byId('subtitles');
const subtitles = new SubtitleView(streamEl, byId('utterances'), byId('interim'));
const transcript = new Transcript();
const logView = new LogView(byId<HTMLTextAreaElement>('log'));
const log = logView.log;

let settings: Settings = await loadSettings();
/** Kept out of `settings` (see loadApiKey); read before the first backend is made. */
const apiKeys: Record<CloudEngine, string> = {
  gateway: await loadApiKey('gateway'),
  'plamo-api': await loadApiKey('plamo-api'),
};
/** The current engine is a cloud one with no key yet: nothing to prepare until one is entered. */
const missingKey = (id: TranslatorBackend['id']): id is CloudEngine => isCloud(id) && !apiKeys[id];
let state: State = 'idle';
/** autoPrepare() is checking or preparing, with no click behind it: the sheet shows no step of it. */
let autoPreparing = false;
let message = '';
/** PLaMo's model is not in OPFS: the download stands in for 開始 (see isFirstRun). */
let modelMissing = false;
/** Chrome's translator can be offered as the other first-run choice (checked once). */
let chromeAvailable = false;
/** The previous render's first-run state: scrolling back to the hero happens on the transition. */
let wasFirstRun = false;
/** The previous render's download-bar state: the bar is scrolled into view when it appears. */
let wasDownloading = false;
/** Each preparation step: the engine's shows in the hero and under the engine choice. */
const readiness: Record<'langs' | 'detector' | 'engine', Check> = {
  langs: { status: 'pending', detail: '' },
  detector: { status: 'pending', detail: '' },
  engine: { status: 'pending', detail: '' },
};
const makeBackend = (engine: Settings['engine']): TranslatorBackend => {
  if (engine === 'chrome') return new ChromeBackend();
  if (engine === 'gateway') {
    return new GatewayBackend({ apiKey: apiKeys.gateway, model: settings.gatewayModel, glossary: () => settings.glossary });
  }
  if (engine === 'plamo-api') {
    return new PlamoApiBackend({ apiKey: apiKeys['plamo-api'], model: settings.plamoApiModel, glossary: () => settings.glossary });
  }
  const plamo: PlamoBackend = new PlamoBackend({
    onLog: log,
    // A crash and its reload: the status under the engine choice follows.
    onChange: () => {
      if (backend !== plamo || state === 'preparing') return;
      readiness.engine = engineReadiness(plamo);
      render();
    },
  });
  return plamo;
};
let backend = makeBackend(settings.engine);
/** The previous engine's dispose(): PLaMo waits for it, so that two models are never loaded. */
let disposing: Promise<void> = Promise.resolve();
/** Advanced by the primary action and engine switches: an availability check they overtook does nothing. */
let autoToken = 0;
let detector: LangDetector | null = null;
let session: Session | null = null;
/** Counts the sessions started, to tell their job ids apart. */
let runs = 0;
/** A language change needs its pack/detector on the next 開始, not a state change now. */
let langNeedsPrepare = false;
const windowId = (await chrome.windows.getCurrent()).id;
let target: Target | null = null;
/** The target tab is gone (closed or moved): 開始 waits for a new target. */
let targetGone = false;
/** The tab this window shows. It can differ from the target, whose audio is captured. */
let activeTabId: number | null = null;
/** An onActivated came before the first read: its tab is newer than the read's. */
let activeTabChanged = false;
/** The mic is not active in this run (it failed to start, or the device was removed). */
let micFailure = false;
/** The permission window already open, so that repeated 開始 does not make a second one. */
let micPermissionWindowId: number | null = null;
/** A create() in flight: a second 開始 must not make another permission window. */
let micPermissionPending = false;
/** A start is waiting for the permission page to grant, and starts by itself when it does. */
let pendingStart = false;
/** The permission page reported a grant: start once its window is gone. */
let micGranted = false;

function dispatch(event: Event, text?: string): boolean {
  const to = next(state, event);
  if (!to) return false;
  if (to !== state) log(`state ${state} --${event}--> ${to}`);
  state = to;
  if (text !== undefined) message = text;
  render();
  return true;
}

function render(): void {
  // The action clicked is hidden by this render: focus follows to the one shown in its place. The
  // engine choice, disabled while preparing, lives in the settings sheet, away from the top bar:
  // its focus goes to the note saying why, which stays where the user is. (A hidden or disabled element loses focus at
  // once, so focus is checked against where it can no longer be.)
  const active = document.activeElement;
  const focusInActions = actionsEl.contains(active) || active === heroStart || active === chromeHero;
  const focusInEngine = engineField.contains(active);
  const focusOnLang = langField.contains(active);
  const focusOnMic = active === micEl;
  const focusOnCloud = CLOUD_ENGINES.some((e) => cloudSetups[e].box.contains(active));
  const focusOnHeroLang = heroLangField.contains(active);
  const focusOnHeroMic = heroMicSetup.contains(active);
  document.body.dataset.state = state;
  const enabled = CONTROLS[state];
  // 開始 without a target would only fail: it waits for an icon click on the meeting tab.
  const needsTarget = targetGone || !target;
  document.body.toggleAttribute('data-target-missing', needsTarget);
  // 開始 gives way to the model download when PLaMo's model is missing: the download is its own
  // step, so that pressing 開始 does not start a 573MB download. The top-bar 開始 stays, disabled.
  const first = isFirstRun(state, backend.id, modelMissing);
  document.body.toggleAttribute('data-first-run', first);
  // Switching to PLaMo after a session leaves the stream scrolled to its subtitles: bring the
  // first-run action back into view.
  if (first && !wasFirstRun) streamEl.scrollTop = 0;
  wasFirstRun = first;
  for (const [control, button] of Object.entries(buttons)) {
    const on = enabled.includes(control as Control);
    button.disabled =
      !on ||
      (control === 'start' && (first || needsTarget)) ||
      (control === 'export' && transcript.size === 0);
    if (ACTIONS.has(control as Control)) button.hidden = !on;
  }
  heroStart.textContent = first ? `ダウンロード（${MODEL_MB}MB）` : '開始';
  chromeHero.hidden = !(first && chromeAvailable);
  chromeHero.disabled = chromeHero.hidden;
  heroStart.hidden = !enabled.includes('start');
  // The first-run download does not capture the tab, so it stays available without a target.
  heroStart.disabled = heroStart.hidden || (!first && needsTarget);
  busyButton.hidden = !BUSY.has(state);
  busyButton.setAttribute('aria-label', STATE_LABEL[state]);
  const settingsLocked = !enabled.includes('engine');
  engineField.disabled = settingsLocked;
  langField.disabled = settingsLocked;
  micEl.disabled = settingsLocked;
  for (const panel of enginePanels) panel.toggleAttribute('data-current', panel.dataset.engine === backend.id);
  for (const engine of CLOUD_ENGINES) {
    const { keyEl, modelEl } = cloudSetups[engine];
    // Needed, not invalid: nothing has been checked yet. The hidden line says it to screen readers,
    // which read the label rather than the placeholder.
    keyEl.toggleAttribute('data-missing', !apiKeys[engine]);
    byId(`${engine}-key-missing`).textContent = apiKeys[engine] ? '' : keyMessage(engine);
    // Locked with the engine: a new key or model replaces the backend, which a session is using.
    keyEl.disabled = settingsLocked;
    modelEl.disabled = settingsLocked;
    // engine-status is where a rejected key or model is reported.
    const described = `${engine}-note engine-status${settingsLocked ? ' settings-note' : ''}`;
    keyEl.setAttribute('aria-describedby', `${engine}-key-missing ${described}`);
    modelEl.setAttribute('aria-describedby', described);
  }
  settingsNote.hidden = !settingsLocked;
  // A preparation of autoPrepare takes a moment only: the note stays for screen readers and the focus,
  // without a line that comes and goes. A download keeps it visible: it takes minutes.
  settingsNote.classList.toggle('visually-hidden', state === 'preparing' && autoPreparing);
  // The permission page is not a setting: it stays available to fix a mic that failed mid-run.
  micEl.setAttribute('aria-describedby', settingsLocked ? 'mic-hint settings-note' : 'mic-hint');
  // A hidden element referenced by aria-describedby is still read: only while it is shown.
  engineField.setAttribute(
    'aria-describedby',
    settingsLocked ? 'engine-hint engine-status settings-note' : 'engine-hint engine-status',
  );
  const desc = LANG_DESC[settings.langMode];
  langDesc.textContent = desc;
  langDesc.hidden = !desc;
  langHelp.hidden = !desc;
  const langDescribed = [desc ? 'lang-desc' : null, settingsLocked ? 'settings-note' : null].filter(Boolean);
  if (langDescribed.length) langField.setAttribute('aria-describedby', langDescribed.join(' '));
  else langField.removeAttribute('aria-describedby');
  // The shared note: keep the focus in the sheet when a choice is disabled under it.
  if ((focusInEngine || focusOnLang || focusOnMic || focusOnCloud) && settingsLocked) {
    noteFrom = focusOnMic ? 'mic' : focusOnLang ? 'lang' : focusOnCloud ? 'cloud' : 'engine';
    settingsNote.focus();
  } else if (noteFrom && !settingsLocked) {
    if (noteFrom === 'mic') micEl.focus();
    else if (noteFrom === 'cloud') {
      (isCloud(backend.id) ? cloudSetups[backend.id].keyEl : engineField.querySelector<HTMLInputElement>('input:checked'))?.focus();
    } else (noteFrom === 'lang' ? langField : engineField).querySelector<HTMLInputElement>('input:checked')?.focus();
    noteFrom = null;
  } else if (focusOnCloud && !cloudSetups[backend.id as CloudEngine]?.box.contains(active)) {
    // The engine changed under the focus (a fallback): its panel is invisible now, and the focus
    // would fall to the body.
    engineField.querySelector<HTMLInputElement>('input:checked')?.focus();
  }
  for (const input of engineInputs) input.checked = input.value === backend.id;
  for (const input of langInputs) input.checked = input.value === settings.langMode;
  micEl.checked = settings.mic;
  // The start screen shows the language only when a session can start (ready). The first-run
  // download and the error screen keep it in the settings.
  const showHeroLang = state === 'ready';
  heroLangSetup.hidden = !showHeroLang;
  heroLangField.disabled = !showHeroLang;
  heroLangDesc.textContent = desc;
  if (desc) heroLangField.setAttribute('aria-describedby', 'hero-lang-desc');
  else heroLangField.removeAttribute('aria-describedby');
  heroMicSetup.hidden = !showHeroLang;
  heroMicEl.disabled = !showHeroLang;
  heroMicEl.checked = settings.mic;
  if ((focusOnHeroLang || focusOnHeroMic) && heroLangSetup.hidden) {
    actionsEl.querySelector<HTMLButtonElement>('button:not([hidden])')?.focus();
  }
  for (const input of heroLangInputs) input.checked = input.value === settings.langMode;
  micBadge.hidden = !(state === 'running' && session?.mic && !micFailure);
  // While preparing, the engine's step (a download takes minutes) says more than the message. The
  // percentage stays on the bar: in the live region it would be announced every 8MB.
  const engineStep = readiness.engine;
  const progress = state === 'preparing' && engineStep.status === 'working' ? engineStep : null;
  // A missing target says more than the state's own line, but not more than an error or a download.
  const targetNotice = targetGone ? TARGET_GONE_MESSAGE : !target ? NO_TARGET_MESSAGE : '';
  const text = progress?.detail || (targetNotice && state !== 'error' ? targetNotice : message);
  // The audio comes from the target, which need not be the tab on screen. A download has its own
  // line, and a start or stop is too brief to act on: the notice shows once 開始 is possible or a
  // session runs.
  const shown = target && !targetGone ? target : null;
  const offTargetLine =
    shown &&
    activeTabId !== null &&
    activeTabId !== shown.tabId &&
    state !== 'preparing' &&
    state !== 'starting' &&
    state !== 'stopping'
      ? offTargetNotice(targetName(shown), state === 'running')
      : '';
  offTargetEl.classList.toggle('visually-hidden', !offTargetLine);
  if (offTargetEl.textContent !== offTargetLine) offTargetEl.textContent = offTargetLine;
  progressEl.hidden = progress?.ratio === undefined;
  progressEl.value = progress?.ratio ?? 0;
  progressEl.setAttribute('aria-valuetext', `${Math.floor((progress?.ratio ?? 0) * 100)}%`);
  // The bar is in the hero, which old subtitles would otherwise hide: show it while downloading,
  // and bring it into view when it appears (as the first-run action does for its button).
  const downloading = progress?.ratio !== undefined;
  if (downloading && !wasDownloading) streamEl.scrollTop = 0;
  wasDownloading = downloading;
  document.body.toggleAttribute('data-downloading', downloading);
  // Until the first subtitle the hero says it; while listening the top bar does. A download shows
  // in the hero (the bar and the step's detail), so the banner keeps that text for screen readers
  // only. Kept as a live region either way (see .banner[data-quiet]).
  const hasSubtitles = utterancesEl.childElementCount > 0;
  // A microphone that failed on a run it was asked for: the banner is the only place that says so.
  const micNotice = state === 'running' && micFailure;
  const quiet =
    !text ||
    (!needsTarget &&
      !micNotice &&
      state !== 'error' &&
      (progress?.ratio !== undefined ||
        !hasSubtitles ||
        QUIET.has(state) ||
        (state === 'ready' && (message === READY_MESSAGE || message === STOPPED_MESSAGE))));
  // The notice says the same when the state's line was quiet (the hero or top bar has it too):
  // showing both would repeat the target name in two lines. A focused line stays. Clipped, not
  // hidden: a display:none live region would drop its announcements (see .banner[data-quiet]).
  messageEl.classList.toggle(
    'visually-hidden',
    quiet && !!offTargetLine && document.activeElement !== messageEl,
  );
  // Rewriting the same text is announced again by some screen readers.
  if (messageEl.textContent !== text) messageEl.textContent = text;
  bannerEl.toggleAttribute('data-quiet', quiet && !offTargetLine);
  // After the banner's text and visibility are set: it is where the focus goes when 開始 is
  // disabled by a missing target, and the message says what to do next (click the icon).
  if (focusInActions && !actionsEl.contains(document.activeElement)) {
    const next =
      actionsEl.querySelector<HTMLButtonElement>('button:not([hidden]):not(:disabled)') ??
      (quiet ? byId('open-settings') : messageEl);
    next.focus();
  }
  // While preparing, the step under way (a first download takes minutes) rather than a fixed line.
  heroText.textContent =
    state === 'preparing'
      ? progress?.detail || '準備しています'
      : first
        ? message || FIRST_RUN_LABEL
        : (HERO_TEXT[state] ?? (text || READY_MESSAGE));
  const status = engineStatusText();
  // Never hidden: its line stays, so that a status coming and going does not move the sheet.
  engineStatus.textContent = status;
  const name = target ? targetLabel(target) : '';
  const known = target ? target.title || target.site || '' : '';
  titleEl.textContent = !target
    ? '対象のタブなし'
    : targetGone
      ? known
        ? `閉じたタブ: ${known}`
        : '閉じたタブ'
      : name;
  titleEl.title = titleEl.textContent;
}

/**
 * The line under the engine choice, or '' for none. autoPrepare goes through pending and
 * working in a moment: a line for each would flicker.
 */
function engineStatusText(): string {
  const { status, detail } = readiness.engine;
  // The detail, not a fixed line: the open sheet covers the hero that shows it too.
  if (status === 'working') return autoPreparing ? '' : detail || '準備しています';
  if (status === 'error') return `準備できませんでした: ${detail}`;
  if (status === 'pending') {
    if (backend instanceof PlamoBackend && modelMissing) return `モデル（${MODEL_MB}MB）のダウンロードが必要です`;
    // The key field says so itself, in the panel just below.
    if (missingKey(backend.id)) return '';
    return autoPreparing ? '' : '「開始」を押すと準備します';
  }
  return detail;
}

function engineReadiness(b: TranslatorBackend, p?: PrepareProgress): Check {
  const label = ENGINE_LABEL[b.id];
  if (p?.phase === 'download') {
    const ratio = p.ratio ?? 0;
    return { status: 'working', detail: `${label} をダウンロード中`, ratio };
  }
  if (p?.phase === 'load') return { status: 'working', detail: `${label} を読み込み中` };
  if (b instanceof PlamoBackend && b.reloading) return { status: 'working', detail: 'PLaMo を読み込み直しています' };
  if (!b.ready) return { status: 'pending', detail: label };
  if (!(b instanceof PlamoBackend)) return { status: 'ok', detail: '' };
  return { status: 'ok', detail: b.device?.startsWith('WebGPU') ? '' : 'CPU で動いています（遅め）' };
}

/** Each step reports into the readiness line `key`, and rejects with its label. */
function step<T>(key: keyof typeof readiness, label: string, work: Promise<T>, done: (v: T) => Check): Promise<T> {
  // The engine's progress replaces this; Chrome 翻訳 reports none, even while downloading.
  readiness[key] = { status: 'working', detail: key === 'engine' ? `${label} を準備しています` : '' };
  return work.then(
    (v) => {
      readiness[key] = done(v);
      render();
      return v;
    },
    (e: unknown) => {
      readiness[key] = { status: 'error', detail: err(e) };
      render();
      throw new Error(`${label}: ${err(e)}`);
    },
  );
}

/**
 * Starts preparing everything. Called synchronously within the 開始 click when something may need
 * downloading: install() and Translator.create() need the user gesture while their models are
 * downloadable, so nothing is awaited before they start. Settles with whether all is ready.
 */
function prepareAll(opts: { packsAvailable?: boolean } = {}): Promise<boolean> {
  const preparing = backend;
  const start = performance.now();
  const onProgress = (p: PrepareProgress) => {
    // The file is in OPFS once the load starts: the download gives way to 開始 even if the load
    // fails (開始 then loads it again from OPFS).
    if (p.phase === 'load' && preparing instanceof PlamoBackend) modelMissing = false;
    readiness.engine = engineReadiness(preparing, p);
    render();
  };
  const locales = [...LOCALES[settings.langMode]];
  const directions = directionsFor(settings.langMode);
  const packLabel = locales.map((l) => (l === 'ja-JP' ? '日本語' : '英語')).join(' · ');
  const detectorWork: Promise<LangDetector | null> =
    settings.langMode === 'ja'
      ? Promise.resolve(null)
      : detector
        ? Promise.resolve(detector)
        : attempt(() => LangDetector.create());
  const tasks = [
    // Why not install() when the packs are there already: outside a click it may be refused.
    step('langs', '言語パック', opts.packsAvailable ? Promise.resolve(true) : attempt(() => speechRecognition().install({ langs: locales, processLocally: true })), (ok) => {
      if (!ok) throw new Error('install() が false を返しました');
      return { status: 'ok', detail: packLabel };
    }),
    step('detector', '言語判定', detectorWork, (d) => {
      if (d) detector = d;
      return { status: 'ok', detail: '' };
    }),
    step(
      'engine',
      ENGINE_LABEL[preparing.id],
      // Chrome's Translator.create() must start within the click; PLaMo needs no gesture.
      preparing instanceof PlamoBackend ? disposing.then(() => preparing.prepare(onProgress)) : attempt(() => preparing.prepare(onProgress, directions)),
      () => engineReadiness(preparing),
    ),
  ];
  render();
  return Promise.allSettled(tasks).then((results) => {
    const failed = results.flatMap((r) => (r.status === 'rejected' ? [err(r.reason)] : []));
    if (failed.length) {
      for (const f of failed) log(`prepare failed: ${f}`);
      const retry = modelMissing
        ? 'もう一度押すと、ダウンロードは続きから再開します'
        : '「開始」でもう一度試します';
      dispatch('prepareFailed', `準備できませんでした（${failed.join(' / ')}）。${retry}`);
      return false;
    }
    log(`prepared ${preparing.id} in ${Math.round(performance.now() - start)}ms`);
    langNeedsPrepare = false;
    return dispatch('prepared', READY_MESSAGE);
  });
}

/** Whether everything is on this machine already, so that preparing needs no click. */
async function preparableWithoutClick(b: TranslatorBackend): Promise<boolean> {
  const SR = speechRecognition();
  const directions = directionsFor(settings.langMode);
  const checks = [
    ...LOCALES[settings.langMode].map((l) => SR.available({ langs: [l], processLocally: true })),
    ...(settings.langMode === 'ja' ? [] : [languageDetectorApi().availability()]),
    ...(b instanceof PlamoBackend
      ? [modelFile().then((f) => (f ? 'available' : 'downloadable'))]
      : isCloud(b.id)
        ? [missingKey(b.id) ? 'unavailable' : 'available']
        : directions.map(([s, t]) => translatorApi().availability({ sourceLanguage: s, targetLanguage: t }))),
  ];
  return (await Promise.all(checks)).every((a) => a === 'available');
}

/** Whether Chrome's translator can be offered as the other first-run choice. */
async function checkChrome(): Promise<void> {
  const mode = settings.langMode;
  try {
    let available: boolean;
    if (mode === 'auto') {
      const [jaToEn, enToJa] = await Promise.all([
        translatorApi().availability({ sourceLanguage: 'ja', targetLanguage: 'en' }),
        translatorApi().availability({ sourceLanguage: 'en', targetLanguage: 'ja' }),
      ]);
      available = canOfferChrome(jaToEn, enToJa);
    } else {
      const [from, to] = directionsFor(mode)[0]!;
      available = (await translatorApi().availability({ sourceLanguage: from, targetLanguage: to })) !== 'unavailable';
    }
    // The language may have changed while the availability calls were in flight.
    if (mode !== settings.langMode) return;
    chromeAvailable = available;
  } catch (e) {
    if (mode !== settings.langMode) return;
    log(`chrome availability check failed: ${err(e)}`);
    chromeAvailable = false;
  }
  if (mode === settings.langMode && isFirstRun(state, backend.id, modelMissing)) render();
}

/** Prepares in the background when nothing needs downloading: 開始 then starts at once. */
async function autoPrepare(): Promise<void> {
  const token = ++autoToken;
  autoPreparing = true;
  try {
    await prepareQuietly(token);
  } finally {
    // A click or a language change took over (and cleared it): the sheet is theirs now.
    if (token === autoToken) {
      autoPreparing = false;
      render();
    }
  }
}

async function prepareQuietly(token: number): Promise<void> {
  const b = backend;
  if (b instanceof PlamoBackend) {
    const file = await modelFile();
    if (token !== autoToken || b !== backend) return;
    modelMissing = !file;
  } else {
    modelMissing = false;
  }
  if (token !== autoToken || b !== backend || state !== 'idle') return;
  // The label and the engine note follow the model check, before the slower availability calls:
  // after an engine switch, a missing model should not keep showing 開始 for that long.
  render();
  const ok = await preparableWithoutClick(b).catch((e: unknown) => {
    log(`availability check failed: ${err(e)}`);
    return false;
  });
  // The engine may have been switched, or 開始 pressed, while checking.
  if (token !== autoToken || b !== backend || state !== 'idle') return;
  if (!ok) {
    const id = b.id;
    message = modelMissing ? '' : missingKey(id) ? keyMessage(id) : FIRST_MESSAGE;
    render();
    return;
  }
  if (dispatch('prepare', '準備しています')) await prepareAll({ packsAvailable: true });
}

function onPrimaryClick(): void {
  if (demo) return;
  autoToken++;
  autoPreparing = false;
  if (isFirstRun(state, backend.id, modelMissing)) {
    // The model is not here yet. This click is the gesture that also lets the language packs
    // install; 開始 comes after, so that pressing it does not download the 573MB model.
    if (dispatch('prepare', '準備しています')) void prepareAll();
    return;
  }
  if (!target || targetGone) {
    message = targetGone ? TARGET_GONE_MESSAGE : NO_TARGET_MESSAGE;
    render();
    return;
  }
  const id = backend.id;
  if (missingKey(id)) {
    message = keyMessage(id);
    render();
    return;
  }
  if (state === 'ready') {
    if (backend instanceof PlamoBackend && backend.reloading) {
      message = 'PLaMo を読み込み直しています。少し待ってから「開始」を押してください';
      render();
      return;
    }
    if (backend.ready && !langNeedsPrepare) {
      void startSession();
      return;
    }
    // PLaMo failed to load again after a crash, or the language changed: prepared below.
    readiness.engine = engineReadiness(backend);
    dispatch('lost');
  }
  // From idle or error: prepare within this click, then start.
  if (!dispatch('start', '準備しています')) return;
  void prepareAll().then((ok) => {
    if (ok) void startSession();
  });
}

/** The first-run choice: Chrome's translator, prepared within this click (its API needs one). */
function onChromeClick(): void {
  if (demo) return;
  autoToken++;
  autoPreparing = false;
  if (!isFirstRun(state, backend.id, modelMissing)) return;
  if (!switchEngine('chrome')) return;
  if (dispatch('prepare', '準備しています')) void prepareAll();
}

buttons.start.addEventListener('click', onPrimaryClick);
heroStart.addEventListener('click', onPrimaryClick);
chromeHero.addEventListener('click', onChromeClick);

/** The microphone's web permission. Null when the query itself is unavailable. */
async function microphonePermission(): Promise<PermissionState | null> {
  try {
    return (await navigator.permissions.query({ name: 'microphone' as PermissionName })).state;
  } catch (e) {
    log(`microphone permission query failed: ${err(e)}`);
    return null;
  }
}

function createMicPermissionWindow(): void {
  if (micPermissionPending) return;
  micPermissionPending = true;
  chrome.windows
    .create({
      url: chrome.runtime.getURL('sidepanel/mic-permission.html'),
      type: 'popup',
      width: 420,
      height: 560,
      focused: true,
    })
    .then(
      (win) => {
        micPermissionPending = false;
        const id = win?.id ?? null;
        micPermissionWindowId = id;
        if (id === null) {
          pendingStart = false;
          micGranted = false;
          message = 'マイクの許可画面を開けませんでした。もう一度「開始」を押してください';
          render();
          return;
        }
        // The user can close the popup before create() tells us its id: onRemoved then had no id
        // to match, so check that the window is still there.
        chrome.windows.get(id).catch(() => {
          if (micPermissionWindowId === id) micPermissionWindowId = null;
          if (!pendingStart) return;
          pendingStart = false;
          micGranted = false;
          message = 'マイクの許可画面が閉じられました。もう一度「開始」を押してください';
          render();
        });
      },
      (e: unknown) => {
        micPermissionPending = false;
        pendingStart = false;
        micGranted = false;
        log(`mic permission window failed: ${err(e)}`);
        message = `マイクの許可画面を開けませんでした: ${err(e)}。もう一度「開始」を押してください`;
        render();
      },
    );
}

/** A small window, because a side panel cannot show the permission prompt (Chromium issue 336592430's family). */
function openMicPermissionPage(): void {
  if (micPermissionWindowId === null) {
    createMicPermissionWindow();
    return;
  }
  const id = micPermissionWindowId;
  chrome.windows.get(id).then(
    () => {
      chrome.windows
        .update(id, { focused: true, state: 'normal' })
        .catch((e: unknown) => log(`mic permission focus failed: ${err(e)}`));
    },
    () => {
      // Closed: forget the id and make the window again.
      if (micPermissionWindowId === id) micPermissionWindowId = null;
      createMicPermissionWindow();
    },
  );
}

/** Chrome's per-extension microphone setting: the generic microphone page does not list extension origins. */
function openMicrophoneSettings(): void {
  const site = encodeURIComponent(`chrome-extension://${chrome.runtime.id}/`);
  chrome.tabs
    .create({ url: `chrome://settings/content/siteDetails?site=${site}` })
    .catch((e: unknown) => log(`mic settings failed: ${err(e)}`));
}

/** Start the attempt that was waiting, once the grant is in and the permission window is gone. */
function tryPendingStart(): void {
  if (!micGranted) return;
  micGranted = false;
  if (!pendingStart) return;
  pendingStart = false;
  if (!target || targetGone) {
    message = targetGone ? TARGET_GONE_MESSAGE : NO_TARGET_MESSAGE;
    render();
    return;
  }
  // The permission page can be open while the user changes a setting: do not start with packs
  // that the change invalidated, or an engine that is no longer loaded.
  if (state !== 'ready' || langNeedsPrepare || !backend.ready) {
    message = '許可しました。もう一度「開始」を押してください';
    render();
    return;
  }
  // The page just granted: trust it. The permissions query can still say "prompt" for a moment,
  // and reopening the window would loop.
  void startSession(true);
}

chrome.windows.onRemoved.addListener((windowId) => {
  if (windowId !== micPermissionWindowId) return;
  micPermissionWindowId = null;
  if (micGranted) {
    tryPendingStart();
    return;
  }
  // A grant message can be a moment behind the close.
  setTimeout(() => {
    if (micGranted) {
      tryPendingStart();
      return;
    }
    if (!pendingStart) return;
    pendingStart = false;
    message = 'マイクの許可が完了していません。もう一度「開始」を押してください';
    render();
  }, 300);
});

chrome.runtime.onMessage.addListener((msg: unknown) => {
  if (!msg || typeof msg !== 'object' || (msg as { type?: unknown }).type !== 'mic-granted') return;
  micGranted = true;
  // The window is closed first: start after it, with the meeting window back in front.
  if (micPermissionWindowId === null) tryPendingStart();
});

// The target tab closed: 開始 would only fail, so it waits for a new target.
chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === target?.tabId) markTargetGone();
});

async function startSession(trustedGrant = false): Promise<void> {
  micFailure = false;
  // A new attempt supersedes a start that was waiting for the permission page.
  pendingStart = false;
  micGranted = false;
  // Before any await: a second click would try to capture the tab twice.
  if (!dispatch('start', '開始しています')) return;
  const tab = target;
  if (!tab || targetGone) {
    dispatch('startFailed', targetGone ? TARGET_GONE_MESSAGE : NO_TARGET_MESSAGE);
    reloadTarget();
    return;
  }
  if (settings.langMode !== 'ja' && !detector) {
    dispatch('startFailed', '準備ができていません。もう一度「開始」を押してください');
    reloadTarget();
    return;
  }
  if (settings.mic && !trustedGrant) {
    const permission = await microphonePermission();
    log(`mic permission=${permission ?? 'unknown'}`);
    if (permission === 'prompt') {
      pendingStart = true;
      micGranted = false;
      openMicPermissionPage();
      dispatch('startFailed', 'マイクの使用を許可してください。開いた画面で許可すると、そのまま開始します');
      return;
    }
    if (permission === 'denied') {
      openMicrophoneSettings();
      dispatch('startFailed', 'マイクがブロックされています。開いた設定で wakaru のマイクを許可してください');
      return;
    }
  }
  const run = ++runs;
  try {
    session = await Session.start({
      audio: (o) => startTabAudio(tab.tabId, o),
      settings,
      detect: detector?.detect ?? (async () => ({ lang: 'und', confidence: 0 })),
      backend,
      events: {
        onInterim: (i) => subtitles.setInterim(i),
        onParagraph: (jobId, u) => {
          transcript.show(run, u);
          subtitles.show(run, jobId, u);
        },
        onTranslation: (o) => {
          transcript.setOutcome(run, o);
          subtitles.setOutcome(run, o);
          if (o.kind === 'done') {
            const latency = Math.round(o.finishedAt - o.job.firstAt);
            log(`translate #${o.job.id} (paragraph #${o.job.key}) ${Math.round(o.finishedAt - o.startedAt)}ms, from firstAt ${latency}ms`);
          } else if (o.kind === 'failed') {
            log(`translate #${o.job.id} failed: ${o.reason} ${o.message}`);
          } else {
            log(`translate #${o.job.id} skipped`);
          }
        },
        onEnded: (reason, fatal) => {
          session = null;
          subtitles.endRun();
          if (fatal) dispatch('fail', `${reason ?? '止まりました'}。「開始」でやり直します`);
          else dispatch('ended', targetGone ? TARGET_GONE_MESSAGE : (reason ?? STOPPED_MESSAGE));
          // A target set in this window while running was held back.
          reloadTarget();
        },
        onMicEnded: () => {
          micFailure = true;
          message = 'マイクが外れました。タブ音声だけで続けます。マイクをつないでから、停止して「開始」し直してください';
          render();
        },
        onLog: log,
      },
    });
    const started = session;
    // The device can end between startTabAudio returning and this point: keep that notice.
    const micEndedDuringStart = micFailure;
    micFailure ||= started.micError !== undefined;
    const name = targetName(tab);
    dispatch(
      'started',
      started.micError
        ? `マイクを使えませんでした（${started.micError}）。タブ音声だけで続けます。設定の「マイクの許可を確認」から許可したあと、停止して「開始」し直してください`
        : micEndedDuringStart
          ? 'マイクが外れました。タブ音声だけで続けます。マイクをつないでから、停止して「開始」し直してください'
          : started.mic
            ? `${name}の音声とマイクを聞き取っています`
            : `${name}の音声を聞き取っています`,
    );
  } catch (e) {
    const reason = err(e);
    log(`start failed: ${reason}`);
    subtitles.endRun();
    dispatch(
      'startFailed',
      targetGone || reason.includes('キャプチャ対象のタブが終了しました')
        ? TARGET_GONE_MESSAGE
        : `開始できませんでした: ${reason}。もう一度「開始」を押してください`,
    );
    // A target set in this window while starting was held back.
    reloadTarget();
  }
}

buttons.stop.addEventListener('click', () => {
  if (!dispatch('stop', '停止しています')) return;
  void session?.stop();
});

buttons.clear.addEventListener('click', () => {
  subtitles.clear();
  transcript.clear();
  backend.clearContext();
  session?.closeParagraph();
  // The hero comes back, and the banner gives way to it.
  render();
  log('cleared');
});

buttons.export.addEventListener('click', () => {
  if (transcript.size === 0) return;
  const now = new Date();
  const url = URL.createObjectURL(
    new Blob([transcript.toMarkdown(now)], { type: 'text/markdown;charset=utf-8' }),
  );
  const a = document.createElement('a');
  const two = (n: number) => String(n).padStart(2, '0');
  a.href = url;
  a.download = `wakaru-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}.md`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  log(`exported ${transcript.size} paragraphs`);
  message = `文字起こしを書き出しました（${transcript.size}段落）`;
  render();
});

/**
 * Switches the engine, disposing the previous one. False when the state does not allow it.
 * The caller decides what comes next: autoPrepare() from the settings sheet, or prepareAll() from
 * the first-run choice (whose click must reach Translator.create()). `remake` replaces the
 * current engine with a new instance of itself (a new AI Gateway key or model).
 */
function switchEngine(engine: Settings['engine'], remake = false): boolean {
  if (engine === backend.id && !remake) return true;
  const previous = backend;
  const previousMissing = modelMissing;
  backend = makeBackend(engine);
  // Chrome needs no PLaMo model. Switching to PLaMo re-checks it in autoPrepare; the sheet covers
  // the panel until it closes, so the first render of the new engine cannot be clicked.
  if (!(backend instanceof PlamoBackend)) modelMissing = false;
  if (!dispatch('engineChanged', '')) {
    backend = previous;
    modelMissing = previousMissing;
    render();
    return false;
  }
  readiness.engine = engineReadiness(backend);
  render();
  disposing = disposing.then(() => previous.dispose()).then(
    () => log(`${previous.id} disposed, engine=${engine}`),
    (e: unknown) => log(`${previous.id} dispose failed: ${err(e)}`),
  );
  settings = { ...settings, engine };
  void saveSettings(settings);
  return true;
}

// Only in idle and ready: switching while translating would dispose() the engine under the job
// in progress. The new engine needs 準備, and the previous one is disposed to free PLaMo's GPU memory.
engineField.addEventListener('change', () => {
  const engine = engineInputs.find((i) => i.checked)?.value as Settings['engine'] | undefined;
  if (!engine || engine === backend.id) return;
  // Before switchEngine's render: its pending step is the first one the sheet would show.
  autoPreparing = !demo;
  if (!switchEngine(engine)) {
    autoPreparing = false;
    render();
    return;
  }
  if (!demo) void autoPrepare();
});

/** Fills the model select from `all` (the catalog, or none yet), keeping the model in use selected. */
function fillGatewayModels(all: readonly GatewayModel[]): void {
  gatewayModelEl.replaceChildren(
    ...modelGroups(all, settings.gatewayModel).map((g) => {
      const group = document.createElement('optgroup');
      group.label = g.label;
      group.append(...g.models.map((m) => new Option(modelLabel(m), m.id)));
      return group;
    }),
  );
  gatewayModelEl.value = settings.gatewayModel;
}
fillGatewayModels([]);
// The catalog is public: fetched once per panel, also before a key is entered.
if (!demo) {
  void fetchChatModels().then(
    (all) => {
      // An open select would close under the user: the full list waits until it is left.
      if (document.activeElement === gatewayModelEl) {
        gatewayModelEl.addEventListener('blur', () => fillGatewayModels(all), { once: true });
      } else {
        fillGatewayModels(all);
      }
    },
    (e: unknown) => log(`gateway model list: ${err(e)}`),
  );
}

cloudSetups['plamo-api'].modelEl.replaceChildren(...PLAMO_API_MODELS.map((m) => new Option(m.label, m.id)));
for (const engine of CLOUD_ENGINES) {
  cloudSetups[engine].keyEl.value = apiKeys[engine];
  cloudSetups[engine].modelEl.value = settings[MODEL_FIELD[engine]];
}

/** A cloud engine's fields as they would be saved. */
const cloudInput = (engine: CloudEngine) => ({
  key: cloudSetups[engine].keyEl.value.trim(),
  model: cloudSetups[engine].modelEl.value || DEFAULT_SETTINGS[MODEL_FIELD[engine]],
});

/** A new key or model: saved, and the engine is made again with it and prepared. */
function applyCloud(engine: CloudEngine): void {
  const { keyEl, modelEl } = cloudSetups[engine];
  const field = MODEL_FIELD[engine];
  const { key, model } = cloudInput(engine);
  if (key === apiKeys[engine] && model === settings[field]) return;
  if (!CONTROLS[state].includes('engine')) {
    keyEl.value = apiKeys[engine];
    modelEl.value = settings[field];
    render();
    return;
  }
  apiKeys[engine] = key;
  if (engine === 'gateway') settings = { ...settings, gatewayModel: model };
  else if (isPlamoApiModel(model)) settings = { ...settings, plamoApiModel: model };
  modelEl.value = model;
  void saveApiKey(engine, key);
  void saveSettings(settings);
  // Never the key itself: the log is meant to be copied into bug reports.
  log(`${engine} model=${model} key=${key ? 'set' : 'none'}`);
  if (backend.id !== engine) {
    render();
    return;
  }
  if (message === keyMessage(engine)) message = '';
  autoPreparing = !demo;
  if (!switchEngine(engine, true)) {
    autoPreparing = false;
    render();
    return;
  }
  if (!demo) void autoPrepare();
}

for (const engine of CLOUD_ENGINES) {
  // The key's `change` comes on blur and Enter, not on every key: each new value would check it again.
  cloudSetups[engine].keyEl.addEventListener('change', () => applyCloud(engine));
  cloudSetups[engine].modelEl.addEventListener('change', () => applyCloud(engine));
}
// The panel can close with a key not yet blurred: keep it for the next time it opens. (A
// select's change comes at once.)
window.addEventListener('pagehide', () => {
  if (!CONTROLS[state].includes('engine')) return;
  for (const engine of CLOUD_ENGINES) {
    const { key } = cloudInput(engine);
    if (key !== apiKeys[engine]) void saveApiKey(engine, key);
  }
});

// The meeting language changes which packs and detector to prepare, not the engine: no dispose. The
// recognizer is made per session, so the next 開始 uses the new mode.
function applyLangMode(langMode: LangMode | undefined): void {
  if (!langMode || langMode === settings.langMode) return;
  if (!CONTROLS[state].includes('engine')) return;
  autoToken++;
  autoPreparing = false;
  settings = { ...settings, langMode };
  void saveSettings(settings);
  readiness.langs = { status: 'pending', detail: '' };
  readiness.detector = { status: 'pending', detail: '' };
  log(`language mode=${langMode}`);
  if (demo) {
    render();
    return;
  }
  // The first-run Chrome choice depends on the directions this mode needs.
  void checkChrome();
  // Do not move to idle/preparing here: that hides the hero language and start button. The new
  // mode's pack/detector/translator are prepared within the next 開始 click.
  langNeedsPrepare = true;
  render();
}

langField.addEventListener('change', () => {
  applyLangMode(langInputs.find((i) => i.checked)?.value as LangMode | undefined);
});

heroLangField.addEventListener('change', () => {
  applyLangMode(heroLangInputs.find((i) => i.checked)?.value as LangMode | undefined);
});

/** The checkbox turning on: ask for the microphone now, so 開始 needs no detour. */
async function ensureMicPermission(): Promise<void> {
  const permission = await microphonePermission();
  // The user may have turned it back off while the query ran.
  if (!settings.mic) return;
  if (permission === 'granted') return;
  openMicPermissionPage();
}

function applyMic(mic: boolean): void {
  if (!CONTROLS[state].includes('engine')) {
    render();
    return;
  }
  if (mic === settings.mic) return;
  settings = { ...settings, mic };
  if (demo) {
    render();
    return;
  }
  void saveSettings(settings);
  log(`mic=${settings.mic}`);
  render();
  if (mic) void ensureMicPermission();
}

micEl.addEventListener('change', () => applyMic(micEl.checked));
heroMicEl.addEventListener('change', () => applyMic(heroMicEl.checked));
micPermissionButton.addEventListener('click', () => openMicPermissionPage());

glossaryEl.value = settings.glossary.join('\n');
const saveGlossary = () => {
  const glossary = glossaryEl.value
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  settings = { ...settings, glossary };
  void saveSettings(settings);
  log(`glossary: ${glossary.length} terms (next start)`);
};
let glossaryTimer: ReturnType<typeof setTimeout> | undefined;
// Save while typing, and at once on blur: closing the panel with an edit in flight should not
// lose it.
glossaryEl.addEventListener('input', () => {
  clearTimeout(glossaryTimer);
  glossaryTimer = setTimeout(saveGlossary, 500);
});
glossaryEl.addEventListener('change', () => {
  clearTimeout(glossaryTimer);
  saveGlossary();
});
// The side panel may close before the 500ms debounce fires.
window.addEventListener('pagehide', saveGlossary);

byId('to-latest').addEventListener('click', () => subtitles.scrollToLatest());

const logStatus = byId('log-status');
let logStatusReset: ReturnType<typeof setTimeout> | undefined;
function bindLogCopy(id: string, redactSpeech: boolean, done: string): void {
  byId(id).addEventListener('click', async () => {
    clearTimeout(logStatusReset);
    // Emptied before the await: a screen reader skips a message equal to the one already there.
    logStatus.textContent = '';
    try {
      await navigator.clipboard.writeText(logView.logText(redactSpeech));
      logStatus.textContent = done;
    } catch {
      logStatus.textContent = 'コピーできませんでした';
    }
    logStatusReset = setTimeout(() => (logStatus.textContent = ''), 2000);
  });
}
bindLogCopy('copy-log', false, 'コピーしました');
bindLogCopy('copy-log-redacted', true, '発話を伏せてコピーしました');
byId('clear-log').addEventListener('click', () => logView.clearLog());

/** Loads this window's target again: after a session, or when the stored one changed. */
function reloadTarget(): void {
  if (windowId === undefined) return;
  const at = target;
  void loadTarget(windowId).then(async (t) => {
    // A newer target was accepted while the read ran: it is the one to keep.
    if (target !== at) return;
    if (!t) {
      acceptTarget(null);
      return;
    }
    // The stored target is still the tab known to be gone (no click replaced it): keep the banner
    // instead of accepting the stale target again.
    if (targetGone && isSameTarget(t, target)) return;
    // A target saved while the session ran can have closed before the session ended.
    if (!(await targetAlive(t))) {
      // A newer target may have been accepted while the check ran.
      if (target === at) markTargetGone(t);
      return;
    }
    // A newer target may have been accepted, or this one closed, while the check ran.
    if (target !== at || (targetGone && isSameTarget(t, target))) return;
    acceptTarget(t);
  });
}

/** The target tab is gone: 開始 waits until the user clicks the icon on a tab. */
function markTargetGone(gone: Target | null = target): void {
  if (!gone || (targetGone && isSameTarget(target, gone))) return;
  target = gone;
  targetGone = true;
  log(`target ${gone.tabId} is gone`);
  // The stored target is left as it is: a click on another tab may have replaced it while this
  // session ran, and that newer target is the one to use after the session.
  // An error stays in the banner: it is why the next 開始 may fail again. The title still says
  // that the target is gone.
  if (state !== 'starting' && state !== 'running' && state !== 'stopping' && state !== 'error') {
    message = TARGET_GONE_MESSAGE;
  }
  render();
}

/**
 * The target is per window (storage.session): a panel takes only its own, and keeps it while a
 * session may be using it.
 */
function acceptTarget(t: Target | null): void {
  if (!t) {
    // This window's target was cleared: its tab is gone.
    if (target && !targetGone) {
      targetGone = true;
      render();
    }
    return;
  }
  if (t.windowId !== windowId) return;
  if (state === 'starting' || state === 'running' || state === 'stopping') {
    if (t.tabId !== target?.tabId) log(`target ${t.tabId} held back while ${state}`);
    return;
  }
  target = t;
  targetGone = false;
  // The target messages belong to the missing state: the new target replaces them.
  if (message === TARGET_GONE_MESSAGE || message === NO_TARGET_MESSAGE) message = '';
  // A click can land before the page has a title: try again for this target.
  labelTried = -1;
  render();
  void refreshTargetLabel();
}

// Before the first render: acceptTarget() renders, and the primary action should be the download
// from the start when PLaMo's model is missing.
if (backend instanceof PlamoBackend) modelMissing = !(await modelFile());

/**
 * Names a target whose title was empty when the icon was clicked (a tab still loading, say): the
 * live title, or its site. One attempt per target and activation; a title is all this adds.
 */
let labelRefreshing = false;
let labelTried = -1;
async function refreshTargetLabel(): Promise<void> {
  const t = target;
  if (!t || t.title || labelRefreshing || labelTried === t.tabId) return;
  labelRefreshing = true;
  labelTried = t.tabId;
  try {
    const tab = await chrome.tabs.get(t.tabId);
    if (target?.tabId !== t.tabId) return;
    const title = tab.title?.trim() ?? '';
    const site = t.site ?? siteOf(tab.url);
    if (!title && (!site || site === t.site)) return;
    target = { ...t, ...(title ? { title } : {}), ...(site ? { site } : {}) };
    void saveTarget(target);
    log(`target ${t.tabId} named by ${title ? 'title' : 'site'}`);
    render();
  } catch {
    // The tab can close while the panel is open: markTargetGone() says so.
  } finally {
    labelRefreshing = false;
  }
}

/** The tab on screen: followed to tell when it is not the one whose audio is captured. */
function setActiveTab(tabId: number): void {
  activeTabChanged = true;
  if (tabId === activeTabId) return;
  activeTabId = tabId;
  log(`viewing tab ${tabId}${target ? ` (target ${target.tabId})` : ''}`);
  // A page that had no title when the target was set may have one by now.
  labelTried = -1;
  void refreshTargetLabel();
  // No target yet: there is nothing to compare, and the target's own render follows.
  if (target) render();
}

// Listen before reading, so a switch made while reading is not overwritten by the older tab.
if (windowId !== undefined && !demo) {
  onActiveTabChange(windowId, setActiveTab);
  const shownTab = await loadActiveTab(windowId);
  if (!activeTabChanged && shownTab !== null) setActiveTab(shownTab);
}

// Listen before reading, so that a change made while reading is not missed.
if (windowId !== undefined) onTargetChange(windowId, acceptTarget);
const loaded = windowId === undefined ? null : await loadTarget(windowId);
if (loaded) {
  const alive = await targetAlive(loaded);
  // A click on another tab can land while the check runs: that target is newer.
  // TS sees target as null here (only acceptTarget sets it); the listener may have set it already.
  const latest = target as Target | null;
  if (!latest || latest.tabId === loaded.tabId) {
    if (alive) {
      acceptTarget(loaded);
    } else {
      target = loaded;
      targetGone = true;
      message = TARGET_GONE_MESSAGE;
    }
  }
}
// No stored target: a listener may have set a newer one while this read ran.
if (!target) message = NO_TARGET_MESSAGE;
render();

if (!demo) void checkChrome();
if (!demo) void autoPrepare();
if (demo) {
  // The demo's first-run scene is PLaMo's; a saved Chrome choice would hide it.
  backend = makeBackend('plamo');
  const { mountDemo } = await import('./demo');
  // The sample scenes assume a target, whatever a real panel left in storage.
  target = { tabId: 0, title: 'Weekly sync – Google Meet', windowId: windowId ?? 0 };
  targetGone = false;
  // The scenes are about a target on screen; the demo bar can switch to the off-target notice.
  activeTabId = target.tabId;
  mountDemo({
    subtitles,
    transcript,
    set: (s, text, r, missing, chrome, offTarget = false) => {
      state = s;
      message = text;
      modelMissing = missing;
      chromeAvailable = chrome;
      activeTabId = offTarget ? -1 : (target?.tabId ?? null);
      Object.assign(readiness, r);
      render();
    },
  });
}
log(`Chrome ${navigator.userAgent.match(/Chrome\/([\d.]+)/)?.[1] ?? '?'}, window ${windowId}`);

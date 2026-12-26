/*
 * Telegram Mini App integration. Everything degrades gracefully in a plain
 * browser: no init data, invites become ordinary links, haptics do nothing.
 */

interface WebApp {
  initData: string;
  initDataUnsafe: { start_param?: string; user?: { id: number; first_name?: string; username?: string }; chat_instance?: string; chat_type?: string };
  platform: string;
  ready(): void;
  expand(): void;
  isVersionAtLeast?(version: string): boolean;
  disableVerticalSwipes?(): void;
  enableVerticalSwipes?(): void;
  /** Bot API 6.2: Telegram asks before the app is closed. */
  enableClosingConfirmation?(): void;
  disableClosingConfirmation?(): void;
  setHeaderColor?(color: string): void;
  setBackgroundColor?(color: string): void;
  setBottomBarColor?(color: string): void;
  openTelegramLink?(url: string): void;
  openLink?(url: string): void;
  openInvoice?(url: string, callback?: (status: 'paid' | 'cancelled' | 'failed' | 'pending') => void): void;
  HapticFeedback?: {
    impactOccurred(style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft'): void;
    notificationOccurred(type: 'error' | 'success' | 'warning'): void;
  };
  BackButton?: { show(): void; hide(): void; onClick(callback: () => void): void };
  onEvent?(event: string, callback: () => void): void;
  /** Bot API 6.9: a few kilobytes kept on the player's account. */
  CloudStorage?: CloudStorage;
  /** Bot API 7.8: a story with a picture (a public https address). */
  shareToStory?(mediaUrl: string, params?: { text?: string; widget_link?: { url: string; name?: string } }): void;
  /** Bot API 8.0: the phone or computer saves the file at an https address (a data or blob address is refused). */
  downloadFile?(params: { url: string; file_name: string }, callback?: (accepted: boolean) => void): void;
  /** Bot API 8.0: sends a message the bot prepared (savePreparedInlineMessage) to a chat the player picks. */
  shareMessage?(id: string, callback?: (sent: boolean) => void): void;
  /** Bot API 6.9: lets the bot write to the player. */
  requestWriteAccess?(callback?: (granted: boolean) => void): void;
  /** Bot API 8.0: the game's icon on the phone's home screen. */
  addToHomeScreen?(): void;
  checkHomeScreenStatus?(callback?: (status: 'unsupported' | 'unknown' | 'added' | 'missed') => void): void;
  /** Bot API 8.0: the Mini App over the whole screen. */
  isFullscreen?: boolean;
  requestFullscreen?(): void;
  exitFullscreen?(): void;
}

export interface CloudStorage {
  setItem(key: string, value: string, callback?: (error: string | null, stored?: boolean) => void): void;
  getItems(keys: string[], callback: (error: string | null, values?: Record<string, string>) => void): void;
  removeItems?(keys: string[], callback?: (error: string | null, removed?: boolean) => void): void;
}

const webApp = (globalThis as { Telegram?: { WebApp?: WebApp } }).Telegram?.WebApp;

/** The account's cloud storage, inside a Telegram new enough to have it. */
export const cloudStorage = (): CloudStorage | null =>
  webApp && webApp.initData && webApp.isVersionAtLeast?.('6.9') ? (webApp.CloudStorage ?? null) : null;

/** True when running inside Telegram (the script is loaded in browsers too). */
export const inTelegram = Boolean(webApp?.initData);

/** Telegram's platform (ios, android, tdesktop, weba...), or 'browser' outside it. */
export const platform: string = inTelegram ? webApp!.platform || 'telegram' : 'browser';

/** The Mini App's t.me link, used for invitations. */
const APP_LINK: string = import.meta.env.VITE_TG_APP_LINK ?? 'https://t.me/pixel_dungeon_gamebot/pixel_dungeon';

export function initTelegram(background: string): void {
  if (!webApp || !inTelegram) return;
  webApp.ready();
  webApp.expand();
  const at = (version: string): boolean => webApp.isVersionAtLeast?.(version) ?? false;
  if (at('6.1')) {
    webApp.setHeaderColor?.(background);
    webApp.setBackgroundColor?.(background);
  }
  if (at('7.10')) webApp.setBottomBarColor?.(background);
  // Bot API 8.0: on a phone the game takes the whole screen however it was opened (BotFather's full-screen
  // setting reaches only the profile's «Open» button), unless the player turned that off in the settings.
  if (at('8.0') && /^(ios|android)/.test(webApp.platform) && wantsFullscreen()) webApp.requestFullscreen?.();
  // On a computer the full-screen mode (BotFather's setting, or a link's mode=fullscreen) is meant for phones: Telegram
  // Desktop then makes a window larger than what shows, cut off at the screen's edge and with no frame to move it by.
  // So there the game leaves it at once, for an ordinary window.
  else if (at('8.0') && !/^(ios|android)/.test(webApp.platform) && webApp.isFullscreen) webApp.exitFullscreen?.();
}

/*
 * During a run a swipe down must not close the Mini App, and closing it asks first (a thumb sliding down the map ends
 * runs). Outside a run both are off, so the title and the lists behave as Telegram's own do.
 */
let guarded = false;

/** Whether a run is under way: swipes disabled and the closing confirmation on while it is; both undone when it is not. */
export function guardRun(on: boolean): void {
  if (!webApp || !inTelegram || guarded === on) return;
  guarded = on;
  const at = (version: string): boolean => webApp.isVersionAtLeast?.(version) ?? false;
  if (at('7.7')) {
    if (on) webApp.disableVerticalSwipes?.();
    else webApp.enableVerticalSwipes?.();
  }
  if (at('6.2')) {
    if (on) webApp.enableClosingConfirmation?.();
    else webApp.disableClosingConfirmation?.();
  }
}

/** The player's choice about the whole screen, kept on this device: off unless the player turns it on (Telegram's full screen covers the game's top with its own buttons). */
function wantsFullscreen(): boolean {
  try {
    return localStorage.getItem('pd-fullscreen') === 'on';
  } catch {
    return false;
  }
}

let onBack: (() => void) | null = null;

/** Shows Telegram's back button with a handler, or hides it with null. */
export function backButton(handler: (() => void) | null): void {
  const button = webApp?.BackButton;
  if (!button || !inTelegram || !(webApp!.isVersionAtLeast?.('6.1') ?? false)) return;
  if (!onBack && handler) button.onClick(() => onBack?.());
  onBack = handler;
  if (handler) button.show();
  else button.hide();
}

/**
 * The room Telegram's own controls take at the top (`--pd-tg-top`, joined into `--safe-t` in game.css). In full screen on a
 * phone Telegram lays «Закрыть» and «⋮» over the page; its CSS variables for that may be missing or late, and then a window's
 * cross sat under those buttons. So the inset is worked out here from the Web App's numbers, with 56 px kept for the buttons
 * when Telegram gives none.
 */
function applySafeTop(): void {
  if (!webApp || !inTelegram) return;
  const app = webApp as unknown as { safeAreaInset?: { top?: number }; contentSafeAreaInset?: { top?: number } };
  const safe = app.safeAreaInset?.top ?? 0;
  const content = app.contentSafeAreaInset?.top ?? 0;
  let top = safe + content;
  if (webApp.isFullscreen && /^(ios|android)/.test(webApp.platform) && content === 0) top = Math.max(top, safe + 56);
  document.documentElement.style.setProperty('--pd-tg-top', `${top}px`);
}

if (webApp && inTelegram) {
  applySafeTop();
  for (const event of ['safeAreaChanged', 'contentSafeAreaChanged', 'fullscreenChanged', 'viewportChanged']) webApp.onEvent?.(event, applySafeTop);
}

/** Calls back when Telegram changes the safe areas or the viewport. */
export function onLayoutChange(callback: () => void): void {
  if (!webApp?.onEvent || !inTelegram) return;
  for (const event of ['viewportChanged', 'safeAreaChanged', 'contentSafeAreaChanged', 'fullscreenChanged']) {
    webApp.onEvent(event, callback);
  }
}

/** Calls back when Telegram changes the viewport (the app is folded, unfolded, resized): a swipe down on a phone starts with it. */
export function onViewportChange(callback: () => void): void {
  if (!webApp?.onEvent || !inTelegram) return;
  webApp.onEvent('viewportChanged', callback);
}

/** Calls back when Telegram minimises or restores the app (Bot API 8.0 «deactivated» / «activated»); nothing elsewhere. */
export function onActiveChange(callback: (active: boolean) => void): void {
  if (!webApp?.onEvent || !inTelegram) return;
  webApp.onEvent('activated', () => callback(true));
  webApp.onEvent('deactivated', () => callback(false));
}

/** Whether the game can go over the whole screen here: Telegram 8.0+, or a browser that allows it. */
export function canFullscreen(): boolean {
  if (inTelegram) return Boolean(webApp!.requestFullscreen && webApp!.isVersionAtLeast?.('8.0'));
  return Boolean(document.fullscreenEnabled && document.documentElement.requestFullscreen);
}

export function isFullscreen(): boolean {
  return inTelegram ? Boolean(webApp!.isFullscreen) : Boolean(document.fullscreenElement);
}

/** Over the whole screen, or back. */
export function setFullscreen(on: boolean): void {
  try {
    localStorage.setItem('pd-fullscreen', on ? 'on' : 'off');
  } catch {
    // For this session only.
  }
  if (inTelegram) {
    if (on) webApp!.requestFullscreen?.();
    else webApp!.exitFullscreen?.();
    return;
  }
  if (on) void document.documentElement.requestFullscreen?.().catch(() => undefined);
  else if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
}

export function initData(): string | undefined {
  return inTelegram ? webApp!.initData : undefined;
}

export function telegramName(): string | undefined {
  const user = webApp?.initDataUnsafe.user;
  return user ? user.first_name || user.username : undefined;
}

/** A room to join from the launch: `startapp=room_<id>` in Telegram or `?room=<id>` in a browser. */
export function invitedRoom(): string | null {
  const start = webApp?.initDataUnsafe.start_param;
  if (start?.startsWith('room_')) return start.slice('room_'.length);
  return new URLSearchParams(location.search).get('room');
}

/** A share link's gift to open from the launch (Pixel-Mart): `startapp=gift_<code>` in Telegram or `?gift=<code>` in a browser. */
export function invitedGift(): string | null {
  const start = webApp?.initDataUnsafe.start_param;
  if (start?.startsWith('gift_')) return start.slice('gift_'.length);
  return new URLSearchParams(location.search).get('gift');
}

/** True when the app was opened to play the daily dungeon (a shared result's link). */
export function launchedForDaily(): boolean {
  return /^daily(_r\d{1,15})?$/.test(webApp?.initDataUnsafe.start_param ?? '') || new URLSearchParams(location.search).has('daily');
}

/**
 * The player's own id, which a link they share carries so the one who opens it knows who invited them (the server then makes the two
 * friends who play, server/src/friends.ts); Telegram only. Not a secret: it is in every link the bot sends.
 */
const ownId = (): number | undefined => {
  const id = webApp?.initDataUnsafe.user?.id;
  return Number.isSafeInteger(id) && id! > 0 ? id : undefined;
};

/** The start parameter of a link the player shares: `daily` or (nothing) a plain invitation, with the player's id in it. */
export function inviteStart(kind?: 'daily'): string | undefined {
  const id = ownId();
  if (kind) return id ? `${kind}_r${id}` : kind;
  return id ? `ref_${id}` : undefined;
}

/** The invite a launch came from (`ref_<id>`, `daily_r<id>`), for the server to read; null for a launch from anywhere else. */
export function launchedByInvite(): string | null {
  const start = webApp?.initDataUnsafe.start_param ?? '';
  return /^(ref_|daily_r)\d{1,15}$/.test(start) ? start : null;
}

/** True when the app was opened from the bot's «you were passed» message: the day's board comes up (`startapp=boards`). */
export function launchedForBoards(): boolean {
  return webApp?.initDataUnsafe.start_param === 'boards' || new URLSearchParams(location.search).has('boards');
}

/**
 * The guide article a launch names: `startapp=guide_<id>` in Telegram (a link the bot's inline answers and /guide carry) or `?guide=<id>` in a
 * browser. Only the shape is checked here (the guide itself ignores an id it does not have); null for a launch from anywhere else.
 */
export function guideFromStart(start: string | undefined, search: string): string | null {
  const param = start?.startsWith('guide_') ? start.slice('guide_'.length) : new URLSearchParams(search).get('guide');
  return param && /^[a-z]{2,16}$/.test(param) ? param : null;
}

export function launchedForGuide(): string | null {
  return guideFromStart(webApp?.initDataUnsafe.start_param, location.search);
}

export function expeditionSlot(): string {
  return 'pd-expedition-' + (inTelegram ? ownId() ?? 'local' : 'local');
}

export function invitedExpedition(): string | null {
  const start = webApp?.initDataUnsafe.start_param;
  return start?.startsWith('exp_') ? start.slice(4) : new URLSearchParams(location.search).get('exp');
}

export function shareExpedition(code: string, text: string) {
  return share('exp_' + code, { exp: code }, text);
}

/** True when the app was opened from the bot's league message: the league's window comes up (`startapp=league`). */
export function launchedForLeague(): boolean {
  return webApp?.initDataUnsafe.start_param === 'league' || new URLSearchParams(location.search).has('league');
}

/** A circle to join from the launch: `startapp=c_<code>` in Telegram or `?c=<code>` in a browser (a circle's invite link). */
export function invitedCircle(): string | null {
  const start = webApp?.initDataUnsafe.start_param;
  const code = start?.startsWith('c_') ? start.slice(2) : new URLSearchParams(location.search).get('c');
  return code && /^[a-z0-9]{10}$/.test(code) ? code : null;
}

/** The group chat the game was opened from, if it was (the chat's mark comes signed in the init data: the server names the group's circle from it). */
export function launchedFromGroup(): { instance: string; type: string } | null {
  const data = webApp?.initDataUnsafe;
  return data?.chat_instance && data.chat_type && ['group', 'supergroup', 'channel'].includes(data.chat_type) ? { instance: data.chat_instance, type: data.chat_type } : null;
}

/** Sends a circle's invite link where the player picks (Telegram's share sheet; the clipboard elsewhere). */
export function shareCircle(code: string, text: string): Promise<'shared' | 'copied' | 'failed'> {
  return share(`c_${code}`, { c: code }, text);
}

/** Shares an invitation to a room; resolves to 'copied' when it went to the clipboard instead. */
export function shareInvite(room: string, text: string): Promise<'shared' | 'copied' | 'failed'> {
  return share(`room_${room}`, { room }, text);
}

/** Shares a daily dungeon result with a link that opens today's dungeon. */
export function shareDaily(text: string): Promise<'shared' | 'copied' | 'failed'> {
  return share(inviteStart('daily')!, { daily: '' }, text);
}

async function share(
  startParam: string, query: Record<string, string>, text: string,
): Promise<'shared' | 'copied' | 'failed'> {
  if (inTelegram && webApp!.openTelegramLink) {
    const link = `${APP_LINK}?startapp=${encodeURIComponent(startParam)}`;
    webApp!.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`);
    return 'shared';
  }
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  const link = url.toString();
  try {
    if (navigator.share) {
      await navigator.share({ title: document.title, text, url: link });
      return 'shared';
    }
  } catch {
    // Dismissed or unsupported: fall back to the clipboard.
  }
  try {
    await navigator.clipboard.writeText(link);
    return 'copied';
  } catch {
    return 'failed';
  }
}

/** Vibration on hits and finds, unless turned off in the settings (kept on this device). */
export const haptics = {
  on: ((): boolean => {
    try {
      return localStorage.getItem('pd-haptics') !== 'off';
    } catch {
      return true;
    }
  })(),
  set(on: boolean): void {
    this.on = on;
    try {
      localStorage.setItem('pd-haptics', on ? 'on' : 'off');
    } catch {
      // For this session only.
    }
  },
};

/**
 * What the phone's motor is asked to do (Telegram's HapticFeedback), weakest to strongest:
 *  - 'tick': a blow of mine that lands, a soft tap;
 *  - 'hit': a light impact (a hit taken, a ping);
 *  - 'hurt': a medium one (a trap, a curse, a mimic's jaws);
 *  - 'slam': a heavy one (a crushing blow taken, a boss's slam);
 *  - 'success' and 'error': the notification buzzes (a level-up, a boss slain; a death, a broken weapon).
 */
export type HapticKind = 'tick' | 'hit' | 'hurt' | 'slam' | 'success' | 'error';

const IMPACT: Partial<Record<HapticKind, 'soft' | 'light' | 'medium' | 'heavy'>> = { tick: 'soft', hit: 'light', hurt: 'medium', slam: 'heavy' };
const STRENGTH: Record<HapticKind, number> = { tick: 0, hit: 1, hurt: 2, slam: 3, success: 4, error: 5 };
/** After a request the motor is left alone this long (ms): only a stronger one goes through meanwhile. */
const HAPTIC_HOLD_MS = 140;
let hapticAt = -Infinity;
let hapticKind: HapticKind = 'tick';

/** Whether a request for `kind` at `now` goes through, noting it if it does (the rate limit: a flurry of blows is one buzz, not a drone). */
export function hapticAllowed(kind: HapticKind, now: number): boolean {
  const since = now - hapticAt;
  // A clock that went back (a virtual one in tests) starts the count over.
  if (since >= 0 && since < HAPTIC_HOLD_MS && STRENGTH[kind] <= STRENGTH[hapticKind]) return false;
  hapticAt = now;
  hapticKind = kind;
  return true;
}

export function haptic(kind: HapticKind): void {
  const feedback = webApp?.HapticFeedback;
  if (!feedback || !inTelegram || !haptics.on || !(webApp!.isVersionAtLeast?.('6.1') ?? false)) return;
  if (!hapticAllowed(kind, performance.now())) return;
  const impact = IMPACT[kind];
  if (impact) feedback.impactOccurred(impact);
  else feedback.notificationOccurred(kind === 'success' ? 'success' : 'error');
}

/**
 * Opens a Stars invoice (WebApp.openInvoice) and resolves to how it ended:
 * «paid», «cancelled», «failed» or «pending»; «failed» outside Telegram.
 */
export function openInvoice(link: string): Promise<'paid' | 'cancelled' | 'failed' | 'pending'> {
  return new Promise((resolve) => {
    if (!webApp?.openInvoice || !inTelegram || !(webApp.isVersionAtLeast?.('6.1') ?? false)) {
      resolve('failed');
      return;
    }
    webApp.openInvoice(link, (status) => resolve(status));
  });
}

/** Opens a web page outside the game: Telegram's own browser, or a new tab. */
export function openExternal(url: string): void {
  if (webApp?.openLink && inTelegram) webApp.openLink(url);
  else window.open(url, '_blank', 'noopener');
}

/** Opens a t.me link inside Telegram (a subscription's settings, a chat), or in a new tab elsewhere. */
export function openLink(url: string): void {
  if (webApp?.openTelegramLink && inTelegram) webApp.openTelegramLink(url);
  else window.open(url, '_blank', 'noopener');
}

const at = (version: string): boolean => inTelegram && (webApp?.isVersionAtLeast?.(version) ?? false);

/** The game's t.me link, opening at `start` (daily) or at the title. */
export const appLink = (start?: string): string => (start ? `${APP_LINK}?startapp=${encodeURIComponent(start)}` : APP_LINK);

/** Whether this Telegram can post a story from the game. */
export const canShareStory = (): boolean => at('7.8') && typeof webApp?.shareToStory === 'function';

/** A story with the picture at `url` and a caption (a link in it opens the game); `widget` is the link's button on the story (Telegram shows it to Premium senders). */
export function shareStory(url: string, text: string, widget?: { url: string; name?: string }): void {
  webApp?.shareToStory?.(url, { text: text.slice(0, 200), ...(widget ? { widget_link: widget } : {}) });
}

/** Whether this Telegram can save a file the game points it to. */
export const canDownloadFile = (): boolean => at('8.0') && typeof webApp?.downloadFile === 'function';

/**
 * Asks Telegram to save the file at `url` (which must be https: Telegram's script refuses any other) as `fileName`. Resolves to whether
 * the player let it; false where it cannot be asked.
 */
export function downloadFile(url: string, fileName: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (!webApp?.downloadFile || !canDownloadFile()) {
      resolve(false);
      return;
    }
    try {
      webApp.downloadFile({ url, file_name: fileName }, (accepted) => resolve(accepted));
    } catch {
      // A popup already open, a refused address: nothing was asked.
      resolve(false);
    }
  });
}

/** Whether this Telegram can send a message the bot prepared. */
export const canShareMessage = (): boolean => at('8.0') && typeof webApp?.shareMessage === 'function';

/** Sends the bot's prepared message to a chat the player picks; resolves to whether it went. */
export function shareMessage(id: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (!canShareMessage()) {
      resolve(false);
      return;
    }
    webApp!.shareMessage!(id, (sent) => resolve(Boolean(sent)));
  });
}

/** Asks the player to let the bot write to them; resolves to whether they did (or had already). */
export function requestWriteAccess(): Promise<boolean> {
  return new Promise((resolve) => {
    if (!at('6.9') || !webApp?.requestWriteAccess) {
      resolve(false);
      return;
    }
    webApp.requestWriteAccess((granted) => resolve(Boolean(granted)));
  });
}

/** Whether the game could still be put on the home screen («missed»: not there, and the phone can). */
export function homeScreenStatus(): Promise<'unsupported' | 'unknown' | 'added' | 'missed'> {
  return new Promise((resolve) => {
    if (!at('8.0') || !webApp?.checkHomeScreenStatus) {
      resolve('unsupported');
      return;
    }
    webApp.checkHomeScreenStatus((status) => resolve(status));
  });
}

export function addToHomeScreen(): void {
  if (at('8.0')) webApp?.addToHomeScreen?.();
}

/**
 * Singleton loader for the YouTube IFrame Player API.
 *
 * The script is injected at most once, `window.onYouTubeIframeAPIReady` is
 * wrapped (never clobbered) so multiple callers — including React StrictMode's
 * double effects — share one load, and failed/timed-out loads can be retried.
 */

const IFRAME_API_SRC = 'https://www.youtube.com/iframe_api';
const SCRIPT_ELEMENT_ID = 'voxstage-youtube-iframe-api';
const READY_HOOK_FLAG = '__voxstageReadyHook';
const DEFAULT_TIMEOUT_MS = 12000;
const READY_POLL_INTERVAL_MS = 120;

/** Minimal ambient typings for the parts of the YouTube IFrame API we use. */
declare global {
  namespace YT {
    interface PlayerVars {
      autoplay?: number;
      cc_load_policy?: number;
      controls?: number;
      disablekb?: number;
      enablejsapi?: number;
      fs?: number;
      iv_load_policy?: number;
      modestbranding?: number;
      playsinline?: number;
      rel?: number;
      origin?: string;
      start?: number;
      [key: string]: number | string | undefined;
    }

    interface PlayerEvent {
      target: Player;
    }

    interface OnStateChangeEvent {
      target: Player;
      data: number;
    }

    interface OnErrorEvent {
      target: Player;
      data: number;
    }

    interface PlayerOptions {
      width?: number | string;
      height?: number | string;
      videoId?: string;
      playerVars?: PlayerVars;
      events?: {
        onReady?: (event: PlayerEvent) => void;
        onStateChange?: (event: OnStateChangeEvent) => void;
        onPlaybackQualityChange?: (event: PlayerEvent & { data: string }) => void;
        onPlaybackRateChange?: (event: PlayerEvent & { data: number }) => void;
        onError?: (event: OnErrorEvent) => void;
        onApiChange?: (event: PlayerEvent) => void;
      };
    }

    const PlayerState: {
      readonly UNSTARTED: -1;
      readonly ENDED: 0;
      readonly PLAYING: 1;
      readonly PAUSED: 2;
      readonly BUFFERING: 3;
      readonly CUED: 5;
    };

    class Player {
      constructor(element: string | HTMLElement, options: PlayerOptions);
      playVideo(): void;
      pauseVideo(): void;
      stopVideo(): void;
      seekTo(seconds: number, allowSeekAhead: boolean): void;
      loadVideoById(videoId: string, startSeconds?: number): void;
      loadVideoById(options: { videoId: string; startSeconds?: number; endSeconds?: number }): void;
      cueVideoById(videoId: string, startSeconds?: number): void;
      getCurrentTime(): number;
      getDuration(): number;
      getVideoLoadedFraction(): number;
      getPlayerState(): number;
      getVolume(): number;
      setVolume(volume: number): void;
      mute(): void;
      unMute(): void;
      isMuted(): boolean;
      getVideoData?(): { video_id?: string; title?: string; author?: string };
      destroy(): void;
    }
  }

  interface Window {
    YT?: typeof YT;
    onYouTubeIframeAPIReady?: () => void;
  }
}

export type YouTubeApi = typeof YT;
export type YouTubePlayer = YT.Player;
export type YouTubePlayerOptions = YT.PlayerOptions;

type ReadyHook = (() => void) & { [READY_HOOK_FLAG]?: boolean };

interface PendingLoad {
  promise: Promise<YouTubeApi>;
  resolve: (api: YouTubeApi) => void;
  reject: (error: Error) => void;
  timeoutTimer: ReturnType<typeof setTimeout> | null;
  pollTimer: ReturnType<typeof setTimeout> | null;
}

let pendingLoad: PendingLoad | null = null;

function browserGlobalsAvailable(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

function getReadyApi(): YouTubeApi | null {
  if (!browserGlobalsAvailable()) return null;
  const api = window.YT;
  if (api && typeof api.Player === 'function' && api.PlayerState) {
    return api;
  }
  return null;
}

function clearPendingTimers(pending: PendingLoad): void {
  if (pending.timeoutTimer !== null) {
    clearTimeout(pending.timeoutTimer);
    pending.timeoutTimer = null;
  }
  if (pending.pollTimer !== null) {
    clearTimeout(pending.pollTimer);
    pending.pollTimer = null;
  }
}

function settleReady(api: YouTubeApi): void {
  if (!pendingLoad) return;
  const current = pendingLoad;
  pendingLoad = null;
  clearPendingTimers(current);
  current.resolve(api);
}

function failPending(error: Error): void {
  if (!pendingLoad) return;
  const current = pendingLoad;
  pendingLoad = null;
  clearPendingTimers(current);
  current.reject(error);
}

/**
 * Polling safety net in case the global ready hook fired before our wrapper
 * was installed (or another script overwrote `onYouTubeIframeAPIReady`).
 */
function pollForReady(): void {
  const pending = pendingLoad;
  if (!pending) return;
  const api = getReadyApi();
  if (api) {
    settleReady(api);
    return;
  }
  pending.pollTimer = setTimeout(pollForReady, READY_POLL_INTERVAL_MS);
}

/**
 * Install a single global `onYouTubeIframeAPIReady` hook that chains any
 * previously installed handler. Safe to call repeatedly (StrictMode, HMR).
 */
function ensureReadyHook(): void {
  const existing = window.onYouTubeIframeAPIReady as ReadyHook | undefined;
  if (existing && existing[READY_HOOK_FLAG]) return;

  const hook: ReadyHook = () => {
    try {
      existing?.();
    } catch {
      // A third-party ready handler threw — never let it break our load.
    }
    const api = getReadyApi();
    if (api) settleReady(api);
  };
  hook[READY_HOOK_FLAG] = true;
  window.onYouTubeIframeAPIReady = hook;
}

function findExistingScript(): HTMLScriptElement | null {
  const byId = document.getElementById(SCRIPT_ELEMENT_ID);
  if (byId) return byId as HTMLScriptElement;
  return document.querySelector<HTMLScriptElement>('script[src*="youtube.com/iframe_api"]');
}

function injectIframeApiScript(): void {
  if (findExistingScript()) return;

  const script = document.createElement('script');
  script.id = SCRIPT_ELEMENT_ID;
  script.src = IFRAME_API_SRC;
  script.async = true;
  script.dataset.voxstageLoaded = '';
  script.addEventListener('load', () => {
    script.dataset.voxstageLoaded = 'true';
    const api = getReadyApi();
    if (api) settleReady(api);
  });
  script.addEventListener('error', () => {
    script.remove();
    failPending(
      new Error(
        'Could not load the YouTube IFrame API. Check your connection or ad blocker and try again.'
      )
    );
  });
  (document.head || document.documentElement).appendChild(script);
}

/**
 * Load the YouTube IFrame API once and resolve with `window.YT`.
 *
 * @param timeoutMs How long to wait before rejecting (default 12s).
 */
export function loadYouTubeIframeAPI(timeoutMs: number = DEFAULT_TIMEOUT_MS): Promise<YouTubeApi> {
  if (!browserGlobalsAvailable()) {
    return Promise.reject(new Error('The YouTube IFrame API is only available in the browser.'));
  }

  const ready = getReadyApi();
  if (ready) return Promise.resolve(ready);

  if (pendingLoad) return pendingLoad.promise;

  const effectiveTimeout =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;

  let resolveFn!: (api: YouTubeApi) => void;
  let rejectFn!: (error: Error) => void;
  const promise = new Promise<YouTubeApi>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });

  const pending: PendingLoad = {
    promise,
    resolve: resolveFn,
    reject: rejectFn,
    timeoutTimer: null,
    pollTimer: null,
  };
  pendingLoad = pending;

  pending.timeoutTimer = setTimeout(() => {
    if (pendingLoad !== pending) return;
    // Drop the script tag we injected if it has not finished loading yet, so a
    // later retry can inject it again cleanly.
    const script = findExistingScript();
    if (script && script.id === SCRIPT_ELEMENT_ID && !script.dataset.voxstageLoaded) {
      script.remove();
    }
    failPending(
      new Error(
        'The YouTube IFrame API took too long to load. Check your connection or ad blocker and try again.'
      )
    );
  }, effectiveTimeout);

  ensureReadyHook();
  injectIframeApiScript();
  pollForReady();

  return promise;
}

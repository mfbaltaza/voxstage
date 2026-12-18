import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ListMusic,
  LoaderCircle,
  Music2,
  Play,
  RefreshCw,
  Search,
  SkipForward,
  TriangleAlert,
} from 'lucide-react';
import { telemetryBuffer } from '../audio/telemetry';
import { useAppStore } from '../store/useAppStore';
import { loadYouTubeIframeAPI } from '../youtube/youtubeApi';
import type { YouTubePlayer } from '../youtube/youtubeApi';
import { buildYouTubeKaraokeSearchUrl } from '../youtube/urlParser';
import type { TrackItem } from '../types';

/* -------------------------------------------------------------------------- */
/*                                  Helpers                                   */
/* -------------------------------------------------------------------------- */

/** Mirrors `YT.PlayerState` without needing the API loaded yet. */
const PLAYER_STATE = {
  UNSTARTED: -1,
  ENDED: 0,
  PLAYING: 1,
  PAUSED: 2,
  BUFFERING: 3,
  CUED: 5,
} as const;

const ERROR_MESSAGES: Record<number, string> = {
  2: 'That video ID looks invalid. Try a different YouTube link.',
  5: 'The YouTube HTML5 player hit an error. Retry or switch to the backup karaoke video.',
  100: 'This video is unavailable — it may be private, removed, or region-locked.',
  101: 'The uploader disabled embedding for this video. Try the backup karaoke video.',
  150: 'The uploader disabled embedding for this video. Try the backup karaoke video.',
};

function describePlayerError(code: number): string {
  return (
    ERROR_MESSAGES[code] ??
    'YouTube could not play this video. Retry or try the backup karaoke video.'
  );
}

function thumbnailForVideo(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

function readPlayerTime(player: YouTubePlayer): number | null {
  try {
    const t = player.getCurrentTime();
    return typeof t === 'number' && Number.isFinite(t) && t >= 0 ? t : null;
  } catch {
    return null;
  }
}

function readPlayerDuration(player: YouTubePlayer): number | null {
  try {
    const d = player.getDuration();
    return typeof d === 'number' && Number.isFinite(d) && d > 0 ? d : null;
  } catch {
    return null;
  }
}

/**
 * Authoritative playback clock shared between the YouTube player events and
 * the rAF loop. `position` is what the rest of the app reads through
 * `telemetryBuffer.playbackTimeSec`.
 */
interface PlaybackClock {
  /** True only while the player is actively advancing (not buffering/paused). */
  active: boolean;
  /** Smoothed playback position in seconds. */
  position: number;
  /** Last raw `getCurrentTime()` reading the interpolation is anchored to. */
  anchorRaw: number;
  /** `performance.now()` when `anchorRaw` was last observed to change. */
  anchorWallMs: number;
  /** Last known duration in seconds. */
  duration: number;
  /** Frame counter for throttled duration polling. */
  frames: number;
}

/** Max seconds the clock may extrapolate past YouTube's last raw timestamp. */
const MAX_EXTRAPOLATION_SEC = 0.6;

function createClock(): PlaybackClock {
  return {
    active: false,
    position: 0,
    anchorRaw: 0,
    anchorWallMs: 0,
    duration: 0,
    frames: 0,
  };
}

function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 75;
  return Math.max(0, Math.min(100, Math.round(volume)));
}

/**
 * Persistent YouTube IFrame stage for VOXSTAGE.
 *
 * - Mounts one YouTube IFrame Player that is never `display:none` and never
 *   smaller than 200x200 (the IFrame API minimum).
 * - Drives a smooth rAF playback clock in `telemetryBuffer`.
 * - Offers one-click backup karaoke videos + a YouTube search link on embed errors.
 */
export function YouTubeStage() {
  const currentTrack = useAppStore((s) => s.currentTrack);
  const musicVolume = useAppStore((s) => s.musicVolume);
  const isPlaying = useAppStore((s) => s.isPlaying);
  const playerError = useAppStore((s) => s.playerError);
  const seekRequestSec = useAppStore((s) => s.seekRequestSec);
  const playToggleSeq = useAppStore((s) => s.playToggleSeq);
  const restartSeq = useAppStore((s) => s.restartSeq);
  const resultsOpen = useAppStore((s) => s.resultsOpen);

  const setPlayerError = useAppStore((s) => s.setPlayerError);
  const openDrawerTab = useAppStore((s) => s.openDrawerTab);
  const requestPlayToggle = useAppStore((s) => s.requestPlayToggle);

  /** React-managed wrapper; the YouTube iframe lives inside a node we create imperatively. */
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YouTubePlayer | null>(null);
  const playerReadyRef = useRef(false);
  const [playerReady, setPlayerReady] = useState(false);
  /** Re-runs the player bootstrap after an API load failure (Retry button). */
  const [initSeq, setInitSeq] = useState(0);
  const [playerState, setPlayerState] = useState<number | null>(null);

  const clockRef = useRef<PlaybackClock>(createClock());
  const lastTrackRef = useRef<TrackItem | null>(null);
  const loadedTrackRef = useRef<TrackItem | null>(null);
  const initialTrackHandledRef = useRef(false);
  const desiredAutoplayRef = useRef(true);
  const bootNowRef = useRef<(() => void) | null>(null);

  const lastPlayToggleSeqRef = useRef(playToggleSeq);
  const lastRestartSeqRef = useRef(restartSeq);

  /* ------------------------------------------------------------------ */
  /*  Player state / error handlers (stable, read fresh store state)     */
  /* ------------------------------------------------------------------ */

  const applyDuration = useCallback((player: YouTubePlayer) => {
    const duration = readPlayerDuration(player);
    if (duration === null) return;
    const clock = clockRef.current;
    clock.duration = duration;
    telemetryBuffer.playbackDurationSec = duration;
    const store = useAppStore.getState();
    if (Math.abs(store.durationSec - duration) > 0.2) {
      store.setDurationSec(duration);
    }
  }, []);

  const handleStateChange = useCallback(
    (target: YouTubePlayer, state: number) => {
      const clock = clockRef.current;
      const store = useAppStore.getState();
      const now = performance.now();
      const raw = readPlayerTime(target);
      setPlayerState(state);

      switch (state) {
        case PLAYER_STATE.PLAYING: {
          if (raw !== null) {
            clock.anchorRaw = raw;
            clock.anchorWallMs = now;
            clock.position = raw;
          }
          clock.active = true;
          applyDuration(target);
          store.setIsPlaying(true);
          if (store.playerError) store.setPlayerError(null);
          break;
        }
        case PLAYER_STATE.ENDED: {
          clock.active = false;
          const duration = readPlayerDuration(target);
          if (duration !== null) clock.duration = duration;
          clock.position = clock.duration > 0 ? clock.duration : (raw ?? clock.position);
          telemetryBuffer.isPlaying = false;
          telemetryBuffer.playbackTimeSec = clock.position;
          if (clock.duration > 0) telemetryBuffer.playbackDurationSec = clock.duration;
          store.setIsPlaying(false);
          if (store.currentTrack && !store.playerError) {
            store.setResultsOpen(true);
          }
          break;
        }
        case PLAYER_STATE.PAUSED:
        case PLAYER_STATE.CUED:
        case PLAYER_STATE.UNSTARTED: {
          clock.active = false;
          if (raw !== null) {
            clock.position = raw;
            clock.anchorRaw = raw;
            clock.anchorWallMs = now;
          }
          telemetryBuffer.isPlaying = false;
          telemetryBuffer.playbackTimeSec = clock.position;
          applyDuration(target);
          store.setIsPlaying(false);
          break;
        }
        case PLAYER_STATE.BUFFERING: {
          // Freeze the clock while buffering but keep the transport in "playing"
          // mode so the UI doesn't flicker between play/pause.
          clock.active = false;
          if (raw !== null) {
            clock.position = raw;
            clock.anchorRaw = raw;
            clock.anchorWallMs = now;
          }
          telemetryBuffer.isPlaying = false;
          telemetryBuffer.playbackTimeSec = clock.position;
          applyDuration(target);
          break;
        }
        default:
          break;
      }
    },
    [applyDuration]
  );

  const handlePlayerError = useCallback((code: number) => {
    const clock = clockRef.current;
    clock.active = false;
    telemetryBuffer.isPlaying = false;
    const store = useAppStore.getState();
    store.setIsPlaying(false);
    store.setPlayerError({ code, message: describePlayerError(code) });
  }, []);

  /* ------------------------------------------------------------------ */
  /*  Create / destroy the persistent YouTube player                     */
  /* ------------------------------------------------------------------ */

  useEffect(() => {
    let cancelled = false;
    let createdPlayer: YouTubePlayer | null = null;
    const wrapper = wrapperRef.current;
    if (!wrapper) return;

    const boot = async () => {
      try {
        const api = await loadYouTubeIframeAPI();
        if (cancelled || !wrapperRef.current) return;

        // Give YouTube a child node it can replace with its iframe. React only
        // manages the wrapper div, so the DOM swap never confuses reconciliation.
        const mountNode = document.createElement('div');
        wrapperRef.current.appendChild(mountNode);

        createdPlayer = new api.Player(mountNode, {
          width: '100%',
          height: '100%',
          playerVars: {
            autoplay: 0,
            cc_load_policy: 0,
            controls: 0,
            disablekb: 1,
            enablejsapi: 1,
            fs: 0,
            iv_load_policy: 3,
            modestbranding: 1,
            playsinline: 1,
            rel: 0,
            origin: window.location.origin,
          },
          events: {
            onReady: (event) => {
              if (cancelled) return;
              const target = event.target;
              playerRef.current = target;
              playerReadyRef.current = true;
              setPlayerReady(true);
              const store = useAppStore.getState();
              if (store.playerError) store.setPlayerError(null);
              try {
                target.setVolume(clampVolume(store.musicVolume));
              } catch {
                // Volume can only be set once the player is ready; ignore races.
              }
            },
            onStateChange: (event) => {
              if (cancelled) return;
              const target = event.target ?? playerRef.current;
              if (!target) return;
              handleStateChange(target, Number(event.data));
            },
            onError: (event) => {
              if (cancelled) return;
              handlePlayerError(Number(event.data));
            },
          },
        });
        playerRef.current = createdPlayer;
      } catch (err) {
        if (cancelled) return;
        playerReadyRef.current = false;
        playerRef.current = null;
        const store = useAppStore.getState();
        store.setIsPlaying(false);
        store.setPlayerError({
          code: -1,
          message:
            err instanceof Error && err.message
              ? err.message
              : 'Could not load the YouTube player. Check your connection and try again.',
        });
      }
    };

    let bootStarted = false;
    let rafId = 0;
    let idleId: number | null = null;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const clearScheduledBoot = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (idleId !== null && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId);
        idleId = null;
      }
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
    };

    const startBoot = () => {
      if (cancelled || bootStarted) return;
      bootStarted = true;
      clearScheduledBoot();
      void boot();
    };

    bootNowRef.current = startBoot;

    // Defer YouTube IFrame API bootstrap until after initial paint so the cued
    // poster paints immediately (fast FCP/LCP). Explicit retries or user play
    // intents call `bootNowRef.current()` to start immediately.
    if (initSeq > 0) {
      startBoot();
    } else {
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        if (cancelled || bootStarted) return;
        if (typeof window.requestIdleCallback === 'function') {
          idleId = window.requestIdleCallback(
            () => {
              idleId = null;
              startBoot();
            },
            { timeout: 1200 }
          );
        } else {
          timerId = setTimeout(() => {
            timerId = null;
            startBoot();
          }, 150);
        }
      });
    }

    return () => {
      cancelled = true;
      clearScheduledBoot();
      if (bootNowRef.current === startBoot) bootNowRef.current = null;
      playerReadyRef.current = false;
      playerRef.current = null;
      loadedTrackRef.current = null;
      clockRef.current.active = false;
      telemetryBuffer.isPlaying = false;
      setPlayerReady(false);
      setPlayerState(null);
      const target = createdPlayer;
      createdPlayer = null;
      if (target) {
        try {
          target.destroy();
        } catch {
          // The iframe may already be gone (StrictMode / fast refresh).
        }
      }
      if (wrapperRef.current) wrapperRef.current.innerHTML = '';
    };
  }, [initSeq, handleStateChange, handlePlayerError]);

  /* ------------------------------------------------------------------ */
  /*  Track changes → cue the first track paused, autoplay later picks   */
  /* ------------------------------------------------------------------ */

  useEffect(() => {
    const clock = clockRef.current;
    const now = performance.now();
    clock.active = false;
    telemetryBuffer.isPlaying = false;

    if (!currentTrack) {
      lastTrackRef.current = null;
      loadedTrackRef.current = null;
      clock.position = 0;
      clock.anchorRaw = 0;
      clock.anchorWallMs = now;
      clock.duration = 0;
      telemetryBuffer.playbackTimeSec = 0;
      telemetryBuffer.playbackDurationSec = 0;
      return;
    }

    const store = useAppStore.getState();

    // A brand-new track object: decide intent, clear pending seeks, reset the clock.
    if (lastTrackRef.current !== currentTrack) {
      lastTrackRef.current = currentTrack;
      if (!initialTrackHandledRef.current) {
        initialTrackHandledRef.current = true;
        // The app cues the first track of the session paused; if something was
        // already playing, respect that instead.
        desiredAutoplayRef.current = store.isPlaying;
      } else {
        // Every explicit selection after that (Play Now, Next, queue) starts playback.
        desiredAutoplayRef.current = true;
      }

      if (store.seekRequestSec !== null) store.clearSeekRequest();
      if (store.durationSec !== 0) store.setDurationSec(0);
      if (store.resultsOpen) store.setResultsOpen(false);

      loadedTrackRef.current = null;
      clock.position = 0;
      clock.anchorRaw = 0;
      clock.anchorWallMs = now;
      clock.duration = 0;
      telemetryBuffer.playbackTimeSec = 0;
      telemetryBuffer.playbackDurationSec = 0;
    }

    // Wait for onReady; when `playerReady` flips true this effect runs again.
    if (!playerReady) {
      if (desiredAutoplayRef.current) bootNowRef.current?.();
      return;
    }
    const player = playerRef.current;
    if (!player) return;
    // Already dispatched to (or currently playing on) this player instance.
    if (loadedTrackRef.current === currentTrack) return;
    loadedTrackRef.current = currentTrack;

    const autoplay = desiredAutoplayRef.current;
    try {
      if (autoplay) {
        // Optimistic playing state avoids a play-overlay flash while buffering.
        store.setIsPlaying(true);
        player.loadVideoById(currentTrack.videoId, 0);
      } else {
        store.setIsPlaying(false);
        player.cueVideoById(currentTrack.videoId, 0);
      }
    } catch (err) {
      console.error('[VOXSTAGE] Failed to send video to the YouTube player:', err);
      store.setIsPlaying(false);
      store.setPlayerError({
        code: -1,
        message: 'Could not send the video to the YouTube player. Press Retry to try again.',
      });
    }
  }, [currentTrack, playerReady]);

  /* ------------------------------------------------------------------ */
  /*  Music volume                                                       */
  /* ------------------------------------------------------------------ */

  useEffect(() => {
    const player = playerRef.current;
    if (!player || !playerReady) return;
    try {
      player.setVolume(clampVolume(musicVolume));
    } catch {
      // Ignore races while the player is tearing down.
    }
  }, [musicVolume, playerReady]);

  /* ------------------------------------------------------------------ */
  /*  Transport intents: seek, play/pause toggle, restart                */
  /* ------------------------------------------------------------------ */

  useEffect(() => {
    if (seekRequestSec === null) return;
    const player = playerRef.current;
    if (!player || !playerReadyRef.current) return; // wait until the player is ready

    const store = useAppStore.getState();
    if (!store.currentTrack) {
      store.clearSeekRequest();
      return;
    }

    const target = Math.max(0, Number.isFinite(seekRequestSec) ? seekRequestSec : 0);
    const clock = clockRef.current;
    const now = performance.now();
    try {
      player.seekTo(target, true);
    } catch (err) {
      console.error('[VOXSTAGE] Seek failed:', err);
    }
    clock.position = target;
    clock.anchorRaw = target;
    clock.anchorWallMs = now;
    telemetryBuffer.playbackTimeSec = target;
    store.clearSeekRequest();
  }, [seekRequestSec, playerReady]);

  useEffect(() => {
    if (playToggleSeq === lastPlayToggleSeqRef.current) return;
    lastPlayToggleSeqRef.current = playToggleSeq;

    const player = playerRef.current;
    const store = useAppStore.getState();
    if (!store.currentTrack || store.playerError) return;
    if (!player || !playerReadyRef.current) {
      desiredAutoplayRef.current = true;
      bootNowRef.current?.();
      return;
    }

    let state: number = PLAYER_STATE.UNSTARTED;
    try {
      state = player.getPlayerState();
    } catch {
      return;
    }

    try {
      if (state === PLAYER_STATE.PLAYING || state === PLAYER_STATE.BUFFERING) {
        player.pauseVideo();
      } else {
        if (state === PLAYER_STATE.ENDED) {
          const clock = clockRef.current;
          clock.position = 0;
          clock.anchorRaw = 0;
          clock.anchorWallMs = performance.now();
          telemetryBuffer.playbackTimeSec = 0;
          player.seekTo(0, true);
        }
        player.playVideo();
      }
    } catch (err) {
      console.error('[VOXSTAGE] Play/pause toggle failed:', err);
    }
  }, [playToggleSeq]);

  useEffect(() => {
    if (restartSeq === lastRestartSeqRef.current) return;
    lastRestartSeqRef.current = restartSeq;

    const player = playerRef.current;
    const store = useAppStore.getState();
    if (!store.currentTrack) return;
    if (!player || !playerReadyRef.current) {
      desiredAutoplayRef.current = true;
      bootNowRef.current?.();
      return;
    }

    const clock = clockRef.current;
    const now = performance.now();
    clock.position = 0;
    clock.anchorRaw = 0;
    clock.anchorWallMs = now;
    telemetryBuffer.playbackTimeSec = 0;
    if (store.seekRequestSec !== null) store.clearSeekRequest();

    try {
      player.seekTo(0, true);
      player.playVideo();
    } catch (err) {
      console.error('[VOXSTAGE] Restart failed:', err);
    }
  }, [restartSeq]);

  /* ------------------------------------------------------------------ */
  /*  Smooth requestAnimationFrame playback clock                        */
  /* ------------------------------------------------------------------ */

  useEffect(() => {
    let raf = 0;

    const tick = () => {
      raf = requestAnimationFrame(tick);
      const clock = clockRef.current;
      const player = playerRef.current;
      if (!player || !playerReadyRef.current) {
        clock.active = false;
        telemetryBuffer.isPlaying = false;
        return;
      }

      const now = performance.now();
      clock.frames++;

      if (clock.active) {
        const raw = readPlayerTime(player);
        if (raw !== null) {
          // Re-anchor whenever YouTube's clock moves, then interpolate forward
          // between (possibly quantized) API updates for a buttery-smooth clock.
          if (Math.abs(raw - clock.anchorRaw) > 0.001) {
            clock.anchorRaw = raw;
            clock.anchorWallMs = now;
          }
          const elapsedSec = Math.max(0, (now - clock.anchorWallMs) / 1000);
          let next = clock.anchorRaw + Math.min(elapsedSec, MAX_EXTRAPOLATION_SEC);
          if (clock.duration > 0) next = Math.min(next, clock.duration);
          clock.position = Math.max(0, next);
        }
        // Poll duration a few times per second (it can arrive after PLAYING on livestreams).
        if (clock.frames % 15 === 0) applyDuration(player);
      }

      telemetryBuffer.playbackTimeSec = clock.position;
      telemetryBuffer.playbackDurationSec = clock.duration;
      telemetryBuffer.isPlaying = clock.active;
    };

    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      clockRef.current.active = false;
      telemetryBuffer.isPlaying = false;
    };
  }, [applyDuration]);

  /* ------------------------------------------------------------------ */
  /*  Error overlay actions                                              */
  /* ------------------------------------------------------------------ */

  const backups = useMemo(() => {
    if (!currentTrack) return [];
    return (currentTrack.backupVideoIds ?? []).filter(
      (id) => Boolean(id) && id !== currentTrack.videoId
    );
  }, [currentTrack]);

  const karaokeSearchUrl = useMemo(() => {
    if (!currentTrack) return buildYouTubeKaraokeSearchUrl('', 'karaoke');
    const artist =
      currentTrack.artist && currentTrack.artist !== 'Unknown Artist' ? currentTrack.artist : '';
    const query = `${artist} ${currentTrack.title}`.trim();
    return buildYouTubeKaraokeSearchUrl(query, 'karaoke');
  }, [currentTrack]);

  const handleTryBackup = () => {
    if (!currentTrack || backups.length === 0) return;
    const [nextVideoId, ...rest] = backups;
    const nextTrack: TrackItem = {
      ...currentTrack,
      videoId: nextVideoId,
      backupVideoIds: [...rest, currentTrack.videoId],
      thumbnailUrl: thumbnailForVideo(nextVideoId),
    };
    useAppStore.getState().playTrack(nextTrack);
  };

  const handleRetry = () => {
    setPlayerError(null);
    const store = useAppStore.getState();
    const track = store.currentTrack;
    const player = playerRef.current;
    if (!player || !playerReadyRef.current) {
      // The API script or player never came up — rebuild the player from scratch.
      setInitSeq((n) => n + 1);
      return;
    }
    if (!track) return;

    const clock = clockRef.current;
    const now = performance.now();
    clock.active = false;
    clock.position = 0;
    clock.anchorRaw = 0;
    clock.anchorWallMs = now;
    clock.duration = 0;
    telemetryBuffer.isPlaying = false;
    telemetryBuffer.playbackTimeSec = 0;
    telemetryBuffer.playbackDurationSec = 0;
    store.setIsPlaying(true);
    store.setDurationSec(0);
    try {
      player.loadVideoById(track.videoId, 0);
    } catch (err) {
      console.error('[VOXSTAGE] Retry failed:', err);
      store.setIsPlaying(false);
      store.setPlayerError({
        code: -1,
        message: 'Could not reload the video. Press Retry to rebuild the player.',
      });
    }
  };

  /* ------------------------------------------------------------------ */
  /*  Render — pure 16:9 hero stage, zero lower-third overlays           */
  /* ------------------------------------------------------------------ */

  const showError = Boolean(playerError);
  const showLoading = !playerReady && !playerError && !currentTrack;
  const showIdle = !currentTrack && !playerError && playerReady;
  const isCuedOrBooting =
    !playerReady || playerState === null || playerState === PLAYER_STATE.CUED;
  const showPaused =
    Boolean(currentTrack) &&
    !playerError &&
    !isPlaying &&
    !resultsOpen &&
    (isCuedOrBooting || playerState === PLAYER_STATE.PAUSED);
  const showCuedPoster = showPaused && isCuedOrBooting;

  return (
    <div
      className="stage-video-frame relative min-h-[200px] min-w-[200px] overflow-hidden rounded-xl bg-black ring-1 ring-white/[0.08] shadow-[0_24px_64px_-20px_rgba(0,0,0,0.85)]"
      data-stage-frame=""
    >
      {/* YouTube IFrame mount — always rendered, never display:none, >= 200x200 */}
      <div
        ref={wrapperRef}
        className="absolute inset-0 h-full w-full bg-black [&>iframe]:absolute [&>iframe]:inset-0 [&>iframe]:h-full [&>iframe]:w-full [&>iframe]:border-0"
      />

      {/* Cued poster: clean studio cover before playback starts */}
      {showCuedPoster && currentTrack && (
        <div className="pointer-events-none absolute inset-0 z-[1] overflow-hidden bg-[#0C0C0E]">
          {currentTrack.thumbnailUrl && (
            <img
              src={currentTrack.thumbnailUrl}
              alt=""
              width={480}
              height={360}
              fetchPriority="high"
              decoding="async"
              draggable={false}
              className="h-full w-full scale-[1.03] object-cover opacity-55"
            />
          )}
          <div className="absolute inset-0 bg-[radial-gradient(95%_90%_at_50%_40%,rgba(12,12,14,0.22)_0%,rgba(12,12,14,0.72)_68%,rgba(12,12,14,0.92)_100%)]" />
        </div>
      )}

      {/* Soft scrim while paused mid-song */}
      {showPaused && !showCuedPoster && (
        <div className="pointer-events-none absolute inset-0 z-[1] bg-[#0C0C0E]/35" />
      )}

      {/* Loading */}
      {showLoading && (
        <div className="pointer-events-none absolute inset-0 z-[2] flex flex-col items-center justify-center gap-2.5 bg-[#0C0C0E] text-center">
          <LoaderCircle className="h-6 w-6 animate-spin text-[#F5A623]" aria-hidden="true" />
          <p className="text-[12.5px] font-medium tracking-wide text-[#9A968E]">
            Warming up the stage…
          </p>
        </div>
      )}

      {/* Idle — no song loaded yet */}
      {showIdle && (
        <div className="pointer-events-auto absolute inset-0 z-[3] flex flex-col items-center justify-center gap-3.5 bg-[#0C0C0E] p-6 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[#F5A623]/30 bg-[#F5A623]/12 text-[#F5A623]">
            <Music2 className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <p className="font-display text-xl font-bold tracking-tight text-[#F2EFE9]">
              The stage is open
            </p>
            <p className="mx-auto mt-1 max-w-sm text-[13px] leading-relaxed text-[#9A968E]">
              Pick a song from the curated karaoke library or paste any YouTube karaoke link to
              start singing.
            </p>
          </div>
          <button
            type="button"
            onClick={() => openDrawerTab('queue')}
            title="Open the Song Queue & Curated Karaoke Library (Q)"
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#F5A623] px-4 py-2 text-[13px] font-semibold text-[#0C0C0E] transition-colors hover:bg-[#f7b546] active:scale-[0.98]"
          >
            <ListMusic className="h-4 w-4" aria-hidden="true" />
            Choose a Song
          </button>
        </div>
      )}

      {/* Paused / cued — centered play affordance (never shown during playback) */}
      {showPaused && (
        <div className="pointer-events-none absolute left-1/2 top-[44%] z-[25] flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-3">
          <button
            type="button"
            onClick={requestPlayToggle}
            title="Play song (Space)"
            aria-label="Play song"
            className="pointer-events-auto flex h-16 w-16 items-center justify-center rounded-full border border-[#FDE68A]/35 bg-[#F5A623] text-[#0C0C0E] shadow-[0_16px_44px_-8px_rgba(245,166,35,0.6)] transition-transform hover:scale-105 hover:bg-[#f7b546] active:scale-95"
          >
            <Play className="ml-1 h-7 w-7" fill="currentColor" aria-hidden="true" />
          </button>
          {showCuedPoster && currentTrack && (
            <div className="rounded-lg border border-white/10 bg-[#141417]/88 px-3.5 py-1.5 text-center backdrop-blur-md">
              <p className="font-display text-[14px] font-bold leading-tight text-[#F2EFE9]">
                {currentTrack.title}
              </p>
              <p className="mt-0.5 text-[11.5px] text-[#9A968E]">
                {currentTrack.artist} · Press Space to sing
              </p>
            </div>
          )}
        </div>
      )}

      {/* Error overlay */}
      {showError && playerError && (
        <div
          role="alert"
          className="pointer-events-auto absolute inset-0 z-[35] flex flex-col items-center justify-center gap-3 bg-[#0C0C0E]/96 p-6 text-center"
        >
          <div className="flex items-center justify-center gap-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#E5484D]/35 bg-[#E5484D]/15 text-[#E5484D]">
              <TriangleAlert className="h-4 w-4" aria-hidden="true" />
            </span>
            <p className="font-display text-[15px] font-bold tracking-tight text-[#F2EFE9]">
              Video unavailable
            </p>
            {playerError.code > 0 && (
              <span
                className="rounded border border-[#26262C] bg-[#1C1C21] px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-[#9A968E]"
                title="YouTube player error code"
              >
                Error {playerError.code}
              </span>
            )}
          </div>

          <p className="mx-auto line-clamp-2 max-w-md text-[12.5px] leading-relaxed text-[#9A968E]">
            {playerError.message}
          </p>

          <div className="flex flex-wrap items-center justify-center gap-2">
            {backups.length > 0 && (
              <button
                type="button"
                onClick={handleTryBackup}
                title="Switch to the backup karaoke video"
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#F5A623] px-3 py-1.5 text-[12px] font-semibold text-[#0C0C0E] transition-colors hover:bg-[#f7b546] active:scale-[0.98]"
              >
                <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                Try Backup Karaoke Video
              </button>
            )}
            <button
              type="button"
              onClick={handleRetry}
              title="Retry loading this video"
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#26262C] bg-[#1C1C21] px-3 py-1.5 text-[12px] font-medium text-[#F2EFE9] transition-colors hover:border-[#383842] hover:bg-[#24242B] active:scale-[0.98]"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Retry
            </button>
            <a
              href={karaokeSearchUrl}
              target="_blank"
              rel="noopener noreferrer"
              title="Find another karaoke version on YouTube"
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#26262C] bg-[#1C1C21] px-3 py-1.5 text-[12px] font-medium text-[#9A968E] transition-colors hover:border-[#383842] hover:text-[#F2EFE9]"
            >
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
              Search on YouTube
            </a>
          </div>
        </div>
      )}
    </div>
  );
}

export default YouTubeStage;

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
import { fetchBestLyricsForTrack } from '../lyrics/lrclibClient';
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
 * - Auto-fetches synced lyrics from LRCLIB on every track change.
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
  const stageLayout = useAppStore((s) => s.stageLayout);
  const resultsOpen = useAppStore((s) => s.resultsOpen);

  const setPlayerError = useAppStore((s) => s.setPlayerError);
  const setLyrics = useAppStore((s) => s.setLyrics);
  const setLyricsLoading = useAppStore((s) => s.setLyricsLoading);
  const setRightRailTab = useAppStore((s) => s.setRightRailTab);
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

    void boot();

    return () => {
      cancelled = true;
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
    if (!playerReady) return;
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
    if (!player || !playerReadyRef.current) return;
    const store = useAppStore.getState();
    if (!store.currentTrack || store.playerError) return;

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
    if (!player || !playerReadyRef.current) return;
    const store = useAppStore.getState();
    if (!store.currentTrack) return;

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
  /*  Auto-fetch synced lyrics whenever the track changes                */
  /* ------------------------------------------------------------------ */

  useEffect(() => {
    let cancelled = false;

    if (!currentTrack) {
      setLyrics(null);
      setLyricsLoading(false, null);
      return;
    }

    setLyrics(null);
    setLyricsLoading(true, null);

    fetchBestLyricsForTrack(currentTrack)
      .then((doc) => {
        if (cancelled) return;
        if (doc) {
          setLyrics(doc);
        } else {
          setLyricsLoading(
            false,
            'No synced lyrics found on LRCLIB for this track. Click to search or paste LRC.'
          );
        }
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn('[VOXSTAGE] Lyrics lookup failed:', err);
        setLyricsLoading(
          false,
          'Lyrics lookup failed. Check your connection or paste LRC manually.'
        );
      });

    return () => {
      cancelled = true;
    };
  }, [currentTrack, setLyrics, setLyricsLoading]);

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
  /*  Render                                                              */
  /* ------------------------------------------------------------------ */

  const isBackdrop = stageLayout === 'backdrop';
  const isPip = stageLayout === 'pip';
  const compact = isPip;

  const showError = Boolean(playerError);

  /*
   * Layering strategy
   * -----------------
   * In theater and backdrop modes the stage root and the frame deliberately do
   * NOT create a stacking context (no z-index / transform on them), so each
   * overlay picks its own layer inside the stage stacking context:
   *
   *   video (auto) < backdrop wash (z-1) < highway (z-10) < lyrics (z-20)
   *   < play button (z-25) < HUD (z-30) < error overlay (z-35) < hype (z-40)
   *
   * That lets the play button and error actions float above the lyrics overlay
   * while the lyrics stay readable (and their sync pill stays clickable) over
   * the lower video edge. In PiP the whole frame is lifted to z-25.
   *
   * Geometry (kept in sync with App.tsx + LyricsOverlay.tsx):
   * - theater: top 76px, height clamp(200px, 34%, 300px); pitch highway starts right below.
   * - pip: 300x200 docked top-right (comfortably above YouTube's 200x200 minimum).
   * - backdrop: full-bleed behind the stage overlays.
   */
  const rootClass = 'pointer-events-none absolute inset-0 overflow-hidden';

  const positionerClass = isBackdrop
    ? 'pointer-events-none absolute inset-0'
    : isPip
      ? 'pointer-events-none absolute right-3 top-[86px] z-[25] sm:right-4'
      : 'pointer-events-none absolute inset-x-0 top-[76px] flex h-[clamp(200px,34%,300px)] justify-center px-3';

  const frameClass = isBackdrop
    ? 'pointer-events-none absolute inset-0 min-h-[200px] min-w-[200px] overflow-hidden bg-black'
    : isPip
      ? 'pointer-events-auto relative block h-[200px] w-[300px] min-w-[240px] overflow-hidden rounded-2xl bg-black ring-1 ring-white/15 shadow-[0_20px_60px_-12px_rgba(0,0,0,0.85),0_0_0_1px_rgba(145,70,255,0.25)]'
      : 'pointer-events-auto relative aspect-video h-full min-h-[200px] w-auto min-w-[240px] max-w-full overflow-hidden rounded-2xl bg-black ring-1 ring-white/10 shadow-[0_24px_80px_-24px_rgba(145,70,255,0.65),0_10px_40px_rgba(0,0,0,0.55)]';

  const showLoading = !playerReady && !playerError;
  const showIdle = !currentTrack && !playerError;
  const showPaused =
    playerReady &&
    Boolean(currentTrack) &&
    !playerError &&
    !isPlaying &&
    !resultsOpen &&
    (playerState === PLAYER_STATE.PAUSED || playerState === PLAYER_STATE.CUED);
  const showCuedPoster = showPaused && playerState === PLAYER_STATE.CUED;

  return (
    <div className={rootClass} data-stage-layout={stageLayout}>
      <div className={positionerClass}>
        {/* YouTube IFrame mount — always rendered, never display:none, >= 200x200 */}
        <div className={frameClass} data-stage-frame="">
          <div
            ref={wrapperRef}
            className="absolute inset-0 h-full w-full bg-black [&>iframe]:absolute [&>iframe]:inset-0 [&>iframe]:h-full [&>iframe]:w-full [&>iframe]:border-0"
          />

          {/* Cued poster: a clean, on-brand cover instead of YouTube's baked-in cued overlay */}
          {showCuedPoster && currentTrack && (
            <div className="pointer-events-none absolute inset-0 z-[1] overflow-hidden bg-[radial-gradient(120%_100%_at_50%_0%,#241452_0%,#0a0a1c_70%)]">
              {currentTrack.thumbnailUrl && (
                <img
                  src={currentTrack.thumbnailUrl}
                  alt=""
                  draggable={false}
                  className="h-full w-full scale-105 object-cover opacity-75"
                />
              )}
              <div className="absolute inset-0 bg-[radial-gradient(105%_100%_at_50%_30%,rgba(7,8,18,0.18)_0%,rgba(7,8,18,0.62)_62%,rgba(5,4,14,0.9)_100%)]" />
            </div>
          )}
          {/* Soft scrim while paused mid-song (keeps the live frame visible, nudges focus to play) */}
          {showPaused && !showCuedPoster && (
            <div className="pointer-events-none absolute inset-0 z-[1] bg-[#05040e]/35" />
          )}

          {/* Loading */}
          {showLoading && (
            <div className="pointer-events-none absolute inset-0 z-[2] flex flex-col items-center justify-center gap-2 bg-[radial-gradient(120%_100%_at_50%_0%,#1a1040_0%,#070812_70%)] text-center">
              <LoaderCircle className="h-6 w-6 animate-spin text-fuchsia-300" />
              {!compact && (
                <p className="text-[11.5px] font-semibold tracking-wide text-slate-300">
                  Warming up the stage…
                </p>
              )}
            </div>
          )}

          {/* Idle — no song loaded yet */}
          {showIdle && (
            <div
              className={`pointer-events-auto absolute inset-0 z-[3] flex flex-col items-center justify-center bg-[radial-gradient(120%_100%_at_50%_0%,rgba(64,32,140,0.85)_0%,rgba(9,10,23,0.96)_62%,#05050e_100%)] text-center ${
                compact ? 'gap-1.5 p-3' : 'gap-3 p-6'
              }`}
            >
              <div
                className={`flex items-center justify-center rounded-2xl bg-gradient-to-br from-fuchsia-500 via-violet-500 to-cyan-400 text-white shadow-[0_0_28px_rgba(168,85,247,0.55)] ${
                  compact ? 'h-8 w-8' : 'h-12 w-12'
                }`}
              >
                <Music2 className={compact ? 'h-4 w-4' : 'h-6 w-6'} />
              </div>
              <div>
                <p
                  className={`font-black tracking-tight text-white ${
                    compact ? 'text-[12.5px]' : 'text-lg sm:text-xl'
                  }`}
                >
                  The stage is open
                </p>
                {!compact && (
                  <p className="mx-auto mt-1 max-w-sm text-[12px] leading-relaxed text-slate-400">
                    Pick a song from the curated karaoke library or paste any YouTube karaoke link
                    to start singing.
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setRightRailTab('queue')}
                title="Open the Song Loader & Curated Karaoke Library"
                className={`inline-flex items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-fuchsia-500 via-violet-500 to-indigo-500 font-bold text-white shadow-[0_8px_24px_-6px_rgba(168,85,247,0.8)] ring-1 ring-white/15 transition hover:brightness-110 active:scale-[0.97] ${
                  compact ? 'px-2.5 py-1 text-[10.5px]' : 'px-4 py-2 text-[12.5px]'
                }`}
              >
                <ListMusic className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
                Choose a Song
              </button>
            </div>
          )}

          {/* Paused / cued — floating play affordance, above lyrics, clear of the lyric text */}
          {showPaused && (
            <div className="pointer-events-none absolute left-1/2 top-[25%] z-[25] -translate-x-1/2 -translate-y-1/2">
              <span
                className="pointer-events-none absolute left-1/2 top-1/2 h-[170%] w-[170%] -translate-x-1/2 -translate-y-1/2 rounded-full bg-fuchsia-500/40 blur-2xl"
                aria-hidden="true"
              />
              <button
                type="button"
                onClick={requestPlayToggle}
                title="Play song (Space)"
                aria-label="Play song"
                className={`relative pointer-events-auto flex items-center justify-center rounded-full border border-white/30 bg-gradient-to-br from-fuchsia-500 via-violet-500 to-indigo-500 text-white shadow-[0_16px_44px_-6px_rgba(168,85,247,0.95)] ring-4 ring-white/15 transition hover:scale-105 hover:brightness-110 focus-visible:outline-none focus-visible:ring-fuchsia-200/70 active:scale-95 ${
                  compact ? 'h-12 w-12' : 'h-14 w-14 sm:h-16 sm:w-16'
                }`}
              >
                <Play
                  className={compact ? 'ml-0.5 h-5 w-5' : 'ml-1 h-6 w-6 sm:h-7 sm:w-7'}
                  fill="currentColor"
                />
              </button>
            </div>
          )}

          {/* Error overlay — sized to fit even the 200px-tall minimum frame */}
          {showError && playerError && (
            <div
              role="alert"
              className={`pointer-events-auto absolute inset-0 z-[35] flex flex-col items-center justify-center bg-[radial-gradient(120%_100%_at_50%_0%,rgba(84,20,70,0.92)_0%,rgba(9,10,23,0.98)_60%,#05050e_100%)] text-center ${
                compact ? 'gap-1.5 p-2' : 'gap-2 p-3'
              }`}
            >
              <div className="flex items-center justify-center gap-2">
                <span
                  className={`flex shrink-0 items-center justify-center rounded-lg border border-rose-400/35 bg-rose-500/15 text-rose-200 shadow-[0_0_20px_-6px_rgba(244,63,94,0.7)] ${
                    compact ? 'h-6 w-6' : 'h-7 w-7'
                  }`}
                >
                  <TriangleAlert className={compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
                </span>
                <p
                  className={`font-black tracking-tight text-white ${
                    compact ? 'text-[11.5px]' : 'text-[13.5px]'
                  }`}
                >
                  Video unavailable
                </p>
                {!compact && playerError.code > 0 && (
                  <span
                    className="rounded-md border border-white/10 bg-white/[0.05] px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider text-slate-400"
                    title="YouTube player error code"
                  >
                    Error {playerError.code}
                  </span>
                )}
              </div>

              <p
                className={`mx-auto line-clamp-2 max-w-[28rem] leading-snug text-slate-300 ${
                  compact ? 'text-[10px]' : 'text-[11px]'
                }`}
              >
                {playerError.message}
              </p>

              <div
                className={`flex flex-wrap items-center justify-center ${
                  compact ? 'gap-1' : 'gap-1.5'
                }`}
              >
                {backups.length > 0 && (
                  <button
                    type="button"
                    onClick={handleTryBackup}
                    title="Switch to the backup karaoke video"
                    className={`inline-flex items-center justify-center gap-1 rounded-lg bg-gradient-to-r from-fuchsia-500 via-violet-500 to-indigo-500 font-bold text-white shadow-[0_8px_24px_-8px_rgba(217,70,239,0.9)] ring-1 ring-white/20 transition hover:brightness-110 active:scale-[0.97] ${
                      compact ? 'px-2 py-1 text-[10px]' : 'px-2.5 py-1.5 text-[11px]'
                    }`}
                  >
                    <SkipForward className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
                    Try Backup Karaoke Video
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleRetry}
                  title="Retry loading this video"
                  className={`inline-flex items-center justify-center gap-1 rounded-lg border border-white/15 bg-white/[0.06] font-semibold text-slate-100 transition hover:border-white/30 hover:bg-white/[0.12] hover:text-white active:scale-[0.97] ${
                    compact ? 'px-2 py-1 text-[10px]' : 'px-2.5 py-1.5 text-[11px]'
                  }`}
                >
                  <RefreshCw className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
                  Retry
                </button>
                <a
                  href={karaokeSearchUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Find another karaoke version on YouTube"
                  className={`inline-flex items-center justify-center gap-1 rounded-lg border border-cyan-400/30 bg-cyan-400/10 font-semibold text-cyan-100 transition hover:border-cyan-300/60 hover:bg-cyan-400/20 hover:text-white ${
                    compact ? 'px-2 py-1 text-[10px]' : 'px-2.5 py-1.5 text-[11px]'
                  }`}
                >
                  <Search className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
                  Search Karaoke on YouTube ↗
                </a>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Moody backdrop wash — sits above the full-stage video, below stage UI */}
      {isBackdrop && (
        <>
          <div
            className="pointer-events-none absolute inset-0 z-[1] bg-[radial-gradient(120%_80%_at_50%_0%,rgba(145,70,255,0.3)_0%,transparent_58%),linear-gradient(180deg,rgba(5,4,14,0.8)_0%,rgba(7,5,20,0.36)_32%,rgba(5,3,12,0.58)_62%,rgba(4,3,10,0.94)_100%)]"
            aria-hidden="true"
          />
          <div
            className="pointer-events-none absolute inset-0 z-[1] bg-[radial-gradient(75%_60%_at_50%_45%,transparent_55%,rgba(3,2,10,0.72)_100%)]"
            aria-hidden="true"
          />
        </>
      )}
    </div>
  );
}

export default YouTubeStage;

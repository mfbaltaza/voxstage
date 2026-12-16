import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  FileMusic,
  ListMusic,
  Loader2,
  Play,
  Search,
  SkipForward,
  Sparkles,
  Trash2,
  X,
  Youtube,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { formatKeyScale } from '../music/scales';
import { CURATED_TRACKS, findCuratedTrackByVideoId } from '../youtube/curatedTracks';
import { fetchYouTubeMetadata } from '../youtube/metadata';
import {
  buildYouTubeKaraokeSearchUrl,
  cleanYouTubeTitle,
  extractYouTubeVideoId,
} from '../youtube/urlParser';
import type { TrackItem } from '../types';

type BusyKind = 'play' | 'queue' | null;

function thumbnailForVideo(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

/**
 * Hydrate a pasted YouTube video ID into a full TrackItem.
 * Curated videos resolve instantly; other videos fetch oEmbed metadata and
 * clean karaoke noise out of the title.
 */
async function hydrateYouTubeTrack(videoId: string): Promise<TrackItem> {
  const curated = findCuratedTrackByVideoId(videoId);
  if (curated) {
    if (curated.videoId === videoId) return curated;
    // The user pasted one of the curated backup IDs — keep the curated key/BPM.
    return {
      ...curated,
      videoId,
      thumbnailUrl: thumbnailForVideo(videoId),
      backupVideoIds: [
        curated.videoId,
        ...(curated.backupVideoIds ?? []).filter((id) => id !== videoId),
      ],
    };
  }

  const metadata = await fetchYouTubeMetadata(videoId);
  const cleaned = cleanYouTubeTitle(metadata.title);
  const hasTitle = Boolean(cleaned.title);
  const title = hasTitle ? cleaned.title : metadata.title || `YouTube Video ${videoId}`;
  const artist = cleaned.artist || metadata.channel || 'Unknown Artist';
  const lrclibTrackName = cleaned.title || metadata.title;

  return {
    id: `youtube-${videoId}`,
    videoId,
    title,
    artist,
    thumbnailUrl: metadata.thumbnailUrl || thumbnailForVideo(videoId),
    keyRoot: 0, // C
    scale: 'major',
    lrclibQuery: lrclibTrackName
      ? { trackName: lrclibTrackName, artistName: cleaned.artist }
      : undefined,
    isCurated: false,
  };
}

function Pill({
  children,
  tone = 'violet',
}: {
  children: ReactNode;
  tone?: 'violet' | 'cyan' | 'emerald';
}) {
  const toneClass =
    tone === 'cyan'
      ? 'border-cyan-400/20 bg-cyan-400/10 text-cyan-200'
      : tone === 'emerald'
        ? 'border-emerald-400/25 bg-emerald-400/10 text-emerald-200'
        : 'border-violet-400/25 bg-violet-400/10 text-violet-200';
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none tabular-nums ${toneClass}`}
    >
      {children}
    </span>
  );
}

export function QueuePanel() {
  const currentTrack = useAppStore((s) => s.currentTrack);
  const queue = useAppStore((s) => s.queue);
  const removeFromQueue = useAppStore((s) => s.removeFromQueue);
  const moveQueueItem = useAppStore((s) => s.moveQueueItem);
  const playNextInQueue = useAppStore((s) => s.playNextInQueue);
  const setLyricsModalOpen = useAppStore((s) => s.setLyricsModalOpen);

  // ---- Song loader state ----
  const [input, setInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [busy, setBusy] = useState<BusyKind>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

  // ---- Library filter ----
  const [filter, setFilter] = useState('');

  const showFeedback = useCallback((kind: 'ok' | 'error', text: string) => {
    setFeedback({ kind, text });
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedback(null);
      feedbackTimerRef.current = null;
    }, 3200);
  }, []);

  /**
   * Start a track immediately. A shallow clone guarantees a fresh object
   * identity, so re-selecting the song that's already loaded reloads & replays it.
   */
  const playNow = useCallback(
    (track: TrackItem) => {
      const store = useAppStore.getState();
      // The auto-seeded first track is cued paused; a user-initiated play always starts sound.
      if (!store.currentTrack) store.setIsPlaying(true);
      store.playTrack({ ...track });
    },
    []
  );

  const queueTrack = useCallback(
    (track: TrackItem) => {
      const store = useAppStore.getState();
      if (!store.currentTrack) {
        store.setIsPlaying(true);
        store.playTrack({ ...track });
        return;
      }
      store.addToQueue({ ...track });
    },
    []
  );

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  const inputVideoId = useMemo(() => extractYouTubeVideoId(input), [input]);

  const karaokeSearchUrl = useMemo(() => {
    const typed = input.trim();
    // If the input is a pasted link/ID, search for the currently playing song instead.
    const query =
      typed && !inputVideoId
        ? typed
        : currentTrack
          ? `${currentTrack.artist} ${currentTrack.title}`.trim()
          : '';
    return buildYouTubeKaraokeSearchUrl(query, 'karaoke');
  }, [input, inputVideoId, currentTrack]);

  const submitInput = useCallback(
    async (mode: Exclude<BusyKind, null>) => {
      if (busy !== null) return;
      const videoId = extractYouTubeVideoId(input);
      if (!videoId) {
        setInputError(
          'That doesn’t look like a YouTube link or 11-character video ID. Paste a full URL or the ID itself.'
        );
        return;
      }
      setInputError(null);
      setFeedback(null);
      setBusy(mode);
      try {
        const track = await hydrateYouTubeTrack(videoId);
        if (mode === 'play') {
          playNow(track);
          setInput('');
          showFeedback('ok', `Now playing “${track.title}”`);
        } else {
          queueTrack(track);
          setInput('');
          showFeedback('ok', `Added “${track.title}” to the queue`);
        }
      } catch (err) {
        console.error('[VOXSTAGE] Failed to load YouTube track:', err);
        showFeedback(
          'error',
          'Could not load that video’s details. Check the link and try again.'
        );
      } finally {
        setBusy(null);
      }
    },
    [busy, input, playNow, queueTrack, showFeedback]
  );

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submitInput('play');
  };

  const handlePlayQueueItem = (track: TrackItem) => {
    removeFromQueue(track.id);
    playNow(track);
  };

  const normalizedFilter = filter.trim().toLowerCase();
  const filteredTracks = useMemo(() => {
    if (!normalizedFilter) return CURATED_TRACKS;
    return CURATED_TRACKS.filter((track) => {
      const haystack = [
        track.title,
        track.artist,
        formatKeyScale(track.keyRoot, track.scale),
        track.scale,
        typeof track.bpm === 'number' ? `${track.bpm} bpm` : '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(normalizedFilter);
    });
  }, [normalizedFilter]);

  const isCurrentTrack = (track: TrackItem): boolean =>
    Boolean(
      currentTrack &&
        (currentTrack.id === track.id ||
          currentTrack.videoId === track.videoId ||
          currentTrack.videoId === track.backupVideoIds?.[0])
    );

  const isBusy = busy !== null;

  return (
    <div className="flex flex-col gap-4 p-3.5 pb-10">
      {/* ------------------------------------------------------------------ */}
      {/*  Song loader                                                        */}
      {/* ------------------------------------------------------------------ */}
      <section className="relative overflow-hidden rounded-2xl border border-white/[0.08] bg-gradient-to-br from-violet-500/[0.09] via-white/[0.03] to-fuchsia-500/[0.06] p-3.5 shadow-[0_14px_40px_-24px_rgba(145,70,255,0.6)]">
        <div
          className="pointer-events-none absolute -right-10 -top-12 h-32 w-32 rounded-full bg-fuchsia-500/20 blur-3xl"
          aria-hidden="true"
        />
        <div className="relative flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-fuchsia-500 to-violet-600 text-white shadow-[0_0_16px_rgba(217,70,239,0.45)]">
              <Youtube className="h-4 w-4" />
            </span>
            <div className="leading-tight">
              <h2 className="text-[13px] font-bold tracking-tight text-white">Song Loader</h2>
              <p className="text-[10.5px] text-slate-400">Any karaoke video on YouTube</p>
            </div>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="relative mt-3">
          <label htmlFor="voxstage-youtube-input" className="sr-only">
            YouTube URL or video ID
          </label>
          <div className="relative">
            <input
              id="voxstage-youtube-input"
              type="text"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                if (inputError) setInputError(null);
              }}
              placeholder="Paste YouTube URL or video ID…"
              disabled={isBusy}
              aria-invalid={inputError ? true : undefined}
              aria-describedby={inputError ? 'voxstage-youtube-input-error' : undefined}
              className={`w-full rounded-xl border bg-black/35 py-2.5 pl-3 pr-9 text-[12.5px] text-slate-100 placeholder:text-slate-500 shadow-inner outline-none transition focus:bg-black/50 disabled:opacity-60 ${
                inputError
                  ? 'border-rose-400/60 focus:border-rose-300 focus:ring-2 focus:ring-rose-400/25'
                  : 'border-white/10 focus:border-violet-400/70 focus:ring-2 focus:ring-violet-500/25'
              }`}
            />
            {input.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setInput('');
                  setInputError(null);
                }}
                disabled={isBusy}
                title="Clear input"
                aria-label="Clear YouTube input"
                className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 transition hover:bg-white/10 hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {inputError && (
            <p
              id="voxstage-youtube-input-error"
              role="alert"
              className="mt-1.5 flex items-start gap-1.5 text-[11px] leading-snug text-rose-300"
            >
              <span className="mt-[3px] inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-rose-400" />
              {inputError}
            </p>
          )}

          <div className="mt-2.5 grid grid-cols-2 gap-2">
            <button
              type="submit"
              disabled={isBusy}
              title="Load and play this video now"
              className="flex h-9 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-fuchsia-500 via-violet-500 to-indigo-500 text-[12px] font-bold text-white shadow-[0_8px_22px_-6px_rgba(168,85,247,0.7)] ring-1 ring-white/15 transition hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy === 'play' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" fill="currentColor" />
              )}
              {busy === 'play' ? 'Loading…' : 'Play Now'}
            </button>
            <button
              type="button"
              onClick={() => void submitInput('queue')}
              disabled={isBusy}
              title="Add this video to the Up Next queue"
              className="flex h-9 items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.05] text-[12px] font-bold text-slate-200 transition hover:border-violet-400/50 hover:bg-violet-500/15 hover:text-white active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy === 'queue' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              + Queue
            </button>
          </div>
        </form>

        {feedback && (
          <p
            role="status"
            className={`relative mt-2 flex items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] leading-snug ${
              feedback.kind === 'ok'
                ? 'border-emerald-400/25 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-400/25 bg-rose-500/10 text-rose-200'
            }`}
          >
            {feedback.kind === 'ok' && <Check className="mt-px h-3.5 w-3.5 shrink-0" />}
            <span className="min-w-0 break-words">{feedback.text}</span>
          </p>
        )}

        <div className="relative mt-2.5 flex flex-col gap-2">
          <a
            href={karaokeSearchUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="Open YouTube search for a karaoke version of this song"
            className="group inline-flex items-center justify-center gap-1.5 rounded-xl border border-cyan-400/20 bg-cyan-400/[0.07] px-2.5 py-2 text-[11.5px] font-semibold text-cyan-200 transition hover:border-cyan-300/50 hover:bg-cyan-400/15 hover:text-white"
          >
            <Search className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Search Karaoke on YouTube ↗</span>
          </a>

          <button
            type="button"
            onClick={() => setLyricsModalOpen(true)}
            disabled={!currentTrack}
            title={
              currentTrack
                ? 'Search LRCLIB or paste custom timed lyrics'
                : 'Load a song first to search or edit its lyrics'
            }
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-2.5 py-2 text-[11.5px] font-semibold text-slate-300 transition hover:border-amber-300/50 hover:bg-amber-400/10 hover:text-amber-100 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <FileMusic className="h-3.5 w-3.5" />
            Search / Edit Lyrics
          </button>
        </div>
      </section>

      {/* ------------------------------------------------------------------ */}
      {/*  Up Next queue                                                      */}
      {/* ------------------------------------------------------------------ */}
      <section aria-label="Up Next queue">
        <div className="mb-2 flex items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-2">
            <ListMusic className="h-4 w-4 text-fuchsia-300" />
            <h2 className="text-[13px] font-bold tracking-tight text-white">Up Next</h2>
            <span className="rounded-full border border-white/10 bg-white/[0.05] px-2 py-0.5 font-mono text-[10px] font-bold tabular-nums text-slate-300">
              {queue.length}
            </span>
          </div>
          {queue.length > 0 && (
            <button
              type="button"
              onClick={playNextInQueue}
              title="Skip to the next queued song"
              className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-[10.5px] font-semibold text-slate-300 transition hover:border-violet-400/50 hover:bg-violet-500/15 hover:text-white"
            >
              <SkipForward className="h-3 w-3" />
              Next
            </button>
          )}
        </div>

        {queue.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-3.5 py-5 text-center">
            <ListMusic className="mx-auto h-5 w-5 text-slate-600" />
            <p className="mt-2 text-[12px] font-semibold text-slate-300">Your queue is empty</p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
              Add songs from the curated library below or paste any karaoke link above.
            </p>
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {queue.map((track, index) => {
              const keyLabel = formatKeyScale(track.keyRoot, track.scale);
              return (
                <li
                  key={`${track.id}-${index}`}
                  className="rounded-xl border border-white/[0.07] bg-white/[0.03] p-2 transition hover:border-white/15 hover:bg-white/[0.05]"
                >
                  <div className="flex items-start gap-2.5">
                    <span className="mt-1.5 w-4 shrink-0 text-center font-mono text-[10.5px] font-bold tabular-nums text-slate-500">
                      {index + 1}
                    </span>
                    <div className="relative h-[42px] w-[64px] shrink-0 overflow-hidden rounded-lg bg-black/50 ring-1 ring-white/10">
                      {track.thumbnailUrl ? (
                        <img
                          src={track.thumbnailUrl}
                          alt=""
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center">
                          <Youtube className="h-4 w-4 text-slate-600" />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p
                        className="truncate text-[12.5px] font-semibold leading-tight text-slate-100"
                        title={track.title}
                      >
                        {track.title}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] leading-tight text-slate-400">
                        {track.artist}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        <Pill>{keyLabel}</Pill>
                        {typeof track.bpm === 'number' && <Pill tone="cyan">{track.bpm} BPM</Pill>}
                      </div>
                    </div>
                  </div>
                  <div className="mt-2 flex items-center gap-1 pl-6">
                    <button
                      type="button"
                      onClick={() => handlePlayQueueItem(track)}
                      title={`Play “${track.title}” now`}
                      aria-label={`Play ${track.title} now`}
                      className="flex h-7 flex-1 items-center justify-center gap-1 rounded-lg border border-fuchsia-400/25 bg-fuchsia-500/10 text-[11px] font-bold text-fuchsia-100 transition hover:border-fuchsia-300/70 hover:bg-fuchsia-500/25 hover:text-white active:scale-[0.98]"
                    >
                      <Play className="h-3 w-3" fill="currentColor" />
                      Play Now
                    </button>
                    <button
                      type="button"
                      onClick={() => moveQueueItem(index, index - 1)}
                      disabled={index === 0}
                      title="Move up"
                      aria-label={`Move ${track.title} up in the queue`}
                      className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/[0.06] text-slate-400 transition hover:border-white/15 hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-25 disabled:hover:border-white/[0.06] disabled:hover:bg-transparent"
                    >
                      <ChevronUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveQueueItem(index, index + 1)}
                      disabled={index === queue.length - 1}
                      title="Move down"
                      aria-label={`Move ${track.title} down in the queue`}
                      className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/[0.06] text-slate-400 transition hover:border-white/15 hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-25 disabled:hover:border-white/[0.06] disabled:hover:bg-transparent"
                    >
                      <ChevronDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeFromQueue(track.id)}
                      title="Remove from queue"
                      aria-label={`Remove ${track.title} from the queue`}
                      className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/[0.06] text-slate-400 transition hover:border-rose-400/40 hover:bg-rose-500/15 hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* ------------------------------------------------------------------ */}
      {/*  Curated karaoke library                                            */}
      {/* ------------------------------------------------------------------ */}
      <section aria-label="Curated Karaoke Library">
        <div className="mb-2 flex items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-cyan-300" />
            <h2 className="text-[13px] font-bold tracking-tight text-white">
              Curated Karaoke Library
            </h2>
            <span className="rounded-full border border-white/10 bg-white/[0.05] px-2 py-0.5 font-mono text-[10px] font-bold tabular-nums text-slate-300">
              {normalizedFilter
                ? `${filteredTracks.length}/${CURATED_TRACKS.length}`
                : CURATED_TRACKS.length}
            </span>
          </div>
        </div>

        <div className="relative mb-2.5">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <label htmlFor="voxstage-library-filter" className="sr-only">
            Filter curated karaoke library
          </label>
          <input
            id="voxstage-library-filter"
            type="search"
            autoComplete="off"
            spellCheck={false}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter by song, artist, key, or BPM…"
            className="w-full rounded-xl border border-white/10 bg-black/30 py-2 pl-8 pr-8 text-[12px] text-slate-100 placeholder:text-slate-500 outline-none transition focus:border-cyan-400/60 focus:bg-black/45 focus:ring-2 focus:ring-cyan-400/20"
          />
          {filter.length > 0 && (
            <button
              type="button"
              onClick={() => setFilter('')}
              title="Clear filter"
              aria-label="Clear library filter"
              className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 transition hover:bg-white/10 hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {filteredTracks.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-3.5 py-5 text-center">
            <Search className="mx-auto h-5 w-5 text-slate-600" />
            <p className="mt-2 text-[12px] font-semibold text-slate-300">
              No karaoke tracks match “{filter.trim()}”
            </p>
            <button
              type="button"
              onClick={() => setFilter('')}
              className="mt-2 rounded-lg border border-white/10 bg-white/[0.05] px-3 py-1 text-[11px] font-semibold text-slate-200 transition hover:border-violet-400/50 hover:text-white"
            >
              Clear filter
            </button>
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {filteredTracks.map((track) => {
              const active = isCurrentTrack(track);
              const keyLabel = formatKeyScale(track.keyRoot, track.scale);
              return (
                <li
                  key={track.id}
                  className={`rounded-2xl border p-2.5 transition ${
                    active
                      ? 'border-fuchsia-400/40 bg-gradient-to-br from-fuchsia-500/[0.12] to-violet-500/[0.06] shadow-[0_0_28px_-14px_rgba(217,70,239,0.7)]'
                      : 'border-white/[0.07] bg-white/[0.03] hover:border-white/15 hover:bg-white/[0.05]'
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <div className="relative h-[52px] w-[86px] shrink-0 overflow-hidden rounded-lg bg-black/50 ring-1 ring-white/10">
                      <img
                        src={track.thumbnailUrl}
                        alt=""
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                      {active && (
                        <span className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-1 bg-black/70 py-0.5 text-[8.5px] font-black uppercase tracking-wider text-fuchsia-200">
                          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-fuchsia-400" />
                          On Stage
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-1.5">
                        <p className="truncate text-[13px] font-bold leading-tight text-slate-50">
                          {track.title}
                        </p>
                      </div>
                      <p className="mt-0.5 truncate text-[11.5px] leading-tight text-slate-400">
                        {track.artist}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1">
                        <Pill>{keyLabel}</Pill>
                        {typeof track.bpm === 'number' && <Pill tone="cyan">{track.bpm} BPM</Pill>}
                        {active && <Pill tone="emerald">Now Playing</Pill>}
                      </div>
                    </div>
                  </div>

                  <div className="mt-2 grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => playNow(track)}
                      title={`Play ${track.artist} – ${track.title} now`}
                      className="flex h-8 items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-fuchsia-500/90 via-violet-500/90 to-indigo-500/90 text-[11.5px] font-bold text-white shadow-[0_6px_18px_-8px_rgba(168,85,247,0.8)] ring-1 ring-white/10 transition hover:brightness-110 active:scale-[0.98]"
                    >
                      <Play className="h-3 w-3" fill="currentColor" />
                      Play Now
                    </button>
                    <button
                      type="button"
                      onClick={() => queueTrack(track)}
                      title={`Add ${track.artist} – ${track.title} to the queue`}
                      className="flex h-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.05] text-[11.5px] font-bold text-slate-200 transition hover:border-violet-400/50 hover:bg-violet-500/15 hover:text-white active:scale-[0.98]"
                    >
                      + Queue
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

export default QueuePanel;

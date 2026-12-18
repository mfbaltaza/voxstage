import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  ListMusic,
  Loader2,
  Plus,
  Play,
  Search,
  SkipForward,
  Sparkles,
  Trash2,
  X,
  Youtube,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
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

  return {
    id: `youtube-${videoId}`,
    videoId,
    title,
    artist,
    thumbnailUrl: metadata.thumbnailUrl || thumbnailForVideo(videoId),
    keyRoot: 0, // C
    scale: 'major',
    isCurated: false,
  };
}

/**
 * Start a track immediately. A shallow clone guarantees a fresh object
 * identity, so re-selecting the song that's already loaded reloads & replays it.
 */
function playTrackNow(track: TrackItem): void {
  const store = useAppStore.getState();
  // The auto-seeded first track is cued paused; a user-initiated play always starts sound.
  if (!store.currentTrack) store.setIsPlaying(true);
  store.playTrack({ ...track });
}

function enqueueTrack(track: TrackItem): void {
  const store = useAppStore.getState();
  if (!store.currentTrack) {
    store.setIsPlaying(true);
    store.playTrack({ ...track });
    return;
  }
  store.addToQueue({ ...track });
}

const SectionHeading = memo(function SectionHeading({
  icon,
  title,
  count,
  action,
}: {
  icon: ReactNode;
  title: string;
  count?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="mb-3 flex h-7 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <span className="text-ink-faint">{icon}</span>
        <h2 className="font-display text-[13px] font-semibold text-ink">{title}</h2>
        {count !== undefined && (
          <span className="font-mono text-[11px] tabular-nums text-ink-faint">{count}</span>
        )}
      </div>
      {action}
    </div>
  );
});

const Thumb = memo(function Thumb({
  url,
  className,
  children,
}: {
  url?: string;
  className: string;
  children?: ReactNode;
}) {
  return (
    <div className={`relative shrink-0 overflow-hidden rounded bg-booth ring-1 ring-hairline ${className}`}>
      {url ? (
        <img src={url} alt="" loading="lazy" className="h-full w-full object-cover" />
      ) : (
        <div className="flex h-full w-full items-center justify-center">
          <Youtube className="h-4 w-4 text-ink-faint" />
        </div>
      )}
      {children}
    </div>
  );
});

const TrackMeta = memo(function TrackMeta({ track }: { track: TrackItem }) {
  return (
    <span className="shrink-0 text-right font-mono text-[11px] leading-tight tabular-nums text-ink-muted">
      <span className="block text-ink">{formatKeyScale(track.keyRoot, track.scale)}</span>
      {typeof track.bpm === 'number' && <span className="block text-ink-faint">{track.bpm} bpm</span>}
    </span>
  );
});

const iconBtn =
  'flex h-7 w-7 items-center justify-center rounded text-ink-muted transition-colors hover:bg-console-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-stage/60 disabled:cursor-not-allowed disabled:opacity-25 disabled:hover:bg-transparent disabled:hover:text-ink-muted';

const YouTubeLoaderSection = memo(function YouTubeLoaderSection() {
  const { currentArtist, currentTitle } = useAppStore(
    useShallow((s) => ({
      currentArtist: s.currentTrack?.artist ?? '',
      currentTitle: s.currentTrack?.title ?? '',
    }))
  );

  const [input, setInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [busy, setBusy] = useState<BusyKind>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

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
      typed && !inputVideoId ? typed : `${currentArtist} ${currentTitle}`.trim();
    return buildYouTubeKaraokeSearchUrl(query, 'karaoke');
  }, [input, inputVideoId, currentArtist, currentTitle]);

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
          playTrackNow(track);
          setInput('');
          showFeedback('ok', `Now playing “${track.title}”`);
        } else {
          enqueueTrack(track);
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
    [busy, input, showFeedback]
  );

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submitInput('play');
  };

  const isBusy = busy !== null;

  return (
    <section className="px-4 py-4" aria-label="Load from YouTube">
      <SectionHeading icon={<Youtube className="h-4 w-4" />} title="Load from YouTube" />

      <form onSubmit={handleSubmit}>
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
            placeholder="Paste YouTube URL or video ID"
            disabled={isBusy}
            aria-invalid={inputError ? true : undefined}
            aria-describedby={inputError ? 'voxstage-youtube-input-error' : undefined}
            className={`h-10 w-full rounded border bg-booth pl-3 pr-9 font-mono text-[12px] text-ink placeholder:font-sans placeholder:text-ink-faint outline-none transition-colors disabled:opacity-60 ${
              inputError
                ? 'border-on-air/70 focus:border-on-air focus:ring-2 focus:ring-on-air/25'
                : 'border-hairline hover:border-hairline-strong focus:border-amber-stage/70 focus:ring-2 focus:ring-amber-stage/20'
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
              className={`absolute right-1.5 top-1/2 -translate-y-1/2 ${iconBtn} h-7 w-7`}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {inputError && (
          <p
            id="voxstage-youtube-input-error"
            role="alert"
            className="mt-2 flex items-start gap-2 text-[11.5px] leading-snug text-on-air"
          >
            <span className="mt-[5px] inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-on-air" />
            {inputError}
          </p>
        )}

        <div className="mt-2 grid grid-cols-[1fr_auto] gap-2">
          <button
            type="submit"
            disabled={isBusy}
            title="Load and play this video now"
            className="flex h-9 items-center justify-center gap-2 rounded bg-amber-stage text-[12.5px] font-semibold text-booth transition-colors hover:bg-[#f7b546] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-stage/60 focus-visible:ring-offset-2 focus-visible:ring-offset-console active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy === 'play' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" fill="currentColor" />
            )}
            {busy === 'play' ? 'Loading…' : 'Play now'}
          </button>
          <button
            type="button"
            onClick={() => void submitInput('queue')}
            disabled={isBusy}
            title="Add this video to the Up Next queue"
            className="flex h-9 items-center justify-center gap-1.5 rounded border border-hairline-strong px-3.5 text-[12.5px] font-medium text-ink transition-colors hover:bg-console-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-stage/60 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy === 'queue' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
            Queue
          </button>
        </div>
      </form>

      <div aria-live="polite">
        {feedback && (
          <p
            role="status"
            className={`mt-2 flex items-start gap-2 text-[11.5px] leading-snug ${
              feedback.kind === 'ok' ? 'text-pitch-lock' : 'text-on-air'
            }`}
          >
            {feedback.kind === 'ok' && <Check className="mt-px h-3.5 w-3.5 shrink-0" />}
            <span className="min-w-0 break-words">{feedback.text}</span>
          </p>
        )}
      </div>

      <a
        href={karaokeSearchUrl}
        target="_blank"
        rel="noopener noreferrer"
        title="Open YouTube search for a karaoke version of this song"
        className="mt-3 inline-flex items-center gap-1.5 rounded text-[12px] text-ink-muted transition-colors hover:text-amber-stage focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-stage/60"
      >
        <Search className="h-3.5 w-3.5 shrink-0" />
        <span>Search karaoke on YouTube</span>
      </a>
    </section>
  );
});

const QueueItemRow = memo(function QueueItemRow({
  track,
  index,
  isLast,
}: {
  track: TrackItem;
  index: number;
  isLast: boolean;
}) {
  return (
    <li className="group flex items-center gap-3 rounded px-2 py-2 transition-colors hover:bg-console-raised focus-within:bg-console-raised">
      <span className="w-4 shrink-0 text-right font-mono text-[11px] tabular-nums text-ink-faint">
        {index + 1}
      </span>
      <Thumb url={track.thumbnailUrl} className="h-10 w-[60px]" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12.5px] font-medium leading-tight text-ink" title={track.title}>
          {track.title}
        </p>
        <p className="mt-1 truncate text-[11.5px] leading-tight text-ink-muted">{track.artist}</p>
      </div>
      <div className="relative flex shrink-0 items-center justify-end">
        <div className="transition-opacity [@media(hover:hover)]:group-focus-within:opacity-0 [@media(hover:hover)]:group-hover:opacity-0">
          <TrackMeta track={track} />
        </div>
        <div className="absolute inset-y-0 right-0 flex items-center gap-0.5 transition-opacity [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:pointer-events-auto [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:pointer-events-auto [@media(hover:hover)]:group-hover:opacity-100">
          <button
            type="button"
            onClick={() => {
              useAppStore.getState().removeFromQueue(track.id);
              playTrackNow(track);
            }}
            title={`Play “${track.title}” now`}
            aria-label={`Play ${track.title} now`}
            className={`${iconBtn} hover:!text-amber-stage`}
          >
            <Play className="h-3.5 w-3.5" fill="currentColor" />
          </button>
          <button
            type="button"
            onClick={() => useAppStore.getState().moveQueueItem(index, index - 1)}
            disabled={index === 0}
            title="Move up"
            aria-label={`Move ${track.title} up in the queue`}
            className={iconBtn}
          >
            <ChevronUp className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => useAppStore.getState().moveQueueItem(index, index + 1)}
            disabled={isLast}
            title="Move down"
            aria-label={`Move ${track.title} down in the queue`}
            className={iconBtn}
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => useAppStore.getState().removeFromQueue(track.id)}
            title="Remove from queue"
            aria-label={`Remove ${track.title} from the queue`}
            className={`${iconBtn} hover:!text-on-air`}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </li>
  );
});

const UpNextQueueSection = memo(function UpNextQueueSection() {
  const queue = useAppStore((s) => s.queue);

  return (
    <section aria-label="Up Next queue" className="px-4 py-4">
      <SectionHeading
        icon={<ListMusic className="h-4 w-4" />}
        title="Up next"
        count={queue.length}
        action={
          queue.length > 0 && (
            <button
              type="button"
              onClick={() => useAppStore.getState().playNextInQueue()}
              title="Skip to the next queued song"
              className="inline-flex h-7 items-center gap-1.5 rounded border border-hairline-strong px-2.5 text-[11.5px] font-medium text-ink-muted transition-colors hover:bg-console-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-stage/60"
            >
              <SkipForward className="h-3 w-3" />
              Next
            </button>
          )
        }
      />

      {queue.length === 0 ? (
        <div className="flex flex-col items-center rounded border border-dashed border-hairline-strong px-4 py-6 text-center">
          <ListMusic className="h-5 w-5 text-ink-faint" />
          <p className="mt-2 text-[12.5px] font-medium text-ink">Setlist is empty</p>
          <p className="mt-1 max-w-[30ch] text-[11.5px] leading-relaxed text-ink-muted">
            Queue a song from the library below, or paste a link above.
          </p>
        </div>
      ) : (
        <ul className="-mx-2 flex flex-col">
          {queue.map((track, index) => (
            <QueueItemRow
              key={`${track.id}-${index}`}
              track={track}
              index={index}
              isLast={index === queue.length - 1}
            />
          ))}
        </ul>
      )}
    </section>
  );
});

const CuratedTrackRow = memo(function CuratedTrackRow({
  track,
  active,
}: {
  track: TrackItem;
  active: boolean;
}) {
  return (
    <li
      className={`group relative flex items-center gap-3 rounded px-2 py-2 transition-colors focus-within:bg-console-raised hover:bg-console-raised ${
        active ? 'bg-console-raised' : ''
      }`}
    >
      {active && <span aria-hidden className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-amber-stage" />}
      <Thumb url={track.thumbnailUrl} className="h-10 w-[60px]" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12.5px] font-medium leading-tight text-ink" title={track.title}>
          {track.title}
        </p>
        <p className="mt-1 flex items-center gap-1.5 truncate text-[11.5px] leading-tight text-ink-muted">
          {active && (
            <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[10.5px] font-medium text-amber-stage">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-stage shadow-[0_0_6px_1px_rgba(245,166,35,0.6)] motion-safe:animate-pulse" />
              On stage
            </span>
          )}
          <span className="truncate">{track.artist}</span>
        </p>
      </div>
      <TrackMeta track={track} />
      <div className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          onClick={() => playTrackNow(track)}
          title={`Play ${track.artist} – ${track.title} now`}
          aria-label={`Play ${track.title} now`}
          className={`${iconBtn} hover:!bg-amber-stage hover:!text-booth`}
        >
          <Play className="h-3.5 w-3.5" fill="currentColor" />
        </button>
        <button
          type="button"
          onClick={() => enqueueTrack(track)}
          title={`Add ${track.artist} – ${track.title} to the queue`}
          aria-label={`Add ${track.title} to the queue`}
          className={iconBtn}
        >
          <Plus className="h-4 w-4" />
        </button>
      </div>
    </li>
  );
});

const CuratedLibrarySection = memo(function CuratedLibrarySection() {
  const { currentTrackId, currentVideoId } = useAppStore(
    useShallow((s) => ({
      currentTrackId: s.currentTrack?.id ?? null,
      currentVideoId: s.currentTrack?.videoId ?? null,
    }))
  );

  const [filter, setFilter] = useState('');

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

  return (
    <section aria-label="Curated Karaoke Library" className="px-4 py-4">
      <SectionHeading
        icon={<Sparkles className="h-4 w-4" />}
        title="Karaoke library"
        count={
          normalizedFilter
            ? `${filteredTracks.length}/${CURATED_TRACKS.length}`
            : CURATED_TRACKS.length
        }
      />

      <div className="relative mb-2">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" />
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
          placeholder="Filter by song, artist, key or BPM"
          className="h-9 w-full rounded border border-hairline bg-booth pl-8 pr-9 text-[12px] text-ink placeholder:text-ink-faint outline-none transition-colors hover:border-hairline-strong focus:border-amber-stage/70 focus:ring-2 focus:ring-amber-stage/20"
        />
        {filter.length > 0 && (
          <button
            type="button"
            onClick={() => setFilter('')}
            title="Clear filter"
            aria-label="Clear library filter"
            className={`absolute right-1.5 top-1/2 -translate-y-1/2 ${iconBtn}`}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {filteredTracks.length === 0 ? (
        <div className="flex flex-col items-center rounded border border-dashed border-hairline-strong px-4 py-6 text-center">
          <Search className="mx-auto h-5 w-5 text-ink-faint" />
          <p className="mt-2 text-[12.5px] font-medium text-ink">
            No karaoke tracks match “{filter.trim()}”
          </p>
          <button
            type="button"
            onClick={() => setFilter('')}
            className="mt-3 h-7 rounded border border-hairline-strong px-3 text-[11.5px] font-medium text-ink transition-colors hover:bg-console-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-stage/60"
          >
            Clear filter
          </button>
        </div>
      ) : (
        <ul className="-mx-2 flex flex-col">
          {filteredTracks.map((track) => {
            const active = Boolean(
              currentTrackId !== null &&
                (currentTrackId === track.id ||
                  currentVideoId === track.videoId ||
                  currentVideoId === track.backupVideoIds?.[0])
            );
            return <CuratedTrackRow key={track.id} track={track} active={active} />;
          })}
        </ul>
      )}
    </section>
  );
});

export const QueuePanel = memo(function QueuePanel() {
  return (
    <div className="flex flex-col divide-y divide-hairline pb-8">
      <YouTubeLoaderSection />
      <UpNextQueueSection />
      <CuratedLibrarySection />
    </div>
  );
});

export default QueuePanel;

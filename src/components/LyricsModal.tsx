import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import {
  Check,
  Clock,
  FileMusic,
  Loader2,
  RotateCcw,
  Search,
  Subtitles,
  TriangleAlert,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { formatKeyScale } from '../music/scales';
import { parseLRC } from '../lyrics/lrcParser';
import {
  saveLyricsToStorage,
  searchLrclib,
} from '../lyrics/lrclibClient';
import type { LrclibCandidate, LyricsDoc } from '../types';

const OFFSET_LIMIT_MS = 60000;
const SLIDER_RANGE_MS = 15000;
const MAX_VISIBLE_RESULTS = 12;

function clampOffset(value: number): number {
  return Math.max(-OFFSET_LIMIT_MS, Math.min(OFFSET_LIMIT_MS, Math.round(value)));
}

function parseTypedOffsetMs(raw: string): number | null {
  const trimmed = raw.trim().toLowerCase().replace(/−/g, '-');
  if (!trimmed) return null;
  if (trimmed.endsWith('ms')) {
    const num = Number(trimmed.slice(0, -2).trim());
    return Number.isFinite(num) ? clampOffset(num) : null;
  }
  const secStr = trimmed.endsWith('s') ? trimmed.slice(0, -1).trim() : trimmed;
  const num = Number(secStr);
  return Number.isFinite(num) ? clampOffset(num * 1000) : null;
}

function formatOffset(ms: number): string {
  return `${ms > 0 ? '+' : ''}${ms} ms`;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '--:--';
  const total = Math.round(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s < 10 ? `0${s}` : s}`;
}

function candidateSyncInfo(candidate: LrclibCandidate): {
  label: 'Synced' | 'Plain' | 'Empty';
  tone: 'emerald' | 'amber' | 'slate';
} {
  if (candidate.syncedLyrics && candidate.syncedLyrics.trim()) {
    return { label: 'Synced', tone: 'emerald' };
  }
  if (candidate.plainLyrics && candidate.plainLyrics.trim()) {
    return { label: 'Plain', tone: 'amber' };
  }
  return { label: 'Empty', tone: 'slate' };
}

interface Notice {
  tone: 'ok' | 'warn';
  text: string;
}

export function LyricsModal() {
  const open = useAppStore((s) => s.lyricsModalOpen);
  const setOpen = useAppStore((s) => s.setLyricsModalOpen);
  const currentTrack = useAppStore((s) => s.currentTrack);
  const lyrics = useAppStore((s) => s.lyrics);
  const lyricsLoading = useAppStore((s) => s.lyricsLoading);
  const setLyrics = useAppStore((s) => s.setLyrics);
  const setLyricsOffsetMs = useAppStore((s) => s.setLyricsOffsetMs);

  // LRCLIB manual search
  const [artistQuery, setArtistQuery] = useState('');
  const [trackQuery, setTrackQuery] = useState('');
  const [results, setResults] = useState<LrclibCandidate[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchedLabel, setSearchedLabel] = useState('');

  // Custom LRC editor
  const [lrcText, setLrcText] = useState('');
  const [lrcDirty, setLrcDirty] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  const [notice, setNotice] = useState<Notice | null>(null);
  const [offsetInput, setOffsetInput] = useState('0.0');
  const [offsetInputFocused, setOffsetInputFocused] = useState(false);

  const trackKey = currentTrack ? `${currentTrack.id}:${currentTrack.videoId}` : '';

  // Prefill everything whenever the modal opens or the track changes.
  useEffect(() => {
    if (!open) return;
    const q = currentTrack?.lrclibQuery;
    setArtistQuery(q?.artistName ?? currentTrack?.artist ?? '');
    setTrackQuery(q?.trackName ?? currentTrack?.title ?? '');
    setResults(null);
    setSearching(false);
    setSearchError(null);
    setSearchedLabel('');
    setNotice(null);
    setManualError(null);
    setLrcText(lyrics?.rawLrc ?? '');
    setLrcDirty(false);
    // `lyrics` intentionally read only at open time; later changes sync below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, trackKey]);

  // Keep the textarea in sync with store lyrics until the user starts typing.
  useEffect(() => {
    if (!open || lrcDirty) return;
    setLrcText(lyrics?.rawLrc ?? '');
  }, [open, lyrics?.rawLrc, lyrics?.videoId, lrcDirty]);

  // Close on Escape (capture phase so it also works while typing in inputs).
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.stopPropagation();
      e.preventDefault();
      setOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [open, setOpen]);

  const preview = useMemo(() => parseLRC(lrcText), [lrcText]);

  if (!open) return null;

  const hasTrack = Boolean(currentTrack);
  const currentOffset = lyrics?.userOffsetMs ?? 0;

  useEffect(() => {
    if (!offsetInputFocused) {
      setOffsetInput((currentOffset / 1000).toFixed(2).replace(/\.00$/, '.0'));
    }
  }, [currentOffset, offsetInputFocused]);

  const handleOffsetInputSubmit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = parseTypedOffsetMs(offsetInput);
    if (parsed !== null) {
      applyOffset(parsed);
      setOffsetInput((parsed / 1000).toFixed(2).replace(/\.00$/, '.0'));
    }
  };
  const timedLineCount = lyrics?.lines.length ?? 0;
  const hasPlain = Boolean(lyrics?.plainLyrics && lyrics.plainLyrics.trim());
  const hasAnyLyrics = Boolean(lyrics && (timedLineCount > 0 || hasPlain || lyrics.rawLrc.trim()));

  const statusLabel = !lyrics || !hasAnyLyrics
    ? lyricsLoading
      ? 'Searching LRCLIB…'
      : 'No lyrics yet'
    : lyrics.source === 'manual'
      ? timedLineCount > 0
        ? `Manual LRC · ${timedLineCount} timed lines`
        : 'Manual · plain lyrics'
      : timedLineCount > 0
        ? `LRCLIB synced · ${timedLineCount} timed lines`
        : 'LRCLIB · plain lyrics';

  /* ----------------------------- LRCLIB search ---------------------------- */

  const handleSearch = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const artistName = artistQuery.trim();
    const trackName = trackQuery.trim();
    if (!artistName && !trackName) {
      setSearchError('Enter an artist or a track name to search LRCLIB.');
      return;
    }
    setSearching(true);
    setSearchError(null);
    setNotice(null);
    try {
      const found = await searchLrclib(
        trackName
          ? { trackName, artistName: artistName || undefined }
          : { q: artistName }
      );
      // Synced results are the most useful — float them to the top (stable sort).
      const sorted = [...found].sort(
        (a, b) =>
          Number(Boolean(b.syncedLyrics && b.syncedLyrics.trim())) -
          Number(Boolean(a.syncedLyrics && a.syncedLyrics.trim()))
      );
      setResults(sorted);
      setSearchedLabel([artistName, trackName].filter(Boolean).join(' — '));
    } catch (err) {
      setResults(null);
      setSearchError(
        err instanceof Error && err.message
          ? err.message
          : 'LRCLIB search failed. Check your connection and try again.'
      );
    } finally {
      setSearching(false);
    }
  };

  const applyCandidate = (candidate: LrclibCandidate) => {
    if (!currentTrack) return;
    const synced = candidate.syncedLyrics?.trim() ? candidate.syncedLyrics : null;
    const parsed = synced ? parseLRC(synced) : null;
    const base = {
      videoId: currentTrack.videoId,
      source: 'lrclib' as const,
      lrclibId: candidate.id,
      trackName: candidate.trackName || trackQuery.trim() || currentTrack.title,
      artistName: candidate.artistName || artistQuery.trim() || currentTrack.artist,
      durationSec: candidate.duration > 0 ? candidate.duration : currentTrack.durationSec,
      userOffsetMs: 0,
    };

    let doc: LyricsDoc;
    if (synced && parsed && parsed.lines.length > 0) {
      doc = {
        ...base,
        rawLrc: synced,
        lines: parsed.lines,
        plainLyrics: candidate.plainLyrics ?? null,
        lrcOffsetMs: parsed.lrcOffsetMs,
        skippedLineCount: parsed.skippedLineCount,
      };
    } else if (candidate.plainLyrics && candidate.plainLyrics.trim()) {
      doc = {
        ...base,
        rawLrc: candidate.plainLyrics,
        lines: [],
        plainLyrics: candidate.plainLyrics,
        lrcOffsetMs: 0,
        skippedLineCount: 0,
      };
    } else {
      setNotice({ tone: 'warn', text: 'That LRCLIB entry has no usable lyrics.' });
      return;
    }

    saveLyricsToStorage(doc);
    setLrcDirty(false);
    setLrcText(doc.rawLrc);
    setManualError(null);
    setLyrics(doc);
    setNotice(
      doc.lines.length > 0
        ? {
            tone: 'ok',
            text: `Applied synced lyrics for “${candidate.trackName}” (${doc.lines.length} timed lines).`,
          }
        : {
            tone: 'warn',
            text: 'Applied plain lyrics — no timestamps are available, so they won’t auto-scroll. You can paste a timed LRC below.',
          }
    );
  };

  /* ---------------------------- Timing offset ----------------------------- */

  const applyOffset = (value: number) => {
    if (!lyrics) return;
    const clamped = clampOffset(value);
    setLyricsOffsetMs(clamped);
    saveLyricsToStorage({ ...lyrics, userOffsetMs: clamped });
  };

  const nudgeOffset = (deltaMs: number) => {
    if (!lyrics) return;
    applyOffset(currentOffset + deltaMs);
  };

  /* ---------------------------- Custom LRC text --------------------------- */

  const handleApplyCustom = () => {
    if (!currentTrack) return;
    const text = lrcText.replace(/\r\n?/g, '\n');
    if (!text.trim()) {
      setManualError('Paste or type some LRC text first.');
      return;
    }
    const parsed = parseLRC(text);
    const existing =
      lyrics && lyrics.videoId === currentTrack.videoId ? lyrics : null;
    const isPlain = parsed.lines.length === 0;

    const doc: LyricsDoc = {
      videoId: currentTrack.videoId,
      source: 'manual',
      trackName:
        existing?.trackName ?? currentTrack.lrclibQuery?.trackName ?? currentTrack.title,
      artistName:
        existing?.artistName ?? currentTrack.lrclibQuery?.artistName ?? currentTrack.artist,
      durationSec: existing?.durationSec ?? currentTrack.durationSec,
      rawLrc: text,
      lines: parsed.lines,
      plainLyrics: isPlain ? text.trim() : null,
      lrcOffsetMs: parsed.lrcOffsetMs,
      userOffsetMs: existing?.userOffsetMs ?? 0,
      skippedLineCount: parsed.skippedLineCount,
    };

    saveLyricsToStorage(doc);
    setLyrics(doc);
    setLrcDirty(false);
    setManualError(null);
    setNotice(
      isPlain
        ? {
            tone: 'warn',
            text: 'Saved as plain lyrics — add [mm:ss.xx] timestamps to any line for auto-scrolling.',
          }
        : {
            tone: 'ok',
            text: `Saved custom LRC (${parsed.lines.length} timed line${
              parsed.lines.length === 1 ? '' : 's'
            }).`,
          }
    );
  };

  const visibleResults = results ? results.slice(0, MAX_VISIBLE_RESULTS) : null;
  const sliderValue = Math.max(-SLIDER_RANGE_MS, Math.min(SLIDER_RANGE_MS, currentOffset));
  const trackDurationSec =
    typeof currentTrack?.durationSec === 'number' && currentTrack.durationSec > 0
      ? currentTrack.durationSec
      : null;

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="voxstage-lyrics-title"
    >
      <button
        type="button"
        aria-hidden="true"
        onClick={() => setOpen(false)}
        className="absolute inset-0 cursor-default bg-[#04030a]/80 backdrop-blur-sm"
        tabIndex={-1}
      />

      <div className="relative flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-white/10 bg-[#0d0a1a] shadow-[0_36px_120px_-24px_rgba(145,70,255,0.65)]">
        {/* Neon hairline */}
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-fuchsia-400/70 to-transparent"
          aria-hidden="true"
        />

        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-white/[0.07] bg-gradient-to-r from-violet-500/[0.12] via-transparent to-fuchsia-500/[0.08] px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-fuchsia-500 via-violet-500 to-cyan-400 text-white shadow-[0_0_22px_rgba(168,85,247,0.55)]">
              <Subtitles className="h-4.5 w-4.5" />
            </span>
            <div className="min-w-0 leading-tight">
              <h2
                id="voxstage-lyrics-title"
                className="text-[15px] font-black tracking-tight text-white"
              >
                Lyrics Studio
              </h2>
              <p className="mt-0.5 truncate text-[11.5px] text-slate-400">
                {currentTrack ? (
                  <>
                    <span className="font-semibold text-slate-200">{currentTrack.title}</span>
                    <span className="mx-1 text-slate-600">·</span>
                    {currentTrack.artist}
                    <span className="mx-1 text-slate-600">·</span>
                    {formatKeyScale(currentTrack.keyRoot, currentTrack.scale)}
                  </>
                ) : (
                  'No song loaded'
                )}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <span
              className={`hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10.5px] font-bold sm:inline-flex ${
                timedLineCount > 0
                  ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200'
                  : lyricsLoading
                    ? 'border-cyan-400/30 bg-cyan-500/10 text-cyan-200'
                    : 'border-white/10 bg-white/[0.05] text-slate-400'
              }`}
            >
              {lyricsLoading && <Loader2 className="h-3 w-3 animate-spin" />}
              {statusLabel}
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              title="Close (Esc)"
              aria-label="Close lyrics editor"
              className="flex h-8 w-8 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-slate-300 transition hover:border-rose-400/50 hover:bg-rose-500/15 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 sm:p-5">
          {!hasTrack ? (
            <div className="rounded-2xl border border-dashed border-white/12 bg-white/[0.02] px-4 py-10 text-center">
              <FileMusic className="mx-auto h-7 w-7 text-slate-600" />
              <p className="mt-3 text-[13px] font-semibold text-slate-200">
                Load a song first
              </p>
              <p className="mx-auto mt-1 max-w-sm text-[11.5px] leading-relaxed text-slate-500">
                Pick a track from the curated library or paste a YouTube karaoke link in the
                Queue panel, then come back here to search LRCLIB or paste your own timed LRC.
              </p>
            </div>
          ) : (
            <>
              {notice && (
                <div
                  role="status"
                  className={`flex items-start gap-2 rounded-xl border px-3 py-2.5 text-[11.5px] leading-relaxed ${
                    notice.tone === 'ok'
                      ? 'border-emerald-400/25 bg-emerald-500/[0.08] text-emerald-100'
                      : 'border-amber-400/30 bg-amber-500/[0.08] text-amber-100'
                  }`}
                >
                  {notice.tone === 'ok' ? (
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="min-w-0 break-words">{notice.text}</span>
                </div>
              )}

              {/* ------------------------------------------------ */}
              {/*  1. LRCLIB search                                 */}
              {/* ------------------------------------------------ */}
              <section className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3.5">
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Search className="h-4 w-4 text-cyan-300" />
                    <h3 className="text-[12.5px] font-bold tracking-tight text-white">
                      Search LRCLIB
                    </h3>
                  </div>
                  <span className="text-[10.5px] text-slate-500">
                    Community synced lyrics database
                  </span>
                </div>

                <form onSubmit={handleSearch} className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1.25fr_auto]">
                  <label className="flex flex-col gap-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      Artist
                    </span>
                    <input
                      type="text"
                      value={artistQuery}
                      onChange={(e) => setArtistQuery(e.target.value)}
                      placeholder="e.g. Queen"
                      autoComplete="off"
                      spellCheck={false}
                      disabled={searching}
                      className="w-full rounded-xl border border-white/10 bg-black/35 px-3 py-2 text-[12.5px] text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-cyan-400/60 focus:ring-2 focus:ring-cyan-400/20 disabled:opacity-60"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      Track
                    </span>
                    <input
                      type="text"
                      value={trackQuery}
                      onChange={(e) => setTrackQuery(e.target.value)}
                      placeholder="e.g. Bohemian Rhapsody"
                      autoComplete="off"
                      spellCheck={false}
                      disabled={searching}
                      className="w-full rounded-xl border border-white/10 bg-black/35 px-3 py-2 text-[12.5px] text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-cyan-400/60 focus:ring-2 focus:ring-cyan-400/20 disabled:opacity-60"
                    />
                  </label>
                  <div className="flex flex-col gap-1">
                    <span className="hidden text-[10px] font-bold uppercase tracking-wider text-transparent sm:block">
                      Search
                    </span>
                    <button
                      type="submit"
                      disabled={searching || (!artistQuery.trim() && !trackQuery.trim())}
                      className="flex h-[38px] items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-500 to-violet-500 px-4 text-[12px] font-bold text-white shadow-[0_8px_22px_-8px_rgba(34,211,238,0.7)] ring-1 ring-white/15 transition hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 disabled:shadow-none"
                    >
                      {searching ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Search className="h-3.5 w-3.5" />
                      )}
                      {searching ? 'Searching…' : 'Search'}
                    </button>
                  </div>
                </form>

                {searchError && (
                  <p
                    role="alert"
                    className="mt-2.5 flex items-start gap-2 rounded-xl border border-rose-400/25 bg-rose-500/10 px-3 py-2 text-[11.5px] leading-relaxed text-rose-200"
                  >
                    <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="min-w-0 break-words">{searchError}</span>
                  </p>
                )}

                {results !== null && !searchError && (
                  <div className="mt-3">
                    {results.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-white/10 bg-black/20 px-3 py-5 text-center">
                        <p className="text-[12px] font-semibold text-slate-300">
                          No lyrics found on LRCLIB
                        </p>
                        <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                          Nothing matched “{searchedLabel}”. Try just the song title, drop
                          punctuation, or paste your own LRC below.
                        </p>
                      </div>
                    ) : (
                      <>
                        <div className="mb-1.5 flex items-center justify-between gap-2 px-0.5">
                          <p className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-500">
                            {results.length} result{results.length === 1 ? '' : 's'} for “
                            {searchedLabel}”
                          </p>
                          {results.length > MAX_VISIBLE_RESULTS && (
                            <span className="text-[10px] text-slate-500">
                              top {MAX_VISIBLE_RESULTS} shown
                            </span>
                          )}
                        </div>
                        <ul className="flex max-h-64 flex-col gap-1.5 overflow-y-auto overscroll-contain pr-0.5">
                          {visibleResults!.map((candidate) => {
                            const syncInfo = candidateSyncInfo(candidate);
                            const isApplied =
                              lyrics?.source === 'lrclib' && lyrics.lrclibId === candidate.id;
                            const durationDelta =
                              trackDurationSec !== null && candidate.duration > 0
                                ? Math.abs(candidate.duration - trackDurationSec)
                                : null;
                            return (
                              <li key={candidate.id}>
                                <button
                                  type="button"
                                  onClick={() => applyCandidate(candidate)}
                                  title={
                                    syncInfo.label === 'Synced'
                                      ? 'Use these synced lyrics'
                                      : syncInfo.label === 'Plain'
                                        ? 'Use as plain (unsynced) lyrics'
                                        : 'No lyrics available'
                                  }
                                  className={`w-full rounded-xl border px-3 py-2 text-left transition ${
                                    isApplied
                                      ? 'border-emerald-400/45 bg-emerald-500/[0.09] shadow-[0_0_24px_-12px_rgba(52,211,153,0.7)]'
                                      : 'border-white/[0.07] bg-black/25 hover:border-violet-400/45 hover:bg-violet-500/[0.08]'
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="min-w-0 truncate text-[12.5px] font-semibold text-slate-100">
                                      {candidate.trackName || '(untitled)'}
                                    </span>
                                    <span className="flex shrink-0 items-center gap-1">
                                      {isApplied && (
                                        <span className="inline-flex items-center gap-1 rounded-md border border-emerald-400/35 bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wider text-emerald-200">
                                          <Check className="h-2.5 w-2.5" />
                                          Applied
                                        </span>
                                      )}
                                      {candidate.instrumental && (
                                        <span className="rounded-md border border-white/10 bg-white/[0.06] px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wider text-slate-300">
                                          Instrumental
                                        </span>
                                      )}
                                      <span
                                        className={`rounded-md border px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wider ${
                                          syncInfo.tone === 'emerald'
                                            ? 'border-emerald-400/35 bg-emerald-500/12 text-emerald-200'
                                            : syncInfo.tone === 'amber'
                                              ? 'border-amber-400/35 bg-amber-500/12 text-amber-200'
                                              : 'border-white/10 bg-white/[0.04] text-slate-500'
                                        }`}
                                      >
                                        {syncInfo.label}
                                      </span>
                                    </span>
                                  </div>
                                  <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-slate-400">
                                    <span className="min-w-0 truncate">
                                      {candidate.artistName || 'Unknown artist'}
                                      {candidate.albumName ? (
                                        <span className="text-slate-600"> · {candidate.albumName}</span>
                                      ) : null}
                                    </span>
                                    <span className="flex shrink-0 items-center gap-1 font-mono tabular-nums text-slate-400">
                                      <Clock className="h-3 w-3 text-slate-500" />
                                      {formatDuration(candidate.duration)}
                                      {durationDelta !== null && durationDelta <= 2 && (
                                        <span
                                          className="ml-0.5 rounded bg-cyan-400/15 px-1 text-[9.5px] font-bold text-cyan-200"
                                          title="Duration matches the loaded video"
                                        >
                                          match
                                        </span>
                                      )}
                                    </span>
                                  </div>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      </>
                    )}
                  </div>
                )}
              </section>

              {/* ------------------------------------------------ */}
              {/*  2. Timing offset                                 */}
              {/* ------------------------------------------------ */}
              <section className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3.5">
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Clock className="h-4 w-4 text-fuchsia-300" />
                    <h3 className="text-[12.5px] font-bold tracking-tight text-white">
                      Timing Offset
                    </h3>
                    {lyrics && lyrics.lrcOffsetMs !== 0 && (
                      <span
                        className="rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[9.5px] font-bold text-slate-400"
                        title="Offset embedded in the LRC file (already applied to every line)"
                      >
                        LRC {formatOffset(lyrics.lrcOffsetMs)}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded-lg border px-2 py-1 font-mono text-[11px] font-bold tabular-nums ${
                        currentOffset === 0
                          ? 'border-white/10 bg-white/[0.04] text-slate-400'
                          : 'border-fuchsia-400/35 bg-fuchsia-500/12 text-fuchsia-100'
                      }`}
                    >
                      {formatOffset(hasAnyLyrics ? currentOffset : 0)}
                    </span>
                    <button
                      type="button"
                      onClick={() => applyOffset(0)}
                      disabled={!lyrics || currentOffset === 0}
                      title="Reset timing offset to 0 ms"
                      className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-[10.5px] font-semibold text-slate-300 transition hover:border-fuchsia-400/50 hover:bg-fuchsia-500/15 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Reset
                    </button>
                  </div>
                </div>

                <form onSubmit={handleOffsetInputSubmit} className="mb-2.5 flex items-center gap-2">
                  <label htmlFor="voxstage-offset-input" className="text-[11px] font-semibold text-slate-400">
                    Exact offset:
                  </label>
                  <div className="relative flex-1">
                    <input
                      id="voxstage-offset-input"
                      type="text"
                      inputMode="decimal"
                      value={offsetInput}
                      disabled={!lyrics}
                      onFocus={() => setOffsetInputFocused(true)}
                      onBlur={() => {
                        setOffsetInputFocused(false);
                        const parsed = parseTypedOffsetMs(offsetInput);
                        if (parsed !== null) {
                          applyOffset(parsed);
                        } else {
                          setOffsetInput((currentOffset / 1000).toFixed(2).replace(/\.00$/, '.0'));
                        }
                      }}
                      onChange={(e) => setOffsetInput(e.target.value)}
                      placeholder="e.g. -8.5 or 12 or -450ms"
                      className="h-8 w-full rounded-lg border border-white/12 bg-black/40 px-2.5 pr-9 font-mono text-[12px] font-bold tabular-nums text-white outline-none transition placeholder:font-sans placeholder:font-normal placeholder:text-slate-600 focus:border-fuchsia-400/60 focus:ring-2 focus:ring-fuchsia-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                    />
                    <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 font-mono text-[10px] font-semibold text-slate-500">
                      sec
                    </span>
                  </div>
                  <button
                    type="submit"
                    disabled={!lyrics}
                    className="h-8 shrink-0 rounded-lg border border-fuchsia-400/35 bg-fuchsia-500/15 px-3 text-[11px] font-bold text-fuchsia-100 transition hover:bg-fuchsia-500/25 disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    Apply
                  </button>
                </form>

                <div className="grid grid-cols-6 gap-1.5">
                  {[-5000, -500, -100, 100, 500, 5000].map((delta) => (
                    <button
                      key={delta}
                      type="button"
                      onClick={() => nudgeOffset(delta)}
                      disabled={!lyrics}
                      title={`Shift the lyric clock by ${delta > 0 ? '+' : ''}${delta} ms (${
                        delta > 0 ? 'positive pulls lyrics earlier' : 'negative pushes lyrics later'
                      })`}
                      className={`h-8 rounded-lg border text-[11px] font-bold tabular-nums transition active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-35 ${
                        delta < 0
                          ? 'border-cyan-400/20 bg-cyan-400/[0.07] text-cyan-200 hover:border-cyan-300/55 hover:bg-cyan-400/15 hover:text-white'
                          : 'border-fuchsia-400/20 bg-fuchsia-400/[0.07] text-fuchsia-200 hover:border-fuchsia-300/55 hover:bg-fuchsia-400/15 hover:text-white'
                      }`}
                    >
                      {Math.abs(delta) >= 1000
                        ? `${delta > 0 ? '+' : ''}${delta / 1000}s`
                        : `${delta > 0 ? '+' : ''}${delta}ms`}
                    </button>
                  ))}
                </div>

                <div className="mt-3">
                  <input
                    type="range"
                    min={-SLIDER_RANGE_MS}
                    max={SLIDER_RANGE_MS}
                    step={50}
                    value={sliderValue}
                    onChange={(e) => applyOffset(Number(e.target.value))}
                    disabled={!lyrics}
                    aria-label="Lyrics timing offset in milliseconds"
                    className="h-1.5 w-full cursor-pointer accent-fuchsia-400 disabled:cursor-not-allowed disabled:opacity-40"
                  />
                  <div className="mt-1 flex items-center justify-between font-mono text-[9.5px] font-semibold uppercase tracking-wider text-slate-500">
                    <span>−{(SLIDER_RANGE_MS / 1000).toFixed(0)}s · later</span>
                    <span>0</span>
                    <span>+{(SLIDER_RANGE_MS / 1000).toFixed(0)}s · earlier</span>
                  </div>
                </div>

                <p className="mt-1.5 text-[10.5px] leading-relaxed text-slate-500">
                  Adjusts the lyric clock: positive values pull the lyrics earlier so they
                  appear sooner; negative values push them later.
                  {!lyrics && ' Load lyrics first to adjust their timing.'}
                </p>
              </section>

              {/* ------------------------------------------------ */}
              {/*  3. Custom LRC paste / edit                       */}
              {/* ------------------------------------------------ */}
              <section className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3.5">
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <FileMusic className="h-4 w-4 text-violet-300" />
                    <h3 className="text-[12.5px] font-bold tracking-tight text-white">
                      Custom LRC Paste / Edit
                    </h3>
                  </div>
                  {lrcDirty && (
                    <span className="rounded-md border border-amber-400/30 bg-amber-500/10 px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wider text-amber-200">
                      Unsaved edits
                    </span>
                  )}
                </div>

                <label htmlFor="voxstage-custom-lrc" className="sr-only">
                  Custom LRC lyrics text
                </label>
                <textarea
                  id="voxstage-custom-lrc"
                  value={lrcText}
                  onChange={(e) => {
                    setLrcText(e.target.value);
                    setLrcDirty(true);
                    setManualError(null);
                  }}
                  rows={7}
                  spellCheck={false}
                  placeholder={
                    '[00:12.34] Paste or type timed lyrics here…\n[00:16.50]Each line starts with a [mm:ss.xx] timestamp\n[00:20.72][02:15.10]Repeated timestamps work too'
                  }
                  className="w-full resize-y rounded-xl border border-white/10 bg-black/40 p-3 font-mono text-[11.5px] leading-relaxed text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-violet-400/60 focus:ring-2 focus:ring-violet-500/20"
                />

                {/* Live parsed preview */}
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[10px] font-bold tabular-nums ${
                      preview.lines.length > 0
                        ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200'
                        : lrcText.trim()
                          ? 'border-amber-400/30 bg-amber-500/10 text-amber-200'
                          : 'border-white/10 bg-white/[0.04] text-slate-500'
                    }`}
                  >
                    {preview.lines.length} timed line{preview.lines.length === 1 ? '' : 's'} detected
                  </span>
                  {preview.lrcOffsetMs !== 0 && (
                    <span className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] font-bold tabular-nums text-slate-300">
                      [offset] {formatOffset(preview.lrcOffsetMs)}
                    </span>
                  )}
                  {preview.skippedLineCount > 0 && (
                    <span className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] font-bold tabular-nums text-slate-400">
                      {preview.skippedLineCount} untimed line
                      {preview.skippedLineCount === 1 ? '' : 's'} skipped
                    </span>
                  )}
                  {lrcText.trim().length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setLrcText('');
                        setLrcDirty(true);
                        setManualError(null);
                      }}
                      className="ml-auto rounded-md px-2 py-0.5 text-[10.5px] font-semibold text-slate-500 transition hover:bg-white/[0.06] hover:text-slate-200"
                    >
                      Clear text
                    </button>
                  )}
                </div>

                {lrcText.trim() && preview.lines.length === 0 && (
                  <p className="mt-2 flex items-start gap-1.5 rounded-lg border border-amber-400/25 bg-amber-500/[0.07] px-2.5 py-1.5 text-[10.5px] leading-relaxed text-amber-100">
                    <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0" />
                    <span>
                      No <span className="font-mono">[mm:ss.xx]</span> timestamps detected — this
                      will be saved as plain, unsynced lyrics that won’t auto-scroll.
                    </span>
                  </p>
                )}

                {manualError && (
                  <p role="alert" className="mt-2 text-[11px] font-semibold text-rose-300">
                    {manualError}
                  </p>
                )}

                <div className="mt-2.5 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-[10.5px] leading-relaxed text-slate-500">
                    Saved per video in this browser. Manual lyrics override LRCLIB for this track.
                  </p>
                  <button
                    type="button"
                    onClick={handleApplyCustom}
                    disabled={!lrcText.trim()}
                    title="Parse and apply your custom LRC text"
                    className="flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-500 to-fuchsia-500 px-4 text-[12px] font-bold text-white shadow-[0_8px_22px_-8px_rgba(168,85,247,0.8)] ring-1 ring-white/15 transition hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Apply Custom LRC
                  </button>
                </div>
              </section>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-white/[0.07] bg-black/25 px-4 py-3 sm:px-5">
          <p className="hidden text-[10.5px] text-slate-500 sm:block">
            Lyrics{' '}
            {hasAnyLyrics
              ? `saved locally${lyrics?.source === 'manual' ? ' · manual' : ' · LRCLIB'}`
              : 'not loaded yet'}
            . Press <kbd className="rounded border border-white/10 bg-white/[0.06] px-1 font-mono text-[9.5px] text-slate-300">Esc</kbd> to close.
          </p>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="ml-auto flex h-9 items-center justify-center rounded-xl border border-white/10 bg-white/[0.05] px-5 text-[12px] font-bold text-slate-100 transition hover:border-violet-400/50 hover:bg-violet-500/15 hover:text-white"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

export default LyricsModal;

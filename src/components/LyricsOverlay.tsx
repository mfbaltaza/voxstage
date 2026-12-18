import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, Minus, Music2, Plus, Search } from 'lucide-react';
import { telemetryBuffer } from '../audio/telemetry';
import { saveLyricsToStorage } from '../lyrics/lrclibClient';
import { useAppStore } from '../store/useAppStore';
import type { LrcLine } from '../types';

const EMPTY_LINES: LrcLine[] = [];

const LYRIC_KEYFRAMES = `
@keyframes vox-lyric-in {
  0% { opacity: 0; transform: translateY(9px) scale(0.97); filter: blur(4px); }
  100% { opacity: 1; transform: translateY(0) scale(1); filter: blur(0); }
}
.vox-lyric-in { animation: vox-lyric-in 0.32s cubic-bezier(0.22, 1, 0.36, 1) both; }
`;

/** Self-contained binary search: last line whose start time <= timeSec (-1 before first). */
function findActiveLineIndex(lines: LrcLine[], timeSec: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  const t = timeSec + 0.0005;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= t) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function formatOffset(offsetMs: number): string {
  const sign = offsetMs < 0 ? '-' : '+';
  const secs = Math.abs(offsetMs) / 1000;
  return `${sign}${secs.toFixed(1)}s`;
}

/**
 * Parse a typed offset string into milliseconds.
 * Accepts seconds by default (e.g. "5", "-3.5", "+12.2s") or explicit ms ("-450ms").
 */
function parseTypedOffsetMs(raw: string): number | null {
  const trimmed = raw.trim().toLowerCase().replace(/−/g, '-');
  if (!trimmed) return null;
  if (trimmed.endsWith('ms')) {
    const num = Number(trimmed.slice(0, -2).trim());
    return Number.isFinite(num) ? Math.round(num) : null;
  }
  const secStr = trimmed.endsWith('s') ? trimmed.slice(0, -1).trim() : trimmed;
  const num = Number(secStr);
  return Number.isFinite(num) ? Math.round(num * 1000) : null;
}

interface ActiveLineState {
  lines: LrcLine[];
  index: number;
}

/**
 * Synced lyrics overlay. Reads `telemetryBuffer.playbackTimeSec` in a
 * lightweight rAF loop and only re-renders when the active line changes.
 */
export function LyricsOverlay() {
  const hasTrack = useAppStore((s) => s.currentTrack !== null);
  const lyrics = useAppStore((s) => s.lyrics);
  const lyricsLoading = useAppStore((s) => s.lyricsLoading);
  const lyricsError = useAppStore((s) => s.lyricsError);
  const cleanStageMode = useAppStore((s) => s.cleanStageMode);
  const stageLayout = useAppStore((s) => s.stageLayout);
  const setLyricsOffsetMs = useAppStore((s) => s.setLyricsOffsetMs);
  const setLyricsModalOpen = useAppStore((s) => s.setLyricsModalOpen);

  const [editingOffset, setEditingOffset] = useState(false);
  const [offsetDraft, setOffsetDraft] = useState('');
  const offsetInputRef = useRef<HTMLInputElement | null>(null);

  const applyAndSaveOffset = (nextMs: number) => {
    const clamped = Math.max(-60000, Math.min(60000, Math.round(nextMs)));
    setLyricsOffsetMs(clamped);
    if (lyrics) {
      saveLyricsToStorage({ ...lyrics, userOffsetMs: clamped });
    }
  };

  const startEditingOffset = () => {
    if (!lyrics) return;
    setOffsetDraft((userOffsetMs / 1000).toFixed(1));
    setEditingOffset(true);
    window.requestAnimationFrame(() => {
      offsetInputRef.current?.focus();
      offsetInputRef.current?.select();
    });
  };

  const commitOffsetDraft = () => {
    const parsed = parseTypedOffsetMs(offsetDraft);
    if (parsed !== null) {
      applyAndSaveOffset(parsed);
    }
    setEditingOffset(false);
  };

  // Mirror the stage's pitch-highway placement so lyrics always sit clear of it:
  // - theater: highway sits directly beneath the framed video → lyrics overlay the lower video edge
  // - backdrop: highway fills the lower 52% → lyrics float just above it
  // - pip: highway fills the stage → lyrics float over its lower lanes
  const placementClass =
    stageLayout === 'theater'
      ? 'bottom-[calc(100%_-_76px_-_clamp(200px,34%,300px)_+_4px)]'
      : stageLayout === 'backdrop'
        ? 'bottom-[calc(52%_+_8px)]'
        : 'bottom-[76px]';
  // Slightly tighter type when lyrics sit over the framed theater video.
  const compactLyrics = stageLayout === 'theater';

  const lines = lyrics?.lines ?? EMPTY_LINES;
  const userOffsetMs = lyrics?.userOffsetMs ?? 0;

  const [active, setActive] = useState<ActiveLineState>({ lines: EMPTY_LINES, index: -1 });
  const progressRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (lines.length === 0) {
      setActive({ lines, index: -1 });
      return;
    }

    let raf = 0;
    let lastIndex = -2;

    const tick = () => {
      const st = useAppStore.getState();
      const doc = st.lyrics;
      if (doc && doc.lines.length > 0) {
        const t = telemetryBuffer.playbackTimeSec + doc.userOffsetMs / 1000;
        const idx = findActiveLineIndex(doc.lines, t);
        if (idx !== lastIndex) {
          lastIndex = idx;
          setActive({ lines: doc.lines, index: idx });
        }

        const bar = progressRef.current;
        if (bar) {
          if (idx >= 0) {
            const start = doc.lines[idx].time;
            const nextTime = doc.lines[idx + 1]?.time;
            const end = nextTime !== undefined && nextTime > start ? nextTime : start + 4.5;
            const p = Math.max(0, Math.min(1, (t - start) / (end - start)));
            bar.style.transform = `scaleX(${p.toFixed(4)})`;
          } else {
            bar.style.transform = 'scaleX(0)';
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };

    tick();
    return () => cancelAnimationFrame(raf);
  }, [lines]);

  const hasSyncedLines = lines.length > 0;
  const plainLyrics = lyrics?.plainLyrics?.trim() ?? '';
  const hasPlainOnly = !hasSyncedLines && plainLyrics.length > 0;

  // Ignore a stale index from the previous lyrics document for one frame.
  let safeIndex = -1;
  if (hasSyncedLines && active.lines === lines) {
    safeIndex = Math.min(Math.max(active.index, -1), lines.length - 1);
  }

  const prevLine = safeIndex > 0 ? lines[safeIndex - 1] : null;
  const currentLine = safeIndex >= 0 ? lines[safeIndex] : null;
  const nextLine = hasSyncedLines && safeIndex + 1 < lines.length ? lines[safeIndex + 1] : null;

  if (!hasTrack) return null;

  return (
    <div
      className={`pointer-events-none absolute inset-x-0 top-0 z-20 flex flex-col items-center justify-end px-3 sm:px-4 ${placementClass}`}
    >
      <style>{LYRIC_KEYFRAMES}</style>

      {lyricsLoading ? (
        <div className="mb-1 flex items-center gap-2 rounded-full border border-white/10 bg-[#0a0b1e]/80 px-4 py-2 text-xs font-semibold text-violet-100 shadow-[0_10px_36px_rgba(0,0,0,0.5)] backdrop-blur-xl">
          <LoaderCircle className="h-3.5 w-3.5 animate-spin text-fuchsia-300" />
          <span>Finding synced lyrics…</span>
        </div>
      ) : hasSyncedLines ? (
        <div className="relative flex w-full max-w-4xl flex-col items-center text-center">
          {/* Soft dark halo so lyrics stay crisp over YouTube video */}
          <div
            className="pointer-events-none absolute -inset-x-8 -inset-y-5 bg-[radial-gradient(ellipse_at_center,rgba(4,5,14,0.8)_0%,rgba(4,5,14,0.44)_52%,transparent_78%)] blur-md"
            aria-hidden="true"
          />

          {/* Previous line (dimmed, smaller) */}
          <p
            className={`relative max-w-3xl truncate text-xs font-medium tracking-wide text-slate-300/45 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)] sm:text-sm ${
              compactLyrics ? 'min-h-[1rem]' : 'min-h-[1.1rem] sm:min-h-[1.4rem] md:text-base'
            }`}
          >
            {prevLine ? prevLine.text : '\u00A0'}
          </p>

          {/* Current line (large, bold, glowing gradient highlight) */}
          <div key={safeIndex} className="vox-lyric-in relative mt-0.5 w-full">
            {currentLine ? (
              <>
                <p
                  className={`font-display mx-auto max-w-[54rem] text-balance font-extrabold leading-tight tracking-[-0.02em] text-[#F2EFE9] [text-shadow:0_2px_12px_rgba(0,0,0,0.95)] ${
                    compactLyrics
                      ? 'text-xl sm:text-2xl md:text-[2rem]'
                      : 'text-2xl sm:text-3xl md:text-[2.6rem] md:leading-[1.12]'
                  }`}
                >
                  {currentLine.text}
                </p>
                <div
                  className={`mx-auto h-[2px] overflow-hidden rounded-full bg-white/15 ${
                    compactLyrics ? 'mt-1.5 w-24 sm:w-32' : 'mt-2 w-28 sm:w-36'
                  }`}
                >
                  <div
                    ref={progressRef}
                    className="h-full w-full origin-left rounded-full bg-[#F5A623]"
                    style={{ transform: 'scaleX(0)' }}
                  />
                </div>
              </>
            ) : (
              <p
                className={`flex items-center justify-center gap-2 py-0.5 font-bold text-white/45 drop-shadow-[0_2px_6px_rgba(0,0,0,0.9)] ${
                  compactLyrics ? 'text-base sm:text-lg' : 'text-lg sm:text-xl'
                }`}
              >
                <Music2 className="h-5 w-5 text-violet-300/70" aria-hidden="true" />
                <span>Intro…</span>
              </p>
            )}
          </div>

          {/* Next line preview (medium opacity) */}
          <p
            className={`relative max-w-3xl truncate font-semibold tracking-wide text-white/55 drop-shadow-[0_1px_5px_rgba(0,0,0,0.95)] ${
              compactLyrics
                ? 'mt-1 min-h-[1.1rem] text-sm sm:text-base md:text-lg'
                : 'mt-1.5 min-h-[1.1rem] text-sm sm:min-h-[1.5rem] sm:text-lg md:text-xl'
            }`}
          >
            {nextLine ? nextLine.text : '\u00A0'}
          </p>
        </div>
      ) : hasPlainOnly ? (
        <div className="pointer-events-auto relative mb-1 w-full max-w-2xl">
          <div className="absolute inset-0 rounded-2xl bg-[#070812]/78 backdrop-blur-md" aria-hidden="true" />
          <div className="relative max-h-32 overflow-y-auto rounded-2xl border border-white/10 px-4 py-3 sm:max-h-40">
            <p className="mb-1.5 text-center text-[9px] font-bold uppercase tracking-[0.22em] text-violet-300/70">
              Plain Lyrics · Not time-synced
            </p>
            <p className="whitespace-pre-line text-center text-sm font-medium leading-relaxed text-slate-100/90 sm:text-[15px]">
              {plainLyrics}
            </p>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setLyricsModalOpen(true)}
          className="pointer-events-auto group mb-1 flex items-center gap-2.5 rounded-2xl border border-dashed border-violet-400/35 bg-[#0a0b1e]/80 px-4 py-2.5 text-left shadow-[0_10px_40px_rgba(0,0,0,0.45)] backdrop-blur-xl transition hover:border-fuchsia-400/70 hover:bg-[#12102e]/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/70"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-violet-500/20 text-violet-200 transition group-hover:bg-fuchsia-500/25 group-hover:text-fuchsia-100">
            <Search className="h-4 w-4" aria-hidden="true" />
          </span>
          <span className="flex flex-col">
            <span className="text-xs font-bold text-white sm:text-[13px]">
              {lyricsError
                ? 'Lyrics lookup failed — Click to Search or Paste LRC'
                : 'No synced lyrics found — Click to Search or Paste LRC'}
            </span>
            <span className="text-[10.5px] text-slate-400">
              Open the lyrics search &amp; LRC editor
            </span>
          </span>
        </button>
      )}

      {/* Compact floating controls pill */}
      {!cleanStageMode && (
        <div className="pointer-events-auto mt-2.5 inline-flex items-center gap-0.5 rounded-lg border border-[#26262C] bg-[#141417]/95 p-1 pl-2.5 text-[11.5px] font-medium text-[#F2EFE9]">
          <span className="mr-1 inline-flex items-center whitespace-nowrap" title="Click to type lyrics sync offset (seconds or e.g. 500ms)">
            <span className="text-[#9A968E]">Sync&nbsp;</span>
            {editingOffset ? (
              <input
                ref={offsetInputRef}
                type="text"
                inputMode="decimal"
                value={offsetDraft}
                onChange={(e) => setOffsetDraft(e.target.value)}
                onBlur={commitOffsetDraft}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitOffsetDraft();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setEditingOffset(false);
                  }
                }}
                aria-label="Type lyrics sync offset in seconds (or ms)"
                placeholder="0.0s"
                className="w-16 rounded border border-[#F5A623] bg-[#0C0C0E] px-1.5 py-0.5 text-center font-mono text-[11px] font-semibold tabular-nums text-[#F2EFE9] outline-none"
              />
            ) : (
              <button
                type="button"
                onClick={startEditingOffset}
                disabled={!lyrics}
                title="Click to type exact offset in seconds (e.g. -8.5 or 12)"
                className={`rounded px-1 py-0.5 font-mono tabular-nums transition-colors hover:bg-[#222228] disabled:cursor-not-allowed disabled:opacity-50 ${
                  userOffsetMs === 0 ? 'text-[#9A968E]' : 'text-[#F5A623]'
                }`}
              >
                {formatOffset(userOffsetMs)}
              </button>
            )}
          </span>
          <button
            type="button"
            onClick={() => applyAndSaveOffset(userOffsetMs - 100)}
            disabled={!lyrics}
            title="Lyrics offset -100ms"
            aria-label="Decrease lyrics offset by 100 milliseconds"
            className="inline-flex h-6 items-center gap-0.5 rounded px-1.5 font-mono text-[10.5px] text-[#9A968E] transition-colors hover:bg-[#222228] hover:text-[#F2EFE9] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <Minus className="h-3 w-3" aria-hidden="true" />
            100ms
          </button>
          <button
            type="button"
            onClick={() => applyAndSaveOffset(userOffsetMs + 100)}
            disabled={!lyrics}
            title="Lyrics offset +100ms"
            aria-label="Increase lyrics offset by 100 milliseconds"
            className="inline-flex h-6 items-center gap-0.5 rounded px-1.5 font-mono text-[10.5px] text-[#9A968E] transition-colors hover:bg-[#222228] hover:text-[#F2EFE9] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
            100ms
          </button>
          <span className="mx-1 h-4 w-px bg-[#26262C]" aria-hidden="true" />
          <button
            type="button"
            onClick={() => setLyricsModalOpen(true)}
            title="Search or paste lyrics (LRC)"
            className="inline-flex h-6 items-center gap-1 rounded bg-[#222228] px-2.5 text-[11px] font-medium text-[#F2EFE9] transition-colors hover:bg-[#2C2C34]"
          >
            <Music2 className="h-3 w-3 text-[#F5A623]" aria-hidden="true" />
            Lyrics
          </button>
        </div>
      )}
    </div>
  );
}

export default LyricsOverlay;

import { useEffect } from 'react';
import {
  Download,
  Flame,
  RotateCcw,
  SkipForward,
  Star,
  Target,
  Trophy,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

export interface ResultsOverlayProps {
  className?: string;
}

const STAR_SLOTS = [0, 1, 2, 3, 4] as const;

const RESULT_KEYFRAMES = `
@keyframes vox-results-backdrop-in { from { opacity: 0; } to { opacity: 1; } }
.vox-results-backdrop { animation: vox-results-backdrop-in 0.2s ease-out both; }
@keyframes vox-results-card-in {
  from { opacity: 0; transform: translateY(12px); }
  to { opacity: 1; transform: translateY(0); }
}
.vox-results-card { animation: vox-results-card-in 0.32s cubic-bezier(0.22, 1, 0.36, 1) both; }
@keyframes vox-result-star-in {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
}
.vox-result-star { animation: vox-result-star-in 0.4s cubic-bezier(0.22, 1, 0.36, 1) both; }
@keyframes vox-result-rise {
  from { opacity: 0; transform: translateY(8px); }
  to { opacity: 1; transform: translateY(0); }
}
.vox-result-fade { animation: vox-result-rise 0.4s ease-out both; }
@media (prefers-reduced-motion: reduce) {
  .vox-results-backdrop, .vox-results-card, .vox-result-star, .vox-result-fade { animation: none; }
}
`;

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function slugify(input: string): string {
  const slug = input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || 'performance';
}

function rankForStars(stars: number): { label: string; blurb: string } {
  if (stars >= 4.75) {
    return { label: 'Legendary', blurb: 'The crowd is on its feet. Absolutely flawless!' };
  }
  if (stars >= 4.0) {
    return { label: 'Showstopper', blurb: 'Electric stage presence and razor-sharp pitch.' };
  }
  if (stars >= 3.0) {
    return { label: 'Star Vocalist', blurb: 'Strong performance — the chorus really popped!' };
  }
  if (stars >= 2.0) {
    return { label: 'Crowd Pleaser', blurb: 'Nice pipes! Keep riding the combo for a higher rating.' };
  }
  if (stars >= 1.0) {
    return { label: 'Warming Up', blurb: 'Good start — lock onto the lane and let it glow.' };
  }
  return { label: 'Encore Ready', blurb: 'Every icon starts somewhere. Hit replay and own it!' };
}

function ResultStar({ fraction, index }: { fraction: number; index: number }) {
  const pct = clamp01(fraction) * 100;
  return (
    <span
      className="vox-result-star relative inline-block"
      style={{ animationDelay: `${120 + index * 90}ms` }}
    >
      <Star
        className="h-5 w-5 text-hairline-strong"
        fill="currentColor"
        strokeWidth={0}
        aria-hidden="true"
      />
      {pct > 0 && (
        <span
          className="absolute inset-y-0 left-0 overflow-hidden"
          style={{ width: `${pct}%` }}
        >
          <Star
            className="h-5 w-5 text-amber-stage"
            fill="currentColor"
            strokeWidth={0}
            aria-hidden="true"
          />
        </span>
      )}
    </span>
  );
}

/**
 * End-of-song celebration overlay with rating, stats, recording download and
 * replay / next-in-queue actions. Shown whenever `resultsOpen` is true.
 */
export function ResultsOverlay({ className = '' }: ResultsOverlayProps) {
  const resultsOpen = useAppStore((s) => s.resultsOpen);
  const currentTrack = useAppStore((s) => s.currentTrack);
  const performanceStats = useAppStore((s) => s.performance);
  const lastRecording = useAppStore((s) => s.lastRecording);
  const queue = useAppStore((s) => s.queue);
  const requestRestart = useAppStore((s) => s.requestRestart);
  const playNextInQueue = useAppStore((s) => s.playNextInQueue);
  const setResultsOpen = useAppStore((s) => s.setResultsOpen);

  // Escape closes the overlay while it is open. Registered in the capture
  // phase with a higher-layer guard so Clean Stage / other modals consume
  // Escape first (layered behavior matches the app's global shortcut chain).
  useEffect(() => {
    if (!resultsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.ctrlKey || e.metaKey || e.altKey) return;
      const s = useAppStore.getState();
      if (s.cleanStageMode || s.audioCheckOpen || s.recordingReviewOpen) {
        return;
      }
      e.preventDefault();
      s.setResultsOpen(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [resultsOpen]);

  if (!resultsOpen) return null;

  const stars = clamp01(performanceStats.stars / 5) * 5;
  const score = Math.max(0, Math.round(performanceStats.score));
  const accuracy = Math.max(0, Math.min(100, performanceStats.accuracyPct));
  const maxCombo = Math.max(0, performanceStats.maxCombo);
  const rank = rankForStars(stars);

  const title = currentTrack?.title ?? 'Untitled Performance';
  const artist = currentTrack?.artist ?? 'Open Mic Night';
  const thumbnailUrl = currentTrack?.thumbnailUrl ?? '';
  const nextTrack = queue[0] ?? null;

  const downloadName = lastRecording
    ? `voxstage-${slugify(lastRecording.trackTitle || title)}-${lastRecording.mode}.${lastRecording.fileExt}`
    : '';
  const recordingLabel = lastRecording
    ? lastRecording.mode === 'mix'
      ? 'Full Mix Recording'
      : 'Vocals Recording'
    : '';

  const rowCls = 'flex items-baseline justify-between gap-4 py-2';
  const labelCls = 'flex items-center gap-2 text-xs font-medium text-ink-muted';
  const valueCls = 'font-mono text-lg font-semibold tabular-nums text-ink';
  const ghostBtn =
    'inline-flex w-full items-center justify-center gap-2 rounded-md border border-hairline-strong bg-console-raised px-4 py-2.5 text-[13px] font-medium text-ink transition hover:bg-console-hover active:translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-stage';

  return (
    <div
      className={`vox-results-backdrop fixed inset-0 z-[90] overflow-y-auto bg-booth/85 backdrop-blur-sm ${className}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="results-title"
    >
      <style>{RESULT_KEYFRAMES}</style>

      <div
        className="flex min-h-full items-center justify-center p-3 sm:p-6"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) setResultsOpen(false);
        }}
      >
        <div className="vox-results-card relative w-full max-w-lg overflow-hidden rounded-lg border border-hairline-strong bg-console shadow-[0_32px_100px_rgba(0,0,0,0.8)]">
          <div className="flex items-center justify-between border-b border-hairline px-5 py-3">
            <div className="flex items-center gap-2.5">
              <span className="h-2 w-2 rounded-full bg-amber-stage" aria-hidden="true" />
              <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-muted">
                Take complete
              </span>
            </div>
            <button
              type="button"
              onClick={() => setResultsOpen(false)}
              aria-label="Close results"
              className="rounded-md p-1.5 text-ink-muted transition hover:bg-console-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-stage"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="px-5 pb-5 pt-4 sm:px-7 sm:pb-6">
            {/* Song identity */}
            <div className="flex items-center gap-3.5">
              {thumbnailUrl && (
                <img
                  src={thumbnailUrl}
                  alt=""
                  className="h-12 w-12 shrink-0 rounded-md border border-hairline-strong object-cover"
                  loading="lazy"
                  referrerPolicy="no-referrer"
                />
              )}
              <div className="min-w-0">
                <h2
                  id="results-title"
                  className="line-clamp-2 font-display text-lg font-semibold leading-tight text-ink"
                >
                  {title}
                </h2>
                <p className="mt-0.5 truncate text-sm text-ink-muted">{artist}</p>
              </div>
            </div>

            {/* Verdict */}
            <div className="mt-5">
              <p
                className="vox-result-fade font-display text-5xl font-bold leading-none tracking-tight text-ink sm:text-6xl"
                style={{ animationDelay: '0.1s' }}
              >
                {rank.label}
              </p>
              <div className="mt-3 flex items-center gap-3">
                <div
                  className="flex items-center gap-1"
                  role="img"
                  aria-label={`${stars.toFixed(1)} out of 5 stars — ${rank.label}`}
                >
                  {STAR_SLOTS.map((i) => (
                    <ResultStar key={i} index={i} fraction={stars - i} />
                  ))}
                </div>
                <span className="font-mono text-xs tabular-nums text-ink-muted">
                  {stars.toFixed(1)} / 5.0
                </span>
              </div>
              <p className="mt-2 max-w-sm text-sm leading-relaxed text-ink-muted">{rank.blurb}</p>
            </div>

            {/* Readout */}
            <dl
              className="vox-result-fade mt-4 divide-y divide-hairline border-y border-hairline"
              style={{ animationDelay: '0.45s' }}
            >
              <div className={rowCls}>
                <dt className={labelCls}>
                  <Trophy className="h-3.5 w-3.5 text-amber-stage" aria-hidden="true" />
                  Final score
                </dt>
                <dd className="font-mono text-3xl font-semibold tabular-nums text-amber-stage">
                  {score.toLocaleString('en-US')}
                  <span className="ml-1.5 text-xs font-medium text-ink-faint">PTS</span>
                </dd>
              </div>
              <div className={rowCls}>
                <dt className={labelCls}>
                  <Flame className="h-3.5 w-3.5 text-ink-faint" aria-hidden="true" />
                  Max combo
                </dt>
                <dd className={valueCls}>
                  {maxCombo}
                  <span className="ml-0.5 text-sm text-ink-muted">x</span>
                </dd>
              </div>
              <div className={rowCls}>
                <dt className={labelCls}>
                  <Target className="h-3.5 w-3.5 text-ink-faint" aria-hidden="true" />
                  Pitch accuracy
                </dt>
                <dd className={valueCls}>
                  {Math.round(accuracy)}
                  <span className="ml-0.5 text-sm text-ink-muted">%</span>
                </dd>
              </div>
            </dl>

            {/* Saved recording quick download */}
            {lastRecording && (
              <a
                href={lastRecording.blobUrl}
                download={downloadName}
                className="vox-result-fade mt-3 flex w-full items-center justify-between gap-3 rounded-md border border-hairline-strong bg-console-raised px-3.5 py-2.5 text-left transition hover:bg-console-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-stage"
                style={{ animationDelay: '0.55s' }}
              >
                <span className="flex min-w-0 items-center gap-3">
                  <Download className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                  <span className="flex min-w-0 flex-col">
                    <span className="text-[13px] font-medium text-ink">
                      Download {recordingLabel}
                    </span>
                    <span className="truncate font-mono text-[11px] text-ink-faint">
                      {downloadName}
                    </span>
                  </span>
                </span>
                <span className="shrink-0 font-mono text-[11px] uppercase text-ink-muted">
                  .{lastRecording.fileExt}
                </span>
              </a>
            )}

            {/* Actions */}
            <div
              className="vox-result-fade mt-4 flex w-full flex-col gap-2.5"
              style={{ animationDelay: '0.65s' }}
            >
              <button
                type="button"
                onClick={requestRestart}
                className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-amber-stage px-4 py-2.5 text-sm font-semibold text-booth transition hover:brightness-110 active:translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-console"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                Replay Song
              </button>

              <div className="flex flex-col gap-2.5 sm:flex-row">
                {nextTrack && (
                  <button
                    type="button"
                    onClick={playNextInQueue}
                    title={`Play next: ${nextTrack.title}`}
                    className={ghostBtn}
                  >
                    <SkipForward className="h-4 w-4" aria-hidden="true" />
                    Play Next in Queue
                  </button>
                )}
                <button type="button" onClick={() => setResultsOpen(false)} className={ghostBtn}>
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  Close
                </button>
              </div>

              {nextTrack && (
                <p className="truncate text-center text-xs text-ink-faint">
                  Up next: <span className="text-ink-muted">{nextTrack.title}</span>
                  {nextTrack.artist ? ` · ${nextTrack.artist}` : ''}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default ResultsOverlay;

import { useEffect } from 'react';
import {
  Download,
  Flame,
  RotateCcw,
  SkipForward,
  Sparkles,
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
const STAR_GRADIENT_ID = 'vox-result-star-grad';

const RESULT_KEYFRAMES = `
@keyframes vox-results-backdrop-in { from { opacity: 0; } to { opacity: 1; } }
.vox-results-backdrop { animation: vox-results-backdrop-in 0.22s ease-out both; }
@keyframes vox-results-card-in {
  0% { opacity: 0; transform: translateY(18px) scale(0.95); }
  100% { opacity: 1; transform: translateY(0) scale(1); }
}
.vox-results-card { animation: vox-results-card-in 0.38s cubic-bezier(0.22, 1, 0.36, 1) both; }
@keyframes vox-result-star-pop {
  0% { opacity: 0; transform: scale(0.3) rotate(-24deg); }
  60% { opacity: 1; transform: scale(1.22) rotate(6deg); }
  100% { opacity: 1; transform: scale(1) rotate(0deg); }
}
.vox-result-star { animation: vox-result-star-pop 0.55s cubic-bezier(0.22, 1, 0.36, 1) both; }
@keyframes vox-result-rise {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: translateY(0); }
}
.vox-result-fade { animation: vox-result-rise 0.45s ease-out both; }
@keyframes vox-result-float {
  0%, 100% { transform: translateY(0) rotate(-6deg); opacity: 0.85; }
  50% { transform: translateY(-7px) rotate(6deg); opacity: 1; }
}
.vox-result-sparkle { animation: vox-result-float 2.4s ease-in-out infinite; }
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
      style={{ animationDelay: `${180 + index * 140}ms` }}
    >
      <Star
        className="h-9 w-9 text-white/15 sm:h-11 sm:w-11"
        fill="rgba(255,255,255,0.05)"
        strokeWidth={1.5}
        aria-hidden="true"
      />
      {pct > 0 && (
        <span
          className="absolute inset-y-0 left-0 overflow-hidden"
          style={{ width: `${pct}%` }}
        >
          <Star
            className="h-9 w-9 sm:h-11 sm:w-11"
            style={{ filter: 'drop-shadow(0 0 10px rgba(251,191,36,0.85))' }}
            fill={`url(#${STAR_GRADIENT_ID})`}
            stroke="none"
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
      if (s.cleanStageMode || s.audioCheckOpen || s.recordingReviewOpen || s.lyricsModalOpen) {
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

  return (
    <div
      className={`vox-results-backdrop fixed inset-0 z-[90] overflow-y-auto bg-[#04050d]/82 backdrop-blur-md ${className}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="results-title"
    >
      <style>{RESULT_KEYFRAMES}</style>

      {/* Shared gradient defs for the filled portion of each star */}
      <svg width="0" height="0" className="absolute" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id={STAR_GRADIENT_ID} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#fef3c7" />
            <stop offset="40%" stopColor="#fbbf24" />
            <stop offset="100%" stopColor="#c084fc" />
          </linearGradient>
        </defs>
      </svg>

      <div
        className="flex min-h-full items-center justify-center p-3 sm:p-6"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) setResultsOpen(false);
        }}
      >
        <div className="vox-results-card relative w-full max-w-xl overflow-hidden rounded-3xl border border-white/10 bg-gradient-to-b from-[#171331] via-[#0d0c20] to-[#080812] shadow-[0_36px_140px_rgba(0,0,0,0.9),0_0_90px_rgba(145,70,255,0.28)]">
          {/* Decorative aurora + sparkles */}
          <div
            className="pointer-events-none absolute inset-x-0 -top-24 h-64 bg-[radial-gradient(ellipse_at_top,rgba(217,70,239,0.4),rgba(145,70,255,0.18)_45%,transparent_75%)]"
            aria-hidden="true"
          />
          <div
            className="pointer-events-none absolute -left-20 bottom-0 h-52 w-52 rounded-full bg-cyan-400/10 blur-3xl"
            aria-hidden="true"
          />
          <div
            className="pointer-events-none absolute -right-16 top-24 h-48 w-48 rounded-full bg-fuchsia-500/10 blur-3xl"
            aria-hidden="true"
          />
          <div
            className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-fuchsia-400/80 to-transparent"
            aria-hidden="true"
          />
          <Sparkles
            className="vox-result-sparkle pointer-events-none absolute left-8 top-7 h-4 w-4 text-amber-200/70 sm:left-12"
            aria-hidden="true"
          />
          <Sparkles
            className="vox-result-sparkle pointer-events-none absolute right-14 top-24 h-3.5 w-3.5 text-cyan-200/60"
            style={{ animationDelay: '0.9s' }}
            aria-hidden="true"
          />
          <Sparkles
            className="vox-result-sparkle pointer-events-none absolute bottom-28 left-6 h-3 w-3 text-fuchsia-300/60"
            style={{ animationDelay: '1.6s' }}
            aria-hidden="true"
          />

          <div className="relative px-5 pb-6 pt-6 sm:px-8 sm:pb-8 sm:pt-7">
            {/* Close (X) */}
            <button
              type="button"
              onClick={() => setResultsOpen(false)}
              aria-label="Close results"
              className="absolute right-4 top-4 z-10 rounded-xl border border-white/10 bg-white/[0.04] p-2 text-slate-400 transition hover:border-white/20 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-300"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>

            <div className="flex flex-col items-center text-center">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-fuchsia-400/30 bg-fuchsia-500/10 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.22em] text-fuchsia-200">
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                Performance Complete
              </div>

              {/* Song identity */}
              <div className="mt-4 flex w-full items-center justify-center gap-3.5 pr-8 sm:pr-0">
                {thumbnailUrl && (
                  <img
                    src={thumbnailUrl}
                    alt=""
                    className="h-14 w-14 shrink-0 rounded-xl border border-white/15 object-cover shadow-[0_8px_24px_rgba(0,0,0,0.5)] sm:h-16 sm:w-16"
                    loading="lazy"
                    referrerPolicy="no-referrer"
                  />
                )}
                <div className="min-w-0 text-left">
                  <h2
                    id="results-title"
                    className="line-clamp-2 bg-gradient-to-r from-white via-violet-100 to-cyan-100 bg-clip-text text-xl font-black leading-tight tracking-tight text-transparent sm:text-2xl"
                  >
                    {title}
                  </h2>
                  <p className="mt-1 truncate text-xs font-semibold text-slate-300/80 sm:text-sm">
                    {artist}
                  </p>
                </div>
              </div>

              {/* Animated 5-star display */}
              <div className="mt-5 flex flex-col items-center">
                <div
                  className="flex items-end gap-1.5 sm:gap-2"
                  role="img"
                  aria-label={`${stars.toFixed(1)} out of 5 stars — ${rank.label}`}
                >
                  {STAR_SLOTS.map((i) => (
                    <ResultStar key={i} index={i} fraction={stars - i} />
                  ))}
                </div>
                <div
                  className="vox-result-fade mt-3 flex items-center gap-2.5"
                  style={{ animationDelay: '0.85s' }}
                >
                  <span className="rounded-full border border-amber-300/40 bg-amber-400/15 px-3 py-1 text-[10.5px] font-black uppercase tracking-[0.18em] text-amber-200 shadow-[0_0_20px_rgba(251,191,36,0.2)]">
                    {rank.label}
                  </span>
                  <span className="font-mono text-xs font-bold tabular-nums text-amber-100/85">
                    {stars.toFixed(1)} / 5.0
                  </span>
                </div>
                <p
                  className="vox-result-fade mt-2 max-w-sm text-xs leading-relaxed text-slate-300/70 sm:text-[13px]"
                  style={{ animationDelay: '0.95s' }}
                >
                  {rank.blurb}
                </p>
              </div>

              {/* Stats */}
              <div
                className="vox-result-fade mt-5 grid w-full grid-cols-2 gap-2.5 sm:gap-3"
                style={{ animationDelay: '1.05s' }}
              >
                <div className="relative col-span-2 overflow-hidden rounded-2xl border border-violet-400/25 bg-gradient-to-br from-violet-500/20 via-fuchsia-500/10 to-transparent px-4 py-3.5 text-left sm:py-4">
                  <div className="flex items-center gap-2 text-[9.5px] font-bold uppercase tracking-[0.22em] text-violet-200/80">
                    <Trophy className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
                    Final Score
                  </div>
                  <div className="mt-1 flex items-baseline justify-between gap-3">
                    <span className="bg-gradient-to-r from-amber-200 via-yellow-100 to-fuchsia-200 bg-clip-text font-mono text-4xl font-black leading-none tabular-nums tracking-tight text-transparent [filter:drop-shadow(0_0_22px_rgba(251,191,36,0.35))] sm:text-[42px]">
                      {score.toLocaleString('en-US')}
                    </span>
                    <span className="font-mono text-[11px] font-bold text-violet-200/70">PTS</span>
                  </div>
                </div>

                <div className="rounded-2xl border border-white/10 bg-white/[0.035] px-4 py-3 text-left">
                  <div className="flex items-center gap-1.5 text-[9.5px] font-bold uppercase tracking-[0.2em] text-orange-200/75">
                    <Flame className="h-3.5 w-3.5 text-orange-400" aria-hidden="true" />
                    Max Combo
                  </div>
                  <div className="mt-1.5 font-mono text-2xl font-black leading-none tabular-nums text-white sm:text-[28px]">
                    {maxCombo}
                    <span className="text-base font-extrabold text-orange-300">x</span>
                  </div>
                </div>

                <div className="rounded-2xl border border-white/10 bg-white/[0.035] px-4 py-3 text-left">
                  <div className="flex items-center gap-1.5 text-[9.5px] font-bold uppercase tracking-[0.2em] text-cyan-200/75">
                    <Target className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
                    Pitch Accuracy
                  </div>
                  <div className="mt-1.5 font-mono text-2xl font-black leading-none tabular-nums text-white sm:text-[28px]">
                    {Math.round(accuracy)}
                    <span className="text-base font-extrabold text-cyan-300">%</span>
                  </div>
                </div>
              </div>

              {/* Saved recording quick download */}
              {lastRecording && (
                <a
                  href={lastRecording.blobUrl}
                  download={downloadName}
                  className="vox-result-fade mt-4 flex w-full items-center justify-between gap-3 rounded-2xl border border-cyan-400/25 bg-cyan-400/[0.07] px-4 py-3 text-left transition hover:border-cyan-300/60 hover:bg-cyan-400/[0.13] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
                  style={{ animationDelay: '1.15s' }}
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-400/30 to-violet-500/30 text-cyan-100">
                      <Download className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <span className="flex min-w-0 flex-col">
                      <span className="text-xs font-bold text-white sm:text-[13px]">
                        Download {recordingLabel}
                      </span>
                      <span className="truncate font-mono text-[10px] text-slate-400">
                        {downloadName}
                      </span>
                    </span>
                  </span>
                  <span className="shrink-0 rounded-full bg-cyan-400/15 px-2 py-0.5 font-mono text-[10px] font-bold uppercase text-cyan-100">
                    .{lastRecording.fileExt}
                  </span>
                </a>
              )}

              {/* Actions */}
              <div
                className="vox-result-fade mt-5 flex w-full flex-col gap-2.5"
                style={{ animationDelay: '1.25s' }}
              >
                <div className="flex flex-col gap-2.5 sm:flex-row">
                  <button
                    type="button"
                    onClick={requestRestart}
                    className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-fuchsia-500 via-violet-500 to-indigo-500 px-4 py-3 text-[13px] font-black text-white shadow-[0_12px_34px_rgba(168,85,247,0.45)] ring-1 ring-white/20 transition hover:brightness-110 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-300"
                  >
                    <RotateCcw className="h-4 w-4" aria-hidden="true" />
                    Replay Song
                  </button>

                  {nextTrack && (
                    <button
                      type="button"
                      onClick={playNextInQueue}
                      title={`Play next: ${nextTrack.title}`}
                      className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-cyan-400/35 bg-cyan-400/10 px-4 py-3 text-[13px] font-black text-cyan-50 shadow-[0_8px_26px_rgba(34,211,238,0.14)] transition hover:border-cyan-300/70 hover:bg-cyan-400/20 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
                    >
                      <SkipForward className="h-4 w-4" aria-hidden="true" />
                      Play Next in Queue
                    </button>
                  )}
                </div>

                {nextTrack && (
                  <p className="truncate text-center text-[11px] text-slate-400">
                    Up next:{' '}
                    <span className="font-semibold text-slate-200">{nextTrack.title}</span>
                    {nextTrack.artist ? ` · ${nextTrack.artist}` : ''}
                  </p>
                )}

                <button
                  type="button"
                  onClick={() => setResultsOpen(false)}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/[0.04] px-4 py-2.5 text-xs font-bold text-slate-200 transition hover:border-white/20 hover:bg-white/[0.08] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-300"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default ResultsOverlay;

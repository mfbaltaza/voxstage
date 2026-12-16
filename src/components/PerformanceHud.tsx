import { useEffect, useId, useRef } from 'react';
import { Flame, Star } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { JudgmentTier } from '../types';

export interface PerformanceHudProps {
  className?: string;
}

const STAR_SLOTS = [0, 1, 2, 3, 4] as const;

const JUDGMENT_LABEL: Record<Exclude<JudgmentTier, null>, string> = {
  PERFECT: 'PERFECT!',
  GREAT: 'GREAT!',
  ON_KEY: 'ON KEY',
  OFF: 'OFF KEY',
};

const JUDGMENT_CLASS: Record<Exclude<JudgmentTier, null>, string> = {
  PERFECT: 'text-emerald-300 drop-shadow-[0_0_16px_rgba(52,211,153,0.9)]',
  GREAT: 'text-violet-200 drop-shadow-[0_0_16px_rgba(167,139,250,0.95)]',
  ON_KEY: 'text-cyan-200 drop-shadow-[0_0_14px_rgba(34,211,238,0.85)]',
  OFF: 'text-rose-400 drop-shadow-[0_0_12px_rgba(251,113,133,0.8)]',
};

const HUD_KEYFRAMES = `
@keyframes vox-judgment-pop {
  0% { opacity: 0; transform: translateY(12px) scale(0.55); }
  16% { opacity: 1; transform: translateY(-3px) scale(1.18); }
  32% { transform: translateY(0) scale(1); }
  68% { opacity: 1; }
  100% { opacity: 0; transform: translateY(-16px) scale(0.96); }
}
.vox-judgment-pop { animation: vox-judgment-pop 0.72s cubic-bezier(0.22, 1, 0.36, 1) both; }
@keyframes vox-pop {
  0% { transform: scale(0.72); }
  55% { transform: scale(1.18); }
  100% { transform: scale(1); }
}
.vox-pop { animation: vox-pop 0.28s ease-out both; }
`;

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return v < min ? min : v > max ? max : v;
}

/**
 * Sleek Twitch Sings–style HUD bar floating over the stage.
 * Score updates animate via direct DOM text writes (no extra React renders).
 */
export function PerformanceHud({ className = '' }: PerformanceHudProps) {
  const perf = useAppStore((s) => s.performance);
  const rawGradId = useId();
  const starGradId = `vox-star-grad-${rawGradId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const scoreRef = useRef<HTMLSpanElement | null>(null);
  const scoreShownRef = useRef(0);

  // Animated score counter — eases upward, snaps on reset.
  useEffect(() => {
    const el = scoreRef.current;
    if (!el) return;

    const from = scoreShownRef.current;
    const to = perf.score;

    if (to <= from || from === to) {
      scoreShownRef.current = to;
      el.textContent = to.toLocaleString('en-US');
      return;
    }

    let raf = 0;
    const startedAt = performance.now();
    const durationMs = 260;

    const step = (now: number) => {
      const t = Math.min(1, (now - startedAt) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      const value = Math.round(from + (to - from) * eased);
      scoreShownRef.current = value;
      el.textContent = value.toLocaleString('en-US');
      if (t < 1) raf = requestAnimationFrame(step);
    };

    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [perf.score]);

  const stars = clamp(perf.stars, 0, 5);
  const starsPct = (stars / 5) * 100;
  const combo = Math.max(0, perf.combo);
  const multiplier = clamp(perf.multiplier, 1, 4);
  const hot = combo >= 10;
  const stabilityPct = Math.round(clamp(perf.stability, 0, 1) * 100);
  const accuracyPct = Math.round(clamp(perf.accuracyPct, 0, 100));
  const judgment = perf.lastJudgment;
  const showJudgment = perf.judgmentSeq > 0 && judgment !== null;

  const multPillClass =
    multiplier >= 4
      ? 'from-amber-300 via-orange-400 to-rose-500 text-slate-950 shadow-[0_0_16px_rgba(251,146,60,0.65)]'
      : multiplier === 3
        ? 'from-fuchsia-500 to-violet-500 text-white shadow-[0_0_14px_rgba(217,70,239,0.55)]'
        : multiplier === 2
          ? 'from-violet-500 to-indigo-500 text-white shadow-[0_0_12px_rgba(139,92,246,0.5)]'
          : 'from-slate-600 to-slate-700 text-slate-200';

  return (
    // Self-positioned floating HUD: centered near the top of the stage.
    <div
      className={`pointer-events-none absolute inset-x-0 top-2.5 z-30 flex justify-center px-3 sm:top-3.5 ${className}`}
    >
      <style>{HUD_KEYFRAMES}</style>

      {/* Hidden SVG gradient definition for the star fill */}
      <svg width="0" height="0" className="absolute" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id={starGradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#fef3c7" />
            <stop offset="45%" stopColor="#fbbf24" />
            <stop offset="100%" stopColor="#c084fc" />
          </linearGradient>
        </defs>
      </svg>

      <div className="relative w-full max-w-[680px] select-none">
        {/* Pop-in judgment text keyed by judgmentSeq */}
        {showJudgment && judgment !== null && (
          // Floats just below the bar so it can never be clipped by the stage top edge.
          <div
            className="pointer-events-none absolute inset-x-0 top-full z-20 mt-1.5 flex justify-center"
            aria-hidden="true"
          >
            <span
              key={perf.judgmentSeq}
              className={`vox-judgment-pop whitespace-nowrap text-3xl font-black italic tracking-tight sm:text-4xl ${JUDGMENT_CLASS[judgment]}`}
            >
              {JUDGMENT_LABEL[judgment]}
            </span>
          </div>
        )}

        {/* HUD bar */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-2xl border border-white/10 bg-[#0a0b1e]/80 px-4 py-2.5 shadow-[0_10px_44px_rgba(0,0,0,0.5),0_0_36px_rgba(145,70,255,0.14)] backdrop-blur-xl sm:gap-x-5 sm:px-5">
          {/* Score */}
          <div className="flex min-w-[92px] flex-col">
            <span className="text-[9px] font-bold uppercase tracking-[0.24em] text-violet-300/75">
              Score
            </span>
            <span
              ref={scoreRef}
              className="bg-gradient-to-r from-white via-violet-100 to-cyan-200 bg-clip-text font-mono text-2xl font-black leading-tight tabular-nums tracking-tight text-transparent drop-shadow-[0_0_14px_rgba(145,70,255,0.35)] sm:text-[26px]"
            >
              0
            </span>
          </div>

          {/* 5-star meter */}
          <div className="flex flex-col gap-1">
            <span className="text-[9px] font-bold uppercase tracking-[0.24em] text-amber-200/70">
              Rating
            </span>
            <div className="flex items-center gap-1.5">
              <div
                className="relative"
                role="img"
                aria-label={`${stars.toFixed(1)} out of 5 stars`}
              >
                <div className="flex gap-0.5">
                  {STAR_SLOTS.map((i) => (
                    <Star
                      key={i}
                      className="h-[18px] w-[18px] text-white/15"
                      fill="rgba(255,255,255,0.05)"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  ))}
                </div>
                <div
                  className="pointer-events-none absolute left-0 top-0 h-full overflow-hidden transition-[width] duration-300 ease-out"
                  style={{ width: `${starsPct.toFixed(2)}%` }}
                >
                  <div className="flex w-max gap-0.5 drop-shadow-[0_0_7px_rgba(251,191,36,0.75)]">
                    {STAR_SLOTS.map((i) => (
                      <Star
                        key={i}
                        className="h-[18px] w-[18px]"
                        fill={`url(#${starGradId})`}
                        stroke="none"
                        aria-hidden="true"
                      />
                    ))}
                  </div>
                </div>
              </div>
              <span className="font-mono text-[10px] font-bold tabular-nums text-amber-100/80">
                {stars.toFixed(1)}
              </span>
            </div>
          </div>

          {/* Combo badge + multiplier pill */}
          <div
            className={`flex items-center gap-2.5 rounded-xl border px-3 py-1.5 transition-all duration-200 ${
              hot
                ? 'border-orange-400/55 bg-gradient-to-br from-orange-500/25 via-rose-500/15 to-fuchsia-500/20 shadow-[0_0_26px_rgba(251,146,60,0.4)]'
                : 'border-white/10 bg-white/[0.035]'
            }`}
          >
            <div className="flex flex-col leading-none">
              <span
                className={`font-mono text-lg font-black leading-none tabular-nums transition-colors ${
                  hot
                    ? 'text-orange-100 drop-shadow-[0_0_10px_rgba(251,146,60,0.8)]'
                    : combo > 0
                      ? 'text-white'
                      : 'text-slate-500'
                }`}
              >
                {combo}
                <span className="text-[13px] font-extrabold">x</span>
              </span>
              <span
                className={`mt-1 text-[8.5px] font-bold uppercase tracking-[0.2em] ${
                  hot ? 'text-amber-200/90' : 'text-slate-500'
                }`}
              >
                Combo
              </span>
            </div>
            {hot && (
              <Flame
                className="h-4 w-4 animate-pulse text-orange-400 drop-shadow-[0_0_8px_rgba(251,146,60,0.95)]"
                fill="rgba(251,146,60,0.55)"
                aria-hidden="true"
              />
            )}
            <span
              key={multiplier}
              title={`${multiplier}x score multiplier`}
              className={`vox-pop flex h-7 min-w-9 items-center justify-center rounded-lg bg-gradient-to-br px-1.5 font-mono text-xs font-black tabular-nums ${multPillClass}`}
            >
              {multiplier}x
            </span>
          </div>

          {/* Pitch stability + accuracy */}
          <div className="flex min-w-[132px] flex-1 flex-col gap-1.5 sm:basis-[150px] sm:flex-none">
            <div className="flex items-center gap-2">
              <span className="text-[9px] font-bold uppercase tracking-[0.2em] text-slate-400">
                Stability
              </span>
              <div className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-cyan-400 via-violet-400 to-emerald-300 shadow-[0_0_10px_rgba(34,211,238,0.65)] transition-[width] duration-200 ease-out"
                  style={{ width: `${stabilityPct}%` }}
                />
              </div>
              <span className="w-8 text-right font-mono text-[10px] font-bold tabular-nums text-cyan-200">
                {stabilityPct}%
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[9px] font-bold uppercase tracking-[0.2em] text-slate-400">
                Accuracy
              </span>
              <span className="font-mono text-[11px] font-black tabular-nums text-violet-200">
                {accuracyPct}%
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default PerformanceHud;

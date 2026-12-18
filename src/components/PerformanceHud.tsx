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
      ? 'bg-[#F5A623] text-[#0C0C0E]'
      : multiplier === 3
        ? 'bg-[#F5A623]/25 text-[#F5A623] ring-1 ring-[#F5A623]/40'
        : multiplier === 2
          ? 'bg-[#26262C] text-[#F2EFE9]'
          : 'bg-[#1C1C21] text-[#9A968E]';

  return (
    <div
      className={`pointer-events-none absolute inset-x-0 top-2.5 z-30 flex justify-center px-3 sm:top-3 ${className}`}
    >
      <style>{HUD_KEYFRAMES}</style>

      <svg width="0" height="0" className="absolute" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id={starGradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FDE68A" />
            <stop offset="100%" stopColor="#F5A623" />
          </linearGradient>
        </defs>
      </svg>

      <div className="relative w-full max-w-[640px] select-none">
        {showJudgment && judgment !== null && (
          <div
            className="pointer-events-none absolute inset-x-0 top-full z-20 mt-1.5 flex justify-center"
            aria-hidden="true"
          >
            <span
              key={perf.judgmentSeq}
              className={`vox-judgment-pop font-display whitespace-nowrap text-2xl font-extrabold tracking-tight sm:text-3xl ${JUDGMENT_CLASS[judgment]}`}
            >
              {JUDGMENT_LABEL[judgment]}
            </span>
          </div>
        )}

        {/* Flat console HUD strip */}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-[#26262C] bg-[#141417]/95 px-4 py-2 sm:px-5">
          {/* Score */}
          <div className="flex min-w-[84px] flex-col">
            <span className="text-[11px] font-medium text-[#9A968E]">Score</span>
            <span
              ref={scoreRef}
              className="font-mono text-xl font-bold leading-tight tabular-nums text-[#F2EFE9] sm:text-[22px]"
            >
              0
            </span>
          </div>

          <div className="h-7 w-px bg-[#26262C]" />

          {/* 5-star meter */}
          <div className="flex flex-col gap-0.5">
            <span className="text-[11px] font-medium text-[#9A968E]">Rating</span>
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
                      className="h-4 w-4 text-[#2C2C34]"
                      fill="rgba(255,255,255,0.03)"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  ))}
                </div>
                <div
                  className="pointer-events-none absolute left-0 top-0 h-full overflow-hidden transition-[width] duration-300 ease-out"
                  style={{ width: `${starsPct.toFixed(2)}%` }}
                >
                  <div className="flex w-max gap-0.5">
                    {STAR_SLOTS.map((i) => (
                      <Star
                        key={i}
                        className="h-4 w-4"
                        fill={`url(#${starGradId})`}
                        stroke="none"
                        aria-hidden="true"
                      />
                    ))}
                  </div>
                </div>
              </div>
              <span className="font-mono text-[11px] tabular-nums text-[#9A968E]">
                {stars.toFixed(1)}
              </span>
            </div>
          </div>

          <div className="h-7 w-px bg-[#26262C]" />

          {/* Combo + multiplier */}
          <div className="flex items-center gap-2">
            <div className="flex flex-col leading-none">
              <span className="text-[11px] font-medium text-[#9A968E]">Combo</span>
              <span
                className={`mt-0.5 font-mono text-base font-bold leading-none tabular-nums ${
                  hot ? 'text-[#F5A623]' : combo > 0 ? 'text-[#F2EFE9]' : 'text-[#625F59]'
                }`}
              >
                {combo}x
              </span>
            </div>
            {hot && <Flame className="h-4 w-4 text-[#F5A623]" aria-hidden="true" />}
            <span
              key={multiplier}
              title={`${multiplier}x score multiplier`}
              className={`vox-pop flex h-6 min-w-8 items-center justify-center rounded px-1.5 font-mono text-[11px] font-bold tabular-nums ${multPillClass}`}
            >
              {multiplier}x
            </span>
          </div>

          {/* Pitch stability + accuracy */}
          <div className="ml-auto flex min-w-[128px] flex-col gap-1 sm:basis-[148px]">
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-[#9A968E]">Stability</span>
              <div className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-[#26262C]">
                <div
                  className="h-full rounded-full bg-[#34D399] transition-[width] duration-200 ease-out"
                  style={{ width: `${stabilityPct}%` }}
                />
              </div>
              <span className="w-8 text-right font-mono text-[10.5px] tabular-nums text-[#F2EFE9]">
                {stabilityPct}%
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[#9A968E]">Accuracy</span>
              <span className="font-mono text-[11px] font-semibold tabular-nums text-[#F2EFE9]">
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

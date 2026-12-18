import { useEffect, useId, useRef } from 'react';
import { Flame, Star } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { JudgmentTier } from '../types';

export interface PerformanceHudProps {
  compact?: boolean;
  className?: string;
}

const STAR_SLOTS = [0, 1, 2, 3, 4] as const;

const JUDGMENT_LABEL: Record<Exclude<JudgmentTier, null>, string> = {
  PERFECT: 'PERFECT',
  GREAT: 'GREAT',
  ON_KEY: 'ON KEY',
  OFF: 'OFF KEY',
};

const JUDGMENT_CLASS: Record<Exclude<JudgmentTier, null>, string> = {
  PERFECT: 'border-[#34D399]/45 bg-[#34D399]/15 text-[#34D399]',
  GREAT: 'border-[#F5A623]/45 bg-[#F5A623]/15 text-[#F5A623]',
  ON_KEY: 'border-[#38BDF8]/40 bg-[#38BDF8]/12 text-[#38BDF8]',
  OFF: 'border-[#E5484D]/45 bg-[#E5484D]/15 text-[#E5484D]',
};

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return v < min ? min : v > max ? max : v;
}

/**
 * Compact studio telemetry card placed alongside the Pitch Highway below the
 * hero video — never overlays the video frame or burned-in lyrics.
 */
export function PerformanceHud({ compact = false, className = '' }: PerformanceHudProps) {
  const perf = useAppStore((s) => s.performance);
  const rawGradId = useId();
  const starGradId = `vox-star-grad-${rawGradId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const scoreRef = useRef<HTMLSpanElement | null>(null);
  const scoreShownRef = useRef(0);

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
      className={`flex h-full select-none flex-col justify-between rounded-xl border border-[#26262C] bg-[#141417] ${
        compact ? 'px-3 py-1.5' : 'px-3.5 py-2.5'
      } ${className}`}
      aria-label="Performance score and accuracy"
    >
      <svg width="0" height="0" className="absolute" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id={starGradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FDE68A" />
            <stop offset="100%" stopColor="#F5A623" />
          </linearGradient>
        </defs>
      </svg>

      {/* Top row: Score + inline judgment + 5-star meter */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <div className="flex flex-col">
            {!compact && (
              <span className="text-[10px] font-medium uppercase tracking-[0.08em] text-[#9A968E]">
                Score
              </span>
            )}
            <span
              ref={scoreRef}
              className={`font-mono font-bold leading-none tabular-nums text-[#F2EFE9] ${
                compact ? 'text-[17px]' : 'text-[22px]'
              }`}
            >
              0
            </span>
          </div>

          {showJudgment && judgment !== null && (
            <span
              key={perf.judgmentSeq}
              className={`vox-judgment-pop rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-wider ${JUDGMENT_CLASS[judgment]}`}
            >
              {JUDGMENT_LABEL[judgment]}
            </span>
          )}
        </div>

        {/* 5-star rating */}
        <div className="flex flex-col items-end gap-0.5">
          <div
            className="relative"
            role="img"
            aria-label={`${stars.toFixed(1)} out of 5 stars`}
          >
            <div className="flex gap-0.5">
              {STAR_SLOTS.map((i) => (
                <Star
                  key={i}
                  className={compact ? 'h-3.5 w-3.5 text-[#2C2C34]' : 'h-4 w-4 text-[#2C2C34]'}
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
                    className={compact ? 'h-3.5 w-3.5' : 'h-4 w-4'}
                    fill={`url(#${starGradId})`}
                    stroke="none"
                    aria-hidden="true"
                  />
                ))}
              </div>
            </div>
          </div>
          {!compact && (
            <span className="font-mono text-[10.5px] tabular-nums text-[#9A968E]">
              {stars.toFixed(1)} / 5.0
            </span>
          )}
        </div>
      </div>

      {/* Bottom row: Combo + Multiplier + Stability + Accuracy */}
      <div className="flex items-center gap-3 border-t border-[#26262C]/80 pt-1.5">
        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className={`font-mono text-[13px] font-bold leading-none tabular-nums ${
              hot ? 'text-[#F5A623]' : combo > 0 ? 'text-[#F2EFE9]' : 'text-[#6C6860]'
            }`}
          >
            {combo}x
          </span>
          {hot && <Flame className="h-3.5 w-3.5 text-[#F5A623]" aria-hidden="true" />}
          <span
            key={multiplier}
            title={`${multiplier}x score multiplier`}
            className={`vox-pop flex h-5 min-w-7 items-center justify-center rounded px-1 font-mono text-[10.5px] font-bold tabular-nums ${multPillClass}`}
          >
            {multiplier}x
          </span>
        </div>

        <div className="h-3.5 w-px shrink-0 bg-[#26262C]" aria-hidden="true" />

        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="shrink-0 text-[10.5px] text-[#9A968E]">Stab</span>
          <div className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-[#26262C]">
            <div
              className="h-full rounded-full bg-[#34D399] transition-[width] duration-200 ease-out"
              style={{ width: `${stabilityPct}%` }}
            />
          </div>
          <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[#F2EFE9]">
            {accuracyPct}%
          </span>
        </div>
      </div>
    </div>
  );
}

export default PerformanceHud;

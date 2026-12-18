import { memo, useEffect, useId, useRef } from 'react';
import { Flame, Star } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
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

const ScoreDisplay = memo(function ScoreDisplay({ compact }: { compact: boolean }) {
  const scoreRef = useRef<HTMLSpanElement | null>(null);
  const scoreShownRef = useRef(useAppStore.getState().performance.score);

  useEffect(() => {
    let raf = 0;

    const animateTo = (to: number) => {
      const el = scoreRef.current;
      if (!el) return;
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }

      const from = scoreShownRef.current;
      if (to <= from) {
        scoreShownRef.current = to;
        el.textContent = to.toLocaleString('en-US');
        return;
      }

      const startedAt = performance.now();
      const durationMs = 260;

      const step = (now: number) => {
        const t = Math.min(1, (now - startedAt) / durationMs);
        const eased = 1 - Math.pow(1 - t, 3);
        const value = Math.round(from + (to - from) * eased);
        scoreShownRef.current = value;
        el.textContent = value.toLocaleString('en-US');
        if (t < 1) {
          raf = requestAnimationFrame(step);
        } else {
          raf = 0;
        }
      };

      raf = requestAnimationFrame(step);
    };

    const initialScore = useAppStore.getState().performance.score;
    scoreShownRef.current = initialScore;
    if (scoreRef.current) {
      scoreRef.current.textContent = initialScore.toLocaleString('en-US');
    }

    const unsub = useAppStore.subscribe((state, prev) => {
      if (state.performance.score !== prev.performance.score) {
        animateTo(state.performance.score);
      }
    });

    return () => {
      unsub();
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  return (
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
        {useAppStore.getState().performance.score.toLocaleString('en-US')}
      </span>
    </div>
  );
});

const JudgmentBadge = memo(function JudgmentBadge() {
  const { lastJudgment, judgmentSeq } = useAppStore(
    useShallow((s) => ({
      lastJudgment: s.performance.lastJudgment,
      judgmentSeq: s.performance.judgmentSeq,
    }))
  );

  if (judgmentSeq <= 0 || lastJudgment === null) return null;

  return (
    <span
      key={judgmentSeq}
      className={`vox-judgment-pop rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-wider ${JUDGMENT_CLASS[lastJudgment]}`}
    >
      {JUDGMENT_LABEL[lastJudgment]}
    </span>
  );
});

const StarRating = memo(function StarRating({
  compact,
  starGradId,
}: {
  compact: boolean;
  starGradId: string;
}) {
  const roleRef = useRef<HTMLDivElement | null>(null);
  const fillRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    const paint = (rawStars: number) => {
      const stars = clamp(rawStars, 0, 5);
      const starsPct = (stars / 5) * 100;
      if (fillRef.current) {
        fillRef.current.style.width = `${starsPct.toFixed(2)}%`;
      }
      if (roleRef.current) {
        roleRef.current.setAttribute('aria-label', `${stars.toFixed(1)} out of 5 stars`);
      }
      if (textRef.current) {
        textRef.current.textContent = `${stars.toFixed(1)} / 5.0`;
      }
    };

    paint(useAppStore.getState().performance.stars);

    return useAppStore.subscribe((state, prev) => {
      if (state.performance.stars !== prev.performance.stars) {
        paint(state.performance.stars);
      }
    });
  }, [compact]);

  const initialStars = clamp(useAppStore.getState().performance.stars, 0, 5);
  const initialPct = (initialStars / 5) * 100;

  return (
    <div className="flex flex-col items-end gap-0.5">
      <div
        ref={roleRef}
        className="relative"
        role="img"
        aria-label={`${initialStars.toFixed(1)} out of 5 stars`}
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
          ref={fillRef}
          className="pointer-events-none absolute left-0 top-0 h-full overflow-hidden transition-[width] duration-300 ease-out"
          style={{ width: `${initialPct.toFixed(2)}%` }}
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
        <span ref={textRef} className="font-mono text-[10.5px] tabular-nums text-[#9A968E]">
          {initialStars.toFixed(1)} / 5.0
        </span>
      )}
    </div>
  );
});

const ComboCluster = memo(function ComboCluster() {
  const { multiplier, hot, hasCombo } = useAppStore(
    useShallow((s) => {
      const c = Math.max(0, s.performance.combo);
      return {
        multiplier: clamp(s.performance.multiplier, 1, 4),
        hot: c >= 10,
        hasCombo: c > 0,
      };
    })
  );

  const comboTextRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    const paint = (rawCombo: number) => {
      if (comboTextRef.current) {
        comboTextRef.current.textContent = `${Math.max(0, rawCombo)}x`;
      }
    };

    paint(useAppStore.getState().performance.combo);

    return useAppStore.subscribe((state, prev) => {
      if (state.performance.combo !== prev.performance.combo) {
        paint(state.performance.combo);
      }
    });
  }, []);

  const multPillClass =
    multiplier >= 4
      ? 'bg-[#F5A623] text-[#0C0C0E]'
      : multiplier === 3
        ? 'bg-[#F5A623]/25 text-[#F5A623] ring-1 ring-[#F5A623]/40'
        : multiplier === 2
          ? 'bg-[#26262C] text-[#F2EFE9]'
          : 'bg-[#1C1C21] text-[#9A968E]';

  const initialCombo = Math.max(0, useAppStore.getState().performance.combo);

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <span
        ref={comboTextRef}
        className={`font-mono text-[13px] font-bold leading-none tabular-nums ${
          hot ? 'text-[#F5A623]' : hasCombo ? 'text-[#F2EFE9]' : 'text-[#6C6860]'
        }`}
      >
        {initialCombo}x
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
  );
});

const StabilityAccuracy = memo(function StabilityAccuracy() {
  const barRef = useRef<HTMLDivElement | null>(null);
  const accRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    const paint = (stability: number, accuracyPct: number) => {
      const stabPct = Math.round(clamp(stability, 0, 1) * 100);
      const acc = Math.round(clamp(accuracyPct, 0, 100));
      if (barRef.current) barRef.current.style.width = `${stabPct}%`;
      if (accRef.current) accRef.current.textContent = `${acc}%`;
    };

    const initial = useAppStore.getState().performance;
    paint(initial.stability, initial.accuracyPct);

    return useAppStore.subscribe((state, prev) => {
      if (
        state.performance.stability !== prev.performance.stability ||
        state.performance.accuracyPct !== prev.performance.accuracyPct
      ) {
        paint(state.performance.stability, state.performance.accuracyPct);
      }
    });
  }, []);

  const initial = useAppStore.getState().performance;
  const initialStab = Math.round(clamp(initial.stability, 0, 1) * 100);
  const initialAcc = Math.round(clamp(initial.accuracyPct, 0, 100));

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <span className="shrink-0 text-[10.5px] text-[#9A968E]">Stab</span>
      <div className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-[#26262C]">
        <div
          ref={barRef}
          className="h-full rounded-full bg-[#34D399] transition-[width] duration-200 ease-out"
          style={{ width: `${initialStab}%` }}
        />
      </div>
      <span ref={accRef} className="shrink-0 font-mono text-[10.5px] tabular-nums text-[#F2EFE9]">
        {initialAcc}%
      </span>
    </div>
  );
});

/**
 * Compact studio telemetry card placed alongside the Pitch Highway below the
 * hero video — never overlays the video frame or burned-in lyrics.
 */
export const PerformanceHud = memo(function PerformanceHud({
  compact = false,
  className = '',
}: PerformanceHudProps) {
  const rawGradId = useId();
  const starGradId = `vox-star-grad-${rawGradId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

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
          <ScoreDisplay compact={compact} />
          <JudgmentBadge />
        </div>
        <StarRating compact={compact} starGradId={starGradId} />
      </div>

      {/* Bottom row: Combo + Multiplier + Stability + Accuracy */}
      <div className="flex items-center gap-3 border-t border-[#26262C]/80 pt-1.5">
        <ComboCluster />
        <div className="h-3.5 w-px shrink-0 bg-[#26262C]" aria-hidden="true" />
        <StabilityAccuracy />
      </div>
    </div>
  );
});

export default PerformanceHud;

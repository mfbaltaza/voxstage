import { useEffect, useRef } from 'react';
import { useAppStore } from '../store/useAppStore';

export interface HypeLayerProps {
  className?: string;
}

/** Must match the `.animate-float-up` keyframe duration in index.css. */
const HYPE_LIFETIME_MS = 2600;
const PRUNE_INTERVAL_MS = 180;

function withAlpha(color: string, alpha: number): string {
  const hex = color.trim();
  const short = /^#([0-9a-f]{3})$/i.exec(hex);
  if (short) {
    const [r, g, b] = short[1].split('').map((c) => parseInt(c + c, 16));
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  const full = /^#([0-9a-f]{6})$/i.exec(hex);
  if (full) {
    const n = parseInt(full[1], 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }
  return color;
}

/**
 * Floating stage reactions (hearts, flames, stars, claps, microphones…).
 * Purely decorative: pointer-events-none so it never blocks stage clicks.
 */
export function HypeLayer({ className = '' }: HypeLayerProps) {
  const hypeEvents = useAppStore((s) => s.hypeEvents);
  const seenAtRef = useRef<Map<number, number>>(new Map());

  // Stamp newly arrived events with their mount time.
  useEffect(() => {
    const now = performance.now();
    const seen = seenAtRef.current;
    for (const ev of hypeEvents) {
      if (!seen.has(ev.id)) seen.set(ev.id, now);
    }
  }, [hypeEvents]);

  // Prune events once their float-up animation has finished.
  useEffect(() => {
    const id = window.setInterval(() => {
      const now = performance.now();
      const seen = seenAtRef.current;
      const { hypeEvents: current, pruneHype } = useAppStore.getState();

      for (const ev of current) {
        const born = seen.get(ev.id);
        if (born === undefined) {
          seen.set(ev.id, now);
          continue;
        }
        if (now - born >= HYPE_LIFETIME_MS) {
          seen.delete(ev.id);
          pruneHype(ev.id);
        }
      }

      // Drop bookkeeping for anything removed outside this interval.
      if (seen.size > 0) {
        const live = new Set(current.map((ev) => ev.id));
        for (const key of Array.from(seen.keys())) {
          if (!live.has(key)) seen.delete(key);
        }
      }
    }, PRUNE_INTERVAL_MS);

    return () => window.clearInterval(id);
  }, []);

  return (
    <div
      className={`pointer-events-none absolute inset-0 z-40 overflow-hidden ${className}`}
      aria-hidden="true"
    >
      {hypeEvents.map((ev) => {
        const x = Number.isFinite(ev.xPct) ? Math.max(4, Math.min(96, ev.xPct)) : 50;
        const sizeClass =
          ev.id % 5 === 0
            ? 'text-4xl sm:text-5xl'
            : ev.id % 2 === 0
              ? 'text-3xl sm:text-4xl'
              : 'text-2xl sm:text-3xl';
        const bottom = 6 + (ev.id % 4) * 2;

        return (
          <div
            key={ev.id}
            className="absolute -translate-x-1/2"
            style={{ left: `${x}%`, bottom: `${bottom}%` }}
          >
            <div className="animate-float-up flex flex-col items-center gap-1 will-change-transform">
              <span
                className={`${sizeClass} select-none leading-none`}
                style={{
                  filter: `drop-shadow(0 0 14px ${ev.color}) drop-shadow(0 4px 14px rgba(0,0,0,0.55))`,
                }}
              >
                {ev.emoji}
              </span>
              {ev.label && (
                <span
                  className="whitespace-nowrap rounded-full border px-2 py-0.5 text-[9.5px] font-black uppercase tracking-[0.14em] text-white shadow-lg"
                  style={{
                    borderColor: withAlpha(ev.color, 0.6),
                    backgroundColor: withAlpha(ev.color, 0.22),
                    textShadow: `0 0 10px ${ev.color}`,
                  }}
                >
                  {ev.label}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default HypeLayer;

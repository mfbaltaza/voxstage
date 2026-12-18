import { useEffect, useRef } from 'react';
import { Flame, Heart, Sparkles, Star } from 'lucide-react';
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

function renderHypeIcon(label?: string, color = '#f5a623') {
  const lower = (label ?? '').toLowerCase();
  const props = { className: 'h-5 w-5', style: { color }, strokeWidth: 2.2 };
  if (lower.includes('fire')) return <Flame {...props} fill={withAlpha(color, 0.25)} />;
  if (lower.includes('love')) return <Heart {...props} fill={withAlpha(color, 0.28)} />;
  if (lower.includes('star')) return <Star {...props} fill={withAlpha(color, 0.28)} />;
  return <Sparkles {...props} />;
}

/**
 * Floating stage reactions constrained to the left/right side gutters so they
 * NEVER cross over the lower third of the karaoke video or obscure lyrics.
 */
export function HypeLayer({ className = '' }: HypeLayerProps) {
  const hypeEvents = useAppStore((s) => s.hypeEvents);
  const seenAtRef = useRef<Map<number, number>>(new Map());

  useEffect(() => {
    const now = performance.now();
    const seen = seenAtRef.current;
    for (const ev of hypeEvents) {
      if (!seen.has(ev.id)) seen.set(ev.id, now);
    }
  }, [hypeEvents]);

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

      if (seen.size > 0) {
        const live = new Set(current.map((ev) => ev.id));
        for (const key of Array.from(seen.keys())) {
          if (!live.has(key)) seen.delete(key);
        }
      }
    }, PRUNE_INTERVAL_MS);

    return () => window.clearInterval(id);
  }, []);

  if (hypeEvents.length === 0) return null;

  return (
    <div
      className={`pointer-events-none absolute inset-0 z-40 overflow-hidden ${className}`}
      aria-hidden="true"
    >
      {hypeEvents.map((ev) => {
        // Keep reactions strictly in the left (3–7%) or right (93–97%) side gutters
        // and starting from the upper-mid vertical band so they never cover lyrics.
        const onRight = ev.id % 2 === 0;
        const offset = (ev.id % 4) * 1.1;
        const x = onRight ? 96.5 - offset : 3.5 + offset;
        const bottom = 46 + (ev.id % 3) * 6;

        return (
          <div
            key={ev.id}
            className="absolute -translate-x-1/2"
            style={{ left: `${x}%`, bottom: `${bottom}%` }}
          >
            <div className="animate-float-up flex flex-col items-center gap-1 will-change-transform">
              <span
                className="flex h-10 w-10 items-center justify-center rounded-full border bg-[#141417]/90 shadow-lg backdrop-blur-sm"
                style={{
                  borderColor: withAlpha(ev.color, 0.5),
                  boxShadow: `0 6px 20px -4px ${withAlpha(ev.color, 0.45)}`,
                }}
              >
                {renderHypeIcon(ev.label, ev.color)}
              </span>
              {ev.label && (
                <span
                  className="whitespace-nowrap rounded-full border px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.12em] text-[#F2EFE9]"
                  style={{
                    borderColor: withAlpha(ev.color, 0.5),
                    backgroundColor: '#141417E6',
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

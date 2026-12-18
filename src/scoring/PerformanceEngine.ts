import { telemetryBuffer } from '../audio/telemetry';
import { snapMidiToScale } from '../music/scales';
import { useAppStore } from '../store/useAppStore';
import type {
  JudgmentTier,
  PerformanceStats,
  PitchTelemetryFrame,
} from '../types';

// ---------------------------------------------------------------------------
// Tuning constants
// ---------------------------------------------------------------------------

/** Raw pitch thresholds (in cents) for each judgment tier. */
const PERFECT_MAX_CENTS = 22;
const GREAT_MAX_CENTS = 42;
const ON_KEY_MAX_CENTS = 65;

/** Number of consecutive off-key evaluation frames tolerated before the combo breaks. */
const OFF_SUSTAIN_FRAMES = 6;

/** Evaluation cadence: at most ~14 evaluations per second. */
const EVAL_INTERVAL_MS = 70;

/** Zustand push cadence: ~10 Hz so HUD React updates stay cheap. */
const PUSH_INTERVAL_MS = 100;

/** Rolling window used to derive pitch stability from cents variance. */
const ERROR_WINDOW = 48;
const STABILITY_SIGMA_CENTS = 30;
const STABILITY_MIN_SAMPLES = 6;

/** Minimum interval between repeated pop-in judgments of the same tier. */
const JUDGMENT_REPEAT_MS = 260;
const OFF_REPEAT_MS = 650;

const COMBO_MILESTONES = [15, 30, 50, 75, 100] as const;

interface MilestoneBurst {
  emoji: string;
  label: string;
  color: string;
  count: number;
}

const MILESTONE_BURSTS: readonly MilestoneBurst[] = [
  { emoji: '🔥', label: '15x Combo', color: '#ff7a3d', count: 2 },
  { emoji: '⚡', label: '30x Combo!', color: '#a855f7', count: 3 },
  { emoji: '🌟', label: '50x Combo!', color: '#22d3ee', count: 4 },
  { emoji: '👑', label: '75x Combo!', color: '#facc15', count: 5 },
  { emoji: '🚀', label: '100x Combo!', color: '#ff2e93', count: 6 },
];

/** 1x (0-9), 2x (10-24), 3x (25-49), 4x (50+). */
export function multiplierForCombo(combo: number): number {
  if (combo >= 50) return 4;
  if (combo >= 25) return 3;
  if (combo >= 10) return 2;
  return 1;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export interface PerformanceEngineOptions {
  /** Auto-start the lightweight rAF telemetry pump (default: true in browsers). */
  autoStart?: boolean;
}

/**
 * VOXSTAGE performance scoring engine.
 *
 * Consumes `PitchTelemetryFrame`s (either pushed via `ingestFrame` or polled
 * from the shared `telemetryBuffer` on a lightweight rAF loop) and turns raw
 * vocal accuracy against the active key & scale into score, combo,
 * multiplier, stars, stability and accuracy — pushed to Zustand at ~10 Hz.
 */
export class PerformanceEngine {
  private score = 0;
  private combo = 0;
  private maxCombo = 0;
  private voicedFrames = 0;
  private onKeyFrames = 0;
  private judgmentSeq = 0;
  private lastJudgment: JudgmentTier = null;
  private lastTier: JudgmentTier = null;
  private offStreak = 0;
  private milestoneIdx = 0;

  private readonly errorRing = new Float64Array(ERROR_WINDOW);
  private errorRingIndex = 0;
  private errorRingCount = 0;
  private stability = 0;

  private lastEvalAtMs = -Infinity;
  private lastJudgmentEmitAtMs = -Infinity;
  private lastPushAtMs = -Infinity;

  private hasPushed = false;
  private lastPushedStats: PerformanceStats | null = null;

  private lastSeenSeq = telemetryBuffer.frameSeq;

  private running = false;
  private rafId: number | null = null;
  private intervalId: number | null = null;
  private unsubscribe: (() => void) | null = null;
  private visibilityListenerAttached = false;

  private readonly handleVisibilityChange = (): void => {
    if (!this.running || typeof document === 'undefined') return;
    if (document.visibilityState === 'hidden') {
      if (
        this.rafId !== null &&
        typeof window !== 'undefined' &&
        typeof window.cancelAnimationFrame === 'function'
      ) {
        window.cancelAnimationFrame(this.rafId);
      }
      this.rafId = null;
    } else if (
      this.rafId === null &&
      typeof window !== 'undefined' &&
      typeof window.requestAnimationFrame === 'function'
    ) {
      this.scheduleRaf();
    }
  };

  private scheduleRaf(): void {
    if (!this.running || typeof window === 'undefined') return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const loop = () => {
      if (!this.running) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        this.rafId = null;
        return;
      }
      this.pollTelemetry();
      this.rafId = window.requestAnimationFrame(loop);
    };
    this.rafId = window.requestAnimationFrame(loop);
  }

  constructor(options: PerformanceEngineOptions = {}) {
    // The store resets `performance` to the zero state on playTrack / restart /
    // playNextInQueue / resetPerformance. Mirror that into our internal state.
    this.unsubscribe = useAppStore.subscribe((state, prev) => {
      if (state.performance === prev.performance) return;
      const p = state.performance;
      if (
        this.hasPushed &&
        p.score === 0 &&
        p.combo === 0 &&
        p.voicedFrames === 0 &&
        p.judgmentSeq === 0
      ) {
        this.resetInternal();
      }
    });

    if (options.autoStart !== false) {
      this.start();
    }
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  /** Start the lightweight telemetry pump (idempotent). */
  start(): void {
    if (this.running) return;
    this.running = true;
    if (typeof window === 'undefined') return;

    if (typeof window.requestAnimationFrame === 'function') {
      if (!this.visibilityListenerAttached && typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', this.handleVisibilityChange);
        this.visibilityListenerAttached = true;
      }
      this.scheduleRaf();
    } else {
      this.intervalId = window.setInterval(() => this.pollTelemetry(), 33);
    }
  }

  /** Stop the telemetry pump (state is preserved). */
  stop(): void {
    this.running = false;
    if (
      this.rafId !== null &&
      typeof window !== 'undefined' &&
      typeof window.cancelAnimationFrame === 'function'
    ) {
      window.cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
    if (this.intervalId !== null && typeof window !== 'undefined') {
      window.clearInterval(this.intervalId);
    }
    this.intervalId = null;
    if (this.visibilityListenerAttached && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
      this.visibilityListenerAttached = false;
    }
  }

  /** Fully detach the engine (loop + store subscription). */
  dispose(): void {
    this.stop();
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /** Clear all internal scoring state and reset the published store stats. */
  reset(): void {
    this.resetInternal();
    telemetryBuffer.resetHistory();
    useAppStore.getState().resetPerformance();
  }

  /** Last stats pushed to Zustand (copy), or null before the first push. */
  getStats(): PerformanceStats | null {
    return this.lastPushedStats ? { ...this.lastPushedStats } : null;
  }

  // -------------------------------------------------------------------------
  // Telemetry intake
  // -------------------------------------------------------------------------

  private pollTelemetry(): void {
    const buf = telemetryBuffer;
    if (buf.frameSeq === this.lastSeenSeq) return;
    this.lastSeenSeq = buf.frameSeq;
    const frame = buf.latest;
    if (!frame) return;
    this.ingestFrame(frame);
  }

  /**
   * Evaluate a single raw pitch frame. Safe to call from an external rAF loop
   * at 15-60 Hz: evaluation and store pushes are throttled internally.
   */
  ingestFrame(frame: PitchTelemetryFrame): void {
    const store = useAppStore.getState();

    // Never score underneath the results modal.
    if (store.resultsOpen) return;

    const playing = store.isPlaying;
    const practiceReady = store.micStatus === 'ready' && !store.micMuted;
    if (!playing && !practiceReady) return;
    if (store.micMuted) return;

    if (!frame.voiced) {
      // Breaths / pauses end any off-key streak without punishing the singer.
      this.offStreak = 0;
      this.lastTier = null;
      return;
    }

    const now = nowMs();
    if (now - this.lastEvalAtMs < EVAL_INTERVAL_MS) return;
    this.lastEvalAtMs = now;

    const { keyRoot, scale } = store.vocalFx;
    let cents = frame.centsError;
    if (!Number.isFinite(cents)) {
      cents = snapMidiToScale(frame.detectedMidi, keyRoot, scale).centsError;
    }
    const absCents = Math.abs(cents);

    this.voicedFrames += 1;
    this.pushErrorSample(cents);
    this.recomputeStability();

    if (absCents <= ON_KEY_MAX_CENTS) {
      this.offStreak = 0;
      this.onKeyFrames += 1;

      let tier: 'PERFECT' | 'GREAT' | 'ON_KEY';
      let basePoints: number;
      if (absCents <= PERFECT_MAX_CENTS) {
        tier = 'PERFECT';
        basePoints = 18;
      } else if (absCents <= GREAT_MAX_CENTS) {
        tier = 'GREAT';
        basePoints = 11;
      } else {
        tier = 'ON_KEY';
        basePoints = 5;
      }

      if (tier === 'PERFECT' || tier === 'GREAT') {
        this.combo += 1;
        if (this.combo > this.maxCombo) this.maxCombo = this.combo;
      }

      const multiplier = multiplierForCombo(this.combo);
      this.score += basePoints * multiplier;

      this.emitJudgment(tier, now, JUDGMENT_REPEAT_MS);

      if (tier !== 'ON_KEY') {
        this.checkMilestones();
      }
    } else {
      this.offStreak += 1;
      if (this.offStreak > OFF_SUSTAIN_FRAMES) {
        if (this.offStreak === OFF_SUSTAIN_FRAMES + 1) {
          // Sustained off-key singing: reset the combo gently (lose half) once.
          this.combo = Math.max(0, Math.floor(this.combo * 0.5));
          this.rewindMilestones();
        }
        this.emitJudgment('OFF', now, OFF_REPEAT_MS);
      }
    }

    this.emitStats(now);
  }

  // -------------------------------------------------------------------------
  // Internal scoring helpers
  // -------------------------------------------------------------------------

  private emitJudgment(
    tier: Exclude<JudgmentTier, null>,
    now: number,
    repeatMs: number
  ): void {
    const changed = tier !== this.lastTier;
    const due = now - this.lastJudgmentEmitAtMs >= repeatMs;
    this.lastTier = tier;
    if (changed || due) {
      this.lastJudgment = tier;
      this.lastJudgmentEmitAtMs = now;
      this.judgmentSeq += 1;
    }
  }

  private checkMilestones(): void {
    while (
      this.milestoneIdx < COMBO_MILESTONES.length &&
      this.combo >= COMBO_MILESTONES[this.milestoneIdx]
    ) {
      const burst = MILESTONE_BURSTS[this.milestoneIdx];
      this.milestoneIdx += 1;
      const triggerHype = useAppStore.getState().triggerHype;
      for (let i = 0; i < burst.count; i += 1) {
        triggerHype(burst.emoji, i === 0 ? burst.label : undefined, burst.color);
      }
    }
  }

  private rewindMilestones(): void {
    let idx = 0;
    while (idx < COMBO_MILESTONES.length && COMBO_MILESTONES[idx] <= this.combo) {
      idx += 1;
    }
    this.milestoneIdx = idx;
  }

  private pushErrorSample(cents: number): void {
    this.errorRing[this.errorRingIndex] = cents;
    this.errorRingIndex = (this.errorRingIndex + 1) % ERROR_WINDOW;
    if (this.errorRingCount < ERROR_WINDOW) this.errorRingCount += 1;
  }

  private recomputeStability(): void {
    const n = this.errorRingCount;
    if (n < STABILITY_MIN_SAMPLES) return;

    let sum = 0;
    for (let i = 0; i < n; i += 1) sum += this.errorRing[i];
    const mean = sum / n;

    let sumSq = 0;
    for (let i = 0; i < n; i += 1) {
      const d = this.errorRing[i] - mean;
      sumSq += d * d;
    }
    const variance = sumSq / n;
    const raw = Math.exp(
      -variance / (2 * STABILITY_SIGMA_CENTS * STABILITY_SIGMA_CENTS)
    );
    this.stability =
      this.stability <= 0 ? raw : this.stability + (raw - this.stability) * 0.25;
  }

  private computeStars(): number {
    if (this.voicedFrames === 0) return 0;
    const accuracy = this.onKeyFrames / this.voicedFrames;
    const scoreFactor = 1 - Math.exp(-this.score / 9000);
    const accuracyMaturity = 1 - Math.exp(-this.voicedFrames / 45);
    const value = 5 * (0.65 * scoreFactor + 0.35 * accuracy * accuracyMaturity);
    return Math.round(Math.min(5, Math.max(0, value)) * 100) / 100;
  }

  private emitStats(now: number, force = false): void {
    if (!force && now - this.lastPushAtMs < PUSH_INTERVAL_MS) return;
    this.lastPushAtMs = now;

    const accuracyPct =
      this.voicedFrames > 0 ? (this.onKeyFrames / this.voicedFrames) * 100 : 0;
    const multiplier = multiplierForCombo(this.combo);
    const stars = this.computeStars();
    const stability = Math.round(Math.min(1, Math.max(0, this.stability)) * 1000) / 1000;
    const roundedAccuracyPct = Math.round(accuracyPct * 10) / 10;

    const prev = this.lastPushedStats;
    if (
      prev !== null &&
      prev.score === this.score &&
      prev.combo === this.combo &&
      prev.maxCombo === this.maxCombo &&
      prev.multiplier === multiplier &&
      prev.stars === stars &&
      prev.stability === stability &&
      prev.accuracyPct === roundedAccuracyPct &&
      prev.voicedFrames === this.voicedFrames &&
      prev.onKeyFrames === this.onKeyFrames &&
      prev.lastJudgment === this.lastJudgment &&
      prev.judgmentSeq === this.judgmentSeq
    ) {
      return;
    }

    const stats: PerformanceStats = {
      score: this.score,
      combo: this.combo,
      maxCombo: this.maxCombo,
      multiplier,
      stars,
      stability,
      accuracyPct: roundedAccuracyPct,
      voicedFrames: this.voicedFrames,
      onKeyFrames: this.onKeyFrames,
      lastJudgment: this.lastJudgment,
      judgmentSeq: this.judgmentSeq,
    };

    this.hasPushed = true;
    this.lastPushedStats = stats;
    useAppStore.getState().updatePerformance(stats);
  }

  private resetInternal(): void {
    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.voicedFrames = 0;
    this.onKeyFrames = 0;
    this.judgmentSeq = 0;
    this.lastJudgment = null;
    this.lastTier = null;
    this.offStreak = 0;
    this.milestoneIdx = 0;

    this.errorRing.fill(0);
    this.errorRingIndex = 0;
    this.errorRingCount = 0;
    this.stability = 0;

    this.lastEvalAtMs = -Infinity;
    this.lastJudgmentEmitAtMs = -Infinity;
    this.lastPushAtMs = -Infinity;

    this.hasPushed = false;
    this.lastPushedStats = null;
    this.lastSeenSeq = telemetryBuffer.frameSeq;
  }
}

/** Shared singleton consumed by the stage UI. */
export const performanceEngine = new PerformanceEngine();

export default performanceEngine;

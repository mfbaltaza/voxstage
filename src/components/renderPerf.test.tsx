import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_VOCAL_FX,
  INITIAL_KEY_DETECTION_STATE,
  INITIAL_PERFORMANCE_STATS,
  useAppStore,
} from '../store/useAppStore';

describe('useAppStore render-performance guarantees', () => {
  beforeEach(() => {
    useAppStore.setState({
      micStatus: 'idle',
      micError: null,
      micMuted: false,
      monitorEnabled: false,
      activePreset: 'pop',
      vocalFx: { ...DEFAULT_VOCAL_FX },
      musicVolume: 75,
      isPlaying: false,
      durationSec: 0,
      performance: { ...INITIAL_PERFORMANCE_STATS },
      hypeEvents: [],
      keyDetection: { ...INITIAL_KEY_DETECTION_STATE },
    });
  });

  it('bails out of no-op updatePerformance calls without notifying subscribers', () => {
    const stats = {
      ...INITIAL_PERFORMANCE_STATS,
      score: 180,
      combo: 10,
      maxCombo: 10,
      multiplier: 2,
      stars: 1.5,
      stability: 0.85,
      accuracyPct: 92,
      voicedFrames: 20,
      onKeyFrames: 18,
      lastJudgment: 'PERFECT' as const,
      judgmentSeq: 3,
    };

    useAppStore.getState().updatePerformance(stats);

    let notifications = 0;
    const unsub = useAppStore.subscribe(() => {
      notifications += 1;
    });

    // Identical values in a new object must not notify subscribers.
    useAppStore.getState().updatePerformance({ ...stats });
    expect(notifications).toBe(0);

    // Changed value notifies once.
    useAppStore.getState().updatePerformance({ ...stats, score: 216 });
    expect(notifications).toBe(1);

    unsub();
  });

  it('bails out of no-op setVocalFx, setKeyScale, setKeyDetection, and scalar setters', () => {
    let notifications = 0;
    const unsub = useAppStore.subscribe(() => {
      notifications += 1;
    });

    useAppStore.getState().setVocalFx({ vocalVolume: DEFAULT_VOCAL_FX.vocalVolume }, false);
    useAppStore.getState().setKeyScale(DEFAULT_VOCAL_FX.keyRoot, DEFAULT_VOCAL_FX.scale);
    useAppStore.getState().setMusicVolume(75);
    useAppStore.getState().setIsPlaying(false);
    useAppStore.getState().setDurationSec(0);
    useAppStore.getState().setMicMuted(false);
    useAppStore.getState().setMonitorEnabled(false);
    useAppStore.getState().setMicStatus('idle', null);
    useAppStore.getState().setKeyDetection({ status: 'idle', confidence: 0 });

    expect(notifications).toBe(0);

    // Actual change notifies once.
    useAppStore.getState().setVocalFx({ vocalVolume: 1.2 }, false);
    expect(notifications).toBe(1);

    unsub();
  });

  it('prunes multiple expired hype events in a single store notification via pruneHypes', () => {
    const store = useAppStore.getState();
    store.triggerHype('🔥', 'Fire', '#f5a623');
    store.triggerHype('💜', 'Love', '#e5484d');
    store.triggerHype('⭐', 'Star', '#facc15');
    store.triggerHype('👏', 'Clap', '#34d399');

    const ids = useAppStore.getState().hypeEvents.map((e) => e.id);
    expect(ids).toHaveLength(4);

    let notifications = 0;
    const unsub = useAppStore.subscribe(() => {
      notifications += 1;
    });

    // Batch-prune 3 events at once: only 1 store notification.
    useAppStore.getState().pruneHypes(ids.slice(0, 3));
    expect(notifications).toBe(1);
    expect(useAppStore.getState().hypeEvents.map((e) => e.id)).toEqual([ids[3]]);

    // Pruning non-existent IDs is a no-op (0 notifications).
    useAppStore.getState().pruneHypes([999999]);
    useAppStore.getState().pruneHype(999999);
    expect(notifications).toBe(1);

    unsub();
  });
});

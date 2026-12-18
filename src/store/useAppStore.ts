import { create } from 'zustand';
import type {
  AudioDeviceInfo,
  HypeEvent,
  KeyDetectionState,
  PerformanceStats,
  RecordingMode,
  RightRailTab,
  SavedRecording,
  ScaleId,
  TrackItem,
  VocalFxParams,
  VocalPresetId,
} from '../types';

export const DEFAULT_VOCAL_FX: VocalFxParams = {
  autotuneEnabled: true,
  keyRoot: 0, // C
  scale: 'major',
  retuneSpeedMs: 45,
  correctionStrength: 0.78,
  humanize: 0.35,
  lowLatencyWindow: false,
  inputGainDb: 0,
  gateOpenDb: -54,
  gateCloseDb: -62,
  eqLowDb: 0,
  eqMidDb: 2.5,
  eqHighDb: 3.0,
  compThresholdDb: -24,
  compRatio: 4.0,
  compKneeDb: 18,
  compAttackMs: 5,
  compReleaseMs: 120,
  reverbWet: 0.18,
  reverbDecaySec: 1.2,
  delayWet: 0.08,
  delayTimeMs: 110,
  delayFeedback: 0.15,
  vocalVolume: 1.0,
};

export const INITIAL_PERFORMANCE_STATS: PerformanceStats = {
  score: 0,
  combo: 0,
  maxCombo: 0,
  multiplier: 1,
  stars: 0,
  stability: 0,
  accuracyPct: 0,
  voicedFrames: 0,
  onKeyFrames: 0,
  lastJudgment: null,
  judgmentSeq: 0,
};

export const INITIAL_KEY_DETECTION_STATE: KeyDetectionState = {
  status: 'idle',
  error: null,
  autoApply: false,
  detectedKeyRoot: null,
  detectedScale: null,
  confidence: 0,
  candidates: [],
  isStable: false,
  hasSignal: false,
  framesAnalyzed: 0,
  lastAutoAppliedKey: null,
};

let hypeCounter = 1;

interface AppState {
  // Audio engine state
  micStatus: 'idle' | 'connecting' | 'ready' | 'error';
  micError: string | null;
  micMuted: boolean;
  monitorEnabled: boolean;
  headphoneWarningDismissed: boolean;
  estimatedLatencyMs: number | null;
  sampleRate: number | null;
  aecWarning: boolean;
  inputDevices: AudioDeviceInfo[];
  outputDevices: AudioDeviceInfo[];
  selectedInputId: string;
  selectedOutputId: string;
  canSelectOutput: boolean;

  // Vocal FX & Autotune
  activePreset: VocalPresetId;
  vocalFx: VocalFxParams;

  // YouTube & Playback
  currentTrack: TrackItem | null;
  queue: TrackItem[];
  musicVolume: number; // 0..100
  isPlaying: boolean;
  playerError: { code: number; message: string } | null;
  durationSec: number;
  seekRequestSec: number | null;
  playToggleSeq: number;
  restartSeq: number;

  // Stage & UI
  drawerOpen: boolean;
  rightRailTab: RightRailTab;
  cleanStageMode: boolean;
  audioCheckOpen: boolean;
  resultsOpen: boolean;

  // Performance & Hype
  performance: PerformanceStats;
  hypeEvents: HypeEvent[];

  // Recording
  isRecording: boolean;
  recordingMode: RecordingMode;
  recordingStartTime: number | null;
  lastRecording: SavedRecording | null;
  recordingReviewOpen: boolean;

  // Live Key Detection (tab audio chromagram)
  keyDetection: KeyDetectionState;

  // Actions
  setMicStatus: (status: AppState['micStatus'], error?: string | null) => void;
  setMicMuted: (muted: boolean) => void;
  setMonitorEnabled: (enabled: boolean) => void;
  setHeadphoneWarningDismissed: (dismissed: boolean) => void;
  setAudioDiagnostics: (info: {
    estimatedLatencyMs?: number | null;
    sampleRate?: number | null;
    aecWarning?: boolean;
    canSelectOutput?: boolean;
  }) => void;
  setDevices: (inputs: AudioDeviceInfo[], outputs: AudioDeviceInfo[]) => void;
  setSelectedInputId: (id: string) => void;
  setSelectedOutputId: (id: string) => void;

  setVocalFx: (patch: Partial<VocalFxParams>, markCustom?: boolean) => void;
  applyPresetState: (presetId: VocalPresetId, params: VocalFxParams) => void;
  setKeyScale: (keyRoot: number, scale: ScaleId) => void;

  playTrack: (track: TrackItem) => void;
  addToQueue: (track: TrackItem) => void;
  removeFromQueue: (id: string) => void;
  moveQueueItem: (fromIndex: number, toIndex: number) => void;
  playNextInQueue: () => void;
  setMusicVolume: (vol: number) => void;
  setIsPlaying: (playing: boolean) => void;
  setPlayerError: (err: { code: number; message: string } | null) => void;
  setDurationSec: (sec: number) => void;
  requestSeek: (sec: number) => void;
  clearSeekRequest: () => void;
  requestPlayToggle: () => void;
  requestRestart: () => void;

  setDrawerOpen: (open: boolean) => void;
  openDrawerTab: (tab: RightRailTab) => void;
  toggleDrawerTab: (tab: RightRailTab) => void;
  setRightRailTab: (tab: RightRailTab) => void;
  setCleanStageMode: (clean: boolean) => void;
  setAudioCheckOpen: (open: boolean) => void;
  setResultsOpen: (open: boolean) => void;

  updatePerformance: (stats: PerformanceStats) => void;
  resetPerformance: () => void;
  triggerHype: (emoji: string, label?: string, color?: string) => void;
  pruneHype: (id: number) => void;
  pruneHypes: (ids: readonly number[]) => void;

  setRecordingState: (isRecording: boolean, startTime?: number | null) => void;
  setRecordingMode: (mode: RecordingMode) => void;
  setLastRecording: (rec: SavedRecording | null) => void;
  setRecordingReviewOpen: (open: boolean) => void;

  setKeyDetection: (patch: Partial<KeyDetectionState>) => void;
  setKeyDetectionAutoApply: (autoApply: boolean) => void;
  resetKeyDetectionReading: () => void;
}

export const useAppStore = create<AppState>((set, get) => ({
  micStatus: 'idle',
  micError: null,
  micMuted: false,
  monitorEnabled: false,
  headphoneWarningDismissed: false,
  estimatedLatencyMs: null,
  sampleRate: null,
  aecWarning: false,
  inputDevices: [],
  outputDevices: [],
  selectedInputId: '',
  selectedOutputId: '',
  canSelectOutput: false,

  activePreset: 'pop',
  vocalFx: { ...DEFAULT_VOCAL_FX },

  currentTrack: null,
  queue: [],
  musicVolume: 75,
  isPlaying: false,
  playerError: null,
  durationSec: 0,
  seekRequestSec: null,
  playToggleSeq: 0,
  restartSeq: 0,

  drawerOpen: false,
  rightRailTab: 'studio',
  cleanStageMode: false,
  audioCheckOpen: false,
  resultsOpen: false,

  performance: { ...INITIAL_PERFORMANCE_STATS },
  hypeEvents: [],

  isRecording: false,
  recordingMode: 'vocals',
  recordingStartTime: null,
  lastRecording: null,
  recordingReviewOpen: false,

  keyDetection: { ...INITIAL_KEY_DETECTION_STATE },

  setMicStatus: (micStatus, micError = null) =>
    set((s) =>
      s.micStatus === micStatus && s.micError === micError
        ? s
        : { micStatus, micError }
    ),
  setMicMuted: (micMuted) =>
    set((s) => (s.micMuted === micMuted ? s : { micMuted })),
  setMonitorEnabled: (monitorEnabled) =>
    set((s) => (s.monitorEnabled === monitorEnabled ? s : { monitorEnabled })),
  setHeadphoneWarningDismissed: (headphoneWarningDismissed) =>
    set({ headphoneWarningDismissed }),
  setAudioDiagnostics: (info) =>
    set((s) => ({
      estimatedLatencyMs:
        info.estimatedLatencyMs !== undefined
          ? info.estimatedLatencyMs
          : s.estimatedLatencyMs,
      sampleRate:
        info.sampleRate !== undefined ? info.sampleRate : s.sampleRate,
      aecWarning:
        info.aecWarning !== undefined ? info.aecWarning : s.aecWarning,
      canSelectOutput:
        info.canSelectOutput !== undefined
          ? info.canSelectOutput
          : s.canSelectOutput,
    })),
  setDevices: (inputDevices, outputDevices) =>
    set({ inputDevices, outputDevices }),
  setSelectedInputId: (selectedInputId) => set({ selectedInputId }),
  setSelectedOutputId: (selectedOutputId) => set({ selectedOutputId }),

  setVocalFx: (patch, markCustom = true) =>
    set((s) => {
      const nextPreset = markCustom ? 'custom' : s.activePreset;
      let changed = nextPreset !== s.activePreset;
      if (!changed) {
        for (const key of Object.keys(patch) as (keyof VocalFxParams)[]) {
          if (!Object.is(s.vocalFx[key], patch[key])) {
            changed = true;
            break;
          }
        }
      }
      if (!changed) return s;
      return {
        vocalFx: { ...s.vocalFx, ...patch },
        activePreset: nextPreset,
      };
    }),

  applyPresetState: (activePreset, params) =>
    set((s) => ({
      activePreset,
      vocalFx: {
        ...params,
        // Preserve the current song's key & scale when switching vocal FX presets
        keyRoot: s.vocalFx.keyRoot,
        scale: s.vocalFx.scale,
      },
    })),

  setKeyScale: (keyRoot, scale) =>
    set((s) =>
      s.vocalFx.keyRoot === keyRoot && s.vocalFx.scale === scale
        ? s
        : { vocalFx: { ...s.vocalFx, keyRoot, scale } }
    ),

  playTrack: (track) =>
    set((s) => ({
      currentTrack: track,
      playerError: null,
      resultsOpen: false,
      performance: { ...INITIAL_PERFORMANCE_STATS },
      vocalFx: {
        ...s.vocalFx,
        keyRoot: track.keyRoot,
        scale: track.scale,
      },
    })),

  addToQueue: (track) =>
    set((s) => {
      if (!s.currentTrack) {
        return {
          currentTrack: track,
          playerError: null,
          resultsOpen: false,
          performance: { ...INITIAL_PERFORMANCE_STATS },
          vocalFx: {
            ...s.vocalFx,
            keyRoot: track.keyRoot,
            scale: track.scale,
          },
        };
      }
      return { queue: [...s.queue, track] };
    }),

  removeFromQueue: (id) =>
    set((s) => ({ queue: s.queue.filter((t) => t.id !== id) })),

  moveQueueItem: (fromIndex, toIndex) =>
    set((s) => {
      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= s.queue.length ||
        toIndex >= s.queue.length
      ) {
        return s;
      }
      const next = [...s.queue];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return { queue: next };
    }),

  playNextInQueue: () => {
    const { queue } = get();
    if (queue.length === 0) return;
    const [next, ...rest] = queue;
    set((s) => ({
      currentTrack: next,
      queue: rest,
      playerError: null,
      resultsOpen: false,
      performance: { ...INITIAL_PERFORMANCE_STATS },
      vocalFx: {
        ...s.vocalFx,
        keyRoot: next.keyRoot,
        scale: next.scale,
      },
    }));
  },

  setMusicVolume: (musicVolume) =>
    set((s) => (s.musicVolume === musicVolume ? s : { musicVolume })),
  setIsPlaying: (isPlaying) =>
    set((s) => (s.isPlaying === isPlaying ? s : { isPlaying })),
  setPlayerError: (playerError) => set({ playerError }),
  setDurationSec: (durationSec) =>
    set((s) => (s.durationSec === durationSec ? s : { durationSec })),
  requestSeek: (seekRequestSec) => set({ seekRequestSec }),
  clearSeekRequest: () => set({ seekRequestSec: null }),
  requestPlayToggle: () => set((s) => ({ playToggleSeq: s.playToggleSeq + 1 })),
  requestRestart: () =>
    set((s) => ({
      restartSeq: s.restartSeq + 1,
      resultsOpen: false,
      performance: { ...INITIAL_PERFORMANCE_STATS },
    })),

  setDrawerOpen: (drawerOpen) => set({ drawerOpen }),
  openDrawerTab: (rightRailTab) =>
    set({ rightRailTab, drawerOpen: true, cleanStageMode: false }),
  toggleDrawerTab: (tab) =>
    set((s) => {
      if (s.drawerOpen && s.rightRailTab === tab && !s.cleanStageMode) {
        return { drawerOpen: false };
      }
      return { rightRailTab: tab, drawerOpen: true, cleanStageMode: false };
    }),
  setRightRailTab: (rightRailTab) => set({ rightRailTab }),
  setCleanStageMode: (cleanStageMode) => set({ cleanStageMode }),
  setAudioCheckOpen: (audioCheckOpen) => set({ audioCheckOpen }),
  setResultsOpen: (resultsOpen) => set({ resultsOpen }),

  updatePerformance: (performance) =>
    set((s) => {
      const p = s.performance;
      if (
        p.score === performance.score &&
        p.combo === performance.combo &&
        p.maxCombo === performance.maxCombo &&
        p.multiplier === performance.multiplier &&
        p.stars === performance.stars &&
        p.stability === performance.stability &&
        p.accuracyPct === performance.accuracyPct &&
        p.voicedFrames === performance.voicedFrames &&
        p.onKeyFrames === performance.onKeyFrames &&
        p.lastJudgment === performance.lastJudgment &&
        p.judgmentSeq === performance.judgmentSeq
      ) {
        return s;
      }
      return { performance };
    }),
  resetPerformance: () =>
    set({ performance: { ...INITIAL_PERFORMANCE_STATS } }),

  triggerHype: (emoji, label, color = '#FF2E93') =>
    set((s) => {
      const id = hypeCounter++;
      const xPct = 10 + Math.random() * 80;
      const next = [...s.hypeEvents.slice(-18), { id, emoji, label, xPct, color }];
      return { hypeEvents: next };
    }),
  pruneHype: (id) =>
    set((s) => {
      const next = s.hypeEvents.filter((e) => e.id !== id);
      return next.length === s.hypeEvents.length ? s : { hypeEvents: next };
    }),
  pruneHypes: (ids) =>
    set((s) => {
      if (ids.length === 0 || s.hypeEvents.length === 0) return s;
      const removeSet = new Set(ids);
      const next = s.hypeEvents.filter((e) => !removeSet.has(e.id));
      return next.length === s.hypeEvents.length ? s : { hypeEvents: next };
    }),

  setRecordingState: (isRecording, recordingStartTime = null) =>
    set({ isRecording, recordingStartTime }),
  setRecordingMode: (recordingMode) => set({ recordingMode }),
  setLastRecording: (lastRecording) => set({ lastRecording }),
  setRecordingReviewOpen: (recordingReviewOpen) => set({ recordingReviewOpen }),

  setKeyDetection: (patch) =>
    set((s) => {
      let changed = false;
      for (const key of Object.keys(patch) as (keyof KeyDetectionState)[]) {
        if (!Object.is(s.keyDetection[key], patch[key])) {
          changed = true;
          break;
        }
      }
      if (!changed) return s;
      return { keyDetection: { ...s.keyDetection, ...patch } };
    }),
  setKeyDetectionAutoApply: (autoApply) =>
    set((s) => ({
      keyDetection: {
        ...s.keyDetection,
        autoApply,
        lastAutoAppliedKey: autoApply ? null : s.keyDetection.lastAutoAppliedKey,
      },
    })),
  resetKeyDetectionReading: () =>
    set((s) => ({
      keyDetection: {
        ...s.keyDetection,
        detectedKeyRoot: null,
        detectedScale: null,
        confidence: 0,
        candidates: [],
        isStable: false,
        hasSignal: false,
        framesAnalyzed: 0,
        lastAutoAppliedKey: null,
      },
    })),
}));

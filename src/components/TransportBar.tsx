import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import {
  Flag,
  Flame,
  Heart,
  Mic,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Sparkles,
  Square,
  Star,
  Volume2,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { telemetryBuffer } from '../audio/telemetry';
import { recorderEngine } from '../audio/RecorderEngine';
import { useAppStore } from '../store/useAppStore';
import type { RecordingMode } from '../types';

const HYPE_REACTIONS: {
  emoji: string;
  label: string;
  color: string;
  icon: LucideIcon;
}[] = [
  { emoji: '🔥', label: 'Fire', color: '#f5a623', icon: Flame },
  { emoji: '💜', label: 'Love', color: '#e5484d', icon: Heart },
  { emoji: '⭐', label: 'Star', color: '#facc15', icon: Star },
  { emoji: '👏', label: 'Clap', color: '#34d399', icon: Sparkles },
];

const RECORDING_MODES: RecordingMode[] = ['vocals', 'mix'];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '00:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${pad2(m)}:${pad2(s)}`;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

const MusicVolumeControl = memo(function MusicVolumeControl() {
  const musicVolume = useAppStore((s) => s.musicVolume);
  return (
    <label className="flex items-center gap-1.5" title="Music volume">
      <Volume2 className="h-3.5 w-3.5 shrink-0 text-[#9A968E]" aria-hidden="true" />
      <span className="hidden text-[11.5px] text-[#9A968E] xl:inline">Music</span>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={musicVolume}
        onChange={(e) => useAppStore.getState().setMusicVolume(Number(e.target.value))}
        aria-label="Music volume"
        className="h-1.5 w-14 cursor-pointer accent-[#F5A623] lg:w-16 xl:w-24"
      />
      <span className="w-8 font-mono text-[11px] tabular-nums text-[#F2EFE9]">
        {musicVolume}%
      </span>
    </label>
  );
});

const VocalVolumeControl = memo(function VocalVolumeControl() {
  const vocalVolume = useAppStore((s) => s.vocalFx.vocalVolume);
  const vocalPct = Math.round(vocalVolume * 100);
  return (
    <label className="flex items-center gap-1.5" title="Vocal volume">
      <Mic className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" aria-hidden="true" />
      <span className="hidden text-[11.5px] text-[#9A968E] xl:inline">Vocal</span>
      <input
        type="range"
        min={0}
        max={150}
        step={1}
        value={vocalPct}
        onChange={(e) =>
          useAppStore.getState().setVocalFx({ vocalVolume: Number(e.target.value) / 100 }, false)
        }
        aria-label="Vocal volume"
        className="h-1.5 w-14 cursor-pointer accent-[#F5A623] lg:w-16 xl:w-24"
      />
      <span className="w-9 font-mono text-[11px] tabular-nums text-[#F2EFE9]">
        {vocalPct}%
      </span>
    </label>
  );
});

const HypeReactionButtons = memo(function HypeReactionButtons() {
  return (
    <div
      className="flex items-center gap-1"
      role="group"
      aria-label="Send hype reaction (H for burst)"
    >
      {HYPE_REACTIONS.map((r) => {
        const Icon = r.icon;
        return (
          <button
            key={r.label}
            type="button"
            onClick={() => useAppStore.getState().triggerHype(r.emoji, r.label, r.color)}
            title={`Send ${r.label} (H for burst)`}
            aria-label={`Send ${r.label} hype`}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-[#26262C] bg-[#1C1C21] text-[#9A968E] transition-colors hover:border-[#383842] hover:bg-[#24242B] hover:text-[#F2EFE9] active:scale-95"
          >
            <Icon className="h-3.5 w-3.5" style={{ color: r.color }} aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
});

const RecordElapsedTimer = memo(function RecordElapsedTimer() {
  const recordingStartTime = useAppStore((s) => s.recordingStartTime);
  const spanRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (recordingStartTime == null) return;
    const paint = () => {
      const el = spanRef.current;
      if (!el) return;
      el.textContent = formatTime(Math.max(0, Math.floor((Date.now() - recordingStartTime) / 1000)));
    };
    paint();
    const id = window.setInterval(paint, 500);
    return () => window.clearInterval(id);
  }, [recordingStartTime]);

  const initialSec =
    recordingStartTime != null
      ? Math.max(0, Math.floor((Date.now() - recordingStartTime) / 1000))
      : 0;

  return (
    <span ref={spanRef} className="font-mono text-[11px] tabular-nums">
      {formatTime(initialSec)}
    </span>
  );
});

export const TransportBar = memo(function TransportBar() {
  const hasTrack = useAppStore((s) => s.currentTrack !== null);
  const isPlaying = useAppStore((s) => s.isPlaying);
  const hasQueue = useAppStore((s) => s.queue.length > 0);
  const isRecording = useAppStore((s) => s.isRecording);
  const recordingMode = useAppStore((s) => s.recordingMode);

  const mixSupported = recorderEngine.isMixSupported();

  // Scrubber refs (updated in rAF, zero React re-renders)
  const trackRef = useRef<HTMLDivElement | null>(null);
  const fillRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const tipTextRef = useRef<HTMLSpanElement | null>(null);
  const currentTimeRef = useRef<HTMLSpanElement | null>(null);
  const durationTimeRef = useRef<HTMLSpanElement | null>(null);

  // VU refs
  const vuFillRef = useRef<HTMLDivElement | null>(null);
  const vuPeakRef = useRef<HTMLDivElement | null>(null);
  const vuDotRef = useRef<HTMLSpanElement | null>(null);

  const dragRef = useRef<{ active: boolean; fraction: number }>({
    active: false,
    fraction: 0,
  });
  const [scrubbing, setScrubbing] = useState(false);

  const getFractionFromClientX = useCallback((clientX: number): number => {
    const el = trackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return clamp01((clientX - rect.left) / rect.width);
  }, []);

  useEffect(() => {
    let raf = 0;
    let vuSmooth = 0;
    let vuPeak = 0;

    const paintScrubber = (fraction: number, timeSec: number, dur: number) => {
      const pct = `${(fraction * 100).toFixed(3)}%`;
      if (fillRef.current) fillRef.current.style.transform = `scaleX(${fraction.toFixed(4)})`;
      if (thumbRef.current) thumbRef.current.style.left = pct;
      if (tipRef.current) tipRef.current.style.left = pct;
      if (tipTextRef.current) tipTextRef.current.textContent = formatTime(timeSec);
      if (currentTimeRef.current) currentTimeRef.current.textContent = formatTime(timeSec);
      if (durationTimeRef.current) durationTimeRef.current.textContent = formatTime(dur);
    };

    const tick = () => {
      const state = useAppStore.getState();
      const telemetryDur = telemetryBuffer.playbackDurationSec || 0;
      const dur = state.durationSec > 0 ? state.durationSec : telemetryDur;
      const drag = dragRef.current;

      if (drag.active) {
        paintScrubber(drag.fraction, drag.fraction * dur, dur);
      } else {
        const rawTime = Math.max(0, telemetryBuffer.playbackTimeSec || 0);
        const time = dur > 0 ? Math.min(rawTime, dur) : rawTime;
        const fraction = dur > 0 ? clamp01(time / dur) : 0;
        paintScrubber(fraction, time, dur);
      }

      const latest = telemetryBuffer.latest;
      const active = state.micStatus === 'ready' && !state.micMuted;
      const rms = active ? Math.max(0, latest.rms) : 0;
      const db = rms > 0.00001 ? 20 * Math.log10(rms) : -90;
      const target = clamp01((db + 54) / 54);
      vuSmooth = target > vuSmooth ? target : vuSmooth * 0.86 + target * 0.14;
      if (target >= vuPeak) vuPeak = target;
      else vuPeak = Math.max(vuSmooth, vuPeak - 0.012);

      if (vuFillRef.current) {
        vuFillRef.current.style.transform = `scaleX(${vuSmooth.toFixed(4)})`;
      }
      if (vuPeakRef.current) {
        vuPeakRef.current.style.left = `${(clamp01(vuPeak) * 100).toFixed(2)}%`;
        vuPeakRef.current.style.opacity = vuPeak > 0.02 ? '1' : '0';
      }
      if (vuDotRef.current) {
        const gateOpen = active && (latest.gateOpen || latest.voiced);
        vuDotRef.current.style.backgroundColor = gateOpen
          ? '#34d399'
          : active
            ? '#64748b'
            : '#475569';
        vuDotRef.current.style.boxShadow = gateOpen
          ? '0 0 8px rgba(52,211,153,0.9)'
          : 'none';
      }

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const handlePointerDown = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = { active: true, fraction: getFractionFromClientX(e.clientX) };
      setScrubbing(true);
    },
    [getFractionFromClientX]
  );

  const handlePointerMove = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (!dragRef.current.active) return;
      dragRef.current.fraction = getFractionFromClientX(e.clientX);
    },
    [getFractionFromClientX]
  );

  const finishScrub = useCallback(
    (e: PointerEvent<HTMLDivElement>, commit: boolean) => {
      if (!dragRef.current.active) return;
      if (commit) {
        dragRef.current.fraction = getFractionFromClientX(e.clientX);
      }
      const { fraction } = dragRef.current;
      dragRef.current.active = false;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      setScrubbing(false);
      if (commit) {
        const state = useAppStore.getState();
        const dur =
          state.durationSec > 0 ? state.durationSec : telemetryBuffer.playbackDurationSec || 0;
        if (dur > 0) {
          state.requestSeek(clamp01(fraction) * dur);
        }
      }
    },
    [getFractionFromClientX]
  );

  const nudgeSeek = useCallback((deltaSec: number, absoluteSec?: number) => {
    const state = useAppStore.getState();
    const dur =
      state.durationSec > 0 ? state.durationSec : telemetryBuffer.playbackDurationSec || 0;
    if (dur <= 0) return;
    const base = Math.max(0, Math.min(dur, telemetryBuffer.playbackTimeSec || 0));
    const next = absoluteSec !== undefined ? absoluteSec : base + deltaSec;
    state.requestSeek(Math.max(0, Math.min(dur, next)));
  }, []);

  const handleScrubberKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      switch (e.key) {
        case 'ArrowLeft':
        case 'ArrowDown':
          e.preventDefault();
          nudgeSeek(-5);
          break;
        case 'ArrowRight':
        case 'ArrowUp':
          e.preventDefault();
          nudgeSeek(5);
          break;
        case 'Home':
          e.preventDefault();
          nudgeSeek(0, 0);
          break;
        case 'End':
          e.preventDefault();
          nudgeSeek(0, Number.MAX_SAFE_INTEGER);
          break;
        default:
          break;
      }
    },
    [nudgeSeek]
  );

  const [recordError, setRecordError] = useState<string | null>(null);
  const recordErrorTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (recordErrorTimerRef.current !== null) {
        window.clearTimeout(recordErrorTimerRef.current);
      }
    };
  }, []);

  const showRecordError = useCallback((message: string) => {
    setRecordError(message);
    if (recordErrorTimerRef.current !== null) {
      window.clearTimeout(recordErrorTimerRef.current);
    }
    recordErrorTimerRef.current = window.setTimeout(() => {
      setRecordError(null);
      recordErrorTimerRef.current = null;
    }, 6000);
  }, []);

  const dismissRecordError = useCallback(() => {
    if (recordErrorTimerRef.current !== null) {
      window.clearTimeout(recordErrorTimerRef.current);
      recordErrorTimerRef.current = null;
    }
    setRecordError(null);
  }, []);

  const handleRecordClick = useCallback(async () => {
    try {
      const state = useAppStore.getState();
      if (state.isRecording) {
        const recording = await recorderEngine.stop();
        if (recording) {
          useAppStore.getState().setRecordingReviewOpen(true);
        }
      } else {
        dismissRecordError();
        await recorderEngine.start(
          state.recordingMode,
          state.currentTrack?.title ?? 'Untitled performance'
        );
      }
    } catch (err) {
      console.error('[VOXSTAGE] Recording toggle failed:', err);
      showRecordError(
        err instanceof Error && err.message
          ? err.message
          : 'Recording could not start. Check your microphone and try again.'
      );
    }
  }, [dismissRecordError, showRecordError]);

  return (
    <footer className="relative z-30 shrink-0 bg-[#141417]">
      {/* Recording error toast */}
      {recordError && (
        <div
          role="alert"
          className="absolute bottom-[calc(100%+10px)] right-4 z-50 flex max-w-sm items-start gap-2 rounded-lg border border-[#E5484D]/50 bg-[#1C1214] px-3 py-2 text-[12px] leading-snug text-[#F2EFE9]"
        >
          <span className="mt-0.5 shrink-0 text-[#E5484D]" aria-hidden="true">
            ●
          </span>
          <span className="min-w-0 flex-1">{recordError}</span>
          <button
            type="button"
            onClick={dismissRecordError}
            aria-label="Dismiss recording error"
            className="shrink-0 rounded px-1 text-[#9A968E] transition-colors hover:text-[#F2EFE9]"
          >
            ✕
          </button>
        </div>
      )}

      {/* Top-edge full-width timeline scrubber (saves vertical height for the video) */}
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label="Playback position"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext="Playback position"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishScrub(e, true)}
        onPointerCancel={(e) => finishScrub(e, false)}
        onKeyDown={handleScrubberKeyDown}
        className="group/timeline relative flex h-2.5 w-full cursor-pointer touch-none select-none items-center bg-[#0C0C0E] outline-none"
      >
        <div className="relative h-1 w-full overflow-hidden bg-[#26262C] transition-[height] duration-150 group-hover/timeline:h-2 group-focus-visible/timeline:h-2">
          <div
            ref={fillRef}
            className="absolute inset-0 origin-left bg-[#F5A623]"
            style={{ transform: 'scaleX(0)' }}
          />
        </div>

        <div
          ref={thumbRef}
          className={`pointer-events-none absolute top-1/2 z-10 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[#0C0C0E] bg-[#F2EFE9] transition-opacity duration-150 ${
            scrubbing
              ? 'opacity-100'
              : 'opacity-0 group-hover/timeline:opacity-100 group-focus-visible/timeline:opacity-100'
          }`}
          style={{ left: '0%' }}
        />

        <div
          ref={tipRef}
          className={`pointer-events-none absolute -top-7 z-20 -translate-x-1/2 rounded border border-[#2C2C34] bg-[#1C1C21] px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-[#F2EFE9] transition-opacity duration-150 ${
            scrubbing ? 'opacity-100' : 'opacity-0 group-hover/timeline:opacity-100'
          }`}
          style={{ left: '0%' }}
        >
          <span ref={tipTextRef}>00:00</span>
        </div>
      </div>

      {/* Single compact control bar */}
      <div className="flex h-12 items-center justify-between gap-2 px-3 sm:px-4">
        {/* Left: Transport + Time */}
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => useAppStore.getState().requestRestart()}
            disabled={!hasTrack}
            title="Restart song"
            aria-label="Restart song"
            className="flex h-8 w-8 items-center justify-center rounded-md border border-[#26262C] bg-[#1C1C21] text-[#9A968E] transition-colors hover:border-[#383842] hover:bg-[#24242B] hover:text-[#F2EFE9] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => useAppStore.getState().requestPlayToggle()}
            disabled={!hasTrack}
            title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
            aria-label={isPlaying ? 'Pause' : 'Play'}
            className="flex h-8 w-9 items-center justify-center rounded-md bg-[#F5A623] text-[#0C0C0E] transition-colors hover:bg-[#f7b546] active:scale-95 disabled:cursor-not-allowed disabled:opacity-35"
          >
            {isPlaying ? (
              <Pause className="h-4 w-4" fill="currentColor" aria-hidden="true" />
            ) : (
              <Play className="ml-0.5 h-4 w-4" fill="currentColor" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={() => useAppStore.getState().playNextInQueue()}
            disabled={!hasQueue}
            title={!hasQueue ? 'Queue is empty' : 'Skip to next in queue'}
            aria-label="Skip to next in queue"
            className="flex h-8 w-8 items-center justify-center rounded-md border border-[#26262C] bg-[#1C1C21] text-[#9A968E] transition-colors hover:border-[#383842] hover:bg-[#24242B] hover:text-[#F2EFE9] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => useAppStore.getState().setResultsOpen(true)}
            disabled={!hasTrack}
            title="Finish song and view results"
            aria-label="Finish song and view results"
            className="flex h-8 items-center gap-1.5 rounded-md border border-[#26262C] bg-[#1C1C21] px-2 text-[12px] font-medium text-[#9A968E] transition-colors hover:border-[#383842] hover:bg-[#24242B] hover:text-[#F2EFE9] disabled:cursor-not-allowed disabled:opacity-35 xl:px-2.5"
          >
            <Flag className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden xl:inline">Finish</span>
          </button>

          <div className="ml-1 flex items-center gap-1 font-mono text-[11.5px] tabular-nums">
            <span ref={currentTimeRef} className="text-[#F2EFE9]">
              00:00
            </span>
            <span className="text-[#6C6860]">/</span>
            <span ref={durationTimeRef} className="text-[#9A968E]">
              00:00
            </span>
          </div>
        </div>

        <div className="h-5 w-px shrink-0 bg-[#26262C]" aria-hidden="true" />

        {/* Center: Mixer + Mic VU */}
        <div className="flex min-w-0 shrink items-center justify-center gap-2.5 xl:gap-4">
          <MusicVolumeControl />
          <VocalVolumeControl />

          <div className="hidden items-center gap-2 xl:flex" title="Live microphone level">
            <span className="flex items-center gap-1.5 text-[11.5px] text-[#9A968E]">
              <span ref={vuDotRef} className="h-1.5 w-1.5 rounded-full bg-[#3A3A44]" />
              Mic
            </span>
            <div className="relative h-1.5 w-16 overflow-hidden rounded-full bg-[#0C0C0E] ring-1 ring-[#26262C] xl:w-20">
              <div
                ref={vuFillRef}
                className="h-full w-full origin-left rounded-full bg-gradient-to-r from-[#34D399] via-[#F5A623] to-[#E5484D]"
                style={{ transform: 'scaleX(0)' }}
              />
              <div
                ref={vuPeakRef}
                className="absolute top-0 h-full w-0.5 bg-[#F2EFE9]"
                style={{ left: '0%', opacity: 0 }}
              />
            </div>
          </div>
        </div>

        <div className="h-5 w-px shrink-0 bg-[#26262C]" aria-hidden="true" />

        {/* Right: Hype reactions + Record cluster */}
        <div className="flex shrink-0 items-center gap-2">
          <HypeReactionButtons />

          <div className="h-5 w-px bg-[#26262C]" aria-hidden="true" />

          <div className="flex items-center gap-1.5">
            {mixSupported && (
              <div
                className="flex items-center rounded-md border border-[#26262C] bg-[#0C0C0E] p-0.5"
                role="group"
                aria-label="Recording mode"
              >
                {RECORDING_MODES.map((mode) => {
                  const active = recordingMode === mode;
                  return (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => useAppStore.getState().setRecordingMode(mode)}
                      disabled={isRecording}
                      title={
                        isRecording
                          ? 'Stop recording to change mode'
                          : mode === 'mix'
                            ? 'Record vocals + karaoke song'
                            : 'Record vocals only'
                      }
                      aria-pressed={active}
                      className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed ${
                        active
                          ? 'bg-[#222228] text-[#F2EFE9]'
                          : 'text-[#9A968E] hover:text-[#F2EFE9] disabled:opacity-50'
                      }`}
                    >
                      {mode === 'mix' ? 'Mix' : 'Vocals'}
                    </button>
                  );
                })}
              </div>
            )}

            <button
              type="button"
              onClick={() => void handleRecordClick()}
              title={isRecording ? 'Stop recording and review take' : 'Record your performance'}
              aria-pressed={isRecording}
              className={`flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-[12px] font-semibold transition-colors active:scale-95 ${
                isRecording
                  ? 'border-[#E5484D] bg-[#E5484D] text-[#0C0C0E] hover:bg-[#ef5d62]'
                  : 'border-[#E5484D]/45 bg-[#E5484D]/12 text-[#F2EFE9] hover:bg-[#E5484D]/22'
              }`}
            >
              {isRecording ? (
                <>
                  <Square className="h-3 w-3" fill="currentColor" aria-hidden="true" />
                  <span>Stop</span>
                  <RecordElapsedTimer />
                </>
              ) : (
                <>
                  <span className="h-2 w-2 rounded-full bg-[#E5484D]" aria-hidden="true" />
                  <span>Record</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </footer>
  );
});

export default TransportBar;

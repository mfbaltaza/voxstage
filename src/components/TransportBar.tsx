import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import {
  Flag,
  Mic,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Square,
  Volume2,
} from 'lucide-react';
import { telemetryBuffer } from '../audio/telemetry';
import { recorderEngine } from '../audio/RecorderEngine';
import { useAppStore } from '../store/useAppStore';
import type { RecordingMode } from '../types';

const HYPE_REACTIONS: { emoji: string; label: string; color: string; ring: string }[] = [
  { emoji: '🔥', label: 'Fire', color: '#ff7a3d', ring: 'hover:border-orange-400/60 hover:bg-orange-500/10' },
  { emoji: '💜', label: 'Love', color: '#a855f7', ring: 'hover:border-fuchsia-400/60 hover:bg-fuchsia-500/10' },
  { emoji: '⭐', label: 'Star', color: '#facc15', ring: 'hover:border-amber-300/60 hover:bg-amber-400/10' },
  { emoji: '👏', label: 'Clap', color: '#38bdf8', ring: 'hover:border-sky-400/60 hover:bg-sky-500/10' },
];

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

export function TransportBar() {
  // Playback state
  const currentTrack = useAppStore((s) => s.currentTrack);
  const isPlaying = useAppStore((s) => s.isPlaying);
  const durationSec = useAppStore((s) => s.durationSec);
  const queueLength = useAppStore((s) => s.queue.length);
  const requestPlayToggle = useAppStore((s) => s.requestPlayToggle);
  const requestRestart = useAppStore((s) => s.requestRestart);
  const playNextInQueue = useAppStore((s) => s.playNextInQueue);
  const setResultsOpen = useAppStore((s) => s.setResultsOpen);
  const requestSeek = useAppStore((s) => s.requestSeek);

  // Mixer state
  const musicVolume = useAppStore((s) => s.musicVolume);
  const setMusicVolume = useAppStore((s) => s.setMusicVolume);
  const vocalVolume = useAppStore((s) => s.vocalFx.vocalVolume);
  const setVocalFx = useAppStore((s) => s.setVocalFx);

  // Hype
  const triggerHype = useAppStore((s) => s.triggerHype);

  // Recording
  const isRecording = useAppStore((s) => s.isRecording);
  const recordingMode = useAppStore((s) => s.recordingMode);
  const recordingStartTime = useAppStore((s) => s.recordingStartTime);
  const setRecordingMode = useAppStore((s) => s.setRecordingMode);
  const setRecordingReviewOpen = useAppStore((s) => s.setRecordingReviewOpen);

  // Mic status for VU meter
  const micReady = useAppStore((s) => s.micStatus === 'ready');
  const micMuted = useAppStore((s) => s.micMuted);

  const mixSupported = recorderEngine.isMixSupported();
  const hasTrack = currentTrack !== null;

  // ---------- Scrubber refs (updated in rAF, zero React re-renders) ----------
  const trackRef = useRef<HTMLDivElement | null>(null);
  const fillRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const tipTextRef = useRef<HTMLSpanElement | null>(null);
  const currentTimeRef = useRef<HTMLSpanElement | null>(null);
  const durationTimeRef = useRef<HTMLSpanElement | null>(null);

  // ---------- VU refs ----------
  const vuFillRef = useRef<HTMLDivElement | null>(null);
  const vuPeakRef = useRef<HTMLDivElement | null>(null);
  const vuDotRef = useRef<HTMLSpanElement | null>(null);

  const dragRef = useRef<{ active: boolean; fraction: number }>({
    active: false,
    fraction: 0,
  });
  const [scrubbing, setScrubbing] = useState(false);

  // Mirror frequently-changing values into refs for the rAF loop
  const durationRef = useRef(durationSec);
  durationRef.current = durationSec;
  const micReadyRef = useRef(micReady);
  micReadyRef.current = micReady;
  const micMutedRef = useRef(micMuted);
  micMutedRef.current = micMuted;

  const getFractionFromClientX = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return clamp01((clientX - rect.left) / rect.width);
  };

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
      // --- Timeline (reads shared telemetry buffer directly) ---
      const telemetryDur = telemetryBuffer.playbackDurationSec || 0;
      const dur = durationRef.current > 0 ? durationRef.current : telemetryDur;
      const drag = dragRef.current;

      if (drag.active) {
        paintScrubber(drag.fraction, drag.fraction * dur, dur);
      } else {
        const rawTime = Math.max(0, telemetryBuffer.playbackTimeSec || 0);
        const time = dur > 0 ? Math.min(rawTime, dur) : rawTime;
        const fraction = dur > 0 ? clamp01(time / dur) : 0;
        paintScrubber(fraction, time, dur);
      }

      // --- Mini Mic VU meter ---
      const latest = telemetryBuffer.latest;
      const active = micReadyRef.current && !micMutedRef.current;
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
        vuDotRef.current.style.backgroundColor = gateOpen ? '#34d399' : active ? '#64748b' : '#475569';
        vuDotRef.current.style.boxShadow = gateOpen ? '0 0 8px rgba(52,211,153,0.9)' : 'none';
      }

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // ---------- Scrubber pointer handlers ----------
  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { active: true, fraction: getFractionFromClientX(e.clientX) };
    setScrubbing(true);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    dragRef.current.fraction = getFractionFromClientX(e.clientX);
  };

  const finishScrub = (e: PointerEvent<HTMLDivElement>, commit: boolean) => {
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
      const dur = durationRef.current > 0 ? durationRef.current : telemetryBuffer.playbackDurationSec || 0;
      if (dur > 0) {
        requestSeek(clamp01(fraction) * dur);
      }
    }
  };

  const nudgeSeek = (deltaSec: number, absoluteSec?: number) => {
    const dur = durationRef.current > 0 ? durationRef.current : telemetryBuffer.playbackDurationSec || 0;
    if (dur <= 0) return;
    const base = Math.max(0, Math.min(dur, telemetryBuffer.playbackTimeSec || 0));
    const next = absoluteSec !== undefined ? absoluteSec : base + deltaSec;
    requestSeek(Math.max(0, Math.min(dur, next)));
  };

  const handleScrubberKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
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
  };

  // ---------- Recording handlers ----------
  const [recordError, setRecordError] = useState<string | null>(null);
  const recordErrorTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (recordErrorTimerRef.current !== null) {
        window.clearTimeout(recordErrorTimerRef.current);
      }
    };
  }, []);

  const showRecordError = (message: string) => {
    setRecordError(message);
    if (recordErrorTimerRef.current !== null) {
      window.clearTimeout(recordErrorTimerRef.current);
    }
    recordErrorTimerRef.current = window.setTimeout(() => {
      setRecordError(null);
      recordErrorTimerRef.current = null;
    }, 6000);
  };

  const dismissRecordError = () => {
    if (recordErrorTimerRef.current !== null) {
      window.clearTimeout(recordErrorTimerRef.current);
      recordErrorTimerRef.current = null;
    }
    setRecordError(null);
  };

  const handleRecordClick = async () => {
    try {
      if (isRecording) {
        const recording = await recorderEngine.stop();
        if (recording) {
          setRecordingReviewOpen(true);
        }
      } else {
        dismissRecordError();
        await recorderEngine.start(recordingMode, currentTrack?.title ?? 'Untitled performance');
      }
    } catch (err) {
      console.error('[VOXSTAGE] Recording toggle failed:', err);
      showRecordError(
        err instanceof Error && err.message
          ? err.message
          : 'Recording could not start. Check your microphone and try again.'
      );
    }
  };

  // Elapsed recording timer (re-renders only while recording)
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!isRecording) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [isRecording]);
  const recordElapsed =
    isRecording && recordingStartTime != null
      ? Math.max(0, Math.floor((now - recordingStartTime) / 1000))
      : 0;

  const vocalPct = Math.round(vocalVolume * 100);

  return (
    <footer className="relative z-30 shrink-0 border-t border-[#26262C] bg-[#141417]">
      {/* Recording error toast */}
      {recordError && (
        <div
          role="alert"
          className="absolute bottom-[calc(100%+10px)] right-4 z-50 flex max-w-sm items-start gap-2 rounded-lg border border-[#E5484D]/50 bg-[#1C1214] px-3 py-2 text-[12px] leading-snug text-[#F2EFE9]"
        >
          <span className="mt-0.5 shrink-0 text-[#E5484D]">●</span>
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

      {/* Row 1: timeline | hype | record */}
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 px-4 pb-1 pt-2 sm:px-5">
        <span
          ref={currentTimeRef}
          className="w-11 shrink-0 text-right font-mono text-[11.5px] font-medium tabular-nums text-[#F2EFE9]"
        >
          00:00
        </span>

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
          className="group/timeline relative flex h-6 min-w-[72px] flex-1 cursor-pointer touch-none select-none items-center outline-none"
        >
          <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-[#26262C] transition-all duration-150 group-hover/timeline:h-2 group-focus-visible/timeline:ring-2 group-focus-visible/timeline:ring-[#F5A623]">
            <div
              ref={fillRef}
              className="absolute inset-0 origin-left rounded-full bg-[#F5A623]"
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

        <span
          ref={durationTimeRef}
          className="w-11 shrink-0 font-mono text-[11.5px] tabular-nums text-[#9A968E]"
        >
          00:00
        </span>

        <div className="mx-0.5 hidden h-5 w-px bg-[#26262C] sm:block" />

        {/* Hype reactions */}
        <div
          className="flex shrink-0 items-center gap-1"
          role="group"
          aria-label="Send hype reaction (H for burst)"
        >
          {HYPE_REACTIONS.map((r) => (
            <button
              key={r.emoji}
              type="button"
              onClick={() => triggerHype(r.emoji, r.label, r.color)}
              title={`Send ${r.label} (H for burst)`}
              aria-label={`Send ${r.label} hype`}
              className="flex h-7 w-7 items-center justify-center rounded-md border border-[#26262C] bg-[#1C1C21] text-sm leading-none transition-colors hover:border-[#3A3A44] active:scale-95"
            >
              <span aria-hidden="true">{r.emoji}</span>
            </button>
          ))}
        </div>

        <div className="mx-0.5 hidden h-5 w-px bg-[#26262C] sm:block" />

        {/* Record cluster */}
        <div className="flex shrink-0 items-center gap-1.5">
          {mixSupported && (
            <div
              className="flex items-center rounded-md border border-[#26262C] bg-[#0C0C0E] p-0.5"
              role="group"
              aria-label="Recording mode"
            >
              {(['vocals', 'mix'] as RecordingMode[]).map((mode) => {
                const active = recordingMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setRecordingMode(mode)}
                    disabled={isRecording}
                    title={
                      isRecording
                        ? 'Stop recording to change mode'
                        : mode === 'mix'
                          ? 'Record vocals + karaoke song'
                          : 'Record vocals only'
                    }
                    aria-pressed={active}
                    className={`rounded px-2 py-1 text-[11px] font-medium transition-colors disabled:cursor-not-allowed ${
                      active
                        ? 'bg-[#222228] text-[#F2EFE9]'
                        : 'text-[#9A968E] hover:text-[#F2EFE9] disabled:opacity-50'
                    }`}
                  >
                    {mode === 'mix' ? 'Vocals + song' : 'Vocals'}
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
            className={`flex h-8 items-center gap-1.5 rounded-md border px-3 text-[12px] font-semibold transition-colors active:scale-95 ${
              isRecording
                ? 'border-[#E5484D] bg-[#E5484D] text-[#0C0C0E] hover:bg-[#ef5d62]'
                : 'border-[#E5484D]/45 bg-[#E5484D]/12 text-[#F2EFE9] hover:bg-[#E5484D]/22'
            }`}
          >
            {isRecording ? (
              <>
                <Square className="h-3 w-3" fill="currentColor" />
                <span>Stop</span>
                <span className="font-mono text-[11px] tabular-nums">
                  {formatTime(recordElapsed)}
                </span>
              </>
            ) : (
              <>
                <span className="h-2 w-2 rounded-full bg-[#E5484D]" />
                <span>Record</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Row 2: transport | mixer | shortcuts */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pb-2.5 pt-1 sm:px-5">
        {/* Transport */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={requestRestart}
            disabled={!hasTrack}
            title="Restart song"
            aria-label="Restart song"
            className="flex h-8 w-8 items-center justify-center rounded-md border border-[#26262C] bg-[#1C1C21] text-[#9A968E] transition-colors hover:border-[#3A3A44] hover:text-[#F2EFE9] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={requestPlayToggle}
            disabled={!hasTrack}
            title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
            aria-label={isPlaying ? 'Pause' : 'Play'}
            className="flex h-9 w-9 items-center justify-center rounded-md bg-[#F5A623] text-[#0C0C0E] transition-colors hover:bg-[#f7b546] active:scale-95 disabled:cursor-not-allowed disabled:opacity-35"
          >
            {isPlaying ? (
              <Pause className="h-4 w-4" fill="currentColor" />
            ) : (
              <Play className="ml-0.5 h-4 w-4" fill="currentColor" />
            )}
          </button>

          <button
            type="button"
            onClick={playNextInQueue}
            disabled={queueLength === 0}
            title={queueLength === 0 ? 'Queue is empty' : 'Skip to next in queue'}
            aria-label="Skip to next in queue"
            className="flex h-8 w-8 items-center justify-center rounded-md border border-[#26262C] bg-[#1C1C21] text-[#9A968E] transition-colors hover:border-[#3A3A44] hover:text-[#F2EFE9] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <SkipForward className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setResultsOpen(true)}
            disabled={!hasTrack}
            title="Finish song and view results"
            aria-label="Finish song and view results"
            className="flex h-8 items-center gap-1.5 rounded-md border border-[#26262C] bg-[#1C1C21] px-2.5 text-[12px] font-medium text-[#9A968E] transition-colors hover:border-[#3A3A44] hover:text-[#F2EFE9] disabled:cursor-not-allowed disabled:opacity-35"
          >
            <Flag className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Finish</span>
          </button>
        </div>

        <div className="hidden h-6 w-px bg-[#26262C] sm:block" />

        {/* Mixer */}
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-center gap-x-4 gap-y-1.5">
          <label className="flex items-center gap-2" title="Music volume">
            <Volume2 className="h-3.5 w-3.5 shrink-0 text-[#9A968E]" />
            <span className="hidden text-[12px] text-[#9A968E] 2xl:inline">Music</span>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={musicVolume}
              onChange={(e) => setMusicVolume(Number(e.target.value))}
              aria-label="Music volume"
              className="h-1.5 w-16 cursor-pointer accent-[#F5A623] sm:w-20 xl:w-24"
            />
            <span className="w-8 font-mono text-[11px] tabular-nums text-[#F2EFE9]">
              {musicVolume}%
            </span>
          </label>

          <label className="flex items-center gap-2" title="Vocal volume">
            <Mic className="h-3.5 w-3.5 shrink-0 text-[#F5A623]" />
            <span className="hidden text-[12px] text-[#9A968E] 2xl:inline">Vocal</span>
            <input
              type="range"
              min={0}
              max={150}
              step={1}
              value={vocalPct}
              onChange={(e) => setVocalFx({ vocalVolume: Number(e.target.value) / 100 }, false)}
              aria-label="Vocal volume"
              className="h-1.5 w-16 cursor-pointer accent-[#F5A623] sm:w-20 xl:w-24"
            />
            <span className="w-9 font-mono text-[11px] tabular-nums text-[#F2EFE9]">
              {vocalPct}%
            </span>
          </label>

          {/* Mini Mic VU */}
          <div className="hidden items-center gap-2 md:flex" title="Live microphone level">
            <span className="flex items-center gap-1.5 text-[11.5px] text-[#9A968E]">
              <span ref={vuDotRef} className="h-1.5 w-1.5 rounded-full bg-[#3A3A44]" />
              Mic
            </span>
            <div className="relative h-1.5 w-16 overflow-hidden rounded-full bg-[#0C0C0E] ring-1 ring-[#26262C] xl:w-20 2xl:w-24">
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

        {/* Keyboard shortcuts */}
        <div className="ml-auto hidden items-center gap-3 pl-2 text-[11px] text-[#625F59] min-[1800px]:flex">
          <span className="flex items-center gap-1">
            <kbd className="rounded border border-[#26262C] bg-[#1C1C21] px-1 py-0.5 font-mono text-[10px] text-[#9A968E]">
              Space
            </kbd>
            Play
          </span>
          <span className="flex items-center gap-1">
            <kbd className="rounded border border-[#26262C] bg-[#1C1C21] px-1 py-0.5 font-mono text-[10px] text-[#9A968E]">
              M
            </kbd>
            Mute
          </span>
          <span className="flex items-center gap-1">
            <kbd className="rounded border border-[#26262C] bg-[#1C1C21] px-1 py-0.5 font-mono text-[10px] text-[#9A968E]">
              H
            </kbd>
            Hype
          </span>
          <span className="flex items-center gap-1">
            <kbd className="rounded border border-[#26262C] bg-[#1C1C21] px-1 py-0.5 font-mono text-[10px] text-[#9A968E]">
              C
            </kbd>
            Clean
          </span>
        </div>
      </div>
    </footer>
  );
}

export default TransportBar;

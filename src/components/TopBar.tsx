import { useEffect, useState } from 'react';
import {
  AudioLines,
  Headphones,
  ListMusic,
  LoaderCircle,
  Maximize2,
  Mic,
  MicOff,
  MicVocal,
  Radio,
  Settings2,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { formatKeyScale } from '../music/scales';

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function formatElapsed(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${pad2(m)}:${pad2(s)}`;
}

function useRecordingElapsed(startTime: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startTime == null) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [startTime]);
  if (startTime == null) return 0;
  return Math.max(0, (now - startTime) / 1000);
}

export function TopBar() {
  const currentTrack = useAppStore((s) => s.currentTrack);
  const vocalKeyRoot = useAppStore((s) => s.vocalFx.keyRoot);
  const vocalScale = useAppStore((s) => s.vocalFx.scale);
  const isPlaying = useAppStore((s) => s.isPlaying);
  const cleanStageMode = useAppStore((s) => s.cleanStageMode);
  const setCleanStageMode = useAppStore((s) => s.setCleanStageMode);
  const drawerOpen = useAppStore((s) => s.drawerOpen);
  const rightRailTab = useAppStore((s) => s.rightRailTab);
  const openDrawerTab = useAppStore((s) => s.openDrawerTab);
  const toggleDrawerTab = useAppStore((s) => s.toggleDrawerTab);
  const queueLength = useAppStore((s) => s.queue.length);
  const micStatus = useAppStore((s) => s.micStatus);
  const micMuted = useAppStore((s) => s.micMuted);
  const monitorEnabled = useAppStore((s) => s.monitorEnabled);
  const setMonitorEnabled = useAppStore((s) => s.setMonitorEnabled);
  const setHeadphoneWarningDismissed = useAppStore((s) => s.setHeadphoneWarningDismissed);
  const estimatedLatencyMs = useAppStore((s) => s.estimatedLatencyMs);
  const setAudioCheckOpen = useAppStore((s) => s.setAudioCheckOpen);
  const isRecording = useAppStore((s) => s.isRecording);
  const recordingStartTime = useAppStore((s) => s.recordingStartTime);
  const recordingMode = useAppStore((s) => s.recordingMode);
  const keyDetectStatus = useAppStore((s) => s.keyDetection.status);
  const detectedKeyRoot = useAppStore((s) => s.keyDetection.detectedKeyRoot);
  const detectedScale = useAppStore((s) => s.keyDetection.detectedScale);
  const detectConfidence = useAppStore((s) => s.keyDetection.confidence);

  const elapsed = useRecordingElapsed(isRecording ? recordingStartTime : null);

  if (cleanStageMode) {
    return (
      <button
        type="button"
        onClick={() => setCleanStageMode(false)}
        className="group fixed right-3 top-3 z-[80] flex items-center gap-2 rounded-lg border border-[#2C2C34] bg-[#141417]/90 py-1.5 pl-3 pr-2.5 text-xs font-medium text-[#F2EFE9] backdrop-blur-md transition-colors hover:border-[#F5A623]/60 active:scale-[0.98]"
        title="Exit focus mode (Esc or C)"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-[#F5A623]" aria-hidden="true" />
        <span>Exit focus</span>
        <kbd className="rounded bg-[#222228] px-1.5 py-0.5 font-mono text-[10px] text-[#9A968E]">
          Esc
        </kbd>
        <X className="h-3.5 w-3.5 text-[#9A968E] transition-colors group-hover:text-[#F2EFE9]" />
      </button>
    );
  }

  const micLabel =
    micStatus === 'ready'
      ? micMuted
        ? 'Mic muted'
        : 'Mic live'
      : micStatus === 'connecting'
        ? 'Connecting…'
        : micStatus === 'error'
          ? 'Mic error'
          : 'Audio check';

  const micTone =
    micStatus === 'ready'
      ? micMuted
        ? 'border-[#F5A623]/40 bg-[#F5A623]/10 text-[#F5A623] hover:bg-[#F5A623]/15'
        : 'border-[#34D399]/35 bg-[#34D399]/10 text-[#34D399] hover:bg-[#34D399]/15'
      : micStatus === 'connecting'
        ? 'border-[#F5A623]/40 bg-[#F5A623]/10 text-[#F5A623]'
        : micStatus === 'error'
          ? 'border-[#E5484D]/45 bg-[#E5484D]/10 text-[#E5484D] hover:bg-[#E5484D]/15'
          : 'border-[#26262C] bg-[#1C1C21] text-[#F2EFE9] hover:border-[#383842] hover:bg-[#24242B]';

  const studioActive = drawerOpen && rightRailTab === 'studio';
  const queueActive = drawerOpen && rightRailTab === 'queue';

  return (
    <header className="relative z-40 flex h-11 shrink-0 items-center gap-3 border-b border-[#26262C] bg-[#141417] px-3 sm:px-4">
      {/* Studio wordmark */}
      <div className="flex shrink-0 items-center gap-2 pr-0.5">
        <span
          className={`h-2 w-2 rounded-full transition-colors ${
            isPlaying ? 'bg-[#34D399]' : 'bg-[#F5A623]'
          }`}
          aria-hidden="true"
        />
        <span className="font-display text-[16px] font-extrabold tracking-[-0.03em] text-[#F2EFE9]">
          voxstage
        </span>
      </div>

      <div className="h-4 w-px shrink-0 bg-[#26262C]" aria-hidden="true" />

      {/* Active track */}
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {currentTrack ? (
          <div className="flex min-w-0 items-center gap-2.5">
            {currentTrack.thumbnailUrl ? (
              <img
                src={currentTrack.thumbnailUrl}
                alt=""
                className="h-6 w-10 shrink-0 rounded object-cover ring-1 ring-white/10"
                loading="lazy"
              />
            ) : (
              <div className="flex h-6 w-10 shrink-0 items-center justify-center rounded bg-[#1C1C21] ring-1 ring-[#26262C]">
                <AudioLines className="h-3.5 w-3.5 text-[#9A968E]" />
              </div>
            )}
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="max-w-[180px] truncate text-[13px] font-semibold text-[#F2EFE9] lg:max-w-[260px] xl:max-w-[340px]">
                {currentTrack.title}
              </span>
              <span className="hidden max-w-[160px] truncate text-[12px] text-[#9A968E] md:inline xl:max-w-[220px]">
                {currentTrack.artist}
              </span>
            </div>
            <button
              type="button"
              onClick={() => openDrawerTab('studio')}
              title="Change vocal key and scale (S)"
              aria-label={`Key ${formatKeyScale(vocalKeyRoot, vocalScale)} — open Vocal Studio`}
              className="ml-0.5 flex shrink-0 items-center gap-1 rounded-md border border-[#26262C] bg-[#1C1C21] px-2 py-0.5 font-mono text-[11.5px] font-medium text-[#F2EFE9] transition-colors hover:border-[#F5A623]/55 hover:bg-[#24242B] active:scale-[0.98]"
            >
              <span className="text-[#F5A623]" aria-hidden="true">
                ♯
              </span>
              <span>{formatKeyScale(vocalKeyRoot, vocalScale)}</span>
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs text-[#6C6860]">
            <Radio className="h-3.5 w-3.5" aria-hidden="true" />
            No track loaded
          </div>
        )}
      </div>

      {/* Right controls */}
      <div className="flex shrink-0 items-center gap-1.5">
        {isRecording && (
          <div
            className="flex items-center gap-1.5 rounded-md border border-[#E5484D]/50 bg-[#E5484D]/15 px-2 py-1 text-[11.5px] font-semibold text-[#F2EFE9]"
            title={`Recording ${recordingMode === 'mix' ? 'vocals + song' : 'vocals only'}`}
          >
            <span className="h-2 w-2 rounded-full bg-[#E5484D]" aria-hidden="true" />
            <span>Rec</span>
            <span className="font-mono text-[11px] tabular-nums text-[#F2EFE9]/90">
              {formatElapsed(elapsed)}
            </span>
          </div>
        )}

        {keyDetectStatus === 'listening' && (
          <button
            type="button"
            onClick={() => openDrawerTab('studio')}
            title={
              detectedKeyRoot !== null && detectedScale !== null
                ? `Detected ${formatKeyScale(detectedKeyRoot, detectedScale)} (${Math.round(
                    detectConfidence * 100
                  )}% confidence)`
                : 'Listening to tab audio for key'
            }
            className="flex items-center gap-1.5 rounded-md border border-[#F5A623]/40 bg-[#F5A623]/10 px-2 py-1 text-[11.5px] font-medium text-[#F5A623] transition-colors hover:bg-[#F5A623]/15"
          >
            <Radio className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="max-w-[130px] truncate">
              {detectedKeyRoot !== null && detectedScale !== null
                ? `Key ${formatKeyScale(detectedKeyRoot, detectedScale)}`
                : 'Detecting key…'}
            </span>
          </button>
        )}

        {micStatus === 'ready' && (
          <button
            type="button"
            onClick={() => {
              const next = !monitorEnabled;
              if (next) setHeadphoneWarningDismissed(true);
              setMonitorEnabled(next);
            }}
            aria-pressed={monitorEnabled}
            title={
              monitorEnabled
                ? 'Live monitor is on — click to turn off'
                : 'Live monitor is off — click to hear your voice in headphones'
            }
            className={`flex h-7 items-center gap-1.5 rounded-md border px-2 text-[11.5px] font-medium transition-colors active:scale-[0.98] ${
              monitorEnabled
                ? 'border-[#34D399]/40 bg-[#34D399]/12 text-[#34D399] hover:bg-[#34D399]/20'
                : 'border-[#F5A623]/40 bg-[#F5A623]/12 text-[#F5A623] hover:bg-[#F5A623]/20'
            }`}
          >
            <Headphones className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden lg:inline">
              {monitorEnabled ? 'Monitor on' : 'Hear yourself'}
            </span>
          </button>
        )}

        {/* Audio check */}
        <button
          type="button"
          onClick={() => setAudioCheckOpen(true)}
          title="Audio check and calibration"
          className={`flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[12px] font-medium transition-colors active:scale-[0.98] ${micTone}`}
        >
          {micStatus === 'connecting' ? (
            <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : micStatus === 'ready' ? (
            micMuted ? (
              <MicOff className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Mic className="h-3.5 w-3.5" aria-hidden="true" />
            )
          ) : (
            <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{micLabel}</span>
          {micStatus === 'ready' && estimatedLatencyMs != null && (
            <span
              className="font-mono text-[10.5px] tabular-nums opacity-75"
              title="Estimated output latency"
            >
              {Math.max(1, Math.round(estimatedLatencyMs))}ms
            </span>
          )}
        </button>

        <div className="mx-0.5 h-4 w-px bg-[#26262C]" aria-hidden="true" />

        {/* Drawer toggles */}
        <button
          type="button"
          onClick={() => toggleDrawerTab('studio')}
          aria-pressed={studioActive}
          aria-controls="studio-drawer"
          title="Toggle Vocal Studio drawer (S)"
          className={`flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[12px] font-medium transition-colors active:scale-[0.98] ${
            studioActive
              ? 'border-[#F5A623]/55 bg-[#F5A623]/14 text-[#F2EFE9]'
              : 'border-[#26262C] bg-[#1C1C21] text-[#9A968E] hover:border-[#383842] hover:bg-[#24242B] hover:text-[#F2EFE9]'
          }`}
        >
          <MicVocal
            className={`h-3.5 w-3.5 ${studioActive ? 'text-[#F5A623]' : ''}`}
            aria-hidden="true"
          />
          <span>Vocal Studio</span>
        </button>

        <button
          type="button"
          onClick={() => toggleDrawerTab('queue')}
          aria-pressed={queueActive}
          aria-controls="studio-drawer"
          title="Toggle Song Queue drawer (Q)"
          className={`flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[12px] font-medium transition-colors active:scale-[0.98] ${
            queueActive
              ? 'border-[#F5A623]/55 bg-[#F5A623]/14 text-[#F2EFE9]'
              : 'border-[#26262C] bg-[#1C1C21] text-[#9A968E] hover:border-[#383842] hover:bg-[#24242B] hover:text-[#F2EFE9]'
          }`}
        >
          <ListMusic
            className={`h-3.5 w-3.5 ${queueActive ? 'text-[#F5A623]' : ''}`}
            aria-hidden="true"
          />
          <span>Queue</span>
          <span
            className={`rounded px-1.5 py-px font-mono text-[10px] tabular-nums ${
              queueActive
                ? 'bg-[#F5A623]/20 text-[#F5A623]'
                : 'bg-[#26262C] text-[#9A968E]'
            }`}
          >
            {queueLength}
          </span>
        </button>

        {/* Stage Focus mode */}
        <button
          type="button"
          onClick={() => setCleanStageMode(true)}
          title="Enter Stage Focus mode — hides chrome for singing (C or F)"
          className="flex h-7 items-center gap-1.5 rounded-md border border-[#26262C] bg-[#1C1C21] px-2.5 text-[12px] font-medium text-[#9A968E] transition-colors hover:border-[#383842] hover:bg-[#24242B] hover:text-[#F2EFE9] active:scale-[0.98]"
        >
          <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden xl:inline">Focus</span>
          <kbd className="rounded bg-[#141417] px-1 font-mono text-[10px] text-[#6C6860]">
            C
          </kbd>
        </button>
      </div>
    </header>
  );
}

export default TopBar;

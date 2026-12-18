import { useEffect, useState } from 'react';
import {
  AudioLines,
  Clapperboard,
  Headphones,
  LoaderCircle,
  Mic,
  MicOff,
  MonitorPlay,
  PictureInPicture2,
  Radio,
  Settings2,
  Sparkles,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { formatKeyScale } from '../music/scales';
import type { StageLayoutMode } from '../types';

const LAYOUT_OPTIONS: { id: StageLayoutMode; label: string; icon: LucideIcon }[] = [
  { id: 'theater', label: 'Theater', icon: MonitorPlay },
  { id: 'backdrop', label: 'Backdrop', icon: Clapperboard },
  { id: 'pip', label: 'PiP', icon: PictureInPicture2 },
];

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
  const stageLayout = useAppStore((s) => s.stageLayout);
  const setStageLayout = useAppStore((s) => s.setStageLayout);
  const cleanStageMode = useAppStore((s) => s.cleanStageMode);
  const setCleanStageMode = useAppStore((s) => s.setCleanStageMode);
  const rightRailTab = useAppStore((s) => s.rightRailTab);
  const setRightRailTab = useAppStore((s) => s.setRightRailTab);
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
        className="group fixed right-4 top-4 z-[80] flex items-center gap-2 rounded-lg border border-[#2C2C34] bg-[#141417]/95 py-1.5 pl-3 pr-2.5 text-xs font-medium text-[#F2EFE9] transition-colors hover:border-[#F5A623]/60"
        title="Exit clean stage (Esc or C)"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-[#F5A623]" />
        <span>Exit clean stage</span>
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
          : 'border-[#26262C] bg-[#1C1C21] text-[#F2EFE9] hover:border-[#3A3A44]';

  return (
    <header className="relative z-40 flex h-12 shrink-0 items-center gap-3 border-b border-[#26262C] bg-[#141417] px-3 sm:px-4">
      {/* Studio wordmark */}
      <div className="flex items-center gap-2 pr-1">
        <span
          className={`h-2 w-2 rounded-full ${
            isPlaying ? 'bg-[#34D399]' : 'bg-[#F5A623]'
          }`}
          aria-hidden="true"
        />
        <span className="font-display text-[17px] font-extrabold tracking-[-0.03em] text-[#F2EFE9]">
          voxstage
        </span>
      </div>

      <div className="h-5 w-px bg-[#26262C]" />

      {/* Active track */}
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {currentTrack ? (
          <div className="flex min-w-0 items-center gap-2.5">
            {currentTrack.thumbnailUrl ? (
              <img
                src={currentTrack.thumbnailUrl}
                alt=""
                className="h-7 w-11 shrink-0 rounded object-cover ring-1 ring-white/10"
                loading="lazy"
              />
            ) : (
              <div className="flex h-7 w-11 shrink-0 items-center justify-center rounded bg-[#1C1C21] ring-1 ring-[#26262C]">
                <AudioLines className="h-3.5 w-3.5 text-[#9A968E]" />
              </div>
            )}
            <div className="hidden min-w-0 flex-col leading-tight md:flex">
              <span className="max-w-[220px] truncate text-[13px] font-semibold text-[#F2EFE9] xl:max-w-[300px]">
                {currentTrack.title}
              </span>
              <span className="max-w-[220px] truncate text-[11px] text-[#9A968E] xl:max-w-[300px]">
                {currentTrack.artist}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setRightRailTab('studio');
                setCleanStageMode(false);
              }}
              title="Change key and scale"
              className={`ml-1 flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[12px] font-medium transition-colors ${
                rightRailTab === 'studio'
                  ? 'border-[#F5A623]/45 bg-[#F5A623]/12 text-[#F2EFE9] hover:border-[#F5A623]/75'
                  : 'border-[#26262C] bg-[#1C1C21] text-[#F2EFE9] hover:border-[#3A3A44]'
              }`}
            >
              <span className="text-[#F5A623]">♯</span>
              <span>{formatKeyScale(vocalKeyRoot, vocalScale)}</span>
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs text-[#625F59]">
            <Radio className="h-3.5 w-3.5" />
            No track loaded
          </div>
        )}
      </div>

      {/* Right controls */}
      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        {isRecording && (
          <div
            className="flex items-center gap-1.5 rounded-md border border-[#E5484D]/50 bg-[#E5484D]/15 px-2.5 py-1 text-[11.5px] font-semibold text-[#F2EFE9]"
            title={`Recording ${recordingMode === 'mix' ? 'vocals + song' : 'vocals only'}`}
          >
            <span className="h-2 w-2 rounded-full bg-[#E5484D]" />
            <span>Rec</span>
            <span className="font-mono text-[11px] tabular-nums text-[#F2EFE9]/85">
              {formatElapsed(elapsed)}
            </span>
          </div>
        )}

        {/* Live tab-audio key detection */}
        {keyDetectStatus === 'listening' && (
          <button
            type="button"
            onClick={() => {
              setRightRailTab('studio');
              setCleanStageMode(false);
            }}
            title={
              detectedKeyRoot !== null && detectedScale !== null
                ? `Detected ${formatKeyScale(detectedKeyRoot, detectedScale)} (${Math.round(
                    detectConfidence * 100
                  )}% confidence)`
                : 'Listening to tab audio for key'
            }
            className="flex items-center gap-1.5 rounded-md border border-[#F5A623]/40 bg-[#F5A623]/10 px-2.5 py-1 text-[12px] font-medium text-[#F5A623] transition-colors hover:bg-[#F5A623]/15"
          >
            <Radio className="h-3.5 w-3.5" />
            <span className="max-w-[150px] truncate">
              {detectedKeyRoot !== null && detectedScale !== null
                ? `Key ${formatKeyScale(detectedKeyRoot, detectedScale)}`
                : 'Detecting key…'}
            </span>
          </button>
        )}

        {/* Stage layout switcher */}
        <div
          className="hidden items-center rounded-md border border-[#26262C] bg-[#0C0C0E] p-0.5 lg:flex"
          role="group"
          aria-label="Stage layout"
        >
          {LAYOUT_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = stageLayout === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setStageLayout(opt.id)}
                title={`${opt.label} layout`}
                aria-pressed={active}
                className={`flex items-center gap-1.5 rounded px-2 py-1 text-[11.5px] font-medium transition-colors ${
                  active
                    ? 'bg-[#222228] text-[#F2EFE9]'
                    : 'text-[#9A968E] hover:text-[#F2EFE9]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Quick Live Monitor toggle when mic is connected */}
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
            className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[12px] font-medium transition-colors ${
              monitorEnabled
                ? 'border-[#34D399]/40 bg-[#34D399]/12 text-[#34D399] hover:bg-[#34D399]/20'
                : 'border-[#F5A623]/40 bg-[#F5A623]/12 text-[#F5A623] hover:bg-[#F5A623]/20'
            }`}
          >
            <Headphones className="h-3.5 w-3.5" />
            <span className="hidden md:inline">
              {monitorEnabled ? 'Monitor on' : 'Hear yourself'}
            </span>
          </button>
        )}

        {/* Audio check */}
        <button
          type="button"
          onClick={() => setAudioCheckOpen(true)}
          title="Audio check and calibration"
          className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[12px] font-medium transition-colors ${micTone}`}
        >
          {micStatus === 'connecting' ? (
            <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
          ) : micStatus === 'ready' ? (
            micMuted ? (
              <MicOff className="h-3.5 w-3.5" />
            ) : (
              <Mic className="h-3.5 w-3.5" />
            )
          ) : (
            <Settings2 className="h-3.5 w-3.5" />
          )}
          <span className="hidden sm:inline">{micLabel}</span>
          {micStatus === 'ready' && estimatedLatencyMs != null && (
            <span
              className="font-mono text-[10.5px] tabular-nums opacity-75"
              title="Estimated output latency"
            >
              {Math.max(1, Math.round(estimatedLatencyMs))}ms
            </span>
          )}
        </button>

        {/* Clean stage */}
        <button
          type="button"
          onClick={() => setCleanStageMode(true)}
          title="Hide console chrome for streaming (C)"
          className="flex items-center gap-1.5 rounded-md border border-[#26262C] bg-[#1C1C21] px-2.5 py-1 text-[12px] font-medium text-[#9A968E] transition-colors hover:border-[#3A3A44] hover:text-[#F2EFE9]"
        >
          <Sparkles className="h-3.5 w-3.5" />
          <span className="hidden xl:inline">Clean stage</span>
          <kbd className="hidden rounded bg-[#141417] px-1 font-mono text-[10px] text-[#625F59] sm:inline">
            C
          </kbd>
        </button>
      </div>
    </header>
  );
}

export default TopBar;

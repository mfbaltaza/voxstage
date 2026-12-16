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

  const elapsed = useRecordingElapsed(isRecording ? recordingStartTime : null);

  if (cleanStageMode) {
    return (
      <button
        type="button"
        onClick={() => setCleanStageMode(false)}
        className="group fixed right-4 top-4 z-[80] flex items-center gap-2 rounded-full border border-white/15 bg-black/60 py-2 pl-3.5 pr-3 text-xs font-semibold text-white/85 shadow-[0_10px_40px_rgba(0,0,0,0.6)] backdrop-blur-xl transition hover:border-fuchsia-400/60 hover:bg-black/80 hover:text-white"
        title="Exit Clean Stage (Esc or C)"
      >
        <span className="relative flex h-2 w-2">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-fuchsia-400 opacity-60" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-fuchsia-400" />
        </span>
        <span>Exit Clean Stage</span>
        <kbd className="rounded-md border border-white/15 bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] font-medium text-white/60">
          Esc / C
        </kbd>
        <X className="h-3.5 w-3.5 text-white/50 transition group-hover:text-white" />
      </button>
    );
  }

  const micLabel =
    micStatus === 'ready'
      ? micMuted
        ? 'Mic Muted'
        : 'Mic Live'
      : micStatus === 'connecting'
        ? 'Connecting…'
        : micStatus === 'error'
          ? 'Mic Error'
          : 'Audio Check';

  const micTone =
    micStatus === 'ready'
      ? micMuted
        ? 'border-amber-400/40 bg-amber-500/10 text-amber-200 hover:border-amber-300/70'
        : 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200 hover:border-emerald-300/70'
      : micStatus === 'connecting'
        ? 'border-violet-400/40 bg-violet-500/10 text-violet-200'
        : micStatus === 'error'
          ? 'border-rose-400/40 bg-rose-500/10 text-rose-200 hover:border-rose-300/70'
          : 'border-white/10 bg-white/[0.04] text-slate-300 hover:border-fuchsia-400/50 hover:text-white';

  return (
    <header className="relative z-40 flex h-14 shrink-0 items-center gap-2 border-b border-white/[0.07] bg-[#090a17]/85 px-3 backdrop-blur-2xl sm:gap-3 sm:px-4">
      {/* Neon brand */}
      <div className="flex items-center gap-2.5 pr-1">
        <div className="relative flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-fuchsia-500 via-violet-500 to-cyan-400 shadow-[0_0_22px_rgba(168,85,247,0.55)]">
          <AudioLines className="h-4.5 w-4.5 text-white" strokeWidth={2.5} />
        </div>
        <div className="hidden flex-col leading-none sm:flex">
          <span className="bg-gradient-to-r from-fuchsia-300 via-violet-200 to-cyan-300 bg-clip-text text-[15px] font-black tracking-[0.08em] text-transparent">
            VOXSTAGE
          </span>
          <span className="mt-0.5 flex items-center gap-1 text-[9px] font-semibold uppercase tracking-[0.22em] text-slate-500">
            <span
              className={`inline-block h-1.5 w-1.5 rounded-full ${
                isPlaying
                  ? 'animate-pulse bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
                  : 'bg-slate-600'
              }`}
            />
            {isPlaying ? 'Live Session' : 'Studio Ready'}
          </span>
        </div>
      </div>

      <div className="h-7 w-px bg-white/[0.07]" />

      {/* Active track chip */}
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {currentTrack ? (
          <div className="flex min-w-0 items-center gap-2.5 rounded-xl border border-white/[0.07] bg-white/[0.035] py-1.5 pl-1.5 pr-1.5 sm:pr-2">
            {currentTrack.thumbnailUrl ? (
              <img
                src={currentTrack.thumbnailUrl}
                alt=""
                className="h-7 w-11 shrink-0 rounded-lg object-cover ring-1 ring-white/10"
                loading="lazy"
              />
            ) : (
              <div className="flex h-7 w-11 shrink-0 items-center justify-center rounded-lg bg-violet-500/20 ring-1 ring-white/10">
                <Sparkles className="h-3.5 w-3.5 text-violet-300" />
              </div>
            )}
            <div className="hidden min-w-0 flex-col leading-tight md:flex">
              <span className="max-w-[200px] truncate text-[12.5px] font-semibold text-slate-100 xl:max-w-[280px]">
                {currentTrack.title}
              </span>
              <span className="max-w-[200px] truncate text-[11px] text-slate-400 xl:max-w-[280px]">
                {currentTrack.artist}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setRightRailTab('studio');
                setCleanStageMode(false);
              }}
              title="Open Key & Scale in Vocal Studio"
              className={`ml-0.5 flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-bold tracking-wide transition ${
                rightRailTab === 'studio'
                  ? 'border-violet-400/50 bg-violet-500/20 text-violet-100 shadow-[0_0_14px_rgba(139,92,246,0.3)] hover:border-violet-300/80'
                  : 'border-white/10 bg-white/[0.05] text-slate-200 hover:border-violet-400/60 hover:bg-violet-500/15 hover:text-white'
              }`}
            >
              <span className="text-violet-300">♯</span>
              {formatKeyScale(vocalKeyRoot, vocalScale)}
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2 rounded-xl border border-dashed border-white/10 px-3 py-1.5 text-xs text-slate-500">
            <Radio className="h-3.5 w-3.5" />
            No track loaded
          </div>
        )}
      </div>

      {/* Right controls */}
      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        {isRecording && (
          <div
            className="flex items-center gap-1.5 rounded-lg border border-rose-500/50 bg-rose-600/20 px-2.5 py-1.5 text-[11px] font-bold tracking-wider text-rose-100 shadow-[0_0_18px_rgba(244,63,94,0.3)]"
            title={`Recording ${recordingMode === 'mix' ? 'vocals + song' : 'vocals only'}`}
          >
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-400 opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-rose-500" />
            </span>
            <span>REC</span>
            <span className="font-mono text-[11px] font-medium tabular-nums text-rose-200/90">
              {formatElapsed(elapsed)}
            </span>
          </div>
        )}

        {/* Stage layout switcher */}
        <div
          className="hidden items-center rounded-xl border border-white/[0.07] bg-white/[0.035] p-0.5 lg:flex"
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
                className={`flex items-center gap-1.5 rounded-[10px] px-2.5 py-1.5 text-[11.5px] font-semibold transition ${
                  active
                    ? 'bg-gradient-to-r from-fuchsia-500/25 to-violet-500/25 text-white shadow-[inset_0_0_0_1px_rgba(192,132,252,0.35)]'
                    : 'text-slate-400 hover:bg-white/[0.05] hover:text-slate-100'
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
                ? 'Live Monitor is ON — click to mute your voice playback'
                : 'Live Monitor is OFF — click to hear your vocals & autotune in headphones'
            }
            className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[12px] font-semibold transition ${
              monitorEnabled
                ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-100 shadow-[0_0_16px_rgba(52,211,153,0.2)] hover:bg-emerald-500/25'
                : 'border-cyan-400/35 bg-cyan-500/10 text-cyan-100 hover:border-cyan-300/60 hover:bg-cyan-500/20'
            }`}
          >
            <Headphones className="h-3.5 w-3.5" />
            <span className="hidden md:inline">
              {monitorEnabled ? 'Monitor On' : 'Hear Yourself'}
            </span>
          </button>
        )}

        {/* Audio check */}
        <button
          type="button"
          onClick={() => setAudioCheckOpen(true)}
          title="Open Audio Check & calibration"
          className={`flex items-center gap-2 rounded-xl border px-2.5 py-1.5 text-[12px] font-semibold transition ${micTone}`}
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
              className="rounded-md border border-white/10 bg-black/30 px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums text-slate-200"
              title="Estimated round-trip latency"
            >
              {Math.max(1, Math.round(estimatedLatencyMs))}ms
            </span>
          )}
        </button>

        {/* Clean stage */}
        <button
          type="button"
          onClick={() => setCleanStageMode(true)}
          title="Hide all chrome for OBS streaming (C)"
          className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-[12px] font-semibold text-slate-300 transition hover:border-fuchsia-400/50 hover:bg-fuchsia-500/10 hover:text-white"
        >
          <Sparkles className="h-3.5 w-3.5 text-fuchsia-300" />
          <span className="hidden xl:inline">Clean Stage</span>
          <kbd className="hidden rounded border border-white/10 bg-black/30 px-1 font-mono text-[10px] text-slate-400 sm:inline">
            C
          </kbd>
        </button>
      </div>
    </header>
  );
}

export default TopBar;

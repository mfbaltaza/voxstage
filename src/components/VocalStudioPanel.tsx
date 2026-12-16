import { useState } from 'react';
import type { ReactNode } from 'react';
import {
  Activity,
  ChevronDown,
  Headphones,
  LoaderCircle,
  Mic,
  MicOff,
  Music2,
  Power,
  SlidersHorizontal,
  SlidersVertical,
  Sparkles,
  TriangleAlert,
  Waves,
  X,
} from 'lucide-react';
import { audioEngine } from '../audio/AudioEngine';
import { VOCAL_PRESET_LIST, VOCAL_PRESETS } from '../audio/presets';
import type { BuiltInVocalPresetId } from '../audio/presets';
import { NOTE_NAMES, SCALE_DEFINITIONS, formatKeyScale } from '../music/scales';
import { useAppStore } from '../store/useAppStore';
import type { ScaleId, VocalFxParams, VocalPresetId } from '../types';

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */

const PRESET_NAMES: Record<VocalPresetId, string> = {
  studio: 'Studio',
  pop: 'Pop Polish',
  tpain: 'T-Pain',
  concert: 'Concert Hall',
  radio: 'Lo-Fi Radio',
  acoustic: 'Warm Acoustic',
  bypass: 'Bypass',
  custom: 'Custom',
};

const SCALE_ORDER: ScaleId[] = [
  'major',
  'minor',
  'chromatic',
  'pentatonicMajor',
  'pentatonicMinor',
  'blues',
  'dorian',
  'mixolydian',
];

type Tone = 'violet' | 'fuchsia' | 'cyan' | 'amber' | 'emerald';

const ACCENT_BOX: Record<Tone, string> = {
  violet: 'bg-violet-500/15 text-violet-300 ring-violet-400/25',
  fuchsia: 'bg-fuchsia-500/15 text-fuchsia-300 ring-fuchsia-400/25',
  cyan: 'bg-cyan-500/15 text-cyan-300 ring-cyan-400/25',
  amber: 'bg-amber-500/15 text-amber-300 ring-amber-400/25',
  emerald: 'bg-emerald-500/15 text-emerald-300 ring-emerald-400/25',
};

const ACCENT_INPUT: Record<Tone, string> = {
  violet: 'accent-violet-500',
  fuchsia: 'accent-fuchsia-400',
  cyan: 'accent-cyan-400',
  amber: 'accent-amber-400',
  emerald: 'accent-emerald-400',
};

function runAudio(result: void | Promise<unknown>): void {
  void Promise.resolve(result).catch((err) => {
    console.error('[VOXSTAGE] Audio command failed:', err);
  });
}

function signed(v: number, decimals = 1): string {
  const abs = Math.abs(v).toFixed(decimals);
  if (v > 0) return `+${abs}`;
  if (v < 0) return `−${abs}`;
  return (0).toFixed(decimals);
}

function formatDb(v: number): string {
  const rounded = Math.round(v * 10) / 10;
  if (rounded === 0) return '0 dB';
  const abs = Math.abs(rounded);
  const text = Number.isInteger(abs) ? abs.toFixed(0) : abs.toFixed(1);
  return `${rounded > 0 ? '+' : '−'}${text} dB`;
}

/* ------------------------------------------------------------------ */
/*  Small reusable primitives                                          */
/* ------------------------------------------------------------------ */

function CardHeader({
  icon,
  title,
  tone,
  right,
}: {
  icon: ReactNode;
  title: string;
  tone: Tone;
  right?: ReactNode;
}) {
  return (
    <div className="mb-3 flex items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <span
          className={`flex h-7 w-7 items-center justify-center rounded-lg ring-1 ${ACCENT_BOX[tone]}`}
        >
          {icon}
        </span>
        <h3 className="text-[12.5px] font-bold tracking-tight text-slate-100">{title}</h3>
      </div>
      {right}
    </div>
  );
}

function ToggleSwitch({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/60 disabled:cursor-not-allowed disabled:opacity-40 ${
        checked
          ? 'border-fuchsia-300/50 bg-gradient-to-r from-fuchsia-500 to-violet-500 shadow-[0_0_16px_rgba(192,132,252,0.45)]'
          : 'border-white/10 bg-white/[0.07]'
      }`}
    >
      <span
        className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-md transition-transform duration-200 ${
          checked ? 'translate-x-[22px]' : 'translate-x-[3px]'
        }`}
      />
    </button>
  );
}

function RangeControl({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
  leftHint,
  rightHint,
  tone = 'violet',
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (value: number) => void;
  leftHint?: string;
  rightHint?: string;
  tone?: Tone;
}) {
  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11.5px] font-medium text-slate-300">{label}</span>
        <span className="rounded-md border border-white/10 bg-black/30 px-1.5 py-0.5 font-mono text-[10.5px] font-bold tabular-nums text-slate-100">
          {display}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
        className={`mt-1.5 h-1.5 w-full cursor-pointer ${ACCENT_INPUT[tone]}`}
      />
      {(leftHint || rightHint) && (
        <div className="mt-0.5 flex justify-between text-[9.5px] font-medium text-slate-500">
          <span>{leftHint}</span>
          <span>{rightHint}</span>
        </div>
      )}
    </div>
  );
}

function RackSection({
  title,
  icon,
  tone,
  defaultOpen = true,
  badge,
  children,
}: {
  title: string;
  icon: ReactNode;
  tone: Tone;
  defaultOpen?: boolean;
  badge?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="overflow-hidden rounded-xl border border-white/[0.06] bg-black/25">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left transition hover:bg-white/[0.035]"
      >
        <span className="flex items-center gap-2 text-[10.5px] font-bold uppercase tracking-[0.14em] text-slate-300">
          <span className={tone === 'cyan' ? 'text-cyan-300' : tone === 'fuchsia' ? 'text-fuchsia-300' : tone === 'amber' ? 'text-amber-300' : 'text-violet-300'}>
            {icon}
          </span>
          {title}
        </span>
        <span className="flex items-center gap-2">
          {badge && (
            <span className="rounded-md border border-white/10 bg-white/[0.05] px-1.5 py-0.5 font-mono text-[9.5px] font-semibold tabular-nums text-slate-300">
              {badge}
            </span>
          )}
          <ChevronDown
            className={`h-3.5 w-3.5 text-slate-500 transition-transform duration-200 ${
              open ? 'rotate-180' : ''
            }`}
          />
        </span>
      </button>
      {open && (
        <div className="space-y-3 border-t border-white/[0.05] px-3 pb-3.5 pt-3">{children}</div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Main panel                                                         */
/* ------------------------------------------------------------------ */

export function VocalStudioPanel() {
  const micStatus = useAppStore((s) => s.micStatus);
  const micError = useAppStore((s) => s.micError);
  const micMuted = useAppStore((s) => s.micMuted);
  const setMicMuted = useAppStore((s) => s.setMicMuted);
  const monitorEnabled = useAppStore((s) => s.monitorEnabled);
  const setMonitorEnabled = useAppStore((s) => s.setMonitorEnabled);
  const headphoneWarningDismissed = useAppStore((s) => s.headphoneWarningDismissed);
  const setHeadphoneWarningDismissed = useAppStore((s) => s.setHeadphoneWarningDismissed);

  const inputDevices = useAppStore((s) => s.inputDevices);
  const outputDevices = useAppStore((s) => s.outputDevices);
  const selectedInputId = useAppStore((s) => s.selectedInputId);
  const selectedOutputId = useAppStore((s) => s.selectedOutputId);
  const canSelectOutput = useAppStore((s) => s.canSelectOutput);
  const setSelectedInputId = useAppStore((s) => s.setSelectedInputId);
  const setSelectedOutputId = useAppStore((s) => s.setSelectedOutputId);

  const vocalFx = useAppStore((s) => s.vocalFx);
  const activePreset = useAppStore((s) => s.activePreset);
  const setVocalFx = useAppStore((s) => s.setVocalFx);
  const applyPresetState = useAppStore((s) => s.applyPresetState);
  const setKeyScale = useAppStore((s) => s.setKeyScale);

  const [pendingMonitorConfirm, setPendingMonitorConfirm] = useState(false);

  const micReady = micStatus === 'ready';
  const isConnecting = micStatus === 'connecting';

  /* ---------------- Mic & monitoring handlers ---------------- */

  const handleConnect = () => {
    runAudio(audioEngine.initMic(selectedInputId || undefined));
  };

  const handleDisconnect = () => {
    setPendingMonitorConfirm(false);
    runAudio(audioEngine.stopMic());
  };

  const handleMuteToggle = () => {
    setMicMuted(!micMuted);
  };

  const handleMonitorToggle = () => {
    const next = !monitorEnabled;
    if (next) {
      setHeadphoneWarningDismissed(true);
    }
    setPendingMonitorConfirm(false);
    setMonitorEnabled(next);
  };

  const handleConfirmHeadphones = () => {
    setHeadphoneWarningDismissed(true);
    setPendingMonitorConfirm(false);
    setMonitorEnabled(true);
  };

  const handleInputDeviceChange = (id: string) => {
    setSelectedInputId(id);
    if (micStatus === 'ready' || micStatus === 'connecting') {
      runAudio(audioEngine.setInputDevice(id));
    }
  };

  const handleOutputDeviceChange = (id: string) => {
    setSelectedOutputId(id);
    runAudio(audioEngine.setOutputDevice(id));
  };

  /* ---------------- Preset + FX handlers ---------------- */

  const handlePresetClick = (id: BuiltInVocalPresetId) => {
    const preset = VOCAL_PRESETS[id];
    if (!preset) return;
    applyPresetState(id, { ...preset.params });
  };

  const patchFx = (patch: Partial<VocalFxParams>) => setVocalFx(patch);

  /* ---------------- Derived display values ---------------- */

  const scaleIntervals = SCALE_DEFINITIONS[vocalFx.scale].intervals;
  const scaleNotes = scaleIntervals
    .map((iv) => NOTE_NAMES[(((vocalFx.keyRoot + iv) % 12) + 12) % 12])
    .join(' · ');

  const activePresetMeta =
    activePreset === 'custom'
      ? null
      : (VOCAL_PRESET_LIST.find((p) => p.id === activePreset) ?? null);

  const activePresetName =
    activePresetMeta?.name ?? PRESET_NAMES[activePreset] ?? activePreset;

  const activePresetDescription =
    activePreset === 'custom'
      ? 'Custom vocal chain — tweak any control below.'
      : (activePresetMeta?.tagline ??
        'Preset loaded. Fine-tune any control below to make it yours.');

  const retuneDescriptor =
    vocalFx.retuneSpeedMs <= 25
      ? 'Hard Snap'
      : vocalFx.retuneSpeedMs <= 90
        ? 'Balanced'
        : vocalFx.retuneSpeedMs <= 170
          ? 'Smooth'
          : 'Natural';

  return (
    <div className="flex flex-col gap-3 p-3.5">
      {/* ============================ MIC & MONITORING ============================ */}
      <section className="rounded-2xl border border-white/[0.07] bg-gradient-to-b from-white/[0.05] to-white/[0.015] p-3.5 shadow-[0_8px_30px_rgba(0,0,0,0.25)]">
        <CardHeader
          icon={<Mic className="h-3.5 w-3.5" />}
          title="Mic & Monitoring"
          tone="violet"
          right={
            <span
              className={`flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                micReady
                  ? micMuted
                    ? 'border-amber-400/40 bg-amber-500/10 text-amber-200'
                    : 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                  : isConnecting
                    ? 'border-violet-400/40 bg-violet-500/10 text-violet-200'
                    : micStatus === 'error'
                      ? 'border-rose-400/40 bg-rose-500/10 text-rose-200'
                      : 'border-white/10 bg-white/[0.04] text-slate-400'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  micReady
                    ? micMuted
                      ? 'bg-amber-400'
                      : 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
                    : isConnecting
                      ? 'animate-pulse bg-violet-400'
                      : micStatus === 'error'
                        ? 'bg-rose-400'
                        : 'bg-slate-600'
                }`}
              />
              {micReady ? (micMuted ? 'Muted' : 'Live') : isConnecting ? 'Linking' : micStatus === 'error' ? 'Error' : 'Off'}
            </span>
          }
        />

        {!micReady ? (
          <div className="space-y-2">
            <button
              type="button"
              onClick={handleConnect}
              disabled={isConnecting}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-fuchsia-500 via-violet-500 to-indigo-500 px-3 py-2.5 text-xs font-black tracking-wide text-white shadow-[0_10px_28px_rgba(139,92,246,0.4)] ring-1 ring-white/15 transition hover:brightness-110 active:scale-[0.99] disabled:cursor-wait disabled:opacity-70"
            >
              {isConnecting ? (
                <>
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                  Connecting Microphone…
                </>
              ) : (
                <>
                  <Power className="h-4 w-4" />
                  {micStatus === 'error' ? 'Retry Microphone Connection' : 'Connect Microphone'}
                </>
              )}
            </button>
            {micStatus === 'error' && micError && (
              <p className="flex items-start gap-1.5 rounded-lg border border-rose-400/30 bg-rose-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-rose-200">
                <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="break-words">{micError}</span>
              </p>
            )}
            {micStatus !== 'error' && (
              <p className="text-center text-[10.5px] text-slate-500">
                Autotune, scoring, and recording unlock once your mic is connected.
              </p>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={handleMuteToggle}
              aria-pressed={micMuted}
              title="Mute microphone (M)"
              className={`flex items-center justify-center gap-2 rounded-xl border px-2.5 py-2 text-[11.5px] font-bold transition active:scale-[0.98] ${
                micMuted
                  ? 'border-amber-400/60 bg-amber-500/20 text-amber-100 shadow-[0_0_18px_rgba(251,191,36,0.2)] hover:bg-amber-500/30'
                  : 'border-white/10 bg-white/[0.04] text-slate-200 hover:border-amber-400/50 hover:text-amber-100'
              }`}
            >
              {micMuted ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
              {micMuted ? 'Muted' : 'Mute Mic'}
            </button>

            <button
              type="button"
              onClick={handleMonitorToggle}
              aria-pressed={monitorEnabled}
              title="Hear your processed voice in headphones"
              className={`flex items-center justify-center gap-2 rounded-xl border px-2.5 py-2 text-[11.5px] font-bold transition active:scale-[0.98] ${
                monitorEnabled
                  ? 'border-emerald-400/55 bg-emerald-500/20 text-emerald-100 shadow-[0_0_18px_rgba(52,211,153,0.22)] hover:bg-emerald-500/30'
                  : 'border-white/10 bg-white/[0.04] text-slate-200 hover:border-emerald-400/50 hover:text-emerald-100'
              }`}
            >
              <Headphones className="h-3.5 w-3.5" />
              Live Monitor
              <span
                className={`ml-0.5 h-1.5 w-1.5 rounded-full ${
                  monitorEnabled ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]' : 'bg-slate-600'
                }`}
              />
            </button>

            <button
              type="button"
              onClick={handleDisconnect}
              className="col-span-2 flex items-center justify-center gap-1.5 rounded-xl border border-white/[0.07] bg-transparent px-2.5 py-1.5 text-[11px] font-semibold text-slate-400 transition hover:border-rose-400/40 hover:bg-rose-500/10 hover:text-rose-200"
            >
              <Power className="h-3 w-3" />
              Disconnect Microphone
            </button>
          </div>
        )}

        {/* Headphone safety confirmation */}
        {pendingMonitorConfirm && !monitorEnabled && !headphoneWarningDismissed && (
          <div className="mt-2.5 rounded-xl border border-amber-400/40 bg-amber-500/[0.12] p-2.5">
            <div className="flex items-start justify-between gap-2">
              <p className="flex items-start gap-2 text-[11.5px] font-semibold leading-snug text-amber-100">
                <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
                Use wired headphones to prevent speaker feedback!
              </p>
              <button
                type="button"
                onClick={() => setPendingMonitorConfirm(false)}
                aria-label="Cancel live monitor"
                className="rounded-md p-0.5 text-amber-200/60 transition hover:bg-amber-400/10 hover:text-amber-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <button
              type="button"
              onClick={handleConfirmHeadphones}
              className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1.5 text-[11.5px] font-black text-amber-950 transition hover:bg-amber-300"
            >
              <Headphones className="h-3.5 w-3.5" />
              I have headphones
            </button>
          </div>
        )}
        {micReady && !monitorEnabled && !pendingMonitorConfirm && (
          <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-cyan-400/25 bg-cyan-500/[0.08] px-2.5 py-2">
            <p className="flex items-center gap-1.5 text-[11px] font-medium text-cyan-100/90">
              <Headphones className="h-3.5 w-3.5 shrink-0 text-cyan-300" />
              Live Monitor is off — turn on to hear your voice &amp; FX.
            </p>
            <button
              type="button"
              onClick={handleMonitorToggle}
              className="shrink-0 rounded-lg bg-cyan-400/20 px-2 py-1 text-[10.5px] font-bold text-cyan-100 ring-1 ring-cyan-300/40 transition hover:bg-cyan-400/30"
            >
              Hear Me
            </button>
          </div>
        )}
        {monitorEnabled && (
          <p className="mt-2 flex items-center gap-1.5 rounded-lg border border-emerald-400/20 bg-emerald-500/[0.07] px-2.5 py-1.5 text-[10.5px] font-medium text-emerald-200/90">
            <Headphones className="h-3 w-3 shrink-0" />
            Live monitor is on — use wired headphones to avoid speaker feedback.
          </p>
        )}

        {/* Devices */}
        <div className="mt-3 grid gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">
              Input Device
            </span>
            <select
              value={selectedInputId}
              onChange={(e) => handleInputDeviceChange(e.target.value)}
              className="w-full truncate rounded-lg border border-white/10 bg-[#0d0f20] px-2.5 py-1.5 text-[11.5px] font-medium text-slate-100 outline-none transition focus:border-violet-400/60 focus:ring-2 focus:ring-violet-500/20"
            >
              <option value="">System default microphone</option>
              {inputDevices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || 'Microphone'}
                </option>
              ))}
            </select>
          </label>

          {canSelectOutput && (
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">
                Output Device
              </span>
              <select
                value={selectedOutputId}
                onChange={(e) => handleOutputDeviceChange(e.target.value)}
                className="w-full truncate rounded-lg border border-white/10 bg-[#0d0f20] px-2.5 py-1.5 text-[11.5px] font-medium text-slate-100 outline-none transition focus:border-cyan-400/60 focus:ring-2 focus:ring-cyan-500/20"
              >
                <option value="">System default output</option>
                {outputDevices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || 'Output device'}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </section>

      {/* ============================ KEY & SCALE ============================ */}
      <section className="rounded-2xl border border-white/[0.07] bg-gradient-to-b from-white/[0.05] to-white/[0.015] p-3.5 shadow-[0_8px_30px_rgba(0,0,0,0.25)]">
        <CardHeader
          icon={<Music2 className="h-3.5 w-3.5" />}
          title="Key & Scale"
          tone="cyan"
          right={
            <span className="rounded-lg border border-cyan-400/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-[11px] font-black tracking-wide text-cyan-100">
              {formatKeyScale(vocalFx.keyRoot, vocalFx.scale)}
            </span>
          }
        />

        <div className="grid grid-cols-6 gap-1.5" role="group" aria-label="Key root note">
          {NOTE_NAMES.map((note, idx) => {
            const active = vocalFx.keyRoot === idx;
            return (
              <button
                key={note}
                type="button"
                onClick={() => setKeyScale(idx, vocalFx.scale)}
                aria-pressed={active}
                className={`relative flex h-8 items-center justify-center rounded-lg border text-[11.5px] font-bold transition active:scale-95 ${
                  active
                    ? 'border-fuchsia-300/60 bg-gradient-to-br from-fuchsia-500 to-violet-500 text-white shadow-[0_0_16px_rgba(192,132,252,0.5)]'
                    : 'border-white/[0.07] bg-white/[0.035] text-slate-300 hover:border-violet-400/50 hover:bg-violet-500/10 hover:text-white'
                }`}
              >
                {note}
              </button>
            );
          })}
        </div>

        <div className="mt-2.5">
          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">
              Scale
            </span>
            <select
              value={vocalFx.scale}
              onChange={(e) => setKeyScale(vocalFx.keyRoot, e.target.value as ScaleId)}
              className="w-full rounded-lg border border-white/10 bg-[#0d0f20] px-2.5 py-2 text-[12px] font-semibold text-slate-100 outline-none transition focus:border-cyan-400/60 focus:ring-2 focus:ring-cyan-500/20"
            >
              {SCALE_ORDER.map((id) => (
                <option key={id} value={id}>
                  {SCALE_DEFINITIONS[id].label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-white/[0.05] bg-black/25 px-2.5 py-1.5">
          <span className="text-[9.5px] font-bold uppercase tracking-[0.14em] text-slate-500">
            In Scale
          </span>
          <span className="truncate font-mono text-[10.5px] font-semibold tracking-wide text-cyan-200/90">
            {scaleNotes}
          </span>
        </div>
      </section>

      {/* ============================ VOCAL FX PRESETS ============================ */}
      <section className="rounded-2xl border border-white/[0.07] bg-gradient-to-b from-white/[0.05] to-white/[0.015] p-3.5 shadow-[0_8px_30px_rgba(0,0,0,0.25)]">
        <CardHeader
          icon={<Sparkles className="h-3.5 w-3.5" />}
          title="Vocal FX Presets"
          tone="fuchsia"
          right={
            <span
              className={`rounded-full border px-2 py-0.5 text-[10px] font-bold tracking-wide ${
                activePreset === 'custom'
                  ? 'border-white/10 bg-white/[0.05] text-slate-300'
                  : 'border-fuchsia-400/35 bg-fuchsia-500/10 text-fuchsia-200'
              }`}
            >
              {activePresetName}
            </span>
          }
        />

        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Vocal FX presets">
          {VOCAL_PRESET_LIST.map((preset) => {
            const active = activePreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handlePresetClick(preset.id)}
                aria-pressed={active}
                title={`${preset.name} · ${preset.tagline}`}
                className={`rounded-full border px-3 py-1.5 text-[11px] font-bold tracking-tight transition active:scale-95 ${
                  active
                    ? 'border-fuchsia-200/60 bg-gradient-to-r from-fuchsia-500 to-violet-500 text-white shadow-[0_0_18px_rgba(217,70,239,0.5)]'
                    : 'border-white/[0.08] bg-white/[0.04] text-slate-300 hover:border-fuchsia-400/50 hover:bg-fuchsia-500/10 hover:text-white'
                }`}
              >
                {preset.name}
              </button>
            );
          })}
        </div>

        <p className="mt-2.5 text-[10.5px] leading-relaxed text-slate-500">
          {activePresetDescription}
        </p>
      </section>

      {/* ============================ AUTOTUNE ENGINE ============================ */}
      <section className="rounded-2xl border border-white/[0.07] bg-gradient-to-b from-white/[0.05] to-white/[0.015] p-3.5 shadow-[0_8px_30px_rgba(0,0,0,0.25)]">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span
              className={`flex h-7 w-7 items-center justify-center rounded-lg ring-1 transition ${
                vocalFx.autotuneEnabled
                  ? 'bg-fuchsia-500/20 text-fuchsia-200 ring-fuchsia-400/40 shadow-[0_0_16px_rgba(217,70,239,0.3)]'
                  : 'bg-white/[0.04] text-slate-500 ring-white/10'
              }`}
            >
              <Activity className="h-3.5 w-3.5" />
            </span>
            <div>
              <h3 className="text-[12.5px] font-bold tracking-tight text-slate-100">
                Autotune Engine
              </h3>
              <p className="text-[10px] text-slate-500">
                {vocalFx.autotuneEnabled
                  ? 'Pitch correction active — locked to key & scale'
                  : 'Bypassed — dry vocal signal'}
              </p>
            </div>
          </div>
          <ToggleSwitch
            checked={vocalFx.autotuneEnabled}
            onChange={(next) => patchFx({ autotuneEnabled: next })}
            label="Master Autotune"
          />
        </div>

        <div
          className={`mt-3.5 space-y-3 transition-opacity duration-200 ${
            vocalFx.autotuneEnabled ? 'opacity-100' : 'opacity-45'
          }`}
        >
          <RangeControl
            label="Retune Speed"
            value={vocalFx.retuneSpeedMs}
            min={0}
            max={250}
            step={1}
            display={`${Math.round(vocalFx.retuneSpeedMs)} ms · ${retuneDescriptor}`}
            onChange={(v) => patchFx({ retuneSpeedMs: v })}
            leftHint="0 ms · Hard Snap"
            rightHint="250 ms · Natural"
            tone="fuchsia"
          />
          <RangeControl
            label="Correction Strength"
            value={Math.round(vocalFx.correctionStrength * 100)}
            min={0}
            max={100}
            step={1}
            display={`${Math.round(vocalFx.correctionStrength * 100)}%`}
            onChange={(v) => patchFx({ correctionStrength: v / 100 })}
            leftHint="0% · Subtle"
            rightHint="100% · Full lock"
            tone="fuchsia"
          />
          <RangeControl
            label="Humanize"
            value={Math.round(vocalFx.humanize * 100)}
            min={0}
            max={100}
            step={1}
            display={`${Math.round(vocalFx.humanize * 100)}%`}
            onChange={(v) => patchFx({ humanize: v / 100 })}
            leftHint="0% · Robotic"
            rightHint="100% · Loose vibrato"
            tone="fuchsia"
          />

          {/* Low-Latency Window */}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-black/25 px-3 py-2.5">
            <div className="min-w-0">
              <p className="text-[11.5px] font-semibold text-slate-200">Low-Latency Window</p>
              <p className="mt-0.5 text-[10px] leading-snug text-slate-500">
                1024 samples (tighter) vs 1536 samples (steadier low notes)
              </p>
            </div>
            <div
              className="flex shrink-0 items-center rounded-lg border border-white/[0.08] bg-white/[0.03] p-0.5"
              role="group"
              aria-label="Analysis window size"
            >
              <button
                type="button"
                onClick={() => patchFx({ lowLatencyWindow: true })}
                aria-pressed={vocalFx.lowLatencyWindow}
                title="1024-sample window — lowest latency"
                className={`rounded-md px-2 py-1 font-mono text-[10.5px] font-bold transition ${
                  vocalFx.lowLatencyWindow
                    ? 'bg-fuchsia-500/30 text-white shadow-[inset_0_0_0_1px_rgba(232,121,249,0.45)]'
                    : 'text-slate-500 hover:text-slate-200'
                }`}
              >
                1024
              </button>
              <button
                type="button"
                onClick={() => patchFx({ lowLatencyWindow: false })}
                aria-pressed={!vocalFx.lowLatencyWindow}
                title="1536-sample window — more stable detection"
                className={`rounded-md px-2 py-1 font-mono text-[10.5px] font-bold transition ${
                  !vocalFx.lowLatencyWindow
                    ? 'bg-violet-500/30 text-white shadow-[inset_0_0_0_1px_rgba(167,139,250,0.45)]'
                    : 'text-slate-500 hover:text-slate-200'
                }`}
              >
                1536
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* ============================ EFFECTS RACK ============================ */}
      <section className="rounded-2xl border border-white/[0.07] bg-gradient-to-b from-white/[0.05] to-white/[0.015] p-3.5 shadow-[0_8px_30px_rgba(0,0,0,0.25)]">
        <CardHeader
          icon={<SlidersHorizontal className="h-3.5 w-3.5" />}
          title="Effects Rack"
          tone="emerald"
          right={
            <span className="flex items-center gap-1 text-[10px] font-semibold text-emerald-300/90">
              <Waves className="h-3 w-3" />
              Signal Chain
            </span>
          }
        />

        <div className="space-y-2">
          {/* Reverb & Delay */}
          <RackSection
            title="Reverb & Slapback Delay"
            tone="violet"
            icon={<Waves className="h-3.5 w-3.5" />}
            badge={`${Math.round(vocalFx.reverbWet * 100)}% / ${Math.round(vocalFx.delayWet * 100)}%`}
          >
            <RangeControl
              label="Reverb Mix"
              value={Math.round(vocalFx.reverbWet * 100)}
              min={0}
              max={100}
              step={1}
              display={`${Math.round(vocalFx.reverbWet * 100)}%`}
              onChange={(v) => patchFx({ reverbWet: v / 100 })}
              tone="violet"
            />
            <RangeControl
              label="Reverb Decay"
              value={vocalFx.reverbDecaySec}
              min={0.3}
              max={3.5}
              step={0.05}
              display={`${vocalFx.reverbDecaySec.toFixed(2)} s`}
              onChange={(v) => patchFx({ reverbDecaySec: v })}
              leftHint="0.30 s · Tight room"
              rightHint="3.50 s · Cathedral"
              tone="violet"
            />
            <RangeControl
              label="Slapback Delay Mix"
              value={Math.round(vocalFx.delayWet * 100)}
              min={0}
              max={100}
              step={1}
              display={`${Math.round(vocalFx.delayWet * 100)}%`}
              onChange={(v) => patchFx({ delayWet: v / 100 })}
              tone="cyan"
            />
            <RangeControl
              label="Slapback Delay Time"
              value={vocalFx.delayTimeMs}
              min={50}
              max={350}
              step={5}
              display={`${Math.round(vocalFx.delayTimeMs)} ms`}
              onChange={(v) => patchFx({ delayTimeMs: v })}
              leftHint="50 ms · Slap"
              rightHint="350 ms · Echo"
              tone="cyan"
            />
          </RackSection>

          {/* 3-Band EQ */}
          <RackSection
            title="3-Band EQ"
            tone="cyan"
            icon={<SlidersVertical className="h-3.5 w-3.5" />}
            badge={`${signed(vocalFx.eqLowDb)} / ${signed(vocalFx.eqMidDb)} / ${signed(vocalFx.eqHighDb)} dB`}
          >
            <RangeControl
              label="Low · 180 Hz shelf"
              value={vocalFx.eqLowDb}
              min={-12}
              max={12}
              step={0.5}
              display={formatDb(vocalFx.eqLowDb)}
              onChange={(v) => patchFx({ eqLowDb: v })}
              leftHint="−12 dB · Thin"
              rightHint="+12 dB · Warmth"
              tone="amber"
            />
            <RangeControl
              label="Mid · 2.5 kHz presence"
              value={vocalFx.eqMidDb}
              min={-12}
              max={12}
              step={0.5}
              display={formatDb(vocalFx.eqMidDb)}
              onChange={(v) => patchFx({ eqMidDb: v })}
              leftHint="−12 dB · Scoop"
              rightHint="+12 dB · Forward"
              tone="cyan"
            />
            <RangeControl
              label="High · 8 kHz shelf"
              value={vocalFx.eqHighDb}
              min={-12}
              max={12}
              step={0.5}
              display={formatDb(vocalFx.eqHighDb)}
              onChange={(v) => patchFx({ eqHighDb: v })}
              leftHint="−12 dB · Dark"
              rightHint="+12 dB · Air"
              tone="cyan"
            />
          </RackSection>

          {/* Compressor */}
          <RackSection
            title="Compressor"
            tone="fuchsia"
            icon={<Activity className="h-3.5 w-3.5" />}
            badge={`${Math.round(vocalFx.compThresholdDb)} dB · ${vocalFx.compRatio.toFixed(1)}:1`}
            defaultOpen={false}
          >
            <RangeControl
              label="Threshold"
              value={vocalFx.compThresholdDb}
              min={-40}
              max={0}
              step={1}
              display={formatDb(vocalFx.compThresholdDb)}
              onChange={(v) => patchFx({ compThresholdDb: v })}
              leftHint="−40 dB · Heavy squash"
              rightHint="0 dB · Off"
              tone="fuchsia"
            />
            <RangeControl
              label="Ratio"
              value={vocalFx.compRatio}
              min={1}
              max={12}
              step={0.5}
              display={`${vocalFx.compRatio.toFixed(1)} : 1`}
              onChange={(v) => patchFx({ compRatio: v })}
              leftHint="1:1 · Clean"
              rightHint="12:1 · Brick wall"
              tone="fuchsia"
            />
          </RackSection>

          {/* Noise Gate & Input */}
          <RackSection
            title="Noise Gate & Input"
            tone="amber"
            icon={<Mic className="h-3.5 w-3.5" />}
            badge={`${Math.round(vocalFx.gateOpenDb)} dB · ${formatDb(vocalFx.inputGainDb)}`}
            defaultOpen={false}
          >
            <RangeControl
              label="Gate Threshold"
              value={vocalFx.gateOpenDb}
              min={-60}
              max={-20}
              step={1}
              display={`${Math.round(vocalFx.gateOpenDb)} dB`}
              onChange={(v) =>
                patchFx({
                  gateOpenDb: v,
                  gateCloseDb: Math.max(-70, Math.min(-25, v - 10)),
                })
              }
              leftHint="−60 dB · Always open"
              rightHint="−20 dB · Reject room noise"
              tone="amber"
            />
            <p className="-mt-1.5 text-[10px] leading-relaxed text-slate-500">
              Gate opens above {Math.round(vocalFx.gateOpenDb)} dB and closes 10 dB below (
              {Math.round(vocalFx.gateCloseDb)} dB) to prevent chatter.
            </p>
            <RangeControl
              label="Input Gain"
              value={vocalFx.inputGainDb}
              min={-12}
              max={18}
              step={0.5}
              display={formatDb(vocalFx.inputGainDb)}
              onChange={(v) => patchFx({ inputGainDb: v })}
              leftHint="−12 dB"
              rightHint="+18 dB"
              tone="amber"
            />
          </RackSection>
        </div>
      </section>
    </div>
  );
}

export default VocalStudioPanel;

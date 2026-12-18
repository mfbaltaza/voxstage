import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Check,
  ChevronDown,
  Headphones,
  LoaderCircle,
  Mic,
  MicOff,
  Power,
  Radio,
  RotateCcw,
  TriangleAlert,
  X,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { audioEngine } from '../audio/AudioEngine';
import { VOCAL_PRESET_LIST, VOCAL_PRESETS } from '../audio/presets';
import type { BuiltInVocalPresetId } from '../audio/presets';
import { liveChromaBuffer, tabKeyDetector } from '../audio/TabKeyDetector';
import { NOTE_NAMES, SCALE_DEFINITIONS, formatKeyScale } from '../music/scales';
import { useAppStore } from '../store/useAppStore';
import type { DetectedScaleId, ScaleId, VocalFxParams, VocalPresetId } from '../types';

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

const THUMB_PX = 10;

const BTN =
  'inline-flex h-9 items-center justify-center gap-2 rounded-[4px] border px-3 text-[12px] font-medium transition-colors active:translate-y-px disabled:cursor-not-allowed';
const BTN_PRIMARY = `${BTN} border-amber-stage bg-amber-stage font-semibold text-booth hover:bg-[#f7b546] hover:border-[#f7b546] disabled:opacity-70`;
const BTN_SECONDARY = `${BTN} border-hairline-strong bg-console-raised text-ink hover:bg-console-hover disabled:opacity-60`;
const BTN_APPLIED = `${BTN} border-pitch-lock/50 bg-console-raised text-pitch-lock hover:bg-console-hover`;
const BTN_ENGAGED = `${BTN} border-amber-stage/60 bg-[#2b2418] text-ink hover:bg-[#33291a]`;

const SLIDER =
  'h-4 w-full cursor-pointer appearance-none bg-transparent ' +
  '[&::-webkit-slider-runnable-track]:h-1 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:[background:var(--track)] ' +
  '[&::-webkit-slider-thumb]:-mt-1.5 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-2.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-[2px] [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-booth [&::-webkit-slider-thumb]:[background:linear-gradient(90deg,#d9d5cd_0_38%,#f5a623_38%_62%,#d9d5cd_62%)] [&::-webkit-slider-thumb]:shadow-[0_1px_3px_rgba(0,0,0,0.6)] ' +
  '[&::-moz-range-track]:h-1 [&::-moz-range-track]:rounded-full [&::-moz-range-track]:[background:var(--track)] ' +
  '[&::-moz-range-thumb]:box-border [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-2.5 [&::-moz-range-thumb]:rounded-[2px] [&::-moz-range-thumb]:border [&::-moz-range-thumb]:border-booth [&::-moz-range-thumb]:[background:linear-gradient(90deg,#d9d5cd_0_38%,#f5a623_38%_62%,#d9d5cd_62%)]';

function runAudio(result: void | Promise<unknown>): void {
  void Promise.resolve(result).catch((err) => {
    console.error('[VOXSTAGE] Audio command failed:', err);
  });
}

function patchFx(patch: Partial<VocalFxParams>): void {
  useAppStore.getState().setVocalFx(patch);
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
/*  Panel primitives                                                   */
/* ------------------------------------------------------------------ */

type LampTone = 'amber' | 'green' | 'red';

const LAMP_ON: Record<LampTone, string> = {
  amber: 'bg-amber-stage shadow-[0_0_6px_rgba(245,166,35,0.75)]',
  green: 'bg-pitch-lock shadow-[0_0_6px_rgba(52,211,153,0.75)]',
  red: 'bg-on-air shadow-[0_0_6px_rgba(229,72,77,0.75)]',
};

const Lamp = memo(function Lamp({
  on,
  tone = 'amber',
  pulse = false,
}: {
  on: boolean;
  tone?: LampTone;
  pulse?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full transition-colors duration-150 ${
        on ? LAMP_ON[tone] : 'bg-[#2e2e36] shadow-[inset_0_0_0_1px_#3a3a44]'
      } ${on && pulse ? 'motion-safe:animate-pulse' : ''}`}
    />
  );
});

const Readout = memo(function Readout({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex min-h-5 items-center rounded-[3px] border border-hairline bg-booth px-1.5 font-mono text-[11px] tabular-nums leading-none text-ink ${className}`}
    >
      {children}
    </span>
  );
});

const Module = memo(function Module({
  index,
  title,
  lit = false,
  right,
  flush = false,
  children,
}: {
  index: string;
  title: string;
  lit?: boolean;
  right?: ReactNode;
  flush?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="relative py-4" aria-label={title}>
      <span
        aria-hidden="true"
        className={`absolute inset-y-0 left-0 w-[2px] transition-colors duration-150 ${
          lit ? 'bg-amber-stage' : 'bg-transparent'
        }`}
      />
      <div className="mb-3.5 flex min-h-5 items-center justify-between gap-3 px-4">
        <div className="flex items-baseline gap-2.5">
          <span aria-hidden="true" className="font-mono text-[10px] tabular-nums text-ink-faint">
            {index}
          </span>
          <h3 className="font-display text-[11px] font-semibold uppercase tracking-[0.14em] text-ink">
            {title}
          </h3>
        </div>
        {right}
      </div>
      <div className={flush ? '' : 'px-4'}>{children}</div>
    </section>
  );
});

const ToggleSwitch = memo(function ToggleSwitch({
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
      className={`relative inline-flex h-[22px] w-10 shrink-0 items-center rounded-[4px] border transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40 ${
        checked ? 'border-amber-stage/60 bg-[#2b2418]' : 'border-hairline-strong bg-booth'
      }`}
    >
      <span
        aria-hidden="true"
        className={`absolute top-[3px] h-4 w-[18px] rounded-[2px] transition-[left,background-color] duration-150 ${
          checked
            ? 'left-[19px] bg-amber-stage shadow-[0_0_8px_rgba(245,166,35,0.45)]'
            : 'left-[3px] bg-[#4a4a55]'
        }`}
      />
    </button>
  );
});

const RangeControl = memo(function RangeControl({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
  leftHint,
  rightHint,
  bipolar = false,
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
  bipolar?: boolean;
}) {
  const id = useId();
  const span = max - min;
  const frac = span > 0 ? Math.min(1, Math.max(0, (value - min) / span)) : 0;
  const origin = bipolar ? 0.5 : 0;
  const lo = Math.min(origin, frac);
  const hi = Math.max(origin, frac);
  const at = (f: number) => `calc(${THUMB_PX / 2}px + (100% - ${THUMB_PX}px) * ${f})`;
  const a = bipolar ? at(lo) : '0px';
  const b = at(hi);
  const track = `linear-gradient(to right,#2e2e36 ${a},#f5a623 ${a},#f5a623 ${b},#2e2e36 ${b})`;
  const ticks = bipolar ? 8 : 10;

  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-[12px] text-ink">
          {label}
        </label>
        <Readout>{display}</Readout>
      </div>
      <div className="relative mt-1.5 pb-1.5">
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          style={{ '--track': track } as React.CSSProperties}
          className={SLIDER}
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-[5px] bottom-0 h-[3px] border-r border-[#4a4a55] bg-[linear-gradient(90deg,#4a4a55_1px,transparent_1px)]"
          style={{ backgroundSize: `${100 / ticks}% 100%` }}
        />
        {bipolar && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0 left-1/2 h-[6px] w-px bg-ink-muted"
          />
        )}
      </div>
      {(leftHint || rightHint) && (
        <div className="mt-1 flex justify-between gap-2 font-mono text-[10px] leading-none text-ink-muted">
          <span>{leftHint}</span>
          <span className="text-right">{rightHint}</span>
        </div>
      )}
    </div>
  );
});

const SelectField = memo(function SelectField({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[11px] text-ink-muted">{label}</span>
      <span className="relative block">
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-9 w-full cursor-pointer appearance-none rounded-[4px] border border-hairline-strong bg-booth pl-2.5 pr-8 text-[12px] text-ink transition-colors hover:border-ink-faint focus:border-amber-stage"
        >
          {children}
        </select>
        <ChevronDown
          aria-hidden="true"
          className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
        />
      </span>
    </label>
  );
});

const Segmented = memo(function Segmented({
  label,
  options,
}: {
  label: string;
  options: { key: string; text: string; active: boolean; title: string; onSelect: () => void }[];
}) {
  return (
    <div
      className="inline-flex shrink-0 overflow-hidden rounded-[4px] border border-hairline-strong bg-hairline-strong"
      role="group"
      aria-label={label}
    >
      {options.map((o, i) => (
        <button
          key={o.key}
          type="button"
          onClick={o.onSelect}
          aria-pressed={o.active}
          title={o.title}
          className={`h-7 px-3 font-mono text-[11px] tabular-nums transition-colors ${i > 0 ? 'ml-px' : ''} ${
            o.active
              ? 'bg-[#2b2418] text-amber-stage shadow-[inset_0_0_0_1px_#f5a623]'
              : 'bg-console-raised text-ink-muted hover:bg-console-hover hover:text-ink'
          }`}
        >
          {o.text}
        </button>
      ))}
    </div>
  );
});

const Notice = memo(function Notice({
  tone,
  children,
  action,
}: {
  tone: 'warn' | 'error' | 'info';
  children: ReactNode;
  action?: ReactNode;
}) {
  const bar =
    tone === 'error' ? 'border-on-air' : tone === 'warn' ? 'border-amber-stage' : 'border-hairline-strong';
  const bg = tone === 'error' ? 'bg-on-air/[0.07]' : tone === 'warn' ? 'bg-amber-stage/[0.07]' : 'bg-white/[0.02]';
  return (
    <div
      className={`flex items-start justify-between gap-2 border-l-2 ${bar} ${bg} py-2 pl-2.5 pr-2 text-[11.5px] leading-snug text-ink`}
    >
      <div className="flex min-w-0 items-start gap-2">{children}</div>
      {action}
    </div>
  );
});

const RackSection = memo(function RackSection({
  title,
  lit,
  defaultOpen = true,
  badge,
  children,
}: {
  title: string;
  lit: boolean;
  defaultOpen?: boolean;
  badge?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-t border-hairline">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex h-11 w-full items-center justify-between gap-3 px-4 text-left transition-colors hover:bg-console-raised/60"
      >
        <span className="flex items-center gap-2.5 text-[12.5px] font-medium text-ink">
          <Lamp on={lit} />
          {title}
          <span className="sr-only">{lit ? '(active)' : '(flat)'}</span>
        </span>
        <span className="flex items-center gap-2">
          {badge && (
            <span className="font-mono text-[10.5px] tabular-nums text-ink-muted">{badge}</span>
          )}
          <ChevronDown
            aria-hidden="true"
            className={`h-3.5 w-3.5 text-ink-muted transition-transform duration-150 ${
              open ? 'rotate-180' : ''
            }`}
          />
        </span>
      </button>
      {open && <div className="space-y-4 px-4 pb-4 pt-1">{children}</div>}
    </div>
  );
});

function SubUnit({
  label,
  lit,
  spaced = false,
  children,
}: {
  label: string;
  lit: boolean;
  spaced?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`space-y-3.5 ${spaced ? 'pt-2' : ''}`}>
      <div className="flex items-center gap-2 text-[11px] text-ink-muted">
        <Lamp on={lit} />
        <span className="uppercase tracking-[0.12em]">{label}</span>
        <span aria-hidden="true" className="h-px flex-1 bg-hairline" />
        <span className="font-mono text-[10px]">{lit ? 'ACTIVE' : 'OFF'}</span>
      </div>
      {children}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Live chromagram meter (60fps DOM-driven, zero React state/frame)   */
/* ------------------------------------------------------------------ */

const ChromagramMeter = memo(function ChromagramMeter({
  detectedKeyRoot,
  detectedScale,
}: {
  detectedKeyRoot: number | null;
  detectedScale: DetectedScaleId | null;
}) {
  const barsRef = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      for (let i = 0; i < 12; i++) {
        const bar = barsRef.current[i];
        if (!bar) continue;
        const raw = liveChromaBuffer[i] ?? 0;
        const value = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0;
        bar.style.height = `${Math.max(4, value * 100)}%`;
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  const inScale = useMemo(() => {
    if (detectedKeyRoot === null || detectedScale === null) return null;
    const intervals = SCALE_DEFINITIONS[detectedScale].intervals;
    return new Set(intervals.map((iv) => (((detectedKeyRoot + iv) % 12) + 12) % 12));
  }, [detectedKeyRoot, detectedScale]);

  return (
    <div className="rounded-[3px] border border-hairline bg-booth px-2 pb-1.5 pt-2">
      <div className="relative flex h-16 items-end gap-1" aria-hidden="true">
        {[25, 50, 75].map((pct) => (
          <span
            key={pct}
            className="pointer-events-none absolute inset-x-0 h-px bg-hairline"
            style={{ bottom: `${pct}%` }}
          />
        ))}
        {NOTE_NAMES.map((_, idx) => {
          const isRoot = detectedKeyRoot === idx;
          const isInKey = inScale ? inScale.has(idx) : false;
          return (
            <div key={idx} className="relative flex h-full flex-1 items-end">
              <div
                ref={(el) => {
                  barsRef.current[idx] = el;
                }}
                style={{ height: '4%' }}
                className={`w-full rounded-t-[2px] transition-colors duration-300 ${
                  isRoot ? 'bg-amber-stage' : isInKey ? 'bg-amber-stage/45' : 'bg-[#4a4a55]'
                }`}
              />
            </div>
          );
        })}
      </div>
      <div className="mt-1.5 flex gap-1">
        {NOTE_NAMES.map((note, idx) => {
          const isRoot = detectedKeyRoot === idx;
          return (
            <span
              key={note}
              className={`flex-1 text-center font-mono text-[9px] leading-none ${
                isRoot
                  ? 'font-bold text-amber-stage'
                  : inScale?.has(idx)
                    ? 'text-ink'
                    : 'text-[#85817a]'
              }`}
            >
              {note}
            </span>
          );
        })}
      </div>
    </div>
  );
});

/* ------------------------------------------------------------------ */
/*  Isolated memoized sections                                         */
/* ------------------------------------------------------------------ */

const MicMonitoringSection = memo(function MicMonitoringSection() {
  const {
    micStatus,
    micError,
    micMuted,
    monitorEnabled,
    headphoneWarningDismissed,
    inputDevices,
    outputDevices,
    selectedInputId,
    selectedOutputId,
    canSelectOutput,
  } = useAppStore(
    useShallow((s) => ({
      micStatus: s.micStatus,
      micError: s.micError,
      micMuted: s.micMuted,
      monitorEnabled: s.monitorEnabled,
      headphoneWarningDismissed: s.headphoneWarningDismissed,
      inputDevices: s.inputDevices,
      outputDevices: s.outputDevices,
      selectedInputId: s.selectedInputId,
      selectedOutputId: s.selectedOutputId,
      canSelectOutput: s.canSelectOutput,
    }))
  );

  const [pendingMonitorConfirm, setPendingMonitorConfirm] = useState(false);

  const micReady = micStatus === 'ready';
  const isConnecting = micStatus === 'connecting';

  const handleConnect = useCallback(() => {
    const id = useAppStore.getState().selectedInputId;
    runAudio(audioEngine.initMic(id || undefined));
  }, []);

  const handleDisconnect = useCallback(() => {
    setPendingMonitorConfirm(false);
    runAudio(audioEngine.stopMic());
  }, []);

  const handleMuteToggle = useCallback(() => {
    const store = useAppStore.getState();
    store.setMicMuted(!store.micMuted);
  }, []);

  const handleMonitorToggle = useCallback(() => {
    const store = useAppStore.getState();
    const next = !store.monitorEnabled;
    if (next) {
      store.setHeadphoneWarningDismissed(true);
    }
    setPendingMonitorConfirm(false);
    store.setMonitorEnabled(next);
  }, []);

  const handleConfirmHeadphones = useCallback(() => {
    const store = useAppStore.getState();
    store.setHeadphoneWarningDismissed(true);
    setPendingMonitorConfirm(false);
    store.setMonitorEnabled(true);
  }, []);

  const handleInputDeviceChange = useCallback((id: string) => {
    const store = useAppStore.getState();
    store.setSelectedInputId(id);
    if (store.micStatus === 'ready' || store.micStatus === 'connecting') {
      runAudio(audioEngine.setInputDevice(id));
    }
  }, []);

  const handleOutputDeviceChange = useCallback((id: string) => {
    useAppStore.getState().setSelectedOutputId(id);
    runAudio(audioEngine.setOutputDevice(id));
  }, []);

  const statusText = micReady
    ? micMuted
      ? 'Muted'
      : 'Live'
    : isConnecting
      ? 'Linking'
      : micStatus === 'error'
        ? 'Error'
        : 'Off';

  const latch = (on: boolean) =>
    `flex h-9 items-center gap-2 rounded-[4px] border px-2.5 text-[12px] font-medium transition-colors active:translate-y-px ${
      on
        ? 'border-amber-stage/60 bg-[#2b2418] text-ink hover:bg-[#33291a]'
        : 'border-hairline-strong bg-console-raised text-ink hover:bg-console-hover'
    }`;

  return (
    <Module
      index="01"
      title="Input"
      lit={micReady && !micMuted}
      right={
        <span
          className="flex items-center gap-2 font-mono text-[10.5px] text-ink-muted"
          role="status"
          aria-live="polite"
        >
          <Lamp
            on={micReady || isConnecting || micStatus === 'error'}
            tone={micReady ? (micMuted ? 'amber' : 'green') : micStatus === 'error' ? 'red' : 'amber'}
            pulse={isConnecting}
          />
          <span className="sr-only">Microphone</span>
          {statusText.toUpperCase()}
        </span>
      }
    >
      {!micReady ? (
        <div className="space-y-2.5">
          <button
            type="button"
            onClick={handleConnect}
            disabled={isConnecting}
            className={`${BTN_PRIMARY} w-full disabled:cursor-wait`}
          >
            {isConnecting ? (
              <>
                <LoaderCircle className="h-4 w-4 motion-safe:animate-spin" />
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
            <Notice tone="error">
              <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-on-air" />
              <span className="break-words">{micError}</span>
            </Notice>
          )}
          {micStatus !== 'error' && (
            <p className="text-[11px] leading-snug text-ink-muted">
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
            className={latch(micMuted)}
          >
            {micMuted ? (
              <MicOff className="h-3.5 w-3.5 text-amber-stage" />
            ) : (
              <Mic className="h-3.5 w-3.5 text-ink-muted" />
            )}
            <span className="flex-1 text-left">{micMuted ? 'Muted' : 'Mute Mic'}</span>
            <Lamp on={micMuted} />
          </button>

          <button
            type="button"
            onClick={handleMonitorToggle}
            aria-pressed={monitorEnabled}
            title="Hear your processed voice in headphones"
            className={latch(monitorEnabled)}
          >
            <Headphones
              className={`h-3.5 w-3.5 ${monitorEnabled ? 'text-amber-stage' : 'text-ink-muted'}`}
            />
            <span className="flex-1 text-left">Live Monitor</span>
            <Lamp on={monitorEnabled} />
          </button>

          <button
            type="button"
            onClick={handleDisconnect}
            className="col-span-2 flex h-8 items-center justify-center gap-1.5 rounded-[4px] border border-transparent text-[11.5px] text-ink-muted transition-colors hover:border-on-air/50 hover:bg-on-air/[0.08] hover:text-ink"
          >
            <Power className="h-3 w-3" />
            Disconnect Microphone
          </button>
        </div>
      )}

      {/* Headphone safety confirmation */}
      {pendingMonitorConfirm && !monitorEnabled && !headphoneWarningDismissed && (
        <div className="mt-3 space-y-2.5 border-l-2 border-amber-stage bg-amber-stage/[0.07] p-2.5">
          <div className="flex items-start justify-between gap-2">
            <p className="flex items-start gap-2 text-[12px] font-medium leading-snug text-ink">
              <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-stage" />
              Use wired headphones to prevent speaker feedback!
            </p>
            <button
              type="button"
              onClick={() => setPendingMonitorConfirm(false)}
              aria-label="Cancel live monitor"
              className="rounded-[3px] p-0.5 text-ink-muted transition-colors hover:bg-white/5 hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <button
            type="button"
            onClick={handleConfirmHeadphones}
            className={`${BTN_PRIMARY} h-8! w-full`}
          >
            <Headphones className="h-3.5 w-3.5" />I have headphones
          </button>
        </div>
      )}
      {micReady && !monitorEnabled && !pendingMonitorConfirm && (
        <div className="mt-3">
          <Notice
            tone="info"
            action={
              <button
                type="button"
                onClick={handleMonitorToggle}
                className="h-6 shrink-0 rounded-[3px] border border-hairline-strong bg-console-raised px-2 text-[11px] font-medium text-ink transition-colors hover:bg-console-hover"
              >
                Hear Me
              </button>
            }
          >
            <Headphones className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-muted" />
            <span className="text-ink-muted">Monitor off — you won’t hear your voice or FX.</span>
          </Notice>
        </div>
      )}
      {monitorEnabled && (
        <p className="mt-3 flex items-center gap-2 text-[11px] leading-snug text-ink-muted">
          <Lamp on />
          Monitor on — use wired headphones to avoid speaker feedback.
        </p>
      )}

      {/* Devices */}
      <div className="mt-4 grid gap-3 border-t border-hairline pt-4">
        <SelectField label="Input device" value={selectedInputId} onChange={handleInputDeviceChange}>
          <option value="">System default microphone</option>
          {inputDevices.map((d) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || 'Microphone'}
            </option>
          ))}
        </SelectField>

        {canSelectOutput && (
          <SelectField
            label="Output device"
            value={selectedOutputId}
            onChange={handleOutputDeviceChange}
          >
            <option value="">System default output</option>
            {outputDevices.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || 'Output device'}
              </option>
            ))}
          </SelectField>
        )}
      </div>
    </Module>
  );
});

const AutoDetectKeySection = memo(function AutoDetectKeySection({
  vocalKeyRoot,
  vocalScale,
}: {
  vocalKeyRoot: number;
  vocalScale: ScaleId;
}) {
  const {
    status,
    error,
    autoApply,
    detectedKeyRoot,
    detectedScale,
    confidence,
    candidates,
    isStable,
    hasSignal,
  } = useAppStore(
    useShallow((s) => ({
      status: s.keyDetection.status,
      error: s.keyDetection.error,
      autoApply: s.keyDetection.autoApply,
      detectedKeyRoot: s.keyDetection.detectedKeyRoot,
      detectedScale: s.keyDetection.detectedScale,
      confidence: s.keyDetection.confidence,
      candidates: s.keyDetection.candidates,
      isStable: s.keyDetection.isStable,
      hasSignal: s.keyDetection.hasSignal,
    }))
  );

  const tabAudioSupported = useMemo(() => tabKeyDetector.isSupported(), []);

  const handleAutoApplyChange = useCallback((next: boolean) => {
    useAppStore.getState().setKeyDetectionAutoApply(next);
  }, []);

  return (
    <div className="mt-4 border-t border-hairline pt-4">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-[12px] font-medium text-ink">
          <Radio className="h-3.5 w-3.5 text-ink-muted" />
          Auto-detect key
          <span className="rounded-[3px] border border-hairline-strong px-1.5 py-0.5 font-mono text-[9.5px] leading-none text-ink-muted">
            Tab audio
          </span>
        </span>
        {status === 'listening' && (
          <span
            className="flex items-center gap-1.5 font-mono text-[10.5px] text-ink-muted"
            role="status"
          >
            <Lamp on pulse />
            LIVE
          </span>
        )}
      </div>

      {!tabAudioSupported || status === 'unsupported' ? (
        <div className="mt-3">
          <Notice tone="info">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-muted" />
            <span className="text-ink-muted">
              Live tab-audio key detection requires a Chromium browser (Chrome, Edge, Brave, Opera)
              over HTTPS or localhost.
            </span>
          </Notice>
        </div>
      ) : (
        <>
          <div className="mt-3 flex items-center gap-2">
            {status === 'requesting' ? (
              <button type="button" disabled className={`${BTN_SECONDARY} min-w-0 flex-1 disabled:cursor-wait`}>
                <LoaderCircle className="h-3.5 w-3.5 motion-safe:animate-spin" />
                Select Tab…
              </button>
            ) : status === 'listening' ? (
              <button
                type="button"
                onClick={() => tabKeyDetector.stop()}
                className={`${BTN_ENGAGED} min-w-0 flex-1`}
              >
                <Lamp on pulse />
                Stop Listening
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  void tabKeyDetector.start().catch((err) => {
                    console.error('[VOXSTAGE] Failed to start tab key detector:', err);
                  });
                }}
                className={`${BTN_SECONDARY} min-w-0 flex-1`}
              >
                <Radio className="h-3.5 w-3.5 text-amber-stage" />
                Auto-Detect Key
              </button>
            )}

            {(status === 'listening' || detectedKeyRoot !== null) && (
              <button
                type="button"
                onClick={() => {
                  tabKeyDetector.reset();
                  useAppStore.getState().resetKeyDetectionReading();
                }}
                title="Reset chromagram & detected key"
                className={`${BTN_SECONDARY} shrink-0 px-2.5! text-[11.5px]`}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset
              </button>
            )}
          </div>

          {/* Auto-Apply toggle */}
          <div className="mt-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[12px] text-ink">Auto-Apply</p>
              <p className="mt-0.5 text-[11px] leading-snug text-ink-muted">
                Auto-apply when locked
              </p>
            </div>
            <ToggleSwitch
              checked={autoApply}
              onChange={handleAutoApplyChange}
              label="Auto-apply detected key when locked"
            />
          </div>

          {status === 'error' && error && (
            <div className="mt-3">
              <Notice tone="error">
                <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-on-air" />
                <span className="break-words">{error}</span>
              </Notice>
            </div>
          )}

          {status === 'listening' && (
            <div className="mt-3">
              <ChromagramMeter detectedKeyRoot={detectedKeyRoot} detectedScale={detectedScale} />
            </div>
          )}

          {(status === 'listening' || detectedKeyRoot !== null) && (
            <div className="mt-3 space-y-3">
              {status === 'listening' && detectedKeyRoot === null && (
                <p
                  className="flex items-center gap-2 text-[11.5px] text-ink-muted"
                  role="status"
                  aria-live="polite"
                >
                  <Lamp on pulse />
                  {hasSignal ? 'Analyzing harmony…' : 'Play audio in the shared tab…'}
                </p>
              )}

              {detectedKeyRoot !== null && detectedScale !== null && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2" role="status" aria-live="polite">
                    <div className="flex min-w-0 items-baseline gap-2">
                      <span className="truncate font-mono text-[15px] font-semibold text-ink">
                        {formatKeyScale(detectedKeyRoot, detectedScale)}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-muted">
                        {Math.round(confidence * 100)}%
                      </span>
                    </div>
                    <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10.5px] text-ink-muted">
                      <Lamp on tone={isStable ? 'green' : 'amber'} pulse={!isStable} />
                      {isStable ? 'LOCKED' : 'LISTENING'}
                    </span>
                  </div>

                  {(() => {
                    const applied = vocalKeyRoot === detectedKeyRoot && vocalScale === detectedScale;
                    return (
                      <button
                        type="button"
                        onClick={() =>
                          useAppStore.getState().setKeyScale(detectedKeyRoot, detectedScale)
                        }
                        className={`${applied ? BTN_APPLIED : BTN_SECONDARY} h-8! w-full`}
                      >
                        {applied ? (
                          <>
                            <Check className="h-3.5 w-3.5" />
                            Applied
                          </>
                        ) : (
                          'Apply Key'
                        )}
                      </button>
                    );
                  })()}

                  {candidates.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-ink-muted">Other</span>
                      {candidates.slice(1, 3).map((candidate) => (
                        <button
                          key={`${candidate.keyRoot}-${candidate.scale}`}
                          type="button"
                          onClick={() =>
                            useAppStore.getState().setKeyScale(candidate.keyRoot, candidate.scale)
                          }
                          title={`Apply ${formatKeyScale(candidate.keyRoot, candidate.scale)}`}
                          className="rounded-[3px] border border-hairline-strong bg-console-raised px-2 py-1 font-mono text-[10.5px] tabular-nums leading-none text-ink transition-colors hover:bg-console-hover"
                        >
                          {formatKeyScale(candidate.keyRoot, candidate.scale)}{' '}
                          {Math.round(candidate.confidence * 100)}%
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
});

const KeyScaleSection = memo(function KeyScaleSection() {
  const { keyRoot, scale } = useAppStore(
    useShallow((s) => ({
      keyRoot: s.vocalFx.keyRoot,
      scale: s.vocalFx.scale,
    }))
  );

  const scaleNotes = useMemo(() => {
    const scaleIntervals = SCALE_DEFINITIONS[scale].intervals;
    return scaleIntervals
      .map((iv) => NOTE_NAMES[(((keyRoot + iv) % 12) + 12) % 12])
      .join(' · ');
  }, [keyRoot, scale]);

  return (
    <Module
      index="02"
      title="Key & Scale"
      right={<Readout className="text-[12px] font-medium">{formatKeyScale(keyRoot, scale)}</Readout>}
    >
      <div
        className="grid grid-cols-6 gap-px overflow-hidden rounded-[4px] border border-hairline-strong bg-hairline-strong"
        role="group"
        aria-label="Key root note"
      >
        {NOTE_NAMES.map((note, idx) => {
          const active = keyRoot === idx;
          return (
            <button
              key={note}
              type="button"
              onClick={() => useAppStore.getState().setKeyScale(idx, scale)}
              aria-pressed={active}
              className={`h-9 font-mono text-[12px] transition-colors ${
                active
                  ? 'bg-[#2b2418] font-semibold text-amber-stage shadow-[inset_0_0_0_1px_#f5a623]'
                  : 'bg-console-raised text-ink hover:bg-console-hover'
              }`}
            >
              {note}
            </button>
          );
        })}
      </div>

      <div className="mt-3">
        <SelectField
          label="Scale"
          value={scale}
          onChange={(v) => useAppStore.getState().setKeyScale(keyRoot, v as ScaleId)}
        >
          {SCALE_ORDER.map((id) => (
            <option key={id} value={id}>
              {SCALE_DEFINITIONS[id].label}
            </option>
          ))}
        </SelectField>
      </div>

      <div className="mt-3 flex items-baseline justify-between gap-3">
        <span className="shrink-0 text-[11px] text-ink-muted">In scale</span>
        <span className="font-mono text-[11px] tracking-wide text-ink">{scaleNotes}</span>
      </div>

      <AutoDetectKeySection vocalKeyRoot={keyRoot} vocalScale={scale} />
    </Module>
  );
});

const PresetsSection = memo(function PresetsSection() {
  const activePreset = useAppStore((s) => s.activePreset);

  const handlePresetClick = useCallback((id: BuiltInVocalPresetId) => {
    const preset = VOCAL_PRESETS[id];
    if (!preset) return;
    useAppStore.getState().applyPresetState(id, { ...preset.params });
  }, []);

  const activePresetMeta =
    activePreset === 'custom'
      ? null
      : (VOCAL_PRESET_LIST.find((p) => p.id === activePreset) ?? null);

  const activePresetName = activePresetMeta?.name ?? PRESET_NAMES[activePreset] ?? activePreset;

  const activePresetDescription =
    activePreset === 'custom'
      ? 'Custom vocal chain — tweak any control below.'
      : (activePresetMeta?.tagline ?? 'Preset loaded. Fine-tune any control below to make it yours.');

  const slots = VOCAL_PRESET_LIST.length;
  const hasFillerSlot = slots % 2 === 1;

  return (
    <Module
      index="03"
      title="Preset Bank"
      right={
        <span role="status" aria-live="polite">
          <Readout className={activePreset === 'custom' ? 'text-ink-muted' : 'text-amber-stage'}>
            {activePresetName}
          </Readout>
        </span>
      }
    >
      <div
        className="grid grid-cols-2 gap-px overflow-hidden rounded-[4px] border border-hairline-strong bg-hairline-strong"
        role="group"
        aria-label="Vocal FX presets"
      >
        {VOCAL_PRESET_LIST.map((preset, i) => {
          const active = activePreset === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => handlePresetClick(preset.id)}
              aria-pressed={active}
              title={`${preset.name} · ${preset.tagline}`}
              className={`flex h-9 items-center gap-2.5 px-2.5 text-left text-[12px] transition-colors ${
                active
                  ? 'bg-[#2b2418] text-ink shadow-[inset_0_0_0_1px_#f5a623]'
                  : 'bg-console-raised text-ink hover:bg-console-hover'
              }`}
            >
              <span
                aria-hidden="true"
                className={`font-mono text-[10px] tabular-nums ${active ? 'text-amber-stage' : 'text-ink-muted'}`}
              >
                {String(i + 1).padStart(2, '0')}
              </span>
              <span className="min-w-0 flex-1">{preset.name}</span>
              <Lamp on={active} />
            </button>
          );
        })}
        {hasFillerSlot && (
          <div
            aria-hidden="true"
            className={`flex h-9 items-center gap-2.5 px-2.5 text-[12px] ${
              activePreset === 'custom' ? 'bg-[#2b2418] text-ink' : 'bg-console text-ink-muted'
            }`}
          >
            <span className="font-mono text-[10px]">{String(slots + 1).padStart(2, '0')}</span>
            <span className="flex-1 italic">Custom</span>
            <Lamp on={activePreset === 'custom'} />
          </div>
        )}
      </div>

      <p className="mt-3 text-[11.5px] leading-snug text-ink-muted">{activePresetDescription}</p>
    </Module>
  );
});

const AutotuneSection = memo(function AutotuneSection() {
  const { autotuneEnabled, retuneSpeedMs, correctionStrength, humanize, lowLatencyWindow } =
    useAppStore(
      useShallow((s) => ({
        autotuneEnabled: s.vocalFx.autotuneEnabled,
        retuneSpeedMs: s.vocalFx.retuneSpeedMs,
        correctionStrength: s.vocalFx.correctionStrength,
        humanize: s.vocalFx.humanize,
        lowLatencyWindow: s.vocalFx.lowLatencyWindow,
      }))
    );

  const handleToggle = useCallback((next: boolean) => patchFx({ autotuneEnabled: next }), []);
  const handleRetune = useCallback((v: number) => patchFx({ retuneSpeedMs: v }), []);
  const handleStrength = useCallback((v: number) => patchFx({ correctionStrength: v / 100 }), []);
  const handleHumanize = useCallback((v: number) => patchFx({ humanize: v / 100 }), []);

  const retuneDescriptor =
    retuneSpeedMs <= 25
      ? 'Hard Snap'
      : retuneSpeedMs <= 90
        ? 'Balanced'
        : retuneSpeedMs <= 170
          ? 'Smooth'
          : 'Natural';

  return (
    <Module
      index="04"
      title="Autotune"
      lit={autotuneEnabled}
      right={
        <ToggleSwitch checked={autotuneEnabled} onChange={handleToggle} label="Master Autotune" />
      }
    >
      <p className="-mt-1 mb-4 flex items-center gap-2 text-[11.5px] text-ink-muted" aria-live="polite">
        <Lamp on={autotuneEnabled} />
        {autotuneEnabled ? 'Locked to selected key and scale' : 'Bypassed, dry vocal signal'}
      </p>

      <div
        className={`space-y-4 transition-opacity duration-200 ${
          autotuneEnabled ? 'opacity-100' : 'opacity-50'
        }`}
      >
        <RangeControl
          label="Retune Speed"
          value={retuneSpeedMs}
          min={0}
          max={250}
          step={1}
          display={`${Math.round(retuneSpeedMs)} ms · ${retuneDescriptor}`}
          onChange={handleRetune}
          leftHint="0 ms · Hard Snap"
          rightHint="250 ms · Natural"
        />
        <RangeControl
          label="Correction Strength"
          value={Math.round(correctionStrength * 100)}
          min={0}
          max={100}
          step={1}
          display={`${Math.round(correctionStrength * 100)}%`}
          onChange={handleStrength}
          leftHint="0% · Subtle"
          rightHint="100% · Full lock"
        />
        <RangeControl
          label="Humanize"
          value={Math.round(humanize * 100)}
          min={0}
          max={100}
          step={1}
          display={`${Math.round(humanize * 100)}%`}
          onChange={handleHumanize}
          leftHint="0% · Robotic"
          rightHint="100% · Loose vibrato"
        />

        {/* Low-Latency Window */}
        <div className="flex items-center justify-between gap-3 border-t border-hairline pt-4">
          <div className="min-w-0">
            <p className="text-[12px] text-ink">Low-Latency Window</p>
            <p className="mt-0.5 text-[11px] leading-snug text-ink-muted">
              1024 samples (tighter) vs 1536 samples (steadier low notes)
            </p>
          </div>
          <Segmented
            label="Analysis window size"
            options={[
              {
                key: '1024',
                text: '1024',
                active: lowLatencyWindow,
                title: '1024-sample window — lowest latency',
                onSelect: () => patchFx({ lowLatencyWindow: true }),
              },
              {
                key: '1536',
                text: '1536',
                active: !lowLatencyWindow,
                title: '1536-sample window — more stable detection',
                onSelect: () => patchFx({ lowLatencyWindow: false }),
              },
            ]}
          />
        </div>
      </div>
    </Module>
  );
});

const ReverbDelayRack = memo(function ReverbDelayRack() {
  const { reverbWet, reverbDecaySec, delayWet, delayTimeMs } = useAppStore(
    useShallow((s) => ({
      reverbWet: s.vocalFx.reverbWet,
      reverbDecaySec: s.vocalFx.reverbDecaySec,
      delayWet: s.vocalFx.delayWet,
      delayTimeMs: s.vocalFx.delayTimeMs,
    }))
  );

  const handleReverbWet = useCallback((v: number) => patchFx({ reverbWet: v / 100 }), []);
  const handleReverbDecay = useCallback((v: number) => patchFx({ reverbDecaySec: v }), []);
  const handleDelayWet = useCallback((v: number) => patchFx({ delayWet: v / 100 }), []);
  const handleDelayTime = useCallback((v: number) => patchFx({ delayTimeMs: v }), []);

  return (
    <RackSection
      title="Reverb & Delay"
      lit={reverbWet > 0 || delayWet > 0}
      badge={`${Math.round(reverbWet * 100)}% / ${Math.round(delayWet * 100)}%`}
    >
      <SubUnit label="Plate reverb" lit={reverbWet > 0}>
        <RangeControl
          label="Plate Reverb Mix"
          value={Math.round(reverbWet * 100)}
          min={0}
          max={100}
          step={1}
          display={`${Math.round(reverbWet * 100)}%`}
          onChange={handleReverbWet}
          leftHint="0% · Dry"
          rightHint="100% · Wet"
        />
        <RangeControl
          label="Plate Reverb Decay"
          value={reverbDecaySec}
          min={0.3}
          max={6.0}
          step={0.05}
          display={`${reverbDecaySec.toFixed(2)} s`}
          onChange={handleReverbDecay}
          leftHint="0.30 s · Tight plate"
          rightHint="6.00 s · Infinite wash"
        />
      </SubUnit>
      <SubUnit label="Slapback delay" lit={delayWet > 0} spaced>
        <RangeControl
          label="Slapback Delay Mix"
          value={Math.round(delayWet * 100)}
          min={0}
          max={100}
          step={1}
          display={`${Math.round(delayWet * 100)}%`}
          onChange={handleDelayWet}
          leftHint="0% · Dry"
          rightHint="100% · Wet"
        />
        <RangeControl
          label="Slapback Delay Time"
          value={delayTimeMs}
          min={50}
          max={350}
          step={5}
          display={`${Math.round(delayTimeMs)} ms`}
          onChange={handleDelayTime}
          leftHint="50 ms · Slap"
          rightHint="350 ms · Echo"
        />
      </SubUnit>
    </RackSection>
  );
});

const EqRack = memo(function EqRack() {
  const { eqLowDb, eqMidDb, eqHighDb } = useAppStore(
    useShallow((s) => ({
      eqLowDb: s.vocalFx.eqLowDb,
      eqMidDb: s.vocalFx.eqMidDb,
      eqHighDb: s.vocalFx.eqHighDb,
    }))
  );

  const handleLow = useCallback((v: number) => patchFx({ eqLowDb: v }), []);
  const handleMid = useCallback((v: number) => patchFx({ eqMidDb: v }), []);
  const handleHigh = useCallback((v: number) => patchFx({ eqHighDb: v }), []);

  return (
    <RackSection
      title="3-Band EQ"
      lit={eqLowDb !== 0 || eqMidDb !== 0 || eqHighDb !== 0}
      badge={`${signed(eqLowDb)} / ${signed(eqMidDb)} / ${signed(eqHighDb)} dB`}
    >
      <RangeControl
        label="Low · 180 Hz shelf"
        value={eqLowDb}
        min={-12}
        max={12}
        step={0.5}
        display={formatDb(eqLowDb)}
        onChange={handleLow}
        leftHint="−12 dB · Thin"
        rightHint="+12 dB · Warmth"
        bipolar
      />
      <RangeControl
        label="Mid · 2.5 kHz presence"
        value={eqMidDb}
        min={-12}
        max={12}
        step={0.5}
        display={formatDb(eqMidDb)}
        onChange={handleMid}
        leftHint="−12 dB · Scoop"
        rightHint="+12 dB · Forward"
        bipolar
      />
      <RangeControl
        label="High · 8 kHz shelf"
        value={eqHighDb}
        min={-12}
        max={12}
        step={0.5}
        display={formatDb(eqHighDb)}
        onChange={handleHigh}
        leftHint="−12 dB · Dark"
        rightHint="+12 dB · Air"
        bipolar
      />
    </RackSection>
  );
});

const CompressorRack = memo(function CompressorRack() {
  const { compThresholdDb, compRatio } = useAppStore(
    useShallow((s) => ({
      compThresholdDb: s.vocalFx.compThresholdDb,
      compRatio: s.vocalFx.compRatio,
    }))
  );

  const handleThreshold = useCallback((v: number) => patchFx({ compThresholdDb: v }), []);
  const handleRatio = useCallback((v: number) => patchFx({ compRatio: v }), []);

  return (
    <RackSection
      title="Compressor"
      lit={compThresholdDb < 0 && compRatio > 1}
      badge={`${Math.round(compThresholdDb)} dB · ${compRatio.toFixed(1)}:1`}
      defaultOpen={false}
    >
      <RangeControl
        label="Threshold"
        value={compThresholdDb}
        min={-40}
        max={0}
        step={1}
        display={formatDb(compThresholdDb)}
        onChange={handleThreshold}
        leftHint="−40 dB · Heavy squash"
        rightHint="0 dB · Off"
      />
      <RangeControl
        label="Ratio"
        value={compRatio}
        min={1}
        max={12}
        step={0.5}
        display={`${compRatio.toFixed(1)} : 1`}
        onChange={handleRatio}
        leftHint="1:1 · Clean"
        rightHint="12:1 · Brick wall"
      />
    </RackSection>
  );
});

const NoiseGateRack = memo(function NoiseGateRack() {
  const { gateOpenDb, gateCloseDb, inputGainDb } = useAppStore(
    useShallow((s) => ({
      gateOpenDb: s.vocalFx.gateOpenDb,
      gateCloseDb: s.vocalFx.gateCloseDb,
      inputGainDb: s.vocalFx.inputGainDb,
    }))
  );

  const handleGate = useCallback(
    (v: number) =>
      patchFx({
        gateOpenDb: v,
        gateCloseDb: Math.max(-70, Math.min(-25, v - 10)),
      }),
    []
  );
  const handleInputGain = useCallback((v: number) => patchFx({ inputGainDb: v }), []);

  return (
    <RackSection
      title="Noise Gate & Input"
      lit={gateOpenDb > -60}
      badge={`${Math.round(gateOpenDb)} dB · ${formatDb(inputGainDb)}`}
      defaultOpen={false}
    >
      <RangeControl
        label="Gate Threshold"
        value={gateOpenDb}
        min={-60}
        max={-20}
        step={1}
        display={`${Math.round(gateOpenDb)} dB`}
        onChange={handleGate}
        leftHint="−60 dB · Always open"
        rightHint="−20 dB · Reject room noise"
      />
      <p className="-mt-2 font-mono text-[10.5px] leading-relaxed text-ink-muted">
        Opens above {formatDb(Math.round(gateOpenDb))} · closes {formatDb(Math.round(gateCloseDb))}
      </p>
      <RangeControl
        label="Input Gain"
        value={inputGainDb}
        min={-12}
        max={18}
        step={0.5}
        display={formatDb(inputGainDb)}
        onChange={handleInputGain}
        leftHint="−12 dB"
        rightHint="+18 dB"
      />
    </RackSection>
  );
});

const EffectsRackSection = memo(function EffectsRackSection() {
  return (
    <Module
      index="05"
      title="Effects Rack"
      flush
      right={<span className="font-mono text-[10.5px] text-ink-muted">SIGNAL CHAIN</span>}
    >
      <div className="border-b border-hairline">
        <ReverbDelayRack />
        <EqRack />
        <CompressorRack />
        <NoiseGateRack />
      </div>
    </Module>
  );
});

/* ------------------------------------------------------------------ */
/*  Main panel                                                         */
/* ------------------------------------------------------------------ */

export const VocalStudioPanel = memo(function VocalStudioPanel() {
  return (
    <div className="flex flex-col divide-y divide-hairline">
      <MicMonitoringSection />
      <KeyScaleSection />
      <PresetsSection />
      <AutotuneSection />
      <EffectsRackSection />
    </div>
  );
});

export default VocalStudioPanel;

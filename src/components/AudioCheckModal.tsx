import { useEffect, useRef, type ReactNode, type SelectHTMLAttributes } from 'react';
import {
  Check,
  ChevronDown,
  CircleAlert,
  Headphones,
  LoaderCircle,
  Mic,
  TriangleAlert,
  X,
} from 'lucide-react';
import { audioEngine } from '../audio/AudioEngine';
import { telemetryBuffer } from '../audio/telemetry';
import { midiToNoteName } from '../music/scales';
import { useAppStore } from '../store/useAppStore';

const METER_MIN_DB = -60;
const METER_TICKS = [-60, -48, -36, -24, -12, -6, 0];
// Segmented LED look: green to -18 dB, amber to -6 dB, red above.
const METER_SEGMENTS =
  'linear-gradient(90deg,#34d399 0%,#34d399 70%,#f5a623 70%,#f5a623 90%,#e5484d 90%,#e5484d 100%)';
const METER_MASK = 'repeating-linear-gradient(90deg,#000 0 5px,transparent 5px 7px)';

const LAMP_ON_GREEN = '#34d399';
const LAMP_OFF = '#383842';

function formatSampleRate(sr: number | null): string {
  if (!sr || !Number.isFinite(sr)) return '—';
  return `${(sr / 1000).toFixed(1)} kHz`;
}

function formatDb(db: number): string {
  return db <= -89 ? '−∞' : `${db.toFixed(1).replace('-', '−')}`;
}

const selectClass =
  'h-10 w-full appearance-none rounded-md border border-hairline-strong bg-booth pl-3 pr-9 text-sm text-ink outline-none transition-colors hover:border-ink-muted focus-visible:border-amber-stage disabled:cursor-not-allowed disabled:text-ink-faint disabled:hover:border-hairline-strong';

const secondaryBtn =
  'inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-hairline-strong px-3 text-xs font-medium text-ink transition-colors hover:border-ink-muted hover:bg-console-hover active:bg-console-raised disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-hairline-strong disabled:hover:bg-transparent';

const primaryBtn =
  'inline-flex h-10 items-center justify-center gap-2 rounded-md bg-amber-stage px-4 text-sm font-semibold text-booth transition-colors hover:bg-[#ffb73d] active:bg-[#dc9420] disabled:cursor-wait disabled:opacity-70';

function Lamp({ on, color = 'green' }: { on: boolean; color?: 'green' | 'amber' | 'red' }) {
  const lit = {
    green: 'bg-pitch-lock shadow-[0_0_6px_rgba(52,211,153,0.7)]',
    amber: 'bg-amber-stage shadow-[0_0_6px_rgba(245,166,35,0.7)]',
    red: 'bg-on-air shadow-[0_0_6px_rgba(229,72,77,0.7)]',
  }[color];
  return (
    <span
      aria-hidden="true"
      className={`inline-block h-2 w-2 shrink-0 rounded-full ${on ? lit : 'bg-hairline-strong'}`}
    />
  );
}

function StepMark({ n, done }: { n: number; done: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border font-mono text-[11px] tabular-nums transition-colors ${
        done
          ? 'border-pitch-lock/50 bg-pitch-lock/10 text-pitch-lock'
          : 'border-hairline-strong text-ink-muted'
      }`}
    >
      {done ? <Check className="h-3.5 w-3.5" strokeWidth={2.5} /> : n}
    </span>
  );
}

function Step({
  n,
  done,
  title,
  aside,
  children,
}: {
  n: number;
  done: boolean;
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  const id = `audio-check-step-${n}`;
  return (
    <section aria-labelledby={id} className="grid grid-cols-[24px_1fr] gap-x-4 px-6 py-4">
      <StepMark n={n} done={done} />
      <div className="min-w-0">
        <div className="mb-3 flex min-h-6 items-center justify-between gap-3">
          <h3 id={id} className="font-display text-sm font-semibold text-ink">
            {title}
          </h3>
          {aside}
        </div>
        {children}
      </div>
    </section>
  );
}

function SelectField({
  label,
  children,
  ...rest
}: {
  label: string;
  children: ReactNode;
} & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <label className="relative block min-w-0 flex-1">
      <span className="sr-only">{label}</span>
      <select {...rest} aria-label={label} className={selectClass}>
        {children}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
      />
    </label>
  );
}

export function AudioCheckModal() {
  const open = useAppStore((s) => s.audioCheckOpen);
  const setOpen = useAppStore((s) => s.setAudioCheckOpen);

  const micStatus = useAppStore((s) => s.micStatus);
  const micError = useAppStore((s) => s.micError);
  const micMuted = useAppStore((s) => s.micMuted);
  const setMicMuted = useAppStore((s) => s.setMicMuted);
  const monitorEnabled = useAppStore((s) => s.monitorEnabled);
  const setMonitorEnabled = useAppStore((s) => s.setMonitorEnabled);
  const headphoneWarningDismissed = useAppStore((s) => s.headphoneWarningDismissed);
  const setHeadphoneWarningDismissed = useAppStore((s) => s.setHeadphoneWarningDismissed);

  const estimatedLatencyMs = useAppStore((s) => s.estimatedLatencyMs);
  const sampleRate = useAppStore((s) => s.sampleRate);
  const aecWarning = useAppStore((s) => s.aecWarning);
  const canSelectOutput = useAppStore((s) => s.canSelectOutput);
  const inputDevices = useAppStore((s) => s.inputDevices);
  const outputDevices = useAppStore((s) => s.outputDevices);
  const selectedInputId = useAppStore((s) => s.selectedInputId);
  const selectedOutputId = useAppStore((s) => s.selectedOutputId);
  const setSelectedInputId = useAppStore((s) => s.setSelectedInputId);
  const setSelectedOutputId = useAppStore((s) => s.setSelectedOutputId);

  const levelClipRef = useRef<HTMLDivElement | null>(null);
  const levelPeakRef = useRef<HTMLDivElement | null>(null);
  const dbTextRef = useRef<HTMLSpanElement | null>(null);
  const peakTextRef = useRef<HTMLSpanElement | null>(null);
  const noteTextRef = useRef<HTMLSpanElement | null>(null);
  const hzTextRef = useRef<HTMLSpanElement | null>(null);
  const centsTextRef = useRef<HTMLSpanElement | null>(null);
  const hintTextRef = useRef<HTMLParagraphElement | null>(null);
  const gateDotRef = useRef<HTMLSpanElement | null>(null);
  const gateTextRef = useRef<HTMLSpanElement | null>(null);

  const micReady = micStatus === 'ready';
  const micReadyRef = useRef(micReady);
  micReadyRef.current = micReady;

  // rAF-driven meter + live note readout (zero React re-renders while open)
  useEffect(() => {
    if (!open) return;
    let raf = 0;
    let smooth = 0;
    let peak = 0;
    let peakHoldUntil = 0;

    const tick = (now: number) => {
      const latest = telemetryBuffer.latest;
      const rms = Math.max(0, latest.rms);
      const db = rms > 0.00001 ? 20 * Math.log10(rms) : -90;
      // Map -60 dBFS .. 0 dBFS to 0 .. 100 %
      const pct = Math.max(0, Math.min(100, ((db - METER_MIN_DB) / -METER_MIN_DB) * 100));
      smooth = pct > smooth ? pct : smooth * 0.88 + pct * 0.12;

      if (pct >= peak) {
        peak = pct;
        peakHoldUntil = now + 700;
      } else if (now > peakHoldUntil) {
        peak = Math.max(smooth, peak - 0.35);
      }

      if (levelClipRef.current) {
        levelClipRef.current.style.clipPath = `inset(0 ${(100 - smooth).toFixed(1)}% 0 0)`;
      }
      if (levelPeakRef.current) {
        levelPeakRef.current.style.left = `${Math.max(0, Math.min(99.5, peak)).toFixed(1)}%`;
        levelPeakRef.current.style.opacity = peak > 0.5 ? '1' : '0';
      }
      if (dbTextRef.current) {
        dbTextRef.current.textContent = formatDb(db);
      }
      if (peakTextRef.current) {
        peakTextRef.current.textContent =
          peak > 0.5 ? formatDb((peak / 100) * -METER_MIN_DB + METER_MIN_DB) : '−∞';
      }

      const hasPitch = latest.voiced && latest.detectedHz > 0;
      if (noteTextRef.current) {
        noteTextRef.current.textContent = hasPitch ? midiToNoteName(latest.detectedMidi) : '––';
        noteTextRef.current.style.color = hasPitch ? '#f2efe9' : '#383842';
      }
      if (hzTextRef.current) {
        hzTextRef.current.textContent = hasPitch ? `${Math.round(latest.detectedHz)} Hz` : '––– Hz';
      }
      if (centsTextRef.current) {
        if (hasPitch) {
          const cents = Math.round(latest.centsError);
          centsTextRef.current.textContent = `${cents > 0 ? '+' : cents < 0 ? '−' : '±'}${Math.abs(cents)}¢`;
        } else {
          centsTextRef.current.textContent = '±0¢';
        }
      }
      if (hintTextRef.current) {
        hintTextRef.current.textContent = hasPitch
          ? 'Pitch locked'
          : micReadyRef.current
            ? 'Sing a sustained “ahh”'
            : 'Waiting for input';
      }
      if (gateDotRef.current && gateTextRef.current) {
        const openGate = latest.gateOpen || latest.voiced;
        gateDotRef.current.style.backgroundColor = openGate ? LAMP_ON_GREEN : LAMP_OFF;
        gateDotRef.current.style.boxShadow = openGate ? '0 0 6px rgba(52,211,153,0.7)' : 'none';
        gateTextRef.current.textContent = openGate ? 'Gate open' : 'Gate closed';
      }

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [open]);

  if (!open) return null;

  const close = () => setOpen(false);

  const handleConnect = () => {
    void audioEngine.initMic(selectedInputId || undefined);
  };

  const handleDisconnect = () => {
    audioEngine.stopMic();
  };

  const handleToggleMute = () => {
    const next = !micMuted;
    setMicMuted(next);
    audioEngine.setMuted(next);
  };

  const enableMonitor = () => {
    setMonitorEnabled(true);
    audioEngine.setMonitorEnabled(true);
  };

  const handleMonitorToggle = () => {
    if (monitorEnabled) {
      setMonitorEnabled(false);
      audioEngine.setMonitorEnabled(false);
      return;
    }
    if (!headphoneWarningDismissed) return; // must confirm headphones first
    enableMonitor();
  };

  const confirmHeadphones = () => {
    setHeadphoneWarningDismissed(true);
    enableMonitor();
  };

  const handleInputChange = (id: string) => {
    setSelectedInputId(id);
    if (micStatus === 'ready' || micStatus === 'connecting') {
      void audioEngine.setInputDevice(id);
    }
  };

  const handleOutputChange = (id: string) => {
    setSelectedOutputId(id);
    void audioEngine.setOutputDevice(id);
  };

  const latencyTone =
    estimatedLatencyMs == null
      ? 'text-ink'
      : estimatedLatencyMs > 40
        ? 'text-amber-stage'
        : 'text-pitch-lock';

  const needsHeadphoneConfirm = !monitorEnabled && !headphoneWarningDismissed;
  const connecting = micStatus === 'connecting';

  const micLabel = micReady
    ? micMuted
      ? 'Microphone muted'
      : 'Microphone live'
    : connecting
      ? 'Requesting microphone…'
      : micStatus === 'error'
        ? 'Microphone unavailable'
        : 'Microphone offline';

  const micSub = micReady
    ? null
    : micStatus === 'error'
      ? 'Check browser permissions, then retry.'
      : 'Your browser will ask for mic access.';

  const micLamp: 'green' | 'amber' | 'red' = micReady ? (micMuted ? 'amber' : 'green') : 'red';

  return (
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="audio-check-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="flex max-h-full w-full max-w-[720px] flex-col overflow-hidden rounded-xl border border-hairline-strong bg-console shadow-[0_24px_80px_rgba(0,0,0,0.7)]">
        {/* Header */}
        <header className="flex items-center justify-between gap-4 border-b border-hairline px-6 py-3.5">
          <h2
            id="audio-check-title"
            className="font-display text-lg font-semibold tracking-tight text-ink"
          >
            Audio check
          </h2>
          <button
            type="button"
            onClick={close}
            className="-mr-2 rounded-md p-2 text-ink-muted transition-colors hover:bg-console-hover hover:text-ink active:bg-console-raised"
            aria-label="Close audio check"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 divide-y divide-hairline overflow-y-auto">
          {/* 1. Input */}
          <Step n={1} done={micReady} title="Connect microphone">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
              <div className="flex min-w-0 items-center gap-3">
                <div role="status" aria-live="polite" className="min-w-0">
                  <p className="flex items-center gap-2 text-sm font-medium text-ink">
                    <Lamp on color={micLamp} />
                    {micLabel}
                  </p>
                  {micSub && <p className="mt-0.5 text-xs text-ink-muted">{micSub}</p>}
                </div>
              </div>

              <div className="flex items-center gap-2">
                {micReady ? (
                  <>
                    <button
                      type="button"
                      onClick={handleToggleMute}
                      aria-pressed={micMuted}
                      className={`${secondaryBtn} ${
                        micMuted ? 'border-amber-stage/60 text-amber-stage' : ''
                      }`}
                    >
                      {micMuted ? 'Unmute' : 'Mute'}
                    </button>
                    <button
                      type="button"
                      onClick={handleDisconnect}
                      className={`${secondaryBtn} text-ink-muted hover:border-on-air/60 hover:text-on-air`}
                    >
                      Disconnect
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={handleConnect}
                    disabled={connecting}
                    className={primaryBtn}
                  >
                    {connecting ? (
                      <LoaderCircle className="h-4 w-4 animate-spin motion-reduce:animate-none" />
                    ) : (
                      <Mic className="h-4 w-4" />
                    )}
                    {connecting
                      ? 'Connecting…'
                      : micStatus === 'error'
                        ? 'Retry connection'
                        : 'Connect microphone'}
                  </button>
                )}
              </div>
            </div>

            {micError && (
              <p
                role="alert"
                className="mt-3 flex items-start gap-2 border-l-2 border-on-air bg-on-air/10 px-3 py-2 text-xs text-ink"
              >
                <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-on-air" />
                <span className="break-words">{micError}</span>
              </p>
            )}

            <div className="mt-3">
              <SelectField
                label="Microphone input"
                value={selectedInputId}
                onChange={(e) => handleInputChange(e.target.value)}
              >
                <option value="">System default microphone</option>
                {inputDevices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || 'Microphone'}
                  </option>
                ))}
              </SelectField>
            </div>
          </Step>

          {/* 2. Level */}
          <Step
            n={2}
            done={false}
            title="Check your level"
            aside={
              <span className="flex items-center gap-2 text-xs text-ink-muted">
                <span
                  ref={gateDotRef}
                  aria-hidden="true"
                  className="inline-block h-2 w-2 rounded-full"
                  style={{ backgroundColor: LAMP_OFF }}
                />
                <span ref={gateTextRef}>Gate closed</span>
              </span>
            }
          >
            <div className="grid grid-cols-[168px_1fr] items-center gap-6">
              {/* Detected note */}
              <div className="border-r border-hairline pr-4">
                <span
                  ref={noteTextRef}
                  className="block font-mono text-[44px] font-semibold leading-none tabular-nums"
                  style={{ color: '#383842' }}
                >
                  ––
                </span>
                <div className="mt-2 flex items-baseline justify-between gap-2 font-mono text-xs tabular-nums text-ink-muted">
                  <span ref={hzTextRef}>––– Hz</span>
                  <span ref={centsTextRef}>±0¢</span>
                </div>
                <p ref={hintTextRef} className="mt-1.5 text-xs text-ink-muted" aria-live="off">
                  Waiting for input
                </p>
              </div>

              {/* Meter */}
              <div className="min-w-0">
                <div className="mb-1.5 flex items-baseline justify-between font-mono text-xs tabular-nums text-ink-muted">
                  <span>
                    <span className="text-ink-muted">PK </span>
                    <span ref={peakTextRef}>−∞</span>
                  </span>
                  <span>
                    <span ref={dbTextRef} className="text-ink">
                      −∞
                    </span>
                    <span className="text-ink-muted"> dBFS</span>
                  </span>
                </div>

                <div
                  role="img"
                  aria-label="Input level meter, minus 60 to 0 decibels full scale"
                  className="relative h-6 w-full rounded-sm border border-hairline bg-booth"
                >
                  <div
                    aria-hidden="true"
                    className="absolute inset-[3px] opacity-[0.16]"
                    style={{
                      backgroundImage: METER_SEGMENTS,
                      maskImage: METER_MASK,
                      WebkitMaskImage: METER_MASK,
                    }}
                  />
                  <div
                    ref={levelClipRef}
                    aria-hidden="true"
                    className="absolute inset-[3px]"
                    style={{
                      backgroundImage: METER_SEGMENTS,
                      maskImage: METER_MASK,
                      WebkitMaskImage: METER_MASK,
                      clipPath: 'inset(0 100% 0 0)',
                    }}
                  />
                  <div aria-hidden="true" className="absolute inset-[3px]">
                    <div
                      ref={levelPeakRef}
                      className="absolute -top-[3px] h-[calc(100%+6px)] w-0.5 bg-ink"
                      style={{ left: '0%', opacity: 0 }}
                    />
                  </div>
                </div>

                {/* dB scale */}
                <div
                  aria-hidden="true"
                  className="relative mt-1 h-6 font-mono text-[10px] tabular-nums text-ink-muted"
                >
                  <div className="absolute inset-x-[3px] top-0 h-1.5">
                    {METER_TICKS.map((t) => (
                      <span
                        key={t}
                        className="absolute top-0 h-full w-px bg-hairline-strong"
                        style={{ left: `${((t - METER_MIN_DB) / -METER_MIN_DB) * 100}%` }}
                      />
                    ))}
                  </div>
                  <div className="absolute inset-x-[3px] top-2">
                    {METER_TICKS.map((t) => (
                      <span
                        key={t}
                        className="absolute"
                        style={{
                          left: `${((t - METER_MIN_DB) / -METER_MIN_DB) * 100}%`,
                          transform: `translateX(${t === METER_MIN_DB ? '0' : t === 0 ? '-100%' : '-50%'})`,
                        }}
                      >
                        {t === 0 ? '0' : `−${Math.abs(t)}`}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </Step>

          {/* 3. Monitor */}
          <Step
            n={3}
            done={monitorEnabled}
            title="Confirm headphones, enable monitor"
            aside={
              !canSelectOutput ? (
                <span className="text-xs text-ink-muted">Output managed by browser</span>
              ) : undefined
            }
          >
            <div className="flex items-center gap-2">
              <SelectField
                label="Audio output"
                value={selectedOutputId}
                onChange={(e) => handleOutputChange(e.target.value)}
                disabled={!canSelectOutput}
                title={
                  canSelectOutput
                    ? 'Choose output device'
                    : 'Output selection is not supported in this browser'
                }
              >
                <option value="">System default output</option>
                {outputDevices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || 'Output device'}
                  </option>
                ))}
              </SelectField>
              {canSelectOutput && (
                <button
                  type="button"
                  onClick={() => void audioEngine.setOutputDevice(selectedOutputId)}
                  title="Route monitoring audio to the selected output"
                  className={`${secondaryBtn} h-10 shrink-0`}
                >
                  Route monitor
                </button>
              )}
            </div>

            <p className="mt-3 flex items-start gap-2 text-xs text-ink-muted">
              <TriangleAlert
                aria-hidden="true"
                className="mt-px h-3.5 w-3.5 shrink-0 text-amber-stage"
              />
              <span>
                <span className="font-medium text-ink">Wired headphones only.</span> Monitoring
                through speakers causes loud feedback.
              </span>
            </p>

            <div className="mt-3">
              {needsHeadphoneConfirm ? (
                <button
                  type="button"
                  onClick={confirmHeadphones}
                  className={
                    micReady
                      ? `${primaryBtn} w-full`
                      : 'inline-flex h-10 w-full items-center justify-center gap-2 rounded-md border border-amber-stage/60 text-sm font-semibold text-amber-stage transition-colors hover:bg-amber-stage/10 active:bg-amber-stage/20'
                  }
                >
                  <Headphones className="h-4 w-4" />
                  I’m wearing headphones — enable monitor
                </button>
              ) : (
                <button
                  type="button"
                  role="switch"
                  aria-checked={monitorEnabled}
                  onClick={handleMonitorToggle}
                  disabled={!micReady}
                  title={micReady ? 'Toggle live voice monitoring' : 'Connect a microphone first'}
                  className="flex h-10 w-full items-center justify-between rounded-md border border-hairline-strong px-3 text-sm font-medium text-ink transition-colors hover:border-ink-muted hover:bg-console-hover active:bg-console-raised disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-hairline-strong disabled:hover:bg-transparent"
                >
                  <span className="flex items-center gap-2.5">
                    <Lamp on={monitorEnabled} color="green" />
                    Monitor
                  </span>
                  <span
                    className={`font-mono text-xs tabular-nums ${
                      monitorEnabled ? 'text-pitch-lock' : 'text-ink-muted'
                    }`}
                  >
                    {monitorEnabled ? 'LIVE' : 'OFF'}
                  </span>
                </button>
              )}
            </div>
          </Step>
        </div>

        {/* Diagnostics + Done */}
        <footer className="border-t border-hairline-strong bg-booth/60 px-6 py-3">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <dl className="flex flex-wrap items-center gap-x-5 gap-y-2 font-mono text-xs tabular-nums">
              <div className="flex items-baseline gap-2">
                <dt className="text-ink-muted">SR</dt>
                <dd className="text-ink">{formatSampleRate(sampleRate)}</dd>
              </div>
              <div className="flex items-baseline gap-2">
                <dt className="text-ink-muted" title="Estimated output latency">
                  LAT
                </dt>
                <dd className={latencyTone}>
                  {estimatedLatencyMs != null ? `${Math.round(estimatedLatencyMs)} ms` : '—'}
                </dd>
              </div>
              <div
                className="flex items-center gap-3"
                role="group"
                aria-label="Browser voice processing"
              >
                <span
                  className="flex items-center gap-1.5"
                  title={
                    aecWarning
                      ? 'Echo cancellation forced on by browser'
                      : 'Echo cancellation bypassed'
                  }
                >
                  <Lamp on color={aecWarning ? 'amber' : 'green'} />
                  <span className={aecWarning ? 'text-amber-stage' : 'text-ink'}>AEC</span>
                  <span className="sr-only">{aecWarning ? 'forced on' : 'bypassed'}</span>
                </span>
                <span className="flex items-center gap-1.5" title="Noise suppression bypassed">
                  <Lamp on color="green" />
                  <span className="text-ink">NS</span>
                  <span className="sr-only">bypassed</span>
                </span>
                <span className="flex items-center gap-1.5" title="Auto gain bypassed">
                  <Lamp on color="green" />
                  <span className="text-ink">AGC</span>
                  <span className="sr-only">bypassed</span>
                </span>
              </div>
            </dl>

            <button type="button" onClick={close} className={`${secondaryBtn} h-9 px-5 text-sm`}>
              Done
            </button>
          </div>

          {aecWarning && (
            <p className="mt-3 flex items-start gap-2 text-xs text-ink-muted">
              <TriangleAlert
                aria-hidden="true"
                className="mt-px h-3.5 w-3.5 shrink-0 text-amber-stage"
              />
              <span>
                <span className="font-medium text-ink">Browser is forcing echo cancellation.</span>{' '}
                Held notes may soften; Chrome or Edge with wired headphones is most accurate.
              </span>
            </p>
          )}
        </footer>
      </div>
    </div>
  );
}

export default AudioCheckModal;

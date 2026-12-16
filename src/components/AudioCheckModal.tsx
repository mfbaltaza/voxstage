import { useEffect, useRef } from 'react';
import {
  Activity,
  AudioLines,
  Check,
  CircleAlert,
  Gauge,
  Headphones,
  LoaderCircle,
  Mic,
  MicOff,
  Power,
  TriangleAlert,
  X,
} from 'lucide-react';
import { audioEngine } from '../audio/AudioEngine';
import { telemetryBuffer } from '../audio/telemetry';
import { midiToNoteName } from '../music/scales';
import { useAppStore } from '../store/useAppStore';

function formatSampleRate(sr: number | null): string {
  if (!sr || !Number.isFinite(sr)) return '—';
  return `${(sr / 1000).toFixed(1)} kHz`;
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

  const levelBarRef = useRef<HTMLDivElement | null>(null);
  const levelPeakRef = useRef<HTMLDivElement | null>(null);
  const dbTextRef = useRef<HTMLSpanElement | null>(null);
  const noteTextRef = useRef<HTMLSpanElement | null>(null);
  const centsTextRef = useRef<HTMLSpanElement | null>(null);
  const gateDotRef = useRef<HTMLSpanElement | null>(null);
  const gateTextRef = useRef<HTMLSpanElement | null>(null);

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
      const pct = Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
      smooth = pct > smooth ? pct : smooth * 0.88 + pct * 0.12;

      if (pct >= peak || now > peakHoldUntil) {
        peak = pct;
        peakHoldUntil = now + 700;
      } else {
        peak = Math.max(smooth, peak - 0.35);
      }

      if (levelBarRef.current) {
        levelBarRef.current.style.width = `${smooth.toFixed(1)}%`;
      }
      if (levelPeakRef.current) {
        levelPeakRef.current.style.left = `${Math.max(0, Math.min(99.5, peak)).toFixed(1)}%`;
      }
      if (dbTextRef.current) {
        dbTextRef.current.textContent = db <= -89 ? '−∞ dBFS' : `${db.toFixed(1)} dBFS`;
      }

      const hasPitch = latest.voiced && latest.detectedHz > 0;
      if (noteTextRef.current) {
        noteTextRef.current.textContent = hasPitch
          ? `${midiToNoteName(latest.detectedMidi)} · ${Math.round(latest.detectedHz)} Hz`
          : '— · Sing or speak to test';
      }
      if (centsTextRef.current) {
        if (hasPitch) {
          const cents = Math.round(latest.centsError);
          centsTextRef.current.textContent = `${cents > 0 ? '+' : ''}${cents}¢`;
        } else {
          centsTextRef.current.textContent = 'waiting for pitch';
        }
      }
      if (gateDotRef.current && gateTextRef.current) {
        const openGate = latest.gateOpen || latest.voiced;
        gateDotRef.current.style.backgroundColor = openGate ? '#34d399' : '#64748b';
        gateDotRef.current.style.boxShadow = openGate
          ? '0 0 8px rgba(52,211,153,0.9)'
          : 'none';
        gateTextRef.current.textContent = openGate ? 'Gate Open' : 'Gate Closed';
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
      ? 'text-slate-300'
      : estimatedLatencyMs > 40
        ? 'text-amber-300'
        : 'text-emerald-300';

  const needsHeadphoneConfirm = !monitorEnabled && !headphoneWarningDismissed;
  const micReady = micStatus === 'ready';

  return (
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/75 p-3 backdrop-blur-md sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="audio-check-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="relative flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-3xl border border-white/10 bg-gradient-to-b from-[#12142b] to-[#0a0b18] shadow-[0_30px_120px_rgba(0,0,0,0.8),0_0_0_1px_rgba(145,70,255,0.15)]">
        {/* Subtle top glow */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-violet-500/15 to-transparent" />

        {/* Header */}
        <div className="relative flex items-start justify-between gap-4 border-b border-white/[0.07] px-5 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500/30 to-fuchsia-500/20 text-violet-200 ring-1 ring-violet-400/30">
              <AudioLines className="h-5 w-5" />
            </div>
            <div>
              <h2 id="audio-check-title" className="text-base font-bold tracking-tight text-white">
                Audio Check
              </h2>
              <p className="text-xs text-slate-400">
                Calibrate your mic, verify latency, and protect your ears before you sing.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={close}
            className="rounded-xl border border-white/10 bg-white/[0.04] p-2 text-slate-400 transition hover:border-white/20 hover:bg-white/10 hover:text-white"
            aria-label="Close audio check"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="relative grid flex-1 gap-4 overflow-y-auto px-5 py-5 sm:px-6 lg:grid-cols-[1.15fr_0.85fr]">
          {/* LEFT COLUMN */}
          <div className="flex flex-col gap-4">
            {/* Mic connection + meter */}
            <section className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span
                    className={`flex h-9 w-9 items-center justify-center rounded-xl ring-1 ${
                      micReady
                        ? micMuted
                          ? 'bg-amber-500/15 text-amber-300 ring-amber-400/30'
                          : 'bg-emerald-500/15 text-emerald-300 ring-emerald-400/30'
                        : micStatus === 'error'
                          ? 'bg-rose-500/15 text-rose-300 ring-rose-400/30'
                          : 'bg-white/[0.05] text-slate-300 ring-white/10'
                    }`}
                  >
                    {micReady ? (
                      micMuted ? (
                        <MicOff className="h-4.5 w-4.5" />
                      ) : (
                        <Mic className="h-4.5 w-4.5" />
                      )
                    ) : (
                      <Mic className="h-4.5 w-4.5" />
                    )}
                  </span>
                  <div>
                    <p className="text-sm font-semibold text-slate-100">
                      {micReady
                        ? micMuted
                          ? 'Microphone connected · muted'
                          : 'Microphone connected'
                        : micStatus === 'connecting'
                          ? 'Requesting microphone…'
                          : micStatus === 'error'
                            ? 'Microphone unavailable'
                            : 'Microphone not connected'}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      {micReady
                        ? 'Sing a sustained “ahh” to verify level and pitch.'
                        : 'Allow browser mic access to unlock autotune, scoring, and recording.'}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {micReady ? (
                    <>
                      <button
                        type="button"
                        onClick={handleToggleMute}
                        className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                          micMuted
                            ? 'border-amber-400/50 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30'
                            : 'border-white/10 bg-white/[0.05] text-slate-200 hover:border-amber-400/50 hover:text-amber-100'
                        }`}
                      >
                        {micMuted ? 'Unmute' : 'Mute'}
                      </button>
                      <button
                        type="button"
                        onClick={handleDisconnect}
                        className="rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-slate-300 transition hover:border-rose-400/50 hover:text-rose-200"
                      >
                        Disconnect
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={handleConnect}
                      disabled={micStatus === 'connecting'}
                      className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-fuchsia-500 to-violet-500 px-3.5 py-2 text-xs font-bold text-white shadow-[0_8px_24px_rgba(168,85,247,0.4)] transition hover:brightness-110 disabled:cursor-wait disabled:opacity-70"
                    >
                      {micStatus === 'connecting' ? (
                        <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Power className="h-3.5 w-3.5" />
                      )}
                      {micStatus === 'connecting'
                        ? 'Connecting…'
                        : micStatus === 'error'
                          ? 'Retry Connection'
                          : 'Connect Microphone'}
                    </button>
                  )}
                </div>
              </div>

              {micError && (
                <div className="mt-3 flex items-start gap-2 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                  <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="break-words">{micError}</span>
                </div>
              )}

              {/* Real-time input meter */}
              <div className="mt-4">
                <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium">
                  <span className="flex items-center gap-1.5 text-slate-400">
                    <Activity className="h-3.5 w-3.5 text-violet-300" />
                    Input Level
                  </span>
                  <span className="flex items-center gap-2">
                    <span ref={dbTextRef} className="font-mono tabular-nums text-slate-300">
                      −∞ dBFS
                    </span>
                    <span className="flex items-center gap-1.5 rounded-full border border-white/10 bg-black/30 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
                      <span ref={gateDotRef} className="h-1.5 w-1.5 rounded-full bg-slate-500" />
                      <span ref={gateTextRef}>Gate Closed</span>
                    </span>
                  </span>
                </div>
                <div className="relative h-4 w-full overflow-hidden rounded-full border border-white/[0.06] bg-black/50">
                  {/* Scale ticks */}
                  <div className="pointer-events-none absolute inset-0 flex justify-between px-[12.5%]">
                    {Array.from({ length: 7 }).map((_, i) => (
                      <span key={i} className="h-full w-px bg-white/[0.05]" />
                    ))}
                  </div>
                  <div
                    ref={levelBarRef}
                    className="h-full w-0 rounded-full bg-gradient-to-r from-emerald-400 via-lime-300 via-40% to-amber-400 to-80% to-rose-500 transition-none"
                    style={{ width: '0%' }}
                  />
                  <div
                    ref={levelPeakRef}
                    className="absolute top-0 h-full w-0.5 bg-white/80"
                    style={{ left: '0%' }}
                  />
                </div>
                <div className="mt-1 flex justify-between font-mono text-[9.5px] text-slate-600">
                  <span>−60</span>
                  <span>−48</span>
                  <span>−36</span>
                  <span>−24</span>
                  <span>−12</span>
                  <span>0 dB</span>
                </div>
              </div>

              {/* Live note readout */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-violet-400/20 bg-violet-500/[0.07] px-3.5 py-2.5">
                <div className="min-w-0">
                  <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-violet-300/80">
                    Detected Note
                  </p>
                  <p className="mt-0.5 truncate text-lg font-bold tabular-nums tracking-tight text-white">
                    <span ref={noteTextRef}>— · Sing or speak to test</span>
                  </p>
                </div>
                <span
                  ref={centsTextRef}
                  className="rounded-lg border border-white/10 bg-black/30 px-2.5 py-1 font-mono text-[11px] tabular-nums text-slate-300"
                >
                  waiting for pitch
                </span>
              </div>
            </section>

            {/* Devices */}
            <section className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4">
              <h3 className="mb-3 text-[11px] font-bold uppercase tracking-[0.18em] text-slate-400">
                Devices
              </h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1.5">
                  <span className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                    <Mic className="h-3.5 w-3.5 text-violet-300" />
                    Microphone Input
                  </span>
                  <select
                    value={selectedInputId}
                    onChange={(e) => handleInputChange(e.target.value)}
                    className="w-full rounded-xl border border-white/10 bg-[#0d0f20] px-3 py-2 text-xs font-medium text-slate-100 outline-none transition focus:border-violet-400/60 focus:ring-2 focus:ring-violet-500/20"
                  >
                    <option value="">System default microphone</option>
                    {inputDevices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label || 'Microphone'}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1.5">
                  <span className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                    <Headphones className="h-3.5 w-3.5 text-cyan-300" />
                    Audio Output
                    {!canSelectOutput && (
                      <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[9px] font-medium text-slate-500">
                        System managed
                      </span>
                    )}
                  </span>
                  <select
                    value={selectedOutputId}
                    onChange={(e) => handleOutputChange(e.target.value)}
                    disabled={!canSelectOutput}
                    title={
                      canSelectOutput
                        ? 'Choose output device'
                        : 'Output selection is not supported in this browser'
                    }
                    className="w-full rounded-xl border border-white/10 bg-[#0d0f20] px-3 py-2 text-xs font-medium text-slate-100 outline-none transition focus:border-violet-400/60 focus:ring-2 focus:ring-violet-500/20 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <option value="">System default output</option>
                    {outputDevices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label || 'Output device'}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {canSelectOutput && (
                <button
                  type="button"
                  onClick={() => void audioEngine.setOutputDevice(selectedOutputId)}
                  className="mt-2.5 text-[11px] font-semibold text-violet-300 transition hover:text-violet-100"
                >
                  Route monitoring audio to selected output →
                </button>
              )}
              {micReady && (
                <p className="mt-2 text-[11px] text-slate-500">
                  Changing the input device reconnects the audio graph automatically.
                </p>
              )}
            </section>
          </div>

          {/* RIGHT COLUMN */}
          <div className="flex flex-col gap-4">
            {/* Diagnostics */}
            <section className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4">
              <h3 className="mb-3 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.18em] text-slate-400">
                <Gauge className="h-3.5 w-3.5 text-cyan-300" />
                Diagnostics
              </h3>
              <dl className="space-y-2.5">
                <div className="flex items-center justify-between gap-3 rounded-xl bg-black/25 px-3 py-2">
                  <dt className="text-xs text-slate-400">Sample Rate</dt>
                  <dd className="font-mono text-xs font-semibold tabular-nums text-slate-100">
                    {formatSampleRate(sampleRate)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3 rounded-xl bg-black/25 px-3 py-2">
                  <dt className="text-xs text-slate-400">Estimated Output Latency</dt>
                  <dd className={`font-mono text-xs font-semibold tabular-nums ${latencyTone}`}>
                    {estimatedLatencyMs != null
                      ? `${Math.round(estimatedLatencyMs)} ms`
                      : '—'}
                  </dd>
                </div>
                <div className="rounded-xl bg-black/25 px-3 py-2.5">
                  <p className="mb-2 text-xs text-slate-400">Browser Voice Processing</p>
                  <div className="grid grid-cols-3 gap-1.5">
                    <div
                      className={`flex flex-col items-center gap-0.5 rounded-lg border px-1.5 py-1.5 text-center ${
                        aecWarning
                          ? 'border-amber-400/40 bg-amber-500/10 text-amber-200'
                          : 'border-emerald-400/25 bg-emerald-500/[0.07] text-emerald-300'
                      }`}
                    >
                      <span className="text-[10px] font-bold tracking-wide">AEC</span>
                      <span className="text-[9.5px] font-medium leading-tight">
                        {aecWarning ? 'Forced ON' : 'Bypassed'}
                      </span>
                    </div>
                    <div className="flex flex-col items-center gap-0.5 rounded-lg border border-emerald-400/25 bg-emerald-500/[0.07] px-1.5 py-1.5 text-center text-emerald-300">
                      <span className="text-[10px] font-bold tracking-wide">NS</span>
                      <span className="text-[9.5px] font-medium leading-tight">Bypassed</span>
                    </div>
                    <div className="flex flex-col items-center gap-0.5 rounded-lg border border-emerald-400/25 bg-emerald-500/[0.07] px-1.5 py-1.5 text-center text-emerald-300">
                      <span className="text-[10px] font-bold tracking-wide">AGC</span>
                      <span className="text-[9.5px] font-medium leading-tight">Bypassed</span>
                    </div>
                  </div>
                </div>
              </dl>

              {!aecWarning ? (
                <p className="mt-2.5 flex items-start gap-2 text-[11px] leading-relaxed text-slate-500">
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  Echo cancellation, noise suppression, and auto gain are disabled for clean,
                  low-latency pitch tracking.
                </p>
              ) : (
                <div className="mt-2.5 flex items-start gap-2 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 py-2.5 text-[11.5px] leading-relaxed text-amber-100">
                  <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                  <div>
                    <p className="font-semibold text-amber-200">
                      Echo cancellation is forced ON by your browser
                    </p>
                    <p className="mt-0.5 text-amber-100/75">
                      This can slightly soften held notes and pitch stability. Everything still
                      works — for best accuracy use Chrome / Edge and wired headphones.
                    </p>
                  </div>
                </div>
              )}
            </section>

            {/* Headphone safety + monitor test */}
            <section className="rounded-2xl border border-amber-400/25 bg-gradient-to-br from-amber-500/[0.10] to-transparent p-4">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-400/15 text-amber-300 ring-1 ring-amber-400/30">
                  <Headphones className="h-4.5 w-4.5" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-amber-100">
                    Headphones required for monitoring
                  </h3>
                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-amber-100/70">
                    Live monitor sends your processed voice back to your speakers. Without
                    wired headphones this creates a loud feedback loop.
                  </p>
                </div>
              </div>

              {needsHeadphoneConfirm ? (
                <div className="mt-3 rounded-xl border border-amber-400/35 bg-black/25 p-3">
                  <p className="flex items-start gap-2 text-xs font-medium text-amber-100">
                    <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
                    Use wired headphones to prevent speaker feedback!
                  </p>
                  <button
                    type="button"
                    onClick={confirmHeadphones}
                    className="mt-2.5 flex w-full items-center justify-center gap-2 rounded-xl bg-amber-400 px-3 py-2 text-xs font-bold text-amber-950 transition hover:bg-amber-300"
                  >
                    <Headphones className="h-3.5 w-3.5" />
                    I have headphones — enable monitor
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={handleMonitorToggle}
                  disabled={!micReady}
                  title={micReady ? 'Toggle live voice monitoring' : 'Connect a microphone first'}
                  className={`mt-3 flex w-full items-center justify-between rounded-xl border px-3.5 py-2.5 text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-45 ${
                    monitorEnabled
                      ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-100 hover:bg-emerald-500/25'
                      : 'border-white/10 bg-white/[0.04] text-slate-200 hover:border-amber-300/50 hover:text-amber-100'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Headphones className="h-4 w-4" />
                    Test Monitor
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-black uppercase tracking-wider ${
                      monitorEnabled
                        ? 'bg-emerald-400/25 text-emerald-200'
                        : 'bg-white/10 text-slate-400'
                    }`}
                  >
                    {monitorEnabled ? 'Live · ON' : 'OFF'}
                  </span>
                </button>
              )}
              {!micReady && (
                <p className="mt-2 text-center text-[11px] text-slate-500">
                  Connect your microphone to test live monitoring.
                </p>
              )}
            </section>
          </div>
        </div>

        {/* Footer */}
        <div className="relative flex items-center justify-between gap-3 border-t border-white/[0.07] bg-black/20 px-5 py-3.5 sm:px-6">
          <p className="hidden text-[11px] text-slate-500 sm:block">
            Tip: Keep your mic 15–20 cm away and avoid touching the capsule while singing.
          </p>
          <button
            type="button"
            onClick={close}
            className="ml-auto rounded-xl border border-violet-400/40 bg-violet-500/20 px-5 py-2 text-xs font-bold text-violet-100 transition hover:border-violet-300/70 hover:bg-violet-500/30"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

export default AudioCheckModal;

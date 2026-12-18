/// <reference types="vite/client" />
/**
 * VOXSTAGE — AudioEngine
 * ----------------------
 * Singleton owner of the real-time vocal graph:
 *
 *   MediaStreamSource -> InputGain -> HighPass(80 Hz) -> AutotuneProcessor (AudioWorklet)
 *     -> LowShelf(180 Hz) -> Peaking(2.5 kHz, Q 1.1) -> HighShelf(8 kHz)
 *     -> DynamicsCompressor
 *          -> DryGain ----------------------------------\
 *          -> ReverbSendGain -> ReverbHPF(150 Hz) -> ConvolverNode -> ReverbToneShelf -> VocalMasterGain -> AnalyserNode(fft 128)
 *          -> DelaySendGain -> DelayNode -> (DelayFeedbackGain loop)                  |
 *                                                     |                +-> MonitorGain -> destination (muted by default)
 *                                                     |                +-> RecordDestination (MediaStreamAudioDestinationNode)
 *
 * The audio worklet module is loaded once per AudioContext (WeakMap-guarded),
 * mic diagnostics + device lists are mirrored into the Zustand store, and the
 * worklet's telemetry is forwarded into the shared telemetryBuffer.
 */

import { SCALE_DEFINITIONS } from '../music/scales';
import { useAppStore } from '../store/useAppStore';
import type { AudioDeviceInfo, PitchTelemetryFrame, VocalFxParams } from '../types';
import { createReverbImpulseResponse } from './reverbImpulse';
import { telemetryBuffer } from './telemetry';

const WORKLET_NAME = 'autotune-processor';
const WORKLET_MODULE_PATH = 'worklets/autotune-processor.js';

const MAX_REVERB_DECAY_REGENERATION_DELTA_SEC = 0.1;
const MIN_REVERB_DECAY_SEC = 0.3;
const MAX_REVERB_DECAY_SEC = 6.0;
const REVERB_PRE_DELAY_MS = 28;
const REVERB_DAMPING_HZ = 6200;
const REVERB_SEND_HIGHPASS_HZ = 150;
const REVERB_TONE_SHELF_HZ = 6500;
const REVERB_TONE_SHELF_DB = -2.0;

/** Config payload posted to the AudioWorklet (and passed via processorOptions on creation). */
export interface AutotuneWorkletConfig {
  autotuneEnabled: boolean;
  keyRoot: number;
  scaleIntervals: number[];
  retuneSpeedMs: number;
  correctionStrength: number;
  humanize: number;
  lowLatencyWindow: boolean;
  gateOpenDb: number;
  gateCloseDb: number;
}

interface AutotuneTelemetryMessage {
  type?: string;
  timestamp?: number;
  detectedHz: number;
  targetHz: number;
  detectedMidi: number;
  targetMidi: number;
  centsError: number;
  clarity: number;
  rms: number;
  voiced: boolean;
  gateOpen: boolean;
  pitchRatio: number;
}

type SinkAudioContext = AudioContext & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

// ---------------------------------------------------------------------------
// Worklet module loading — one addModule() per AudioContext, shared by all callers
// ---------------------------------------------------------------------------

const workletModulePromises = new WeakMap<AudioContext, Promise<void>>();

function loadAutotuneWorklet(ctx: AudioContext): Promise<void> {
  const existing = workletModulePromises.get(ctx);
  if (existing) return existing;

  const base = import.meta.env.BASE_URL || '/';
  const url = `${base}${WORKLET_MODULE_PATH}`;
  const promise = ctx.audioWorklet.addModule(url).catch((err: unknown) => {
    // Allow a later retry instead of caching a rejected promise forever.
    workletModulePromises.delete(ctx);
    throw err;
  });
  workletModulePromises.set(ctx, promise);
  return promise;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteOr(value: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function errorName(err: unknown): string {
  if (err && typeof err === 'object' && 'name' in err) {
    return String((err as { name?: unknown }).name ?? '');
  }
  return '';
}

function describeAudioError(err: unknown): string {
  if (err instanceof Error && err.message === 'NO_AUDIO_TRACK') {
    return 'The microphone did not provide an audio track. Check your input device and try again.';
  }
  switch (errorName(err)) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'Microphone permission was denied. Allow microphone access in your browser (address bar / site settings) and try again.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No microphone was found. Connect a microphone and try again.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'The microphone is busy or could not be started. Close other apps that may be using it and try again.';
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return 'The selected microphone is no longer available. Pick another input device and try again.';
    case 'SecurityError':
      return 'Microphone access was blocked by browser security settings. VOXSTAGE needs HTTPS or localhost.';
    case 'AbortError':
      return 'Microphone start-up was interrupted. Please try again.';
    default:
      if (err instanceof Error && err.message) return err.message;
      return 'Could not start the microphone.';
  }
}

function toWorkletConfig(fx: VocalFxParams): AutotuneWorkletConfig {
  const gateOpenDb = clamp(finiteOr(fx.gateOpenDb, -44), -90, 0);
  const gateCloseDb = Math.min(clamp(finiteOr(fx.gateCloseDb, -54), -100, 0), gateOpenDb - 3);
  const scale = SCALE_DEFINITIONS[fx.scale] ?? SCALE_DEFINITIONS.major;
  return {
    autotuneEnabled: Boolean(fx.autotuneEnabled),
    keyRoot: ((Math.round(finiteOr(fx.keyRoot, 0)) % 12) + 12) % 12,
    scaleIntervals: [...scale.intervals],
    retuneSpeedMs: clamp(finiteOr(fx.retuneSpeedMs, 45), 0, 250),
    correctionStrength: clamp(finiteOr(fx.correctionStrength, 0.78), 0, 1),
    humanize: clamp(finiteOr(fx.humanize, 0.35), 0, 1),
    lowLatencyWindow: Boolean(fx.lowLatencyWindow),
    gateOpenDb,
    gateCloseDb,
  };
}

function createSilentFrame(): PitchTelemetryFrame {
  return {
    timestamp: typeof performance !== 'undefined' ? performance.now() / 1000 : 0,
    detectedHz: 0,
    targetHz: 0,
    detectedMidi: 0,
    targetMidi: 0,
    centsError: 0,
    clarity: 0,
    rms: 0,
    voiced: false,
    gateOpen: false,
    pitchRatio: 1,
  };
}

// ---------------------------------------------------------------------------
// AudioEngine
// ---------------------------------------------------------------------------

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;

  // Graph nodes
  private source: MediaStreamAudioSourceNode | null = null;
  private inputGain: GainNode | null = null;
  private highPass: BiquadFilterNode | null = null;
  private autotuneNode: AudioWorkletNode | null = null;
  private lowShelf: BiquadFilterNode | null = null;
  private peaking: BiquadFilterNode | null = null;
  private highShelf: BiquadFilterNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private dryGain: GainNode | null = null;
  private reverbSend: GainNode | null = null;
  private reverbSendHighPass: BiquadFilterNode | null = null;
  private convolver: ConvolverNode | null = null;
  private reverbToneShelf: BiquadFilterNode | null = null;
  private delaySend: GainNode | null = null;
  private delayNode: DelayNode | null = null;
  private delayFeedback: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private monitorGain: GainNode | null = null;
  private recordDest: MediaStreamAudioDestinationNode | null = null;

  // Session / UI state
  private fx: VocalFxParams | null = null;
  private lastReverbDecaySec = -1;
  private muted = false;
  private monitorEnabled = false;
  private activeInputId = '';
  private initPromise: Promise<void> | null = null;
  private sessionSeq = 0;
  private rafId: number | null = null;
  private analyserWatchdogId: number | null = null;
  private lastAnalyserTickMs = 0;
  private deviceListenerAttached = false;
  private readonly telemetryScratch: PitchTelemetryFrame = createSilentFrame();

  private readonly handleDeviceChange = (): void => {
    void this.refreshDevices();
  };

  // -------------------------------------------------------------------------
  // Microphone lifecycle
  // -------------------------------------------------------------------------

  /**
   * Connect the microphone and build the processing graph.
   * Safe to call repeatedly (e.g. React StrictMode); failures are reported through
   * the Zustand store (`micStatus: 'error'`, `micError`) and never reject.
   */
  async initMic(deviceId?: string): Promise<void> {
    if (this.initPromise) {
      await this.initPromise;
      if (deviceId !== undefined && deviceId !== this.activeInputId) {
        await this.setInputDevice(deviceId);
      }
      return;
    }
    if (this.ctx && this.stream) {
      if (deviceId !== undefined && deviceId !== this.activeInputId) {
        await this.setInputDevice(deviceId);
      }
      return;
    }
    this.initPromise = this.doInitMic(deviceId);
    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  private checkMicSupport(): { mediaDevices: MediaDevices | null; error: string | null } {
    if (typeof window === 'undefined' || !window.isSecureContext) {
      return {
        mediaDevices: null,
        error: 'Microphone access requires a secure connection (HTTPS or localhost). Open VOXSTAGE over HTTPS and try again.',
      };
    }
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (!md || typeof md.getUserMedia !== 'function') {
      return {
        mediaDevices: null,
        error: 'Microphone capture is not supported in this browser (navigator.mediaDevices is unavailable).',
      };
    }
    if (typeof AudioContext === 'undefined' || typeof AudioWorkletNode === 'undefined') {
      return {
        mediaDevices: null,
        error: 'Real-time audio processing (Web Audio + AudioWorklet) is not supported in this browser.',
      };
    }
    return { mediaDevices: md, error: null };
  }

  private async requestStream(mediaDevices: MediaDevices, deviceId?: string): Promise<MediaStream> {
    // Raw, unprocessed mono capture — the vocal chain does its own gating/EQ/compression.
    const base: MediaTrackConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
    };

    if (!deviceId) {
      return mediaDevices.getUserMedia({ audio: base, video: false });
    }

    try {
      return await mediaDevices.getUserMedia({
        audio: { ...base, deviceId: { exact: deviceId } },
        video: false,
      });
    } catch (err) {
      const name = errorName(err);
      if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError' || name === 'NotFoundError') {
        // Saved device id may be stale (unplugged or id rotated): fall back to the system default.
        return mediaDevices.getUserMedia({
          audio: { ...base, deviceId: { ideal: deviceId } },
          video: false,
        });
      }
      throw err;
    }
  }

  private async doInitMic(deviceId?: string): Promise<void> {
    const store = useAppStore.getState();
    store.setMicStatus('connecting', null);

    const support = this.checkMicSupport();
    if (!support.mediaDevices || support.error) {
      useAppStore.getState().setMicStatus('error', support.error ?? 'Microphone capture is not supported.');
      return;
    }
    const mediaDevices = support.mediaDevices;

    this.muted = store.micMuted;
    this.monitorEnabled = store.monitorEnabled;

    const session = ++this.sessionSeq;
    let ctx: AudioContext | null = null;
    let stream: MediaStream | null = null;

    try {
      ctx = new AudioContext({ latencyHint: 'interactive' });
      this.ctx = ctx;
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => undefined);
      }

      try {
        await loadAutotuneWorklet(ctx);
      } catch (err) {
        throw new Error(
          `Could not load the autotune audio processor (${errorName(err) || 'module load failed'}). Verify that ${WORKLET_MODULE_PATH} is served correctly.`
        );
      }

      if (session !== this.sessionSeq || this.ctx !== ctx) {
        void ctx.close().catch(() => undefined);
        return;
      }

      stream = await this.requestStream(mediaDevices, deviceId);
      if (session !== this.sessionSeq || this.ctx !== ctx) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }

      const track = stream.getAudioTracks()[0];
      if (!track) throw new Error('NO_AUDIO_TRACK');

      this.stream = stream;
      const initialFx = this.fx ?? useAppStore.getState().vocalFx;
      this.fx = initialFx;

      this.buildGraph(ctx, initialFx);
      this.attachStream(stream, track);
      this.applyFxInternal(initialFx);
      this.applyMonitorGain();
      this.applyInputGain();

      // Re-resume in case the browser kept AudioContext suspended across the getUserMedia prompt.
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => undefined);
      }

      // ---- Diagnostics ----
      const settings = track.getSettings();
      // aecWarning: the browser kept audio processing on despite our constraints (common on some headsets/OSes).
      const aecWarning = Boolean(
        settings.echoCancellation || settings.noiseSuppression || settings.autoGainControl
      );
      const baseLatency = typeof ctx.baseLatency === 'number' ? ctx.baseLatency : 0;
      const outputLatency = typeof ctx.outputLatency === 'number' ? ctx.outputLatency : 0;
      const canSelectOutput = typeof (ctx as SinkAudioContext).setSinkId === 'function';

      this.activeInputId = settings.deviceId || deviceId || '';

      const s = useAppStore.getState();
      s.setAudioDiagnostics({
        estimatedLatencyMs: Math.max(0, Math.round((baseLatency + outputLatency) * 1000)),
        sampleRate: ctx.sampleRate,
        aecWarning,
        canSelectOutput,
      });
      s.setSelectedInputId(deviceId || this.activeInputId);
      s.setMicStatus('ready', null);

      this.startAnalyserLoop();
      this.attachDeviceListener();
      await this.refreshDevices();
      // Re-assert selection in case the device list was empty when the id was chosen.
      const after = useAppStore.getState();
      if (!after.selectedInputId && this.activeInputId) {
        after.setSelectedInputId(this.activeInputId);
      }
    } catch (err) {
      if (session !== this.sessionSeq) return; // superseded by stopMic()
      const streamWasCommitted = this.stream === stream;
      this.releaseResources();
      if (stream && !streamWasCommitted) {
        for (const track of stream.getTracks()) track.stop();
      }
      useAppStore.getState().setMicStatus('error', describeAudioError(err));
    }
  }

  /** Tear down the microphone, the processing graph and the AudioContext. */
  stopMic(): void {
    this.sessionSeq++;
    this.releaseResources();
    const store = useAppStore.getState();
    store.setMicStatus('idle', null);
    telemetryBuffer.spectrum.fill(0);
    telemetryBuffer.pushFrame(createSilentFrame());
  }

  /** Reconnect the input to a different microphone without rebuilding the graph. */
  async setInputDevice(deviceId: string): Promise<void> {
    const store = useAppStore.getState();
    if (!this.ctx || !this.stream) {
      store.setSelectedInputId(deviceId);
      await this.initMic(deviceId || undefined);
      return;
    }

    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (!md || typeof md.getUserMedia !== 'function') {
      store.setSelectedInputId(deviceId);
      return;
    }

    const ctx = this.ctx;
    const session = this.sessionSeq;

    try {
      const newStream = await this.requestStream(md, deviceId || undefined);
      if (session !== this.sessionSeq || this.ctx !== ctx) {
        for (const track of newStream.getTracks()) track.stop();
        return;
      }
      const track = newStream.getAudioTracks()[0];
      if (!track) {
        for (const t of newStream.getTracks()) t.stop();
        throw new Error('NO_AUDIO_TRACK');
      }

      const oldSource = this.source;
      const oldStream = this.stream;
      const newSource = ctx.createMediaStreamSource(newStream);
      if (this.inputGain) newSource.connect(this.inputGain);

      this.source = newSource;
      this.stream = newStream;
      this.bindTrackEnded(newStream, track);

      if (oldSource) {
        try {
          oldSource.disconnect();
        } catch {
          /* already disconnected */
        }
      }
      if (oldStream) {
        for (const oldTrack of oldStream.getTracks()) {
          oldTrack.onended = null;
          oldTrack.stop();
        }
      }

      const settings = track.getSettings();
      this.activeInputId = settings.deviceId || deviceId || '';
      const s = useAppStore.getState();
      s.setSelectedInputId(deviceId || this.activeInputId);
      s.setAudioDiagnostics({
        aecWarning: Boolean(settings.echoCancellation || settings.noiseSuppression || settings.autoGainControl),
      });
      s.setMicStatus('ready', null);
      await this.refreshDevices();
    } catch (err) {
      if (session !== this.sessionSeq) return;
      // Keep the previous microphone running; surface the failure via micError only.
      const s = useAppStore.getState();
      s.setMicStatus(s.micStatus, `Could not switch microphone: ${describeAudioError(err)}`);
      s.setSelectedInputId(this.activeInputId);
    }
  }

  /** Route monitoring audio to a specific output device when the browser supports AudioContext.setSinkId. */
  async setOutputDevice(deviceId: string): Promise<void> {
    const store = useAppStore.getState();
    const ctx = this.ctx as SinkAudioContext | null;
    if (!ctx) {
      store.setSelectedOutputId(deviceId);
      return;
    }

    const canSink = typeof ctx.setSinkId === 'function';
    store.setAudioDiagnostics({ canSelectOutput: canSink });
    if (!canSink || !ctx.setSinkId) {
      store.setMicStatus(
        store.micStatus,
        'This browser does not support choosing an output device; monitoring uses the system default.'
      );
      return;
    }

    try {
      await ctx.setSinkId(deviceId);
      const s = useAppStore.getState();
      s.setSelectedOutputId(deviceId);
      if (s.micError && s.micStatus === 'ready') s.setMicStatus('ready', null);
    } catch (err) {
      const s = useAppStore.getState();
      s.setMicStatus(s.micStatus, `Could not switch output device: ${describeAudioError(err)}`);
    }
  }

  /** Enumerate audio input/output devices and mirror them into the store. */
  async refreshDevices(): Promise<void> {
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (!md || typeof md.enumerateDevices !== 'function') return;

    try {
      const devices = await md.enumerateDevices();
      const inputs: AudioDeviceInfo[] = [];
      const outputs: AudioDeviceInfo[] = [];
      const seenIn = new Set<string>();
      const seenOut = new Set<string>();
      let unnamedIn = 0;
      let unnamedOut = 0;

      for (const device of devices) {
        if (device.kind === 'audioinput' && device.deviceId && !seenIn.has(device.deviceId)) {
          seenIn.add(device.deviceId);
          unnamedIn++;
          inputs.push({
            deviceId: device.deviceId,
            label: device.label || `Microphone ${unnamedIn}`,
            kind: 'audioinput',
          });
        } else if (device.kind === 'audiooutput' && device.deviceId && !seenOut.has(device.deviceId)) {
          seenOut.add(device.deviceId);
          unnamedOut++;
          outputs.push({
            deviceId: device.deviceId,
            label: device.label || `Speaker ${unnamedOut}`,
            kind: 'audiooutput',
          });
        }
      }

      const store = useAppStore.getState();
      store.setDevices(inputs, outputs);

      // Keep the input dropdown showing a valid selection when nothing has been chosen yet.
      // (Outputs intentionally stay on '' = "System default output" until the user picks one.)
      if (!store.selectedInputId && inputs.length > 0) {
        const match = this.activeInputId
          ? inputs.find((d) => d.deviceId === this.activeInputId)
          : undefined;
        store.setSelectedInputId(match ? match.deviceId : inputs[0].deviceId);
      }
    } catch (err) {
      console.warn('[VOXSTAGE] enumerateDevices failed:', err);
    }
  }

  // -------------------------------------------------------------------------
  // Levels / monitoring
  // -------------------------------------------------------------------------

  /**
   * Mute/unmute the microphone at the input stage. The gate closes and the
   * worklet stops reporting pitch while muted; monitoring/recording go silent.
   */
  setMuted(muted: boolean): void {
    this.muted = Boolean(muted);
    this.applyInputGain();
    if (this.muted) {
      telemetryBuffer.spectrum.fill(0);
    }
    if (useAppStore.getState().micMuted !== this.muted) {
      useAppStore.getState().setMicMuted(this.muted);
    }
  }

  /** Enable/disable local headphone monitoring. Monitoring is muted (gain 0) by default. */
  setMonitorEnabled(enabled: boolean): void {
    this.monitorEnabled = Boolean(enabled);
    if (this.monitorEnabled && this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => undefined);
    }
    this.applyMonitorGain();
    if (useAppStore.getState().monitorEnabled !== this.monitorEnabled) {
      useAppStore.getState().setMonitorEnabled(this.monitorEnabled);
    }
  }

  private applyInputGain(): void {
    const ctx = this.ctx;
    const gain = this.inputGain;
    if (!ctx || !gain) return;
    const db = this.fx ? clamp(finiteOr(this.fx.inputGainDb, 0), -12, 18) : 0;
    const target = this.muted ? 0 : dbToGain(db);
    gain.gain.setTargetAtTime(target, ctx.currentTime, 0.015);
  }

  private applyMonitorGain(): void {
    const ctx = this.ctx;
    const gain = this.monitorGain;
    if (!ctx || !gain) return;
    // Monitoring starts at 0 and only opens when explicitly enabled (feedback protection).
    gain.gain.cancelScheduledValues(ctx.currentTime);
    gain.gain.setTargetAtTime(this.monitorEnabled ? 1 : 0, ctx.currentTime, 0.02);
  }

  // -------------------------------------------------------------------------
  // Vocal FX
  // -------------------------------------------------------------------------

  /**
   * Apply the full vocal chain. Every AudioParam is glided with setTargetAtTime
   * (no zipper noise); the reverb impulse response is regenerated only when the
   * decay time changes significantly while reverb is actually in use.
   */
  applyVocalFx(params: VocalFxParams): void {
    this.fx = { ...params };
    if (!this.ctx) return;
    this.applyFxInternal(this.fx);
    this.applyInputGain();
  }

  private applyFxInternal(fx: VocalFxParams): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    const smoothTau = 0.02;

    const glide = (param: AudioParam | undefined, value: number, tau = smoothTau): void => {
      if (!param || !Number.isFinite(value)) return;
      param.setTargetAtTime(value, now, tau);
    };

    // ---- Autotune worklet config ----
    if (this.autotuneNode) {
      this.autotuneNode.port.postMessage({ type: 'config', params: toWorkletConfig(fx) });
    }

    // ---- 3-band EQ ----
    glide(this.lowShelf?.gain, clamp(finiteOr(fx.eqLowDb, 0), -12, 12));
    glide(this.peaking?.gain, clamp(finiteOr(fx.eqMidDb, 0), -12, 12));
    glide(this.highShelf?.gain, clamp(finiteOr(fx.eqHighDb, 0), -12, 12));

    // ---- Compressor ----
    glide(this.compressor?.threshold, clamp(finiteOr(fx.compThresholdDb, -24), -100, 0));
    glide(this.compressor?.ratio, clamp(finiteOr(fx.compRatio, 4), 1, 20));
    glide(this.compressor?.knee, clamp(finiteOr(fx.compKneeDb, 18), 0, 40));
    glide(this.compressor?.attack, clamp(finiteOr(fx.compAttackMs, 5), 0, 1000) / 1000);
    glide(this.compressor?.release, clamp(finiteOr(fx.compReleaseMs, 120), 0, 1000) / 1000);

    // ---- Reverb send + impulse response ----
    const reverbWet = clamp(finiteOr(fx.reverbWet, 0.18), 0, 1);
    glide(this.reverbSend?.gain, reverbWet);

    const decay = clamp(
      finiteOr(fx.reverbDecaySec, 1.2),
      MIN_REVERB_DECAY_SEC,
      MAX_REVERB_DECAY_SEC
    );
    if (
      this.convolver &&
      reverbWet > 0.001 &&
      Math.abs(decay - this.lastReverbDecaySec) >= MAX_REVERB_DECAY_REGENERATION_DELTA_SEC
    ) {
      this.lastReverbDecaySec = decay;
      this.convolver.buffer = createReverbImpulseResponse(
        ctx,
        decay,
        REVERB_PRE_DELAY_MS,
        REVERB_DAMPING_HZ
      );
    }

    // ---- Delay send + feedback ----
    glide(this.delaySend?.gain, clamp(finiteOr(fx.delayWet, 0.08), 0, 1));
    glide(this.delayNode?.delayTime, clamp(finiteOr(fx.delayTimeMs, 110), 50, 350) / 1000, 0.03);
    glide(this.delayFeedback?.gain, clamp(finiteOr(fx.delayFeedback, 0.15), 0, 0.6));

    // ---- Master vocal level ----
    glide(this.masterGain?.gain, clamp(finiteOr(fx.vocalVolume, 1), 0, 1.5));
  }

  // -------------------------------------------------------------------------
  // Graph construction / teardown
  // -------------------------------------------------------------------------

  private buildGraph(ctx: AudioContext, fx: VocalFxParams): void {
    // ---- Input stage: gain -> 80 Hz high-pass -> autotune worklet ----
    const inputGain = ctx.createGain();
    inputGain.gain.value = this.muted ? 0 : dbToGain(clamp(finiteOr(fx.inputGainDb, 0), -12, 18));

    const highPass = ctx.createBiquadFilter();
    highPass.type = 'highpass';
    highPass.frequency.value = 80;
    highPass.Q.value = 0.707;

    const autotuneNode = new AudioWorkletNode(ctx, WORKLET_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
      processorOptions: { config: toWorkletConfig(fx) },
    });
    autotuneNode.port.onmessage = (event: MessageEvent<AutotuneTelemetryMessage>) => {
      this.handleTelemetry(event.data);
    };
    autotuneNode.onprocessorerror = () => {
      console.error('[VOXSTAGE] Autotune AudioWorklet processor crashed.');
    };

    // ---- Tone stack: low shelf (180 Hz) -> peaking (2.5 kHz, Q 1.1) -> high shelf (8 kHz) ----
    const lowShelf = ctx.createBiquadFilter();
    lowShelf.type = 'lowshelf';
    lowShelf.frequency.value = 180;
    lowShelf.gain.value = clamp(finiteOr(fx.eqLowDb, 0), -12, 12);

    const peaking = ctx.createBiquadFilter();
    peaking.type = 'peaking';
    peaking.frequency.value = 2500;
    peaking.Q.value = 1.1;
    peaking.gain.value = clamp(finiteOr(fx.eqMidDb, 0), -12, 12);

    const highShelf = ctx.createBiquadFilter();
    highShelf.type = 'highshelf';
    highShelf.frequency.value = 8000;
    highShelf.gain.value = clamp(finiteOr(fx.eqHighDb, 0), -12, 12);

    // ---- Compressor ----
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = clamp(finiteOr(fx.compThresholdDb, -24), -100, 0);
    compressor.ratio.value = clamp(finiteOr(fx.compRatio, 4), 1, 20);
    compressor.knee.value = clamp(finiteOr(fx.compKneeDb, 18), 0, 40);
    compressor.attack.value = clamp(finiteOr(fx.compAttackMs, 5), 0, 1000) / 1000;
    compressor.release.value = clamp(finiteOr(fx.compReleaseMs, 120), 0, 1000) / 1000;

    // ---- Parallel sends: dry / reverb / delay ----
    const dryGain = ctx.createGain();
    dryGain.gain.value = 1;

    const reverbSend = ctx.createGain();
    reverbSend.gain.value = 0; // ramped to reverbWet by applyFxInternal

    // Keep low-end out of the plate (and its convolver memory) for a clear vocal.
    const reverbSendHighPass = ctx.createBiquadFilter();
    reverbSendHighPass.type = 'highpass';
    reverbSendHighPass.frequency.value = REVERB_SEND_HIGHPASS_HZ;
    reverbSendHighPass.Q.value = 0.707;

    const convolver = ctx.createConvolver();
    // The generated plate IR is already energy-normalised (sum h^2 == 1), so
    // raw convolution keeps wet loudness consistent across decay times.
    convolver.normalize = false;

    // Gentle return tone shaping: silky top end on the plate wash.
    const reverbToneShelf = ctx.createBiquadFilter();
    reverbToneShelf.type = 'highshelf';
    reverbToneShelf.frequency.value = REVERB_TONE_SHELF_HZ;
    reverbToneShelf.gain.value = REVERB_TONE_SHELF_DB;

    const delaySend = ctx.createGain();
    delaySend.gain.value = 0;

    const delayNode = ctx.createDelay(1.0); // max 1 s (UI range is 50..350 ms)
    delayNode.delayTime.value = clamp(finiteOr(fx.delayTimeMs, 110), 50, 350) / 1000;

    const delayFeedback = ctx.createGain();
    delayFeedback.gain.value = clamp(finiteOr(fx.delayFeedback, 0.15), 0, 0.6);

    // ---- Master -> analyser -> monitor / recording ----
    const masterGain = ctx.createGain();
    masterGain.gain.value = clamp(finiteOr(fx.vocalVolume, 1), 0, 1.5);

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 128; // frequencyBinCount = 64 -> matches telemetryBuffer.spectrum
    analyser.smoothingTimeConstant = 0.65;
    analyser.minDecibels = -90;
    analyser.maxDecibels = -10;

    const monitorGain = ctx.createGain();
    monitorGain.gain.value = 0; // monitoring is muted until the user explicitly enables it

    const recordDest = ctx.createMediaStreamDestination();

    // ---- Wire it up ----
    inputGain.connect(highPass);
    highPass.connect(autotuneNode);
    autotuneNode.connect(lowShelf);
    lowShelf.connect(peaking);
    peaking.connect(highShelf);
    highShelf.connect(compressor);

    // Dry path
    compressor.connect(dryGain);
    dryGain.connect(masterGain);

    // Reverb path: send -> 150 Hz high-pass -> large plate convolver -> tone shelf -> master
    compressor.connect(reverbSend);
    reverbSend.connect(reverbSendHighPass);
    reverbSendHighPass.connect(convolver);
    convolver.connect(reverbToneShelf);
    reverbToneShelf.connect(masterGain);

    // Delay path (with feedback loop)
    compressor.connect(delaySend);
    delaySend.connect(delayNode);
    delayNode.connect(masterGain);
    delayNode.connect(delayFeedback);
    delayFeedback.connect(delayNode);

    // Master -> analysis -> monitor / recording (analyser passes audio through untouched)
    masterGain.connect(analyser);
    analyser.connect(monitorGain);
    monitorGain.connect(ctx.destination);
    analyser.connect(recordDest);

    // ---- Publish node references ----
    this.inputGain = inputGain;
    this.highPass = highPass;
    this.autotuneNode = autotuneNode;
    this.lowShelf = lowShelf;
    this.peaking = peaking;
    this.highShelf = highShelf;
    this.compressor = compressor;
    this.dryGain = dryGain;
    this.reverbSend = reverbSend;
    this.reverbSendHighPass = reverbSendHighPass;
    this.convolver = convolver;
    this.reverbToneShelf = reverbToneShelf;
    this.delaySend = delaySend;
    this.delayNode = delayNode;
    this.delayFeedback = delayFeedback;
    this.masterGain = masterGain;
    this.analyser = analyser;
    this.monitorGain = monitorGain;
    this.recordDest = recordDest;

    // Initial reverb impulse (force regeneration on the first applyFxInternal pass).
    this.lastReverbDecaySec = clamp(
      finiteOr(fx.reverbDecaySec, 1.2),
      MIN_REVERB_DECAY_SEC,
      MAX_REVERB_DECAY_SEC
    );
    const wet = clamp(finiteOr(fx.reverbWet, 0.18), 0, 1);
    const decay = this.lastReverbDecaySec;
    convolver.buffer = createReverbImpulseResponse(
      ctx,
      wet > 0.001 ? decay : 1.6,
      REVERB_PRE_DELAY_MS,
      REVERB_DAMPING_HZ
    );
    if (wet <= 0.001) {
      // Nothing audible yet — remember the real decay so it is built once reverb is raised.
      this.lastReverbDecaySec = -1;
    }
  }

  private attachStream(stream: MediaStream, track: MediaStreamTrack): void {
    if (!this.ctx || !this.inputGain) return;
    const source = this.ctx.createMediaStreamSource(stream);
    source.connect(this.inputGain);
    this.source = source;
    this.bindTrackEnded(stream, track);
  }

  private bindTrackEnded(stream: MediaStream, track: MediaStreamTrack): void {
    track.onended = () => {
      if (this.stream !== stream) return;
      // Device unplugged or permission revoked: tear down, then leave a helpful error in the store.
      this.stopMic();
      useAppStore.getState().setMicStatus(
        'error',
        'The microphone disconnected or stopped sending audio. Reconnect it and press Connect Mic to resume.'
      );
    };
  }

  private attachDeviceListener(): void {
    if (this.deviceListenerAttached) return;
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (md && typeof md.addEventListener === 'function') {
      md.addEventListener('devicechange', this.handleDeviceChange);
      this.deviceListenerAttached = true;
    }
  }

  private releaseResources(): void {
    this.stopAnalyserLoop();

    const autotune = this.autotuneNode;
    if (autotune) {
      autotune.port.onmessage = null;
      autotune.onprocessorerror = null;
      try {
        autotune.port.close();
      } catch {
        /* port already closed */
      }
    }

    const nodes: Array<AudioNode | null> = [
      this.source,
      this.inputGain,
      this.highPass,
      autotune,
      this.lowShelf,
      this.peaking,
      this.highShelf,
      this.compressor,
      this.dryGain,
      this.reverbSend,
      this.reverbSendHighPass,
      this.convolver,
      this.reverbToneShelf,
      this.delaySend,
      this.delayNode,
      this.delayFeedback,
      this.masterGain,
      this.analyser,
      this.monitorGain,
      this.recordDest,
    ];
    for (const node of nodes) {
      if (!node) continue;
      try {
        node.disconnect();
      } catch {
        /* already disconnected */
      }
    }

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.onended = null;
        track.stop();
      }
    }

    const ctx = this.ctx;
    this.ctx = null;
    this.stream = null;
    this.source = null;
    this.inputGain = null;
    this.highPass = null;
    this.autotuneNode = null;
    this.lowShelf = null;
    this.peaking = null;
    this.highShelf = null;
    this.compressor = null;
    this.dryGain = null;
    this.reverbSend = null;
    this.reverbSendHighPass = null;
    this.convolver = null;
    this.reverbToneShelf = null;
    this.delaySend = null;
    this.delayNode = null;
    this.delayFeedback = null;
    this.masterGain = null;
    this.analyser = null;
    this.monitorGain = null;
    this.recordDest = null;
    this.lastReverbDecaySec = -1;
    this.activeInputId = '';

    if (ctx && ctx.state !== 'closed') {
      void ctx.close().catch(() => undefined);
    }
  }

  // -------------------------------------------------------------------------
  // Telemetry / analyser polling
  // -------------------------------------------------------------------------

  private handleTelemetry(msg: AutotuneTelemetryMessage | null | undefined): void {
    if (!msg || typeof msg.detectedHz !== 'number') return;
    const frame = this.telemetryScratch;
    frame.timestamp = typeof performance !== 'undefined' ? performance.now() / 1000 : 0;
    frame.detectedHz = finiteOr(msg.detectedHz, 0);
    frame.targetHz = finiteOr(msg.targetHz, 0);
    frame.detectedMidi = finiteOr(msg.detectedMidi, 0);
    frame.targetMidi = finiteOr(msg.targetMidi, 0);
    frame.centsError = finiteOr(msg.centsError, 0);
    frame.clarity = finiteOr(msg.clarity, 0);
    frame.rms = finiteOr(msg.rms, 0);
    frame.voiced = Boolean(msg.voiced);
    frame.gateOpen = Boolean(msg.gateOpen);
    frame.pitchRatio = finiteOr(msg.pitchRatio, 1);
    telemetryBuffer.pushFrame(frame);
  }

  private pollAnalyser(): void {
    const analyser = this.analyser;
    if (!analyser || !this.ctx) return;
    this.lastAnalyserTickMs = nowMs();
    if (this.muted) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    try {
      analyser.getByteFrequencyData(telemetryBuffer.spectrum as Uint8Array<ArrayBuffer>);
    } catch {
      /* analyser momentarily unavailable during teardown */
    }
  }

  private startAnalyserLoop(): void {
    this.stopAnalyserLoop();
    if (typeof window === 'undefined') return;
    this.lastAnalyserTickMs = nowMs();

    if (typeof window.requestAnimationFrame === 'function') {
      const tick = (): void => {
        this.rafId = null;
        if (!this.analyser || !this.ctx) return;
        this.pollAnalyser();
        this.rafId = window.requestAnimationFrame(tick);
      };
      this.rafId = window.requestAnimationFrame(tick);
    }

    // Watchdog: headless automation, fully occluded windows and some stalled compositors stop
    // delivering rAF callbacks. Poll at ~10 Hz only when rAF has gone quiet so the spectrum and
    // VU meters keep updating; with a healthy rAF loop this interval is a no-op.
    if (typeof window.setInterval === 'function') {
      this.analyserWatchdogId = window.setInterval(() => {
        if (nowMs() - this.lastAnalyserTickMs > 120) this.pollAnalyser();
      }, 100);
    }
  }

  private stopAnalyserLoop(): void {
    if (this.rafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
    if (
      this.analyserWatchdogId !== null &&
      typeof window !== 'undefined' &&
      typeof window.clearInterval === 'function'
    ) {
      window.clearInterval(this.analyserWatchdogId);
    }
    this.analyserWatchdogId = null;
  }

  // -------------------------------------------------------------------------
  // Accessors
  // -------------------------------------------------------------------------

  getContext(): AudioContext | null {
    return this.ctx;
  }

  /** Processed vocal stream for 'vocals' recordings (null until the mic graph is running). */
  getRecordStream(): MediaStream | null {
    return this.recordDest ? this.recordDest.stream : null;
  }

  /** The MediaStreamAudioDestinationNode feeding `getRecordStream()`. */
  getVocalRecordNode(): MediaStreamAudioDestinationNode | null {
    return this.recordDest;
  }
}

/** Shared application-wide AudioEngine singleton. */
export const audioEngine = new AudioEngine();

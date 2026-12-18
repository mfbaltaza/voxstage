/**
 * VOXSTAGE — TabKeyDetector
 * -------------------------
 * Captures Chromium tab audio via getDisplayMedia (audio only — video tracks are
 * stopped immediately) and runs it through a RealtimeKeyDetector to detect the
 * musical key of whatever is playing in the shared tab.
 *
 * Design notes:
 *  - The analyser/source graph is NEVER connected to ctx.destination, so there is
 *    zero double-audio / echo of the tab being monitored.
 *  - DSP runs at ~10–12 Hz; Zustand updates are throttled to ~5 Hz (plus
 *    immediate updates when the detected key/stability changes).
 *  - `liveChromaBuffer` is updated smoothly every animation frame so the 12-bar
 *    chromagram meter can read it via rAF with zero React re-renders.
 *  - Optional Auto-Apply writes a stable, high-confidence key into the store's
 *    autotune key/scale once per detected key.
 */

import { useAppStore } from '../store/useAppStore';
import type { KeyDetectorStatus } from '../types';
import { RealtimeKeyDetector, CHROMA_BINS } from '../music/keyDetector';

/** Smoothly-updated 12-bin chroma snapshot for 60fps rAF meter UIs. */
export const liveChromaBuffer = new Float32Array(CHROMA_BINS);

/** Minimum confidence required before auto-apply changes the autotune key. */
export const AUTO_APPLY_CONFIDENCE_THRESHOLD = 0.72;

const FFT_SIZE = 8192;
const SMOOTHING_TIME_CONSTANT = 0.6;
const MIN_DECIBELS = -90;
const MAX_DECIBELS = -10;

/** How often the DSP detector consumes a fresh FFT frame (ms). */
const DSP_INTERVAL_MS = 90;
/** How often the store is updated during continuous listening (ms). */
const STORE_INTERVAL_MS = 190;
/** Per-frame visual lerp factor toward the latest chroma while signal is present. */
const CHROMA_ATTACK = 0.28;
/** Per-frame visual decay factor toward zero while silent. */
const CHROMA_DECAY = 0.12;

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

function errorText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return typeof err === 'string' ? err : 'unknown error';
}

function describeDisplayError(err: unknown): string {
  const name = errorName(err);
  switch (name) {
    case 'NotAllowedError':
    case 'AbortError':
      return 'Tab audio sharing was cancelled or permission was denied.';
    case 'NotSupportedError':
      return 'Tab audio capture is not supported in this browser.';
    case 'NotReadableError':
      return 'The browser could not start capturing the tab audio.';
    case 'TypeError':
      return 'The browser rejected the tab-audio capture request.';
    default:
      return `Could not capture tab audio: ${errorText(err)}`;
  }
}

/** True for Chromium-based browsers (Chrome, Edge, Opera, Brave, ...) where tab audio capture works. */
function isChromiumBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (!/Chrome|Chromium|Edg|OPR/i.test(ua)) return false;
  if (/Firefox/i.test(ua)) return false;
  return true;
}

function zeroChromaBuffer(): void {
  liveChromaBuffer.fill(0);
}

export class TabKeyDetector {
  private readonly detector = new RealtimeKeyDetector();

  private status: KeyDetectorStatus = 'idle';
  private requesting = false;
  private listening = false;

  /** Monotonic token used to invalidate in-flight start() calls when stop() runs. */
  private sessionToken = 0;

  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private freqBuffer: Float32Array<ArrayBuffer> | null = null;
  private endedHandler: (() => void) | null = null;

  private rafId: number | null = null;
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private rafLastTs = 0;

  private lastDspAt = 0;
  private lastStoreAt = 0;

  /** Latest chroma produced by the DSP (target for liveChromaBuffer). */
  private latestChroma: Float32Array = new Float32Array(CHROMA_BINS);
  private hasLatestSignal = false;

  private lastPushedSignature = '';

  // -------------------------------------------------------------------------
  // Capabilities / status
  // -------------------------------------------------------------------------

  isSupported(): boolean {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
    if (window.isSecureContext === false) return false;
    if (typeof AudioContext === 'undefined') return false;
    const md = navigator.mediaDevices;
    if (!md || typeof md.getDisplayMedia !== 'function') return false;
    return isChromiumBrowser();
  }

  getStatus(): KeyDetectorStatus {
    return this.status;
  }

  // -------------------------------------------------------------------------
  // Start / stop / reset
  // -------------------------------------------------------------------------

  async start(): Promise<void> {
    if (this.requesting || this.listening) return;

    if (!this.isSupported()) {
      this.status = 'unsupported';
      useAppStore.getState().setKeyDetection({
        status: 'unsupported',
        error:
          'Live tab-audio key detection requires a Chromium browser (Chrome, Edge, Brave, Opera) over HTTPS or localhost.',
      });
      return;
    }

    const token = ++this.sessionToken;
    this.requesting = true;
    this.status = 'requesting';
    useAppStore.getState().setKeyDetection({ status: 'requesting', error: null });

    const options = {
      video: true,
      audio: true,
      // Do NOT combine preferCurrentTab with selfBrowserSurface: 'exclude' —
      // Chromium rejects that pair with a TypeError.
      preferCurrentTab: true,
      surfaceSwitching: 'include',
      systemAudio: 'include',
    } as DisplayMediaStreamOptions;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia(options);
    } catch (err) {
      if (token !== this.sessionToken) return; // stop() ran while picker was open
      this.requesting = false;
      const name = errorName(err);
      if (name === 'NotAllowedError' || name === 'AbortError') {
        this.status = 'idle';
        useAppStore.getState().setKeyDetection({ status: 'idle', error: null });
      } else {
        this.status = 'error';
        useAppStore.getState().setKeyDetection({
          status: 'error',
          error: describeDisplayError(err),
        });
      }
      return;
    }

    // stop() was called while the picker was open — tear down the late stream immediately.
    if (token !== this.sessionToken) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          /* ignore */
        }
      }
      return;
    }

    // Video is never needed — stop and remove all video tracks right away.
    for (const videoTrack of stream.getVideoTracks()) {
      try {
        videoTrack.stop();
      } catch {
        /* ignore */
      }
      try {
        stream.removeTrack(videoTrack);
      } catch {
        /* ignore */
      }
    }

    const audioTracks = stream.getAudioTracks().filter((t) => t.readyState === 'live');
    if (audioTracks.length === 0) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          /* ignore */
        }
      }
      this.requesting = false;
      this.status = 'error';
      useAppStore.getState().setKeyDetection({
        status: 'error',
        error:
          'No tab audio was shared. Pick the tab playing music and enable "Share tab audio", then try again.',
      });
      return;
    }

    let ctx: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let analyser: AnalyserNode | null = null;
    try {
      ctx = new AudioContext({ latencyHint: 'interactive' });
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => undefined);
      }

      if (token !== this.sessionToken) {
        void ctx.close().catch(() => undefined);
        for (const track of stream.getTracks()) {
          try {
            track.stop();
          } catch {
            /* ignore */
          }
        }
        return;
      }

      source = ctx.createMediaStreamSource(new MediaStream(audioTracks));
      analyser = ctx.createAnalyser();
      analyser.fftSize = FFT_SIZE;
      analyser.smoothingTimeConstant = SMOOTHING_TIME_CONSTANT;
      analyser.minDecibels = MIN_DECIBELS;
      analyser.maxDecibels = MAX_DECIBELS;

      // Source -> analyser ONLY. Never connect to ctx.destination (zero double-audio / echo).
      source.connect(analyser);
    } catch (err) {
      if (analyser) {
        try {
          analyser.disconnect();
        } catch {
          /* ignore */
        }
      }
      if (source) {
        try {
          source.disconnect();
        } catch {
          /* ignore */
        }
      }
      if (ctx && ctx.state !== 'closed') {
        void ctx.close().catch(() => undefined);
      }
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          /* ignore */
        }
      }
      if (token !== this.sessionToken) return;
      this.requesting = false;
      this.status = 'error';
      useAppStore.getState().setKeyDetection({
        status: 'error',
        error: `Could not start tab-audio analysis: ${errorText(err)}`,
      });
      return;
    }

    // Commit active resources.
    this.requesting = false;
    this.listening = true;
    this.status = 'listening';
    this.stream = stream;
    this.ctx = ctx;
    this.source = source;
    this.analyser = analyser;
    this.freqBuffer = new Float32Array(new ArrayBuffer(analyser.frequencyBinCount * 4)) as Float32Array<ArrayBuffer>;

    // If the user clicks the browser's native "Stop sharing" button, stop cleanly.
    const endedHandler = (): void => {
      if (this.endedHandler !== endedHandler) return;
      this.stop();
    };
    this.endedHandler = endedHandler;
    for (const track of audioTracks) {
      track.addEventListener('ended', endedHandler);
    }

    // Reset DSP + store reading before starting the loop.
    this.detector.reset();
    zeroChromaBuffer();
    this.latestChroma.fill(0);
    this.hasLatestSignal = false;
    this.lastDspAt = 0;
    this.lastStoreAt = 0;
    this.lastPushedSignature = '';
    useAppStore.getState().resetKeyDetectionReading();
    useAppStore.getState().setKeyDetection({ status: 'listening', error: null });

    this.startLoop();
  }

  stop(): void {
    // Invalidate any in-flight getDisplayMedia/start flow.
    this.sessionToken++;

    const wasActive =
      this.requesting ||
      this.listening ||
      this.stream !== null ||
      this.ctx !== null ||
      this.rafId !== null ||
      this.intervalId !== null;

    this.requesting = false;
    this.listening = false;
    this.status = 'idle';

    this.stopLoop();
    this.detachListeners();

    if (this.source) {
      try {
        this.source.disconnect();
      } catch {
        /* ignore */
      }
      this.source = null;
    }
    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {
        /* ignore */
      }
      this.analyser = null;
    }
    this.freqBuffer = null;

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          /* ignore */
        }
      }
      this.stream = null;
    }

    const ctx = this.ctx;
    this.ctx = null;
    if (ctx && ctx.state !== 'closed') {
      void ctx.close().catch(() => undefined);
    }

    zeroChromaBuffer();
    this.latestChroma.fill(0);
    this.hasLatestSignal = false;

    // Update store (idempotent; keep autoApply and last reading, just mark idle).
    const store = useAppStore.getState();
    store.setKeyDetection({ status: 'idle', error: null, hasSignal: false });
    if (wasActive) {
      this.lastPushedSignature = '';
    }
  }

  reset(): void {
    this.detector.reset();
    zeroChromaBuffer();
    this.latestChroma.fill(0);
    this.hasLatestSignal = false;
    this.lastPushedSignature = '';
    useAppStore.getState().resetKeyDetectionReading();
  }

  // -------------------------------------------------------------------------
  // Analysis loop
  // -------------------------------------------------------------------------

  private startLoop(): void {
    this.stopLoop();
    this.rafLastTs = 0;
    const hasRaf = typeof requestAnimationFrame === 'function';
    if (hasRaf) {
      const tick = (ts: number): void => {
        if (!this.listening) return;
        this.rafId = requestAnimationFrame(tick);
        // rAF already targets ~60fps; guard against double-fire bursts.
        if (ts - this.rafLastTs < 8) return;
        this.rafLastTs = ts;
        this.onFrame();
      };
      this.rafId = requestAnimationFrame(tick);
    } else {
      this.intervalId = setInterval(() => this.onFrame(), 16);
    }
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.rafId);
      }
      this.rafId = null;
    }
    if (this.intervalId !== null) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  private onFrame(): void {
    if (!this.listening) return;
    const analyser = this.analyser;
    const ctx = this.ctx;
    const freqBuffer = this.freqBuffer;
    if (!analyser || !ctx || !freqBuffer) return;

    const now = nowMs();

    // 1. DSP at ~10–12 Hz.
    if (now - this.lastDspAt >= DSP_INTERVAL_MS) {
      this.lastDspAt = now;
      try {
        analyser.getFloatFrequencyData(freqBuffer);
      } catch (err) {
        console.error('[VOXSTAGE] Failed to read analyser data:', err);
        return;
      }

      const snapshot = this.detector.processFloatFrequencyData(
        freqBuffer,
        ctx.sampleRate,
        analyser.fftSize
      );

      // Keep a local copy of the latest chroma (snapshot arrays may be reused internally).
      const chroma = snapshot.chroma;
      const n = Math.min(this.latestChroma.length, chroma.length);
      for (let i = 0; i < n; i++) {
        const v = chroma[i];
        this.latestChroma[i] = Number.isFinite(v) ? v : 0;
      }
      for (let i = n; i < this.latestChroma.length; i++) {
        this.latestChroma[i] = 0;
      }
      this.hasLatestSignal = snapshot.hasSignal;

      this.pushStoreUpdate(snapshot, now);
    }

    // 2. Smooth visual chroma every animation frame.
    const attack = CHROMA_ATTACK;
    const decay = CHROMA_DECAY;
    if (this.hasLatestSignal) {
      for (let i = 0; i < liveChromaBuffer.length; i++) {
        const target = this.latestChroma[i] ?? 0;
        liveChromaBuffer[i] += (target - liveChromaBuffer[i]) * attack;
      }
    } else {
      for (let i = 0; i < liveChromaBuffer.length; i++) {
        liveChromaBuffer[i] -= liveChromaBuffer[i] * decay;
        if (liveChromaBuffer[i] < 0.0005) liveChromaBuffer[i] = 0;
      }
    }
  }

  private pushStoreUpdate(
    snapshot: ReturnType<RealtimeKeyDetector['processFloatFrequencyData']>,
    now: number
  ): void {
    const store = useAppStore.getState();
    const state = store.keyDetection;

    const signature = `${snapshot.detectedKeyRoot ?? '-'}:${snapshot.detectedScale ?? '-'}:${
      snapshot.isStable ? 1 : 0
    }:${snapshot.hasSignal ? 1 : 0}`;
    const keyChanged = signature !== this.lastPushedSignature;
    const due = now - this.lastStoreAt >= STORE_INTERVAL_MS;
    if (!keyChanged && !due) return;

    this.lastStoreAt = now;
    this.lastPushedSignature = signature;

    const patch: Parameters<typeof store.setKeyDetection>[0] = {
      detectedKeyRoot: snapshot.detectedKeyRoot,
      detectedScale: snapshot.detectedScale,
      confidence: snapshot.confidence,
      candidates: snapshot.candidates,
      isStable: snapshot.isStable,
      hasSignal: snapshot.hasSignal,
      framesAnalyzed: snapshot.framesAnalyzed,
    };

    // Auto-apply: stable + high confidence + concrete key/scale.
    if (
      state.autoApply &&
      snapshot.isStable &&
      snapshot.confidence >= AUTO_APPLY_CONFIDENCE_THRESHOLD &&
      snapshot.detectedKeyRoot !== null &&
      snapshot.detectedScale !== null
    ) {
      const keySig = `${snapshot.detectedKeyRoot}:${snapshot.detectedScale}`;
      if (keySig !== state.lastAutoAppliedKey) {
        store.setKeyScale(snapshot.detectedKeyRoot, snapshot.detectedScale);
        patch.lastAutoAppliedKey = keySig;
      }
    }

    store.setKeyDetection(patch);
  }

  private detachListeners(): void {
    const handler = this.endedHandler;
    if (!handler) return;
    this.endedHandler = null;
    if (this.stream) {
      for (const track of this.stream.getAudioTracks()) {
        try {
          track.removeEventListener('ended', handler);
        } catch {
          /* ignore */
        }
      }
    }
  }
}

/** Shared application-wide TabKeyDetector singleton. */
export const tabKeyDetector = new TabKeyDetector();

/**
 * VOXSTAGE — RecorderEngine
 * -------------------------
 * Records takes with MediaRecorder in two modes:
 *
 *  - 'vocals' : the processed vocal stream from AudioEngine's RecordDestination
 *               (autotune + gate + EQ + compressor + reverb/delay + vocal volume).
 *  - 'mix'    : Chromium tab-audio capture (getDisplayMedia) mixed with the
 *               processed vocal inside a dedicated MediaStreamAudioDestinationNode.
 *               Video tracks are stopped immediately after the picker resolves.
 *
 * The engine owns the recording lifecycle and mirrors it into the Zustand store
 * (`isRecording`, `recordingStartTime`, `recordingMode`, `lastRecording`).
 */

import { audioEngine } from './AudioEngine';
import { useAppStore } from '../store/useAppStore';
import type { RecordingMode, SavedRecording } from '../types';

/** Preferred container/codec candidates, probed in order ('' = let the browser choose). */
const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', ''] as const;

const TIMESLICE_MS = 250;
const AUDIO_BITS_PER_SECOND = 128_000;
const MIX_TAB_GAIN = 0.85;

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function errorText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return typeof err === 'string' ? err : 'unknown error';
}

function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  for (const candidate of MIME_CANDIDATES) {
    if (candidate === '') return '';
    try {
      if (MediaRecorder.isTypeSupported(candidate)) return candidate;
    } catch {
      /* keep probing */
    }
  }
  return '';
}

function extForMime(mimeType: string): string {
  const m = (mimeType || '').toLowerCase();
  if (m.includes('mp4') || m.includes('m4a')) return 'm4a';
  if (m.includes('ogg')) return 'ogg';
  if (m.includes('wav')) return 'wav';
  if (m.includes('mpeg')) return 'mp3';
  return 'webm';
}

function describeDisplayError(err: unknown): string {
  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name ?? '')
      : '';
  switch (name) {
    case 'NotAllowedError':
    case 'AbortError':
      return 'tab sharing was cancelled or permission was denied.';
    case 'NotSupportedError':
      return 'tab audio capture is not supported in this browser.';
    case 'NotReadableError':
      return 'the browser could not start capturing the tab.';
    case 'TypeError':
      return 'the browser rejected the tab-audio capture request.';
    default:
      return errorText(err);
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

export class RecorderEngine {
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private mode: RecordingMode = 'vocals';
  private trackTitle = '';
  private startedAt = 0;
  private startedAtPerf = 0;
  private activeMimeType = 'audio/webm';
  private fileExt = 'webm';
  private activeStream: MediaStream | null = null;
  private activeStreamEndedHandler: (() => void) | null = null;

  // Mix-mode resources (dedicated context + destination for tab audio + vocals)
  private mixCtx: AudioContext | null = null;
  private mixNodes: AudioNode[] = [];
  private tabStream: MediaStream | null = null;

  // -------------------------------------------------------------------------
  // Capabilities
  // -------------------------------------------------------------------------

  /**
   * Whether 'mix' recording (tab audio + processed vocals) is available.
   * Requires Chromium's getDisplayMedia audio capture, MediaRecorder and a secure context.
   */
  isMixSupported(): boolean {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
    if (window.isSecureContext === false) return false;
    if (typeof MediaRecorder === 'undefined' || typeof AudioContext === 'undefined') return false;
    const md = navigator.mediaDevices;
    if (!md || typeof md.getDisplayMedia !== 'function') return false;
    return isChromiumBrowser();
  }

  // -------------------------------------------------------------------------
  // Start / stop
  // -------------------------------------------------------------------------

  /**
   * Start a new take.
   * @param mode       'vocals' = processed vocal only, 'mix' = tab audio + processed vocal.
   * @param trackTitle Title attached to the saved recording.
   */
  async start(mode: RecordingMode, trackTitle: string): Promise<void> {
    if (typeof MediaRecorder === 'undefined') {
      throw new Error('Audio recording is not supported in this browser.');
    }
    if (this.recorder && this.recorder.state !== 'inactive') {
      throw new Error('A recording is already in progress. Stop it before starting a new take.');
    }
    this.cleanupSession();

    const vocalStream = audioEngine.getRecordStream();
    if (!vocalStream || vocalStream.getAudioTracks().length === 0) {
      throw new Error('No microphone signal yet. Connect your microphone first, then press Record.');
    }

    if (mode === 'mix' && !this.isMixSupported()) {
      throw new Error(
        'Mix recording (tab audio + vocals) requires a Chromium-based browser with tab-audio sharing over HTTPS or localhost.'
      );
    }

    const recordStream = mode === 'mix' ? await this.startMixCapture(vocalStream) : vocalStream;

    const chosenMime = pickRecorderMimeType();
    let recorder: MediaRecorder;
    try {
      const options: MediaRecorderOptions = { audioBitsPerSecond: AUDIO_BITS_PER_SECOND };
      if (chosenMime) options.mimeType = chosenMime;
      recorder = new MediaRecorder(recordStream, options);
    } catch (err) {
      this.cleanupMix();
      throw new Error(`Could not start the recorder: ${errorText(err)}`);
    }

    const resolvedMime = recorder.mimeType || chosenMime || 'audio/webm';
    this.recorder = recorder;
    this.chunks = [];
    this.mode = mode;
    this.trackTitle = (trackTitle || '').trim() || 'Untitled performance';
    this.activeStream = recordStream;
    this.startedAt = Date.now();
    this.startedAtPerf = nowMs();
    this.activeMimeType = resolvedMime;
    this.fileExt = extForMime(resolvedMime);

    recorder.ondataavailable = (event: BlobEvent) => {
      if (this.recorder === recorder && event.data && event.data.size > 0) {
        this.chunks.push(event.data);
      }
    };

    recorder.onerror = () => {
      if (this.recorder !== recorder) return;
      // Per spec `stop` follows `error`; reset engine + UI state on the next tick if the recorder is dead.
      globalThis.setTimeout(() => {
        if (this.recorder !== recorder || recorder.state !== 'inactive') return;
        this.cleanupSession();
        const store = useAppStore.getState();
        store.setRecordingState(false, null);
        store.setMicStatus(
          store.micStatus,
          'Recording stopped unexpectedly because of a recorder error. Please try again.'
        );
      }, 0);
    };

    try {
      recorder.start(TIMESLICE_MS);
    } catch (err) {
      this.recorder = null;
      recorder.ondataavailable = null;
      recorder.onerror = null;
      this.activeStream = null;
      this.chunks = [];
      this.cleanupMix();
      throw new Error(`Could not start the recorder: ${errorText(err)}`);
    }

    // If the capture track ends (user presses the browser's "Stop sharing" button, or the mic is
    // torn down), finalize the take automatically instead of leaving the UI stuck in "recording".
    const endedHandler = (): void => {
      if (this.recorder === recorder) {
        void this.stop().catch((err) => {
          console.error('[VOXSTAGE] Failed to finalize recording after capture ended:', err);
        });
      }
    };
    this.activeStreamEndedHandler = endedHandler;
    for (const track of recordStream.getAudioTracks()) {
      track.addEventListener('ended', endedHandler);
    }
    if (this.tabStream) {
      for (const track of this.tabStream.getAudioTracks()) {
        track.addEventListener('ended', endedHandler);
      }
    }

    const store = useAppStore.getState();
    store.setRecordingMode(mode);
    store.setRecordingState(true, this.startedAt);
  }

  /**
   * Stop the active take, encode the buffered chunks into a SavedRecording and
   * store it in `lastRecording`. Returns null when nothing was recorded.
   */
  async stop(): Promise<SavedRecording | null> {
    const recorder = this.recorder;
    if (!recorder) {
      this.cleanupMix();
      this.activeStream = null;
      return null;
    }

    if (recorder.state === 'inactive') {
      this.cleanupSession();
      useAppStore.getState().setRecordingState(false, null);
      return null;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        resolve();
      };
      recorder.onstop = finish;
      try {
        recorder.stop();
      } catch {
        finish();
      }
      // Safety net: never leave the UI hanging if the browser fails to deliver `stop`.
      globalThis.setTimeout(finish, 2000);
    });

    const chunks = this.chunks;
    this.chunks = [];
    this.recorder = null;
    recorder.ondataavailable = null;
    recorder.onerror = null;
    recorder.onstop = null;

    const durationPerf = Math.max(0, (nowMs() - this.startedAtPerf) / 1000);
    const mode = this.mode;
    const trackTitle = this.trackTitle;
    const createdAt = this.startedAt;
    const mimeType = this.activeMimeType || 'audio/webm';
    const fileExt = this.fileExt || extForMime(mimeType);

    // Detach capture listeners, stop tab sharing and close the mix context.
    this.cleanupMix();
    this.activeStream = null;

    const store = useAppStore.getState();
    store.setRecordingState(false, null);

    const totalBytes = chunks.reduce((sum, chunk) => sum + chunk.size, 0);
    if (chunks.length === 0 || totalBytes === 0) {
      // Nothing was captured (e.g. stopped within the first timeslice).
      return null;
    }

    // MediaRecorder writes the container header at the start of the first chunk, so
    // appending the timesliced chunks in order yields a valid webm / mp4 audio file.
    const blob = new Blob(chunks, { type: mimeType });
    const blobUrl = URL.createObjectURL(blob);
    const recording: SavedRecording = {
      id: `rec-${createdAt.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      blobUrl,
      blob,
      mimeType,
      fileExt,
      durationSec: Math.round(durationPerf * 100) / 100,
      mode,
      trackTitle,
      createdAt,
    };

    const previousUrl = store.lastRecording?.blobUrl;
    useAppStore.getState().setLastRecording(recording);
    if (previousUrl && previousUrl !== blobUrl) {
      try {
        URL.revokeObjectURL(previousUrl);
      } catch {
        /* ignore */
      }
    }

    return recording;
  }

  // -------------------------------------------------------------------------
  // Mix capture (Chromium tab audio + processed vocals)
  // -------------------------------------------------------------------------

  private async startMixCapture(vocalStream: MediaStream): Promise<MediaStream> {
    const md = navigator.mediaDevices;
    const options = {
      video: true,
      audio: true,
      // Chromium hints: preselect the current tab and offer its audio track.
      // (Do NOT combine preferCurrentTab with selfBrowserSurface: 'exclude' — Chromium rejects
      // that pair as a self-contradictory configuration with a TypeError.)
      preferCurrentTab: true,
      surfaceSwitching: 'include',
      systemAudio: 'include',
    } as DisplayMediaStreamOptions;

    let displayStream: MediaStream;
    try {
      displayStream = await md.getDisplayMedia(options);
    } catch (err) {
      throw new Error(`Tab audio capture was not started: ${describeDisplayError(err)}`);
    }
    this.tabStream = displayStream;

    // Video is never needed — stop the video track(s) immediately so the browser's
    // capture pipeline only carries the shared tab's audio.
    for (const videoTrack of displayStream.getVideoTracks()) {
      videoTrack.stop();
      try {
        displayStream.removeTrack(videoTrack);
      } catch {
        /* ignore */
      }
    }

    const tabAudioTracks = displayStream.getAudioTracks().filter((t) => t.readyState === 'live');
    if (tabAudioTracks.length === 0) {
      this.cleanupMix();
      throw new Error(
        'No tab audio was shared. In the browser prompt pick the VOXSTAGE tab and switch ON "Share tab audio", then try again.'
      );
    }

    try {
      const mixCtx = new AudioContext({ latencyHint: 'interactive' });
      this.mixCtx = mixCtx;
      if (mixCtx.state === 'suspended') {
        await mixCtx.resume().catch(() => undefined);
      }

      const mixDest = mixCtx.createMediaStreamDestination();

      // Shared tab audio (backing track) — slightly under unity so the vocal sits on top.
      const tabSource = mixCtx.createMediaStreamSource(new MediaStream(tabAudioTracks));
      const tabGain = mixCtx.createGain();
      tabGain.gain.value = MIX_TAB_GAIN;

      // Processed vocal stream from the AudioEngine graph.
      const vocalSource = mixCtx.createMediaStreamSource(vocalStream);
      const vocalGain = mixCtx.createGain();
      vocalGain.gain.value = 1.0;

      tabSource.connect(tabGain);
      tabGain.connect(mixDest);
      vocalSource.connect(vocalGain);
      vocalGain.connect(mixDest);

      this.mixNodes = [tabSource, tabGain, vocalSource, vocalGain, mixDest];
      return mixDest.stream;
    } catch (err) {
      this.cleanupMix();
      throw new Error(`Could not mix tab audio with your vocals: ${errorText(err)}`);
    }
  }

  // -------------------------------------------------------------------------
  // Cleanup helpers
  // -------------------------------------------------------------------------

  private detachStreamListeners(): void {
    const handler = this.activeStreamEndedHandler;
    if (!handler) return;
    const streams = [this.activeStream, this.tabStream];
    for (const stream of streams) {
      if (!stream) continue;
      for (const track of stream.getAudioTracks()) {
        track.removeEventListener('ended', handler);
      }
    }
    this.activeStreamEndedHandler = null;
  }

  /** Tear down tab capture, the mix graph and its dedicated AudioContext. */
  private cleanupMix(): void {
    this.detachStreamListeners();

    for (const node of this.mixNodes) {
      try {
        node.disconnect();
      } catch {
        /* already disconnected */
      }
    }
    this.mixNodes = [];

    if (this.tabStream) {
      for (const track of this.tabStream.getTracks()) {
        try {
          track.stop();
        } catch {
          /* ignore */
        }
      }
      this.tabStream = null;
    }

    const ctx = this.mixCtx;
    this.mixCtx = null;
    if (ctx && ctx.state !== 'closed') {
      void ctx.close().catch(() => undefined);
    }
  }

  /** Discard any inactive session state before starting fresh. */
  private cleanupSession(): void {
    this.cleanupMix();
    const recorder = this.recorder;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onerror = null;
      recorder.onstop = null;
    }
    this.recorder = null;
    this.chunks = [];
    this.activeStream = null;
  }
}

/** Shared application-wide RecorderEngine singleton. */
export const recorderEngine = new RecorderEngine();

import type { PitchTelemetryFrame } from '../types';

const HISTORY_SIZE = 320; // ~5.3 seconds at 60Hz

export interface TelemetryBuffer {
  latest: PitchTelemetryFrame;
  history: PitchTelemetryFrame[];
  writeIndex: number;
  count: number;
  frameSeq: number;
  spectrum: Uint8Array;
  playbackTimeSec: number;
  playbackDurationSec: number;
  isPlaying: boolean;
  pushFrame: (frame: PitchTelemetryFrame) => void;
  resetHistory: () => void;
}

function createEmptyFrame(): PitchTelemetryFrame {
  return {
    timestamp: 0,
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

const historyArray: PitchTelemetryFrame[] = Array.from(
  { length: HISTORY_SIZE },
  () => createEmptyFrame()
);

const emptyLatestFrame: PitchTelemetryFrame = createEmptyFrame();

/**
 * Shared mutable telemetry singleton outside React state.
 * AudioWorklet & YouTube clock write here at 30-60Hz;
 * Canvas components (PitchHighway, VU meters, StageBackdrop) read inside rAF
 * with zero React re-renders.
 */
export const telemetryBuffer: TelemetryBuffer = {
  latest: emptyLatestFrame,
  history: historyArray,
  writeIndex: 0,
  count: 0,
  frameSeq: 0,
  spectrum: new Uint8Array(64),
  playbackTimeSec: 0,
  playbackDurationSec: 0,
  isPlaying: false,

  pushFrame(frame: PitchTelemetryFrame) {
    const slot = this.history[this.writeIndex];
    slot.timestamp = frame.timestamp;
    slot.detectedHz = frame.detectedHz;
    slot.targetHz = frame.targetHz;
    slot.detectedMidi = frame.detectedMidi;
    slot.targetMidi = frame.targetMidi;
    slot.centsError = frame.centsError;
    slot.clarity = frame.clarity;
    slot.rms = frame.rms;
    slot.voiced = frame.voiced;
    slot.gateOpen = frame.gateOpen;
    slot.pitchRatio = frame.pitchRatio;

    // Point `latest` at the pre-allocated ring slot so callers can reuse
    // scratch frame objects with zero per-frame allocations.
    this.latest = slot;
    this.writeIndex = (this.writeIndex + 1) % HISTORY_SIZE;
    if (this.count < HISTORY_SIZE) this.count++;
    this.frameSeq++;
  },

  resetHistory() {
    this.writeIndex = 0;
    this.count = 0;
    emptyLatestFrame.timestamp = 0;
    emptyLatestFrame.detectedHz = 0;
    emptyLatestFrame.targetHz = 0;
    emptyLatestFrame.detectedMidi = 0;
    emptyLatestFrame.targetMidi = 0;
    emptyLatestFrame.centsError = 0;
    emptyLatestFrame.clarity = 0;
    emptyLatestFrame.rms = 0;
    emptyLatestFrame.voiced = false;
    emptyLatestFrame.gateOpen = false;
    emptyLatestFrame.pitchRatio = 1;
    this.latest = emptyLatestFrame;
  },
};

export const TELEMETRY_HISTORY_SIZE = HISTORY_SIZE;

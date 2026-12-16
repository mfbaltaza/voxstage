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

/**
 * Shared mutable telemetry singleton outside React state.
 * AudioWorklet & YouTube clock write here at 30-60Hz;
 * Canvas components (PitchHighway, VU meters, StageBackdrop) read inside rAF
 * with zero React re-renders.
 */
export const telemetryBuffer: TelemetryBuffer = {
  latest: createEmptyFrame(),
  history: historyArray,
  writeIndex: 0,
  count: 0,
  frameSeq: 0,
  spectrum: new Uint8Array(64),
  playbackTimeSec: 0,
  playbackDurationSec: 0,
  isPlaying: false,

  pushFrame(frame: PitchTelemetryFrame) {
    this.latest = frame;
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

    this.writeIndex = (this.writeIndex + 1) % HISTORY_SIZE;
    if (this.count < HISTORY_SIZE) this.count++;
    this.frameSeq++;
  },

  resetHistory() {
    this.writeIndex = 0;
    this.count = 0;
    this.latest = createEmptyFrame();
  },
};

export const TELEMETRY_HISTORY_SIZE = HISTORY_SIZE;

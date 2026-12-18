export type NoteName =
  | 'C'
  | 'C#'
  | 'D'
  | 'Eb'
  | 'E'
  | 'F'
  | 'F#'
  | 'G'
  | 'Ab'
  | 'A'
  | 'Bb'
  | 'B';

export type ScaleId =
  | 'chromatic'
  | 'major'
  | 'minor'
  | 'pentatonicMajor'
  | 'pentatonicMinor'
  | 'blues'
  | 'dorian'
  | 'mixolydian';

export type VocalPresetId =
  | 'studio'
  | 'pop'
  | 'tpain'
  | 'concert'
  | 'radio'
  | 'acoustic'
  | 'bypass'
  | 'custom';

export type StageLayoutMode = 'theater' | 'backdrop' | 'pip';

export type RightRailTab = 'studio' | 'queue';

export type RecordingMode = 'vocals' | 'mix';

export type JudgmentTier = 'PERFECT' | 'GREAT' | 'ON_KEY' | 'OFF' | null;

export interface VocalFxParams {
  // Autotune
  autotuneEnabled: boolean;
  keyRoot: number; // 0 = C .. 11 = B
  scale: ScaleId;
  retuneSpeedMs: number; // 0 (hard snap) .. 250 (gentle)
  correctionStrength: number; // 0 .. 1
  humanize: number; // 0 .. 1
  lowLatencyWindow: boolean; // true = 1024, false = 1536

  // Gate & Input
  inputGainDb: number; // -12 .. +18
  gateOpenDb: number; // -60 .. -20
  gateCloseDb: number; // -70 .. -25

  // 3-Band EQ
  eqLowDb: number; // -12 .. +12 (180 Hz shelf)
  eqMidDb: number; // -12 .. +12 (2.5 kHz peaking)
  eqHighDb: number; // -12 .. +12 (8 kHz shelf)

  // Compressor
  compThresholdDb: number; // -40 .. 0
  compRatio: number; // 1 .. 12
  compKneeDb: number; // 0 .. 30
  compAttackMs: number; // 1 .. 50
  compReleaseMs: number; // 40 .. 400

  // Reverb & Delay
  reverbWet: number; // 0 .. 1
  reverbDecaySec: number; // 0.3 .. 6.0 (large plate RT60)
  delayWet: number; // 0 .. 1
  delayTimeMs: number; // 50 .. 350
  delayFeedback: number; // 0 .. 0.6

  // Master vocal level
  vocalVolume: number; // 0 .. 1.5
}

export interface TrackItem {
  id: string;
  videoId: string;
  backupVideoIds?: string[];
  title: string;
  artist: string;
  thumbnailUrl: string;
  keyRoot: number;
  scale: ScaleId;
  bpm?: number;
  durationSec?: number;
  lrclibQuery?: { trackName: string; artistName: string };
  notes?: string;
  isCurated?: boolean;
}

export interface LrcLine {
  time: number; // seconds, normalized
  text: string;
}

export interface LyricsDoc {
  videoId: string;
  source: 'none' | 'lrclib' | 'manual';
  lrclibId?: number;
  trackName?: string;
  artistName?: string;
  durationSec?: number;
  rawLrc: string;
  lines: LrcLine[];
  plainLyrics?: string | null;
  lrcOffsetMs: number;
  userOffsetMs: number;
  skippedLineCount: number;
}

export interface LrclibCandidate {
  id: number;
  trackName: string;
  artistName: string;
  albumName?: string;
  duration: number;
  instrumental: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
}

export interface AudioDeviceInfo {
  deviceId: string;
  label: string;
  kind: 'audioinput' | 'audiooutput';
}

export interface PerformanceStats {
  score: number;
  combo: number;
  maxCombo: number;
  multiplier: number;
  stars: number; // 0 .. 5 (fractional allowed)
  stability: number; // 0 .. 1
  accuracyPct: number; // 0 .. 100
  voicedFrames: number;
  onKeyFrames: number;
  lastJudgment: JudgmentTier;
  judgmentSeq: number;
}

export interface SavedRecording {
  id: string;
  blobUrl: string;
  blob: Blob;
  mimeType: string;
  fileExt: string;
  durationSec: number;
  mode: RecordingMode;
  trackTitle: string;
  createdAt: number;
}

export interface HypeEvent {
  id: number;
  emoji: string;
  label?: string;
  xPct: number;
  color: string;
}

export interface PitchTelemetryFrame {
  timestamp: number;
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

export type DetectedScaleId = 'major' | 'minor';

export interface KeyCandidate {
  keyRoot: number; // 0 = C .. 11 = B
  scale: DetectedScaleId;
  correlation: number; // Pearson r in [-1, 1]
  confidence: number; // 0 .. 1
}

export type KeyDetectorStatus =
  | 'idle'
  | 'requesting'
  | 'listening'
  | 'error'
  | 'unsupported';

export interface KeyDetectionState {
  status: KeyDetectorStatus;
  error: string | null;
  autoApply: boolean;
  detectedKeyRoot: number | null;
  detectedScale: DetectedScaleId | null;
  confidence: number; // 0 .. 1
  candidates: KeyCandidate[]; // top 3
  isStable: boolean;
  hasSignal: boolean;
  framesAnalyzed: number;
  lastAutoAppliedKey: string | null;
}

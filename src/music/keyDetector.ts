import type { DetectedScaleId, KeyCandidate } from '../types';
import { hzToMidi } from './scales';

export const CHROMA_BINS = 12;

export const KRUMHANSL_MAJOR_PROFILE: readonly number[] = [
  6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];

export const KRUMHANSL_MINOR_PROFILE: readonly number[] = [
  6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];

export interface ChromaExtractionOptions {
  minHz?: number;
  maxHz?: number;
  minDb?: number;
  energyFloor?: number;
}

export interface ChromaFrameResult {
  chroma: Float32Array;
  energy: number;
  isSilent: boolean;
}

interface ResolvedChromaOptions {
  minHz: number;
  maxHz: number;
  minDb: number;
  energyFloor: number;
}

const DEFAULT_MIN_HZ = 65; // ~C2
const DEFAULT_MAX_HZ = 2000; // ~B6
const DEFAULT_MIN_DB = -75;
const DEFAULT_ENERGY_FLOOR = 1e-8;

const SEMITONE_SIGMA = 0.28;

function resolveChromaOptions(options?: ChromaExtractionOptions): ResolvedChromaOptions {
  const minHz = options?.minHz ?? DEFAULT_MIN_HZ;
  const maxHz = options?.maxHz ?? DEFAULT_MAX_HZ;
  const minDb = options?.minDb ?? DEFAULT_MIN_DB;
  const energyFloor = options?.energyFloor ?? DEFAULT_ENERGY_FLOOR;

  return {
    minHz: Number.isFinite(minHz) && minHz > 0 ? minHz : DEFAULT_MIN_HZ,
    maxHz: Number.isFinite(maxHz) && maxHz > 0 ? maxHz : DEFAULT_MAX_HZ,
    minDb: Number.isFinite(minDb) ? minDb : DEFAULT_MIN_DB,
    energyFloor:
      Number.isFinite(energyFloor) && energyFloor >= 0 ? energyFloor : DEFAULT_ENERGY_FLOOR,
  };
}

function smoothstep(t: number): number {
  const x = t < 0 ? 0 : t > 1 ? 1 : t;
  return x * x * (3 - 2 * x);
}

/**
 * Gentle frequency weighting that emphasizes the musical core (~110 Hz – 1200 Hz)
 * while still giving bass roots down to ~65 Hz meaningful weight.
 */
function frequencyWeight(hz: number): number {
  const bassStart = 65;
  const bassCore = 110;
  const trebleCore = 1200;
  const trebleEnd = 2000;

  if (hz <= bassCore) {
    const t = smoothstep((hz - bassStart) / (bassCore - bassStart));
    return 0.6 + 0.4 * t;
  }
  if (hz <= trebleCore) return 1;
  const t = smoothstep((hz - trebleCore) / (trebleEnd - trebleCore));
  return 1 - 0.45 * t;
}

type ChromaSourceMode = 'db' | 'byte' | 'magnitude';

function extractChromaCore(
  mode: ChromaSourceMode,
  data: Float32Array | Uint8Array | ArrayLike<number>,
  sampleRate: number,
  fftSize: number,
  minDecibels: number,
  maxDecibels: number,
  options: ChromaExtractionOptions | undefined,
  outChroma?: Float32Array
): ChromaFrameResult {
  const chroma = outChroma && outChroma.length >= CHROMA_BINS ? outChroma : new Float32Array(CHROMA_BINS);
  chroma.fill(0);

  const opts = resolveChromaOptions(options);
  const validInput =
    Number.isFinite(sampleRate) &&
    sampleRate > 0 &&
    Number.isFinite(fftSize) &&
    fftSize > 0 &&
    data.length > 0 &&
    opts.maxHz >= opts.minHz &&
    (mode !== 'byte' || maxDecibels > minDecibels);

  if (!validInput) {
    return { chroma, energy: 0, isSilent: true };
  }

  const binHz = sampleRate / fftSize;
  // Include the FFT bin nearest each frequency boundary so e.g. C2 (~65.4 Hz)
  // is not dropped just because its bin center sits a fraction below 65 Hz.
  const startBin = Math.max(1, Math.ceil(opts.minHz / binHz - 0.5));
  const endBin = Math.min(data.length - 1, Math.floor(opts.maxHz / binHz + 0.5));

  let energy = 0;

  for (let bin = startBin; bin <= endBin; bin++) {
    const hz = bin * binHz;

    let magnitude: number;
    if (mode === 'db') {
      const db = (data as Float32Array)[bin];
      if (!Number.isFinite(db) || db <= opts.minDb) continue;
      magnitude = Math.pow(10, db / 20);
    } else if (mode === 'byte') {
      const byteValue = (data as Uint8Array)[bin];
      if (byteValue <= 0) continue;
      const db = minDecibels + (byteValue / 255) * (maxDecibels - minDecibels);
      if (!Number.isFinite(db) || db <= opts.minDb) continue;
      magnitude = Math.pow(10, db / 20);
    } else {
      const raw = (data as ArrayLike<number>)[bin];
      if (!Number.isFinite(raw) || raw <= 0) continue;
      magnitude = raw;
    }

    if (!Number.isFinite(magnitude) || magnitude <= 0) continue;

    const weighted = magnitude * frequencyWeight(hz);
    energy += weighted * weighted;

    const midi = hzToMidi(hz);
    if (!Number.isFinite(midi)) continue;
    const nearestMidi = Math.round(midi);
    const delta = midi - nearestMidi;
    const semitoneWeight = Math.exp(-0.5 * Math.pow(delta / SEMITONE_SIGMA, 2));
    const pitchClass = ((nearestMidi % CHROMA_BINS) + CHROMA_BINS) % CHROMA_BINS;
    chroma[pitchClass] += weighted * semitoneWeight;
  }

  let maxValue = 0;
  for (let i = 0; i < CHROMA_BINS; i++) {
    if (Number.isFinite(chroma[i]) && chroma[i] > maxValue) {
      maxValue = chroma[i];
    }
  }

  if (!Number.isFinite(energy) || energy <= 0 || energy < opts.energyFloor || maxValue <= 0) {
    chroma.fill(0);
    return {
      chroma,
      energy: Number.isFinite(energy) && energy > 0 ? energy : 0,
      isSilent: true,
    };
  }

  for (let i = 0; i < CHROMA_BINS; i++) {
    chroma[i] = Number.isFinite(chroma[i]) ? chroma[i] / maxValue : 0;
  }

  return { chroma, energy, isSilent: false };
}

export function extractChromaFromFloatFrequencyData(
  freqDataDb: Float32Array,
  sampleRate: number,
  fftSize: number,
  options?: ChromaExtractionOptions,
  outChroma?: Float32Array
): ChromaFrameResult {
  return extractChromaCore(
    'db',
    freqDataDb,
    sampleRate,
    fftSize,
    0,
    0,
    options,
    outChroma
  );
}

export function extractChromaFromByteFrequencyData(
  freqDataByte: Uint8Array,
  sampleRate: number,
  fftSize: number,
  minDecibels = -100,
  maxDecibels = -30,
  options?: ChromaExtractionOptions,
  outChroma?: Float32Array
): ChromaFrameResult {
  return extractChromaCore(
    'byte',
    freqDataByte,
    sampleRate,
    fftSize,
    minDecibels,
    maxDecibels,
    options,
    outChroma
  );
}

export function extractChromaFromMagnitudes(
  magnitudes: Float32Array | number[],
  sampleRate: number,
  fftSize: number,
  options?: ChromaExtractionOptions,
  outChroma?: Float32Array
): ChromaFrameResult {
  return extractChromaCore(
    'magnitude',
    magnitudes,
    sampleRate,
    fftSize,
    0,
    0,
    options,
    outChroma
  );
}

export function pearsonCorrelation(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = Math.min(a.length, b.length);
  if (n <= 0) return 0;

  let sumA = 0;
  let sumB = 0;
  let count = 0;

  for (let i = 0; i < n; i++) {
    const av = a[i];
    const bv = b[i];
    if (!Number.isFinite(av) || !Number.isFinite(bv)) continue;
    sumA += av;
    sumB += bv;
    count++;
  }

  if (count <= 0) return 0;

  const meanA = sumA / count;
  const meanB = sumB / count;

  let covariance = 0;
  let varianceA = 0;
  let varianceB = 0;

  for (let i = 0; i < n; i++) {
    const av = a[i];
    const bv = b[i];
    if (!Number.isFinite(av) || !Number.isFinite(bv)) continue;
    const da = av - meanA;
    const db = bv - meanB;
    covariance += da * db;
    varianceA += da * da;
    varianceB += db * db;
  }

  const denominator = Math.sqrt(varianceA * varianceB);
  if (!Number.isFinite(denominator) || denominator <= 1e-12) return 0;

  const r = covariance / denominator;
  if (!Number.isFinite(r)) return 0;
  return Math.max(-1, Math.min(1, r));
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function correlationStrength(correlation: number): number {
  if (!Number.isFinite(correlation) || correlation <= 0) return 0;
  return clamp01((correlation - 0.2) / 0.7);
}

function calibrateTopConfidence(correlation: number, margin: number): number {
  if (!Number.isFinite(correlation) || correlation <= 0) return 0;
  const strength = correlationStrength(correlation);
  const separation = clamp01(margin / 0.1);
  const marginFactor = 0.5 + 0.5 * separation;
  return clamp01(strength * marginFactor);
}

function rotateProfile(
  profile: readonly number[],
  keyRoot: number,
  out: Float64Array
): Float64Array {
  for (let pc = 0; pc < CHROMA_BINS; pc++) {
    const profileIndex = ((pc - keyRoot) % CHROMA_BINS + CHROMA_BINS) % CHROMA_BINS;
    out[pc] = profile[profileIndex] ?? 0;
  }
  return out;
}

export function matchKeyProfiles(chroma: ArrayLike<number>): KeyCandidate[] {
  const input = new Float64Array(CHROMA_BINS);
  for (let i = 0; i < CHROMA_BINS; i++) {
    const v = chroma[i];
    input[i] = typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
  }

  const candidates: KeyCandidate[] = [];
  const template = new Float64Array(CHROMA_BINS);

  for (let root = 0; root < CHROMA_BINS; root++) {
    rotateProfile(KRUMHANSL_MAJOR_PROFILE, root, template);
    candidates.push({
      keyRoot: root,
      scale: 'major',
      correlation: pearsonCorrelation(input, template),
      confidence: 0,
    });

    rotateProfile(KRUMHANSL_MINOR_PROFILE, root, template);
    candidates.push({
      keyRoot: root,
      scale: 'minor',
      correlation: pearsonCorrelation(input, template),
      confidence: 0,
    });
  }

  candidates.sort((a, b) => {
    if (b.correlation !== a.correlation) return b.correlation - a.correlation;
    if (a.keyRoot !== b.keyRoot) return a.keyRoot - b.keyRoot;
    if (a.scale === b.scale) return 0;
    return a.scale === 'major' ? -1 : 1;
  });

  const best = candidates[0];
  const second = candidates[1];

  if (!best || best.correlation <= 0) {
    for (const candidate of candidates) candidate.confidence = 0;
    return candidates;
  }

  const margin = best.correlation - (second ? second.correlation : 0);
  const topConfidence = calibrateTopConfidence(best.correlation, margin);

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (i === 0) {
      candidate.confidence = topConfidence;
    } else if (candidate.correlation <= 0) {
      candidate.confidence = 0;
    } else {
      const strength = correlationStrength(candidate.correlation);
      const ratio = clamp01(candidate.correlation / best.correlation);
      candidate.confidence = clamp01(strength * 0.4 * ratio * topConfidence);
    }
  }

  return candidates;
}

export interface KeyDetectorConfig {
  smoothingAlpha?: number;
  minFramesForResult?: number;
  hysteresisMargin?: number;
  switchConfirmFrames?: number;
  stableFramesRequired?: number;
  stableConfidenceThreshold?: number;
  minHz?: number;
  maxHz?: number;
  minDb?: number;
  energyFloor?: number;
}

export interface KeyDetectorSnapshot {
  chroma: Float32Array;
  smoothedChroma: Float32Array;
  detectedKeyRoot: number | null;
  detectedScale: DetectedScaleId | null;
  confidence: number;
  candidates: KeyCandidate[];
  isStable: boolean;
  hasSignal: boolean;
  framesAnalyzed: number;
}

interface ResolvedDetectorConfig {
  smoothingAlpha: number;
  minFramesForResult: number;
  hysteresisMargin: number;
  switchConfirmFrames: number;
  stableFramesRequired: number;
  stableConfidenceThreshold: number;
  minHz: number;
  maxHz: number;
  minDb: number;
  energyFloor: number;
}

function resolveDetectorConfig(config?: KeyDetectorConfig): ResolvedDetectorConfig {
  const smoothingAlpha = config?.smoothingAlpha ?? 0.05;
  const minFramesForResult = config?.minFramesForResult ?? 3;
  const hysteresisMargin = config?.hysteresisMargin ?? 0.045;
  const switchConfirmFrames = config?.switchConfirmFrames ?? 5;
  const stableFramesRequired = config?.stableFramesRequired ?? 12;
  const stableConfidenceThreshold = config?.stableConfidenceThreshold ?? 0.55;
  const minHz = config?.minHz ?? DEFAULT_MIN_HZ;
  const maxHz = config?.maxHz ?? DEFAULT_MAX_HZ;
  const minDb = config?.minDb ?? DEFAULT_MIN_DB;
  const energyFloor = config?.energyFloor ?? DEFAULT_ENERGY_FLOOR;

  return {
    smoothingAlpha: clamp01(smoothingAlpha),
    minFramesForResult:
      Number.isFinite(minFramesForResult) && minFramesForResult >= 1
        ? Math.floor(minFramesForResult)
        : 3,
    hysteresisMargin:
      Number.isFinite(hysteresisMargin) && hysteresisMargin >= 0 ? hysteresisMargin : 0.045,
    switchConfirmFrames:
      Number.isFinite(switchConfirmFrames) && switchConfirmFrames >= 1
        ? Math.floor(switchConfirmFrames)
        : 5,
    stableFramesRequired:
      Number.isFinite(stableFramesRequired) && stableFramesRequired >= 1
        ? Math.floor(stableFramesRequired)
        : 12,
    stableConfidenceThreshold: clamp01(stableConfidenceThreshold),
    minHz: Number.isFinite(minHz) && minHz > 0 ? minHz : DEFAULT_MIN_HZ,
    maxHz: Number.isFinite(maxHz) && maxHz > 0 ? maxHz : DEFAULT_MAX_HZ,
    minDb: Number.isFinite(minDb) ? minDb : DEFAULT_MIN_DB,
    energyFloor:
      Number.isFinite(energyFloor) && energyFloor >= 0 ? energyFloor : DEFAULT_ENERGY_FLOOR,
  };
}

function keyId(keyRoot: number, scale: DetectedScaleId): number {
  return keyRoot * 2 + (scale === 'major' ? 0 : 1);
}

export class RealtimeKeyDetector {
  private readonly config: ResolvedDetectorConfig;
  private readonly smoothedChroma = new Float32Array(CHROMA_BINS);
  private readonly currentChroma = new Float32Array(CHROMA_BINS);
  private readonly extractScratch = new Float32Array(CHROMA_BINS);

  private framesAnalyzed = 0;
  private hasSignal = false;
  private lockedKeyRoot: number | null = null;
  private lockedScale: DetectedScaleId | null = null;
  private lockedFrames = 0;
  private confidence = 0;
  private isStable = false;
  private candidates: KeyCandidate[] = [];

  private topStreakKeyId = -1;
  private topStreakFrames = 0;

  private pendingKeyRoot: number | null = null;
  private pendingScale: DetectedScaleId | null = null;
  private pendingSwitchFrames = 0;

  constructor(config?: KeyDetectorConfig) {
    this.config = resolveDetectorConfig(config);
  }

  processFloatFrequencyData(
    freqDataDb: Float32Array,
    sampleRate: number,
    fftSize: number
  ): KeyDetectorSnapshot {
    const result = extractChromaFromFloatFrequencyData(
      freqDataDb,
      sampleRate,
      fftSize,
      {
        minHz: this.config.minHz,
        maxHz: this.config.maxHz,
        minDb: this.config.minDb,
        energyFloor: this.config.energyFloor,
      },
      this.extractScratch
    );
    return this.processChroma(this.extractScratch, result.isSilent);
  }

  processChroma(chroma: ArrayLike<number>, isSilent?: boolean): KeyDetectorSnapshot {
    let allZero = true;
    for (let i = 0; i < CHROMA_BINS; i++) {
      const raw = chroma[i];
      const value = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0;
      this.currentChroma[i] = value;
      if (value > 0) allZero = false;
    }

    const silent = isSilent === true || allZero;
    if (silent) {
      this.currentChroma.fill(0);
      this.hasSignal = false;
      this.pendingKeyRoot = null;
      this.pendingScale = null;
      this.pendingSwitchFrames = 0;
      return this.buildSnapshot();
    }

    this.hasSignal = true;
    this.framesAnalyzed++;

    const effectiveAlpha = Math.max(this.config.smoothingAlpha, 1 / this.framesAnalyzed);
    const alpha = clamp01(effectiveAlpha);
    for (let i = 0; i < CHROMA_BINS; i++) {
      this.smoothedChroma[i] += alpha * (this.currentChroma[i] - this.smoothedChroma[i]);
    }

    const allCandidates = matchKeyProfiles(this.smoothedChroma);
    const top = allCandidates[0];
    this.candidates = allCandidates.slice(0, 3);

    if (top) {
      const topId = keyId(top.keyRoot, top.scale);
      if (topId === this.topStreakKeyId) {
        this.topStreakFrames++;
      } else {
        this.topStreakKeyId = topId;
        this.topStreakFrames = 1;
      }
    } else {
      this.topStreakKeyId = -1;
      this.topStreakFrames = 0;
    }

    if (this.framesAnalyzed < this.config.minFramesForResult) {
      this.confidence = 0;
      this.isStable = false;
      return this.buildSnapshot();
    }

    const topValid = top !== undefined && top.correlation > 0;

    if (this.lockedKeyRoot === null || this.lockedScale === null) {
      if (topValid) {
        this.lockedKeyRoot = top.keyRoot;
        this.lockedScale = top.scale;
        this.lockedFrames = this.topStreakFrames;
        this.confidence = top.confidence;
        this.pendingKeyRoot = null;
        this.pendingScale = null;
        this.pendingSwitchFrames = 0;
      } else {
        this.confidence = 0;
      }
    } else {
      const currentLockedRoot = this.lockedKeyRoot;
      const currentLockedScale = this.lockedScale;
      const lockedId = keyId(currentLockedRoot, currentLockedScale);
      let switched = false;

      if (top && keyId(top.keyRoot, top.scale) !== lockedId) {
        const lockedCandidate = allCandidates.find(
          (c) => c.keyRoot === currentLockedRoot && c.scale === currentLockedScale
        );
        const lockedCorrelation = lockedCandidate?.correlation ?? 0;

        if (topValid && top.correlation - lockedCorrelation >= this.config.hysteresisMargin) {
          if (
            this.pendingKeyRoot === top.keyRoot &&
            this.pendingScale === top.scale
          ) {
            this.pendingSwitchFrames++;
          } else {
            this.pendingKeyRoot = top.keyRoot;
            this.pendingScale = top.scale;
            this.pendingSwitchFrames = 1;
          }

          if (this.pendingSwitchFrames >= this.config.switchConfirmFrames) {
            this.lockedKeyRoot = top.keyRoot;
            this.lockedScale = top.scale;
            this.lockedFrames = this.topStreakFrames;
            this.pendingKeyRoot = null;
            this.pendingScale = null;
            this.pendingSwitchFrames = 0;
            switched = true;
          }
        } else {
          this.pendingKeyRoot = null;
          this.pendingScale = null;
          this.pendingSwitchFrames = 0;
        }
      } else {
        this.pendingKeyRoot = null;
        this.pendingScale = null;
        this.pendingSwitchFrames = 0;
      }

      if (!switched) this.lockedFrames++;

      if (top && this.lockedKeyRoot !== null && this.lockedScale !== null) {
        const finalId = keyId(this.lockedKeyRoot, this.lockedScale);
        if (keyId(top.keyRoot, top.scale) === finalId) {
          this.confidence = top.confidence;
        } else {
          const lockedCandidate = allCandidates.find(
            (c) => c.keyRoot === this.lockedKeyRoot && c.scale === this.lockedScale
          );
          this.confidence = lockedCandidate?.confidence ?? 0;
        }
      } else {
        this.confidence = 0;
      }
    }

    this.isStable =
      this.lockedKeyRoot !== null &&
      this.lockedScale !== null &&
      this.framesAnalyzed >= this.config.stableFramesRequired &&
      this.lockedFrames >= this.config.stableFramesRequired &&
      this.confidence >= this.config.stableConfidenceThreshold;

    return this.buildSnapshot();
  }

  getSnapshot(): KeyDetectorSnapshot {
    return this.buildSnapshot();
  }

  reset(): void {
    this.smoothedChroma.fill(0);
    this.currentChroma.fill(0);
    this.extractScratch.fill(0);
    this.framesAnalyzed = 0;
    this.hasSignal = false;
    this.lockedKeyRoot = null;
    this.lockedScale = null;
    this.lockedFrames = 0;
    this.confidence = 0;
    this.isStable = false;
    this.candidates = [];
    this.topStreakKeyId = -1;
    this.topStreakFrames = 0;
    this.pendingKeyRoot = null;
    this.pendingScale = null;
    this.pendingSwitchFrames = 0;
  }

  private buildSnapshot(): KeyDetectorSnapshot {
    return {
      chroma: new Float32Array(this.currentChroma),
      smoothedChroma: new Float32Array(this.smoothedChroma),
      detectedKeyRoot: this.lockedKeyRoot,
      detectedScale: this.lockedScale,
      confidence: this.lockedKeyRoot !== null ? this.confidence : 0,
      candidates: this.candidates.map((c) => ({ ...c })),
      isStable: this.isStable,
      hasSignal: this.hasSignal,
      framesAnalyzed: this.framesAnalyzed,
    };
  }
}
